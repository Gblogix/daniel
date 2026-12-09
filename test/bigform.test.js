// A file with a long P/L (many lines × 16 boxes) still saves: no "too many parameters".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gbl-big-'));
const store = require('../src/db');
store.db = store.open(':memory:');
require('../src/seed').seedDemo(store.db);
const S = require('../src/shipments');
const { createApp } = require('../src/server');

let server; let base;
test.before(async () => { server = createApp().listen(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

test('save a file with 120 P/L lines', async () => {
  let cookie = '';
  const keep = (r) => { const c = r.headers.getSetCookie?.() || []; if (c.length) cookie = c.map((x) => x.split(';')[0]).join('; '); };
  const r1 = await fetch(`${base}/login`); keep(r1);
  const csrf0 = /name="_csrf" value="([^"]+)"/.exec(await r1.text())[1];
  keep(await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrf0, email: 'admin@gblogix.com', password: 'changeme123' }) }));
  const id = S.create({ mode: 'FCL', hbl_no: 'BIG-1' });
  const page = await (await fetch(`${base}/shipments/${id}`, { headers: { cookie } })).text();
  const csrf = /name="_csrf" value="([^"]+)"/.exec(page)[1];
  const body = new URLSearchParams({ _csrf: csrf, mode: 'FCL', hbl_no: 'BIG-1' });
  for (let i = 0; i < 120; i++) {
    for (const k of ['item_buyer', 'item_inv', 'item_po', 'item_upc', 'item_sku', 'item_ctn', 'item_pallet', 'item_desc', 'item_hs', 'item_qty', 'item_unit', 'item_pkgs', 'item_kg', 'item_cbm', 'item_price', 'item_amount']) body.append(k, k === 'item_desc' ? `Item ${i}` : '1');
  }
  const r = await fetch(`${base}/shipments/${id}`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body });
  assert.equal(r.status, 302);
  assert.equal(store.db.get('SELECT COUNT(*) AS n FROM cargo_items WHERE shipment_id = ?', id).n, 120);
});
