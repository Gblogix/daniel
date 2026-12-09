// Partner API v1: one company's files only, never accounting (made-up data).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gbl-api-'));
const store = require('../src/db');
store.db = store.open(':memory:');
const db = store.db;
const S = require('../src/shipments');
const A = require('../src/accounting');
const { createApp } = require('../src/server');
const { createKey } = require('../src/routes/api');

let server; let base;
test.before(async () => { server = createApp().listen(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());
const get = (p, key) => fetch(base + p, { headers: key ? { Authorization: `Bearer ${key}` } : {} });

test('partner API: own files with loading plan and milestones; no money; other customers and hidden documents refused', async () => {
  const mine = Number(db.run("INSERT INTO companies (name, type) VALUES ('API BRANDS INC', 'customer')").lastInsertRowid);
  const other = Number(db.run("INSERT INTO companies (name, type) VALUES ('OTHER BUYER', 'customer')").lastInsertRowid);
  const id = S.create({ mode: 'FCL', hbl_no: 'APIH0001', mbl_no: 'MAEU000111', customer_id: mine, eta: '2026-12-20' });
  S.saveLines(id, { item_desc: ['Cream'], item_qty: ['100'], item_pkgs: ['5'], item_kg: ['20'], item_price: ['9.99'], item_amount: ['999'], item_upc: ['880000000001'], item_sku: ['SK-1'], item_pallet: ['P1'], item_ctn: ['TCNU0000001'] });
  S.addEvent(id, 'ARRIVED', 'Arrived at Long Beach');
  A.saveInvoice({ kind: 'AR', shipment_id: id, company_id: mine, lines: [{ description: 'Ocean freight', amount: 1500 }] });
  const fileDoc = path.join(process.env.UPLOAD_DIR, 'hbl.pdf'); fs.writeFileSync(fileDoc, '%PDF-1.4 test');
  const seen = Number(db.run("INSERT INTO documents (shipment_id, doc_type, filename, stored_path, mime, customer_visible) VALUES (?, 'HBL', 'hbl.pdf', ?, 'application/pdf', 1)", id, fileDoc).lastInsertRowid);
  const hidden = Number(db.run("INSERT INTO documents (shipment_id, doc_type, filename, stored_path, mime, customer_visible) VALUES (?, 'OTHER', 'internal.pdf', ?, 'application/pdf', 0)", id, fileDoc).lastInsertRowid);
  const theirs = S.create({ mode: 'FCL', hbl_no: 'APIH0002', customer_id: other });

  assert.equal((await get('/api/v1/shipments')).status, 401, 'no key');
  const key = createKey(mine, { name: 'ERP' });
  const list = await (await get('/api/v1/shipments', key)).json();
  assert.deepEqual(list.shipments.map((s) => s.hbl_no), ['APIH0001']);
  const one = await (await get('/api/v1/shipments/APIH0001', key)).json();
  assert.equal(one.eta, '2026-12-20');
  assert.deepEqual(one.loading_plan.map((c) => [c.container_no, c.pallets.map((p) => [p.load_order, p.pallet_no, p.items[0].upc, p.items[0].sku])]), [['TCNU0000001', [[1, 'P1', '880000000001', 'SK-1']]]]);
  assert.ok(one.milestones.some((m) => /Long Beach/.test(m.message)));
  assert.deepEqual(one.documents.map((d) => d.id), [seen], 'only documents the customer may see');
  const text = JSON.stringify(one);
  for (const word of ['unit_price', 'amount', 'invoice', '1500', '9.99', 'service_price', 'paid']) assert.ok(!text.includes(word), `no "${word}" in the API`);
  assert.equal((await get('/api/v1/shipments/APIH0002', key)).status, 404, "another customer's file");
  assert.equal((await get(`/api/v1/documents/${seen}`, key)).status, 200);
  assert.equal((await get(`/api/v1/documents/${hidden}`, key)).status, 404);
  void theirs;
  db.run("UPDATE api_keys SET revoked_at = datetime('now')");
  assert.equal((await get('/api/v1/shipments', key)).status, 401, 'revoked');
});
