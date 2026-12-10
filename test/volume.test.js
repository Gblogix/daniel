// P/L vs B/L check (containers, pallets) and the container volume report (made-up data).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gbl-volume-'));
const store = require('../src/db');
store.db = store.open(':memory:');
test.after(() => require('../src/docs/pdf').close());
require('../src/seed').seedDemo(store.db);
const db = store.db;
const S = require('../src/shipments');
const C = require('../src/plCheck');
const V = require('../src/volume');
const { createApp } = require('../src/server');

let server; let base;
test.before(async () => { server = createApp().listen(0); await new Promise((r) => server.once('listening', r)); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());
async function login(email, pw = email.startsWith('admin') ? 'changeme123' : 'demo1234') {
  let cookie = '';
  const keep = (res) => { const c = res.headers.getSetCookie?.() || []; if (c.length) cookie = c.map((x) => x.split(';')[0]).join('; '); };
  const r1 = await fetch(`${base}/login`); keep(r1);
  const csrf = /name="_csrf" value="([^"]+)"/.exec(await r1.text())[1];
  keep(await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrf, email, password: pw }) }));
  const get = (p) => fetch(base + p, { headers: { cookie }, redirect: 'manual' });
  get.post = async (p, body) => {
    const page = await (await get('/dashboard')).text();
    const token = /name="_csrf" value="([^"]+)"/.exec(page)?.[1] || /csrf-token" content="([^"]+)"/.exec(page)?.[1];
    return fetch(`${base}${p}${p.includes('?') ? '&' : '?'}_csrf=${encodeURIComponent(token)}`, { method: 'POST', headers: { cookie }, body, redirect: 'manual' });
  };
  return get;
}

test('P/L check: containers not on the B/L, B/L containers missing, pallet count', () => {
  const bl = { containers: ['TCNU1000001', 'TCNU1000002'], pallets: 20 };
  assert.deepEqual(C.compare(bl, { lines: [{ container_no: 'TCNU1000001', pallet_no: '1' }, { container_no: 'TCNU1000002', pallet_no: '1' }], pallets: 20 }), []);
  const [w] = C.compare(bl, { lines: [{ container_no: 'MSKU9999999', pallet_no: '1' }], pallets: 20 });
  assert.match(w, /Container mismatch — the P\/L has MSKU9999999/);
  assert.match(C.compare(bl, { lines: [{ container_no: 'TCNU1000001' }], pallets: 20 })[0], /does not list TCNU1000002/);
  assert.match(C.compare(bl, { lines: [{ container_no: 'TCNU1000001' }, { container_no: 'tcnu 1000002' }], pallets: 18 })[0], /Pallet count mismatch — P\/L 18 pallet\(s\) vs B\/L 20/);
  // No containers on the P/L, no pallets on the B/L: nothing to compare.
  assert.deepEqual(C.compare(bl, { lines: [{ description: 'x' }] }), []);
  assert.deepEqual(C.compare({ containers: [], pallets: null }, { lines: [{ container_no: 'TCNU1000001', pallet_no: '1' }] }), []);
  // Pallets counted per container + pallet no.; B/L pallets from the Pallets box or a pallet package unit.
  assert.equal(C.plPallets([{ container_no: 'A', pallet_no: '1' }, { container_no: 'A', pallet_no: '1' }, { container_no: 'B', pallet_no: '1' }]), 2);
  assert.equal(C.blPallets({ packages: 12, package_unit: 'PLTS' }), 12);
  assert.equal(C.blPallets({ packages: 300, package_unit: 'CTNS' }), null);
  assert.equal(C.blPallets({ pallets: 9, packages: 300, package_unit: 'CTNS' }), 9);
});

test('P/L check route: a loading-plan Excel with another container and fewer pallets warns; matching one does not', async () => {
  const id = S.create({ mode: 'FCL', hbl_no: 'VOLH0001', eta: '2026-11-03', packages: 3, package_unit: 'PLTS' });
  db.run("INSERT INTO containers (shipment_id, container_no, size_type) VALUES (?, 'TCNU1000001', '40HC')", id);
  const ExcelJS = require('exceljs');
  const sheet = async (rows) => {
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Loading plan');
    ws.addRow(['Container', 'Load order', 'Pallet', 'UPC', 'SKU', 'Description', 'Qty']);
    rows.forEach((r) => ws.addRow(r));
    return Buffer.from(await wb.xlsx.writeBuffer());
  };
  const admin = await login('admin@gblogix.com');
  const check = async (buf) => {
    const fd = new FormData();
    fd.append('kind', 'loadplan');
    fd.append('files', new Blob([buf]), 'plan.xlsx');
    const r = await admin.post(`/shipments/${id}/pl-check`, fd);
    assert.equal(r.status, 200);
    return (await r.json()).warnings;
  };
  const bad = await check(await sheet([['MSKU9999999', 1, 'P1', '880000000001', 'SK-1', 'Cream', 10], ['MSKU9999999', 2, 'P2', '880000000002', 'SK-2', 'Gel', 10]]));
  assert.equal(bad.length, 2);
  assert.match(bad[0], /MSKU9999999/);
  assert.match(bad[1], /P\/L 2 pallet\(s\) vs B\/L 3/);
  const good = await check(await sheet([['TCNU1000001', 1, 'P1', '1', 'A', 'Cream', 1], ['', 2, 'P2', '2', 'B', 'Gel', 1], ['', 3, 'P3', '3', 'C', 'Soap', 1]]));
  assert.deepEqual(good, []);
});

test('intake draft: B/L and P/L with different containers get a warning', () => {
  const { mergeExtractions } = require('../src/extract/index');
  const d = mergeExtractions([
    { doc_type: 'HBL', hbl_no: 'H1', packages: 4, package_unit: 'PLT', containers: [{ container_no: 'TCNU1000001' }], items: [] },
    { doc_type: 'PL', items: [{ description: 'Cream', container_no: 'TCNU2000002', pallet_no: '1' }] },
  ]);
  assert.ok(d.warnings.some((w) => /Container mismatch/.test(w)), d.warnings.join(' | '));
  assert.ok(d.warnings.some((w) => /P\/L 1 pallet\(s\) vs B\/L 4/.test(w)), d.warnings.join(' | '));
});

test('volume report: containers by size and TEU per month / quarter; customers see only their own', async () => {
  const cust = db.get("SELECT u.email, u.company_id FROM users u WHERE u.role = 'customer' LIMIT 1");
  const other = Number(db.run("INSERT INTO companies (name, type) VALUES ('VOLUME OTHER CO', 'customer')").lastInsertRowid);
  const mk = (data, ctns = []) => { const id = S.create(data); ctns.forEach(([no, t]) => db.run('INSERT INTO containers (shipment_id, container_no, size_type) VALUES (?, ?, ?)', id, no, t)); return id; };
  mk({ mode: 'FCL', hbl_no: 'V1', customer_id: cust.company_id, ata: '2025-01-15' }, [['AAAU0000001', '20GP'], ['AAAU0000002', '40HC']]);
  mk({ mode: 'FCL', hbl_no: 'V2', customer_id: cust.company_id, eta: '2025-02-10' }, [['AAAU0000003', '45G1']]);
  mk({ mode: 'LCL', hbl_no: 'V3', customer_id: cust.company_id, eta: '2025-05-01' });
  mk({ mode: 'AIR', hbl_no: 'V4', customer_id: cust.company_id, eta: '2025-05-02' });
  mk({ mode: 'FCL', hbl_no: 'V5', customer_id: other, eta: '2025-01-20' }, [['BBBU0000001', '40GP']]);
  const admin = V.report({ role: 'admin' }, { year: 2025 });
  const mine = admin.rows.find((r) => r.id === cust.company_id);
  assert.equal(mine.sum.ctns, 3);
  assert.equal(mine.sum.teu, 5); // 20' + 40'HC + 40'HC (45G1)
  assert.equal(mine.cells[0].c20, 1);
  assert.equal(mine.cells[1].c40hc, 1);
  assert.equal(mine.sum.lcl, 1);
  assert.equal(mine.sum.air, 1);
  assert.equal(admin.total.sum.ctns, 4);
  const q = V.report({ role: 'admin' }, { year: 2025, by: 'quarter' });
  assert.equal(q.labels.length, 4);
  assert.equal(q.rows.find((r) => r.id === cust.company_id).cells[0].ctns, 3);
  const own = V.report({ role: 'customer', company_id: cust.company_id }, { year: 2025, customerId: other });
  assert.deepEqual(own.rows.map((r) => r.id), [cust.company_id]);

  const cget = await login(cust.email);
  const page = await (await cget('/portal/volume?year=2025')).text();
  assert.match(page, /Your container volume/);
  assert.doesNotMatch(page, /VOLUME OTHER CO/);
  const x = await cget('/portal/volume?year=2025&by=quarter&format=xlsx');
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-type'), /spreadsheet/);
  const aget = await login('admin@gblogix.com');
  const staffPage = await (await aget('/reports/volume?year=2025')).text();
  assert.match(staffPage, /Container volume by customer/);
  assert.match(staffPage, /VOLUME OTHER CO/);
  const agent = db.get("SELECT email FROM users WHERE role = 'agent' LIMIT 1");
  if (agent) assert.equal((await (await login(agent.email))('/reports/volume')).status, 403);
});

test('P/L check: "only the B/L containers" keeps those lines, leaves the others out', async () => {
  const bl = { containers: ['TCNU1000001'], pallets: 2 };
  const lines = [{ container_no: 'TCNU1000001', pallet_no: '1' }, { container_no: 'TCNU1000001', pallet_no: '2' }, { container_no: 'MSKU9999999', pallet_no: '1' }, { description: 'no container' }];
  const r = C.summary(bl, { lines }, lines);
  assert.equal(r.warnings.length, 2);
  assert.deepEqual(r.only, { containers: ['TCNU1000001'], foreign: ['MSKU9999999'], kept: 3, dropped: 1, pallets: 2, blPallets: 2 });
  assert.equal(C.summary(bl, { lines: lines.slice(0, 2) }, lines.slice(0, 2)).only, undefined);
  assert.deepEqual(C.parseList('tcnu1000001, MSKU 9999999;bad'), ['TCNU1000001', 'MSKU9999999']);
  // Loading-plan Excel: only the B/L container's rows are imported.
  const id = S.create({ mode: 'FCL', hbl_no: 'VOLH0002' });
  db.run("INSERT INTO containers (shipment_id, container_no) VALUES (?, 'TCNU1000001')", id);
  const ExcelJS = require('exceljs'); const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Loading plan');
  ws.addRow(['Container', 'Pallet', 'UPC', 'Description']); ws.addRow(['TCNU1000001', 'P1', '1', 'Cream']); ws.addRow(['MSKU9999999', 'P1', '2', 'Gel']);
  const out = await require('../src/pallets').importXlsx(id, Buffer.from(await wb.xlsx.writeBuffer()), { onlyCtns: ['TCNU1000001'] });
  assert.equal(out.lines, 1); assert.equal(out.dropped, 1); assert.deepEqual(out.foreign, ['MSKU9999999']);
  assert.deepEqual(db.all('SELECT container_no FROM containers WHERE shipment_id = ?', id).map((c) => c.container_no), ['TCNU1000001']);
});

test('P/L lines of other containers go to the one file that has the container (with a copy of the P/L)', () => {
  const R = require('../src/plRoute');
  const src = S.create({ mode: 'FCL', hbl_no: 'ROUTE-SRC' });
  const dst = S.create({ mode: 'FCL', hbl_no: 'ROUTE-DST' });
  db.run("INSERT INTO containers (shipment_id, container_no) VALUES (?, 'RTEU1000001')", dst);
  const a = S.create({ mode: 'LCL', hbl_no: 'ROUTE-A' }); const b = S.create({ mode: 'LCL', hbl_no: 'ROUTE-B' });
  db.run("INSERT INTO containers (shipment_id, container_no) VALUES (?, 'RTEU2000002'), (?, 'RTEU2000002')", a, b);
  const f = path.join(process.env.UPLOAD_DIR, 'pl-route.xlsx'); fs.writeFileSync(f, 'x');
  const doc = Number(db.run("INSERT INTO documents (shipment_id, doc_type, filename, stored_path, size) VALUES (?, 'PL', 'pl.xlsx', ?, 1)", src, f).lastInsertRowid);
  const lines = [{ description: 'Cream', container_no: 'RTEU1000001', pallet_no: '1', doc_ids: String(doc) },
    { description: 'Gel', container_no: 'RTEU2000002', pallet_no: '1', doc_ids: String(doc) },
    { description: 'Soap', container_no: 'RTEU3000003', pallet_no: '1', doc_ids: String(doc) }];
  assert.deepEqual(R.targets(['RTEU1000001', 'RTEU2000002', 'RTEU3000003'], src).map((x) => [x.container_no, x.file?.id ?? null, x.count]),
    [['RTEU1000001', dst, 1], ['RTEU2000002', null, 2], ['RTEU3000003', null, 0]]);
  const r = R.send(src, lines, {});
  assert.deepEqual(r.sent.map((x) => [x.file.id, x.container_nos, x.lines]), [[dst, ['RTEU1000001'], 1]]);
  assert.deepEqual(r.notSent.map((x) => x.why), ['on 2 files', 'no file has it']);
  const got = db.all('SELECT description, doc_ids FROM cargo_items WHERE shipment_id = ?', dst);
  assert.equal(got.length, 1); assert.equal(got[0].description, 'Cream');
  const copy = db.get('SELECT * FROM documents WHERE id = ?', Number(got[0].doc_ids));
  assert.equal(copy.shipment_id, dst); assert.notEqual(copy.stored_path, f); assert.ok(fs.existsSync(copy.stored_path));
});

test('P/L with containers only in its header: move the whole P/L to the file that has them, or keep the document only', () => {
  const R = require('../src/plRoute');
  const bl = { containers: ['HMMU6697166', 'KOCU4707791'], pallets: null };
  const lines = [{ description: 'Cream' }, { description: 'Gel' }];
  const r = C.summary(bl, { lines, containers: ['TCNU5705257', 'KOCU4090647'] }, lines);
  assert.match(r.warnings[0], /Container mismatch/);
  assert.deepEqual(r.whole, { containers: ['TCNU5705257', 'KOCU4090647'], foreign: ['TCNU5705257', 'KOCU4090647'], all: true, lines: 2 });
  assert.equal(C.summary(bl, { lines, containers: ['HMMU6697166'] }, lines).whole, undefined);
  const src = S.create({ mode: 'FCL', hbl_no: 'WHOLE-SRC' });
  const dst = S.create({ mode: 'FCL', hbl_no: 'WHOLE-DST' });
  db.run("INSERT INTO containers (shipment_id, container_no) VALUES (?, 'TCNU5705257'), (?, 'KOCU4090647')", dst, dst);
  assert.equal(R.wholeTarget(['TCNU5705257', 'KOCU4090647'], src).id, dst);
  assert.equal(R.wholeTarget(['TCNU5705257', 'ZZZU0000000'], src), null);
  const doc = Number(db.run("INSERT INTO documents (shipment_id, doc_type, filename, size) VALUES (?, 'PL', 'pl.pdf', 1)", src).lastInsertRowid);
  R.moveWhole(src, dst, lines.map((l) => ({ ...l, doc_ids: String(doc) })), [doc], {});
  assert.equal(db.get('SELECT shipment_id FROM documents WHERE id = ?', doc).shipment_id, dst);
  assert.deepEqual(db.all('SELECT description, doc_ids FROM cargo_items WHERE shipment_id = ? ORDER BY id', dst).map((x) => [x.description, x.doc_ids]), [['Cream', String(doc)], ['Gel', String(doc)]]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM cargo_items WHERE shipment_id = ?', src).n, 0);
});
