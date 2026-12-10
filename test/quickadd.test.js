// Deliver to: a new delivery location typed on the file is added to Parties (made-up names).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gbl-quickadd-'));
const store = require('../src/db');
store.db = store.open(':memory:');
test.after(() => require('../src/docs/pdf').close());
require('../src/seed').seedDemo(store.db);
const db = store.db;
const S = require('../src/shipments');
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


test('quick add: new delivery location created once; same name reuses the party and adds the type', async () => {
  const staff = await login('staff@gblogix.com');
  const add = async (name) => (await staff.post('/parties/quick-add', new URLSearchParams({ name, type: 'delivery' }))).json();
  const a = await add('  QUICKADD   WAREHOUSE ONE ');
  assert.equal(a.name, 'QUICKADD WAREHOUSE ONE');
  const b = await add('quickadd warehouse one');
  assert.equal(b.id, a.id); assert.ok(b.existed);
  const cust = db.get("SELECT id, name FROM companies WHERE type = 'customer' LIMIT 1");
  const c = await add(cust.name);
  assert.equal(c.id, cust.id);
  assert.match(db.get('SELECT types FROM companies WHERE id = ?', cust.id).types, /delivery/);
  const r = await staff.post('/parties/quick-add', new URLSearchParams({ name: 'x', type: 'delivery' }));
  assert.equal(r.status, 400);
});
