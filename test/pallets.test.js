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
  assert.ok(d.warnings.some((w) => /combined into one/.test(w)));
  // Two genuinely identical lines inside one list stay two.
  const twice = { doc_type: 'PL', items: [line('9', 5, 'P9'), line('9', 5, 'P9')] };
  assert.equal(mergeExtractions([twice, { ...twice, items: twice.items.map((i) => ({ ...i })) }]).items.length, 2);
});

test('complementary documents: Excel has UPC / pallet, PDF has HS code / price — one complete line', () => {
  const { mergeExtractions } = require('../src/extract');
  const { mergeItems } = require('../src/shipments');
  const excel = { doc_type: 'PL', items: [
    { upc: '880001234567', sku: 'SB-1318', description: 'Collagen Cream 55g', quantity: 1680, packages: 56, pallet_no: 'P1', container_no: 'TCNU7654321' },
    { upc: '880001234574', sku: 'SB-1447', description: 'Smoothing Toner 300ml', quantity: 210, packages: 7, pallet_no: 'P1', container_no: 'TCNU7654321' }] };
  const pdf = { doc_type: 'PL', items: [
    { sku: 'SB-1318', description: 'COLLAGEN CREAM 55G', quantity: 1680, hs_code: '3304.99', weight_kg: 242.8, unit_price: 2.5 },
    { sku: 'SB-1447', description: 'SMOOTHING TONER 300ML', quantity: 210, hs_code: '3304.99', weight_kg: 82.5 }] };
  const d = mergeExtractions([excel, pdf]);
  assert.equal(d.items.length, 2);
  assert.deepEqual([d.items[0].upc, d.items[0].pallet_no, d.items[0].hs_code, d.items[0].weight_kg, d.items[0].unit_price], ['880001234567', 'P1', '3304.99', 242.8, 2.5]);
  // Uploaded one after the other on the file: the second keeps what only the first had.
  const later = mergeItems(excel.items.map((i) => ({ ...i })), pdf.items.map((i) => ({ ...i })));
  assert.equal(later.length, 2);
  assert.deepEqual([later[1].upc, later[1].pallet_no, later[1].hs_code], ['880001234574', 'P1', '3304.99']);
  // Same SKU on two pallets with different quantities stays two lines.
  const split = mergeExtractions([{ doc_type: 'PL', items: [{ sku: 'X', description: 'Item X', quantity: 100, pallet_no: 'P1' }, { sku: 'X', description: 'Item X', quantity: 50, pallet_no: 'P2' }] },
    { doc_type: 'PL', items: [{ sku: 'X', description: 'Item X', quantity: 100, hs_code: '1' }, { sku: 'X', description: 'Item X', quantity: 50, hs_code: '1' }] }]);
  assert.deepEqual(split.items.map((i) => [i.pallet_no, i.quantity, i.hs_code]), [['P1', 100, '1'], ['P2', 50, '1']]);
});

test('deleting a P/L document removes its lines from the P/L and the loading plan', async () => {
  const id = S.create({ mode: 'FCL', hbl_no: 'DEL-PL-1' });
  const doc = (name) => Number(db.run("INSERT INTO documents (shipment_id, doc_type, filename) VALUES (?, 'PL', ?)", id, name).lastInsertRowid);
  const a = doc('PL_excel.xlsx'); const b = doc('PL_scan.pdf');
  S.saveLines(id, { item_desc: ['Cream', 'Toner', 'Hand typed'], item_qty: ['1', '2', '3'], item_pallet: ['P1', 'P2', 'P9'], item_ctn: ['TCNU1', 'TCNU1', 'TCNU1'],
    item_docs: [`${a},${b}`, String(a), ''] });
  assert.equal(P.plan(id).containers[0].pallets.length, 3);
  assert.equal(S.removeDocLines(id, [a]), 1, 'Toner came only from the Excel');
  assert.deepEqual(db.all('SELECT description, doc_ids FROM cargo_items WHERE shipment_id = ? ORDER BY id', id).map((r) => [r.description, r.doc_ids]),
    [['Cream', String(b)], ['Hand typed', null]], 'Cream still on the PDF; the typed line stays while a P/L is on the file');
  assert.deepEqual(P.plan(id).containers[0].pallets.map((p) => p.pallet_no), ['P1', 'P9'], 'P2 left the plan');
  db.run('DELETE FROM documents WHERE id IN (?, ?)', a, b);
  assert.equal(S.removeDocLines(id, [b]), 2, 'last P/L gone: its lines and the older untied ones go');
  assert.equal(P.plan(id).any, false);
});
