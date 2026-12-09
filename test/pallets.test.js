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
  assert.deepEqual(rows[0], ['TCNU7654321', 1, 'P2', 'SB-2001', '880001234581']);
  assert.equal(rows.length, 4);
});
