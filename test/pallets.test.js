// Loading plan: UPC / SKU / pallet / container from the P/L, pallets in loading order per container (made-up data).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gbl-plt-'));
const store = require('../src/db');
store.db = store.open(':memory:');
test.after(() => { try { require('../src/extract/pdf').shutdownOcr(); } catch { /* not started */ } });
const S = require('../src/shipments');
const P = require('../src/pallets');
const { extractFile } = require('../src/extract');
const db = store.db;

async function sampleList() {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('PL');
  ws.addRow(['PACKING LIST']);
  ws.addRow(['Container No.', 'Pallet No.', 'SKU', 'UPC', 'Description', "Q'TY", 'CTNS', 'G.W (KG)']);
  ws.addRow(['TCNU7654321', 'P1', 'SB-1318', 880001234567, 'Collagen Cream 55g', 1680, 56, 242.8]);
  ws.addRow(['', '', 'SB-1447', 880001234574, 'Smoothing Toner 300ml', 210, 7, 82.5]); // same pallet (merged cells)
  ws.addRow(['', 'P2', 'SB-2001', 880001234581, 'Sun Cream 50ml', 960, 40, 120]);
  ws.addRow(['MSKU1112223', 'P3', 'SB-1318', 880001234567, 'Collagen Cream 55g', 600, 20, 86.7]);
  ws.addRow(['TOTAL', '', '', '', '', 3450, 123, 532]);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

test('P/L Excel with container / pallet / SKU / UPC columns: read, carried down merged cells', async () => {
  const [pl] = await extractFile({ buffer: await sampleList(), filename: 'PL.xlsx', docTypeHint: 'PL' });
  assert.deepEqual(pl.items.map((i) => [i.container_no, i.pallet_no, i.sku, i.upc]), [
    ['TCNU7654321', 'P1', 'SB-1318', '880001234567'], ['TCNU7654321', 'P1', 'SB-1447', '880001234574'],
    ['TCNU7654321', 'P2', 'SB-2001', '880001234581'], ['MSKU1112223', 'P3', 'SB-1318', '880001234567']]);
});

test('loading plan: containers → pallets in order → goods; reorder, size / weight, Excel', async () => {
  const [pl] = await extractFile({ buffer: await sampleList(), filename: 'PL.xlsx', docTypeHint: 'PL' });
  const id = S.create({ mode: 'FCL', hbl_no: 'PLT-1' });
  const col = (k) => pl.items.map((i) => i[k] ?? '');
  S.saveLines(id, { ctn_no: ['TCNU7654321', 'MSKU1112223'], ctn_seal: ['', ''], ctn_size: ['40HC', '20GP'], ctn_pkgs: ['', ''], ctn_kg: ['', ''], ctn_cbm: ['', ''], ctn_lfd: ['', ''], ctn_pickup: ['', ''] });
  S.saveLines(id, { item_desc: col('description'), item_qty: col('quantity'), item_pkgs: col('packages'), item_kg: col('weight_kg'),
    item_sku: col('sku'), item_upc: col('upc'), item_pallet: col('pallet_no'), item_ctn: col('container_no') });
  let plan = P.plan(id);
  assert.deepEqual(plan.containers.map((c) => [c.container_no, c.size_type, c.pallets.map((p) => `${p.seq}:${p.pallet_no}`)]),
    [['TCNU7654321', '40HC', ['1:P1', '2:P2']], ['MSKU1112223', '20GP', ['1:P3']]]);
  const p1 = plan.containers[0].pallets[0];
  assert.deepEqual(p1.items.map((i) => i.sku), ['SB-1318', 'SB-1447']);
  assert.equal(p1.cartons, 63);
  assert.equal(plan.containers[0].total.pallets, 2);
  P.move(p1.id, 'down');
  plan = P.plan(id);
  assert.deepEqual(plan.containers[0].pallets.map((p) => p.pallet_no), ['P2', 'P1'], 'P1 now loaded after P2');
  P.update(p1.id, { dims: '110x110x150 cm', weight_kg: '330.5', note: 'Fragile' });
  assert.equal(db.get('SELECT weight_kg FROM pallets WHERE id = ?', p1.id).weight_kg, 330.5);
  // Saving the P/L again keeps the order and the pallet details.
  S.saveLines(id, { item_desc: col('description'), item_qty: col('quantity'), item_pkgs: col('packages'), item_kg: col('weight_kg'),
    item_sku: col('sku'), item_upc: col('upc'), item_pallet: col('pallet_no'), item_ctn: col('container_no') });
  plan = P.plan(id);
  assert.deepEqual(plan.containers[0].pallets.map((p) => [p.pallet_no, p.dims]), [['P2', null], ['P1', '110x110x150 cm']]);
  const buf = await P.toXlsx(S.find(id, null));
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf);
  const rows = []; wb.worksheets[0].eachRow((r, n) => { if (n > 1) rows.push([r.getCell(1).value, r.getCell(2).value, r.getCell(3).value, r.getCell(4).value, String(r.getCell(5).value)]); });
  assert.deepEqual(rows[0], ['TCNU7654321', 1, 'P2', '880001234581', 'SB-2001'], 'UPC before SKU');
  assert.equal(rows.length, 4);

  // Drag & drop: P3 moved from the 2nd container to the front of the first.
  const ids = Object.fromEntries(db.all('SELECT pallet_no, id FROM pallets WHERE shipment_id = ?', id).map((r) => [r.pallet_no, r.id]));
  assert.equal(P.reorder(id, [{ container_no: 'TCNU7654321', ids: [ids.P3, ids.P2, ids.P1] }, { container_no: 'MSKU1112223', ids: [] }]), null);
  plan = P.plan(id);
  assert.deepEqual(plan.containers[0].pallets.map((p) => p.pallet_no), ['P3', 'P2', 'P1']);
  assert.equal(db.get("SELECT container_no FROM cargo_items WHERE shipment_id = ? AND pallet_no = 'P3'", id).container_no, 'TCNU7654321', 'its goods moved too');

  // Excel round trip: download, change the order / container in Excel, upload.
  const ExcelJS2 = require('exceljs'); const wb2 = new ExcelJS2.Workbook(); await wb2.xlsx.load(await P.toXlsx(S.find(id, null)));
  const ws2 = wb2.worksheets[0];
  ws2.eachRow((r, k) => { if (k > 1 && r.getCell(3).value === 'P1') { r.getCell(1).value = 'MSKU1112223'; r.getCell(2).value = 1; } });
  db.run("UPDATE cargo_items SET buyer = 'Target', hs_code = '3304.99' WHERE shipment_id = ? AND sku = 'SB-1447'", id);
  const r = await P.importXlsx(id, Buffer.from(await wb2.xlsx.writeBuffer()));
  assert.equal(r.lines, 4);
  plan = P.plan(id);
  assert.deepEqual(plan.containers.map((c) => [c.container_no, c.pallets.map((p) => p.pallet_no)]), [['TCNU7654321', ['P3', 'P2']], ['MSKU1112223', ['P1']]]);
  const kept = db.get("SELECT buyer, hs_code FROM cargo_items WHERE shipment_id = ? AND sku = 'SB-1447'", id);
  assert.deepEqual([kept.buyer, kept.hs_code], ['Target', '3304.99'], 'buyer / HS code of the same SKU kept');
});

test('blank loading-plan template reads back as its example lines (merged cells carried down)', async () => {
  const lines = await P.readXlsx(Buffer.from(await P.template()));
  assert.deepEqual(lines.map((l) => [l.container_no, l.seq, l.pallet_no, l.upc, l.sku]),
    [['TCNU1234567', 1, 'P1', '012345678905', 'SKU-001'], ['TCNU1234567', 1, 'P1', '012345678912', 'SKU-002'], ['TCNU1234567', 2, 'P2', '012345678929', 'SKU-003']]);
});

test('the same P/L uploaded twice (or overlapping P/Ls): each line kept once', () => {
  const { mergeExtractions } = require('../src/extract');
  const line = (sku, qty, pallet) => ({ sku, upc: `88000${sku}`, description: `Item ${sku}`, quantity: qty, packages: 1, pallet_no: pallet, invoice_no: 'INV-1' });
  const a = { doc_type: 'PL', ci_invoice_no: 'INV-1', items: [line('1', 10, 'P1'), line('2', 20, 'P1'), line('3', 30, 'P2')] };
  const sameAgain = { doc_type: 'PL', ci_invoice_no: 'INV-1', items: a.items.map((i) => ({ ...i })) };
  const overlap = { doc_type: 'PL', ci_invoice_no: 'INV-1', items: [line('3', 30, 'P2'), line('4', 40, 'P3')] };
  const d = mergeExtractions([a, sameAgain, overlap]);
  assert.deepEqual(d.items.map((i) => i.sku), ['1', '2', '3', '4']);
  assert.ok(d.warnings.some((w) => /kept once/.test(w)));
  // Two genuinely identical lines inside one list stay two.
  const twice = { doc_type: 'PL', items: [line('9', 5, 'P9'), line('9', 5, 'P9')] };
  assert.equal(mergeExtractions([twice, { ...twice, items: twice.items.map((i) => ({ ...i })) }]).items.length, 2);
});
