// Overseas agent account: no accounting; sees only what it sent + C/I, P/L, CLP; its D/N goes to our accounting;
// it may correct ETD / ETA and the loading plan on its own files. Made-up files and numbers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gbl-agent-'));
const store = require('../src/db');
store.db = store.open(':memory:');
test.after(() => require('../src/docs/pdf').close());
require('../src/seed').seedDemo(store.db);
const db = store.db;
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
  get.token = async (p) => { const page = await (await get(p)).text(); return /name="_csrf" value="([^"]+)"/.exec(page)?.[1] || /csrf-token" content="([^"]+)"/.exec(page)?.[1] || /_csrf=([0-9a-f]+)/.exec(page)?.[1]; };
  get.post = async (p, body, from = '/shipments') => {
    const token = await get.token(from);
    return fetch(`${base}${p}${p.includes('?') ? '&' : '?'}_csrf=${encodeURIComponent(token)}`, { method: 'POST', headers: { cookie }, body, redirect: 'manual' });
  };
  return get;
}
const nsc = () => db.get("SELECT company_id FROM users WHERE email = 'agent@nsc.example'").company_id;
const own = () => db.get('SELECT id FROM shipments WHERE agent_id = ? ORDER BY id LIMIT 1', nsc()).id;
const other = () => db.get('SELECT id FROM shipments WHERE agent_id IS NOT ? ORDER BY id LIMIT 1', nsc()).id;
function addDoc(sid, type, source, uploadedBy = null) {
  const f = path.join(process.env.UPLOAD_DIR, `${type}-${Math.random()}.pdf`); fs.writeFileSync(f, '%PDF-1.4');
  return Number(db.run('INSERT INTO documents (shipment_id, doc_type, filename, stored_path, mime, size, source, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    sid, type, `TESTDOC_${type}.pdf`, f, 'application/pdf', 8, source, uploadedBy).lastInsertRowid);
}

test('agent: accounting pages are closed', async () => {
  const a = await login('agent@nsc.example');
  for (const p of ['/billing', '/vendor-bills', '/followups', '/companies']) assert.equal((await a(p)).status, 403, p);
});

test('agent: sees C/I, P/L, CLP and its own uploads — not A/N, D/O, ATME, others’ papers or accounting', async () => {
  const a = await login('agent@nsc.example');
  const me = db.get("SELECT id FROM users WHERE email = 'agent@nsc.example'").id;
  const sid = own();
  const ids = {};
  for (const [t, src] of [['CI', 'upload'], ['PL', 'upload'], ['CLP', 'upload'], ['AN', 'generated'], ['DO', 'generated'], ['ATME', 'generated'], ['ISF', 'upload'], ['DN', 'generated'], ['VINV', 'upload']]) ids[t] = addDoc(sid, t, src);
  ids.HBL = addDoc(sid, 'HBL', 'upload', me);
  const page = await (await a(`/shipments/${sid}`)).text();
  const seen = [...new Set([...page.matchAll(/TESTDOC_([A-Z]+)\.pdf/g)].map((m) => m[1]))].sort();
  assert.deepEqual(seen, ['CI', 'CLP', 'HBL', 'PL']);
  for (const t of ['AN', 'DO', 'ATME', 'ISF', 'DN', 'VINV']) assert.equal((await a(`/documents/${ids[t]}`)).status, 403, t);
  for (const t of ['CI', 'HBL']) assert.equal((await a(`/documents/${ids[t]}`)).status, 200, t);
});

test('agent: D/N from the portal goes to Vendor bills for accounting; the agent sees only its own copy', async () => {
  const a = await login('agent@nsc.example');
  const fd = new FormData();
  fd.append('DN', new Blob(['DEBIT NOTE\nNO. TESTDN-001\nTOTAL USD 100.00']), 'TESTDN-001.txt');
  const r = await a.post('/portal/upload', fd, '/portal');
  assert.equal(r.status, 302);
  const d = db.get("SELECT * FROM documents WHERE doc_type = 'VINV' AND filename = 'TESTDN-001.txt'");
  assert.ok(d, 'stored as a vendor bill');
  assert.equal(d.company_id, nsc());
  assert.equal(db.get('SELECT COUNT(*) AS n FROM intakes').n, 0, 'not put in the document intake');
  assert.ok(require('../src/vendorbills').pending().some((x) => x.id === d.id));
  assert.equal((await a(`/documents/${d.id}`)).status, 200);
  assert.match(await (await a('/portal')).text(), /TESTDN-001\.txt/);
  assert.ok(db.get("SELECT 1 FROM emails WHERE kind = 'AGENT_DN'"));
  const staff = await login('staff@gblogix.com'); // no accounting permission
  assert.equal((await staff(`/documents/${d.id}`)).status, 403);
  const acct = await login('accounting@gblogix.com');
  assert.match(await (await acct('/vendor-bills')).text(), /NATIONAL SHIPPING/);
});

test('agent: corrects ETD / ETA on its own file only; staff are told', async () => {
  const a = await login('agent@nsc.example');
  const sid = own();
  db.run('UPDATE shipments SET locked_at = NULL, blocked_at = NULL WHERE id = ?', sid);
  const r = await a.post(`/shipments/${sid}/agent-eta`, new URLSearchParams({ etd: '2027-01-02', eta: '2027-01-20', vessel: 'HACK' }), `/shipments/${sid}`);
  assert.equal(r.status, 302);
  const s = db.get('SELECT etd, eta, vessel FROM shipments WHERE id = ?', sid);
  assert.equal(s.eta, '2027-01-20'); assert.equal(s.etd, '2027-01-02'); assert.notEqual(s.vessel, 'HACK');
  assert.ok(db.get("SELECT 1 FROM emails WHERE kind = 'AGENT_UPDATE' AND shipment_id = ?", sid));
  const bad = await a.post(`/shipments/${other()}/agent-eta`, new URLSearchParams({ eta: '2027-02-01' }), `/shipments/${sid}`);
  assert.equal(bad.status, 404);
  const page = await (await a(`/shipments/${sid}`)).text(); assert.match(page, /Your updates to GlobalBridge/); assert.match(page, /Save schedule/);
  assert.match(await (await a('/shipments')).text(), /✎ ETA/);
});

test('agent: uploads the loading plan (CLP) on its own file, not on others', async () => {
  const a = await login('agent@nsc.example');
  const sid = own();
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Loading plan');
  ws.addRow(['Container', 'Load order', 'Pallet', 'SKU', 'Description', 'Qty', 'Cartons']);
  ws.addRow(['', 1, 'P1', 'TESTSKU1', 'TEST GOODS', 10, 2]);
  const buf = Buffer.from(await wb.xlsx.writeBuffer());
  const send = (id) => { const fd = new FormData(); fd.append('file', new Blob([buf]), 'clp.xlsx'); return a.post(`/shipments/${id}/loading/import`, fd, `/shipments/${sid}/loading`); };
  assert.equal((await send(sid)).status, 302);
  assert.ok(db.get("SELECT 1 FROM cargo_items WHERE shipment_id = ? AND sku = 'TESTSKU1'", sid));
  assert.match(await (await a(`/shipments/${sid}/loading`)).text(), /Change the plan/);
  assert.equal((await send(other())).status, 403);
});

test('staff share files with the agent from the list ("Set agent"); the agent then sees them', async () => {
  const staff = await login('staff@gblogix.com');
  const fid = other();
  const list = await (await staff('/shipments')).text();
  assert.match(list, /value="agent"/);
  assert.match(list, /NATIONAL SHIPPING[^<]*🔑/);
  const body = new URLSearchParams({ action: 'agent', agent_id: String(nsc()), ids: String(fid), back: '/shipments' });
  const r = await staff.post('/bulk/shipments', body);
  assert.equal(r.status, 302);
  assert.equal(db.get('SELECT agent_id FROM shipments WHERE id = ?', fid).agent_id, nsc());
  const a = await login('agent@nsc.example');
  assert.equal((await a(`/shipments/${fid}`)).status, 200);
  assert.match(await (await staff('/shipments?q=NATIONAL')).text(), new RegExp(db.get('SELECT ref_no FROM shipments WHERE id = ?', fid).ref_no));
});

test('agent list: files in progress first, delivered after (latest first); chip names the company', async () => {
  const a = await login('agent@nsc.example');
  const id = (ref) => db.get('SELECT id FROM shipments WHERE ref_no = ?', ref).id;
  const mk = (ref, status, eta) => db.run("INSERT INTO shipments (ref_no, mode, status, eta, agent_id) VALUES (?, 'FCL', ?, ?, ?)", ref, status, eta, nsc());
  mk('TESTORD-OLDDONE', 'DELIVERED', '2026-01-05'); mk('TESTORD-NEWDONE', 'DELIVERED', '2026-11-05'); mk('TESTORD-MOVING', 'IN_TRANSIT', '2027-03-01');
  const page = await (await a('/shipments')).text();
  const pos = (r) => page.indexOf(r);
  assert.ok(id('TESTORD-MOVING'));
  assert.ok(pos('TESTORD-MOVING') < pos('TESTORD-NEWDONE') && pos('TESTORD-NEWDONE') < pos('TESTORD-OLDDONE'));
  assert.match(page, /role-chip[^>]*>NATIONAL SHIPPING/);
});

test('partner uploads notify info@ and James (documents, D/N without amounts, CLP)', async () => {
  const a = await login('agent@nsc.example');
  const fd = new FormData();
  fd.append('CI', new Blob(['COMMERCIAL INVOICE\nINVOICE NO. TESTCI-77']), 'TESTCI-77.txt');
  await a.post('/portal/upload', fd, '/portal');
  const docs = db.get("SELECT * FROM emails WHERE kind = 'INTAKE' AND subject LIKE '%CI%' ORDER BY id DESC");
  assert.ok(docs, 'document notice queued');
  assert.match(docs.to_addr, /info@gblogix\.com/i); assert.match(docs.to_addr, /jamesp@gblogix\.com/i);
  const dn = db.get("SELECT * FROM emails WHERE kind = 'INTAKE' AND subject LIKE '%D/N%' ORDER BY id DESC");
  assert.ok(dn, 'D/N notice to the office queued');
  assert.match(dn.to_addr, /jamesp@gblogix\.com/i);
  assert.doesNotMatch(dn.body_html, /USD/);
  const clp = db.get("SELECT * FROM emails WHERE kind = 'AGENT_UPDATE' AND subject LIKE '%CLP%'");
  assert.ok(clp, 'CLP notice queued'); assert.match(clp.to_addr, /jamesp@gblogix\.com/i);
  db.setSetting('partner_upload_emails', 'ops2@gblogix.example');
  assert.deepEqual(require('../src/notify').partnerWatchers(), ['info@gblogix.com', 'ops2@gblogix.example']);
  db.setSetting('partner_upload_emails', null);
});
