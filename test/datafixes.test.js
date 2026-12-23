// One-time owner fixes (Air Premia LAX address, a party's contacts) and the air ATME consignee. Made-up files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'gbl-fixes-'));
const store = require('../src/db');
store.db = store.open(':memory:');
require('../src/seed').seedDemo(store.db);
const db = store.db;
const S = require('../src/shipments');
const F = require('../src/dataFixes');
const notify = require('../src/notify');
const T = require('../src/docs/templates');

const cust = () => db.get("SELECT id FROM companies WHERE type = 'customer' LIMIT 1").id;

test('Air Premia LAX: saved location and open files get the new address', () => {
  db.run("INSERT INTO pickup_locations (name, firms_code, address, mode) VALUES ('AIR PREMIA - LAX', 'Z395', 'OLD ADDRESS', 'AIR')");
  const s = { id: S.create({ mode: 'AIR', customer_id: cust(), hbl_no: 'TESTAP1', cfs_location: 'AIR PREMIA - LAX', cfs_address: 'OLD ADDRESS' }) };
  F.runOnce({ db, log: () => {} });
  assert.equal(db.get("SELECT address FROM pickup_locations WHERE name = 'AIR PREMIA - LAX'").address, F.AIR_PREMIA_LAX.address);
  assert.equal(db.get('SELECT cfs_address FROM shipments WHERE id = ?', s.id).cfs_address, F.AIR_PREMIA_LAX.address);
  assert.equal(db.setting('air_premia_lax_fixed'), '1');
});

test('Navikara: address kept when right, emails + standing CC set, CC copied on notices', () => {
  const r = db.run("INSERT INTO companies (name, type, address, emails) VALUES ('NAVIKARA GLOBAL INC', 'customer', '1529 W COMMONWEALTH AVE\nFULLERTON, CA 92833', 'old@navikara.example')");
  const id = Number(r.lastInsertRowid);
  const lines = F.navikara({ db });
  assert.ok(lines.some((l) => /already correct/.test(l)));
  const c = db.get('SELECT * FROM companies WHERE id = ?', id);
  assert.equal(c.emails, 'trade@navikaraglobal.com');
  assert.deepEqual(notify.ccRecipients(id), ['danny@solvenzatrade.com', 'Support@opulenglobal.com']);
  const s = { id: S.create({ mode: 'FCL', customer_id: id, hbl_no: 'TESTNV1' }) };
  const d = notify.composeDefaults('UPDATE', s.id);
  assert.deepEqual(d.to, ['trade@navikaraglobal.com']);
  assert.deepEqual(d.cc, ['danny@solvenzatrade.com', 'Support@opulenglobal.com']);
});

test('Navikara: a different address is replaced', () => {
  const id = Number(db.run("INSERT INTO companies (name, type, address) VALUES ('NAVIKARA GLOBAL INC.', 'customer', '1 OLD ST')").lastInsertRowid);
  F.navikara({ db });
  assert.equal(db.get('SELECT address FROM companies WHERE id = ?', id).address, F.NAVIKARA.address);
});

test('ATME: air shows GlobalBridge (master consignee); ocean keeps the house consignee', () => {
  const co = require('../src/company').get();
  const air = S.find(S.create({ mode: 'AIR', customer_id: cust(), hbl_no: 'TESTAT1', consignee_name: 'HOUSE CNEE CO', consignee_address: '9 HOUSE RD' }), null);
  const h = T.authorityToMakeEntry(air, { company: co });
  assert.match(h, new RegExp(co.legal_name));
  assert.doesNotMatch(h, /HOUSE CNEE CO/);
  const sea = S.find(S.create({ mode: 'FCL', customer_id: cust(), hbl_no: 'TESTAT2', consignee_name: 'HOUSE CNEE CO', consignee_address: '9 HOUSE RD' }), null);
  assert.match(T.authorityToMakeEntry(sea, { company: co }), /HOUSE CNEE CO/);
});

test('NSC house numbers: National gets prefix NSC, old files linked, new files linked automatically', () => {
  const nsc = db.get("SELECT id FROM companies WHERE UPPER(name) LIKE 'NATIONAL SHIPPING%'").id;
  const old = Number(db.run("INSERT INTO shipments (ref_no, mode, hbl_no) VALUES ('TESTNSC-1', 'FCL', ' nsclgb26129999')").lastInsertRowid);
  const keep = Number(db.run("INSERT INTO shipments (ref_no, mode, hbl_no) VALUES ('TESTNSC-2', 'FCL', 'OTHER123')").lastInsertRowid);
  F.runOnce({ db, log: () => {} });
  assert.equal(db.get('SELECT house_prefix FROM companies WHERE id = ?', nsc).house_prefix, 'NSC');
  assert.equal(db.get('SELECT agent_id FROM shipments WHERE id = ?', old).agent_id, nsc);
  assert.equal(db.get('SELECT agent_id FROM shipments WHERE id = ?', keep).agent_id, null);
  const id = S.create({ mode: 'AIR', customer_id: cust(), hbl_no: 'NSCXA2612999' });
  assert.equal(db.get('SELECT agent_id FROM shipments WHERE id = ?', id).agent_id, nsc);
  F.runOnce({ db, log: () => {} }); // every start: harmless when repeated
});

test('agent scope: files with its house prefix are visible even when the agent field is empty or another agent', () => {
  const nsc = db.get("SELECT id FROM companies WHERE UPPER(TRIM(house_prefix)) = 'NSC'").id;
  const other = db.get("SELECT id FROM companies WHERE type = 'agent' AND id <> ? LIMIT 1", nsc).id;
  const a = Number(db.run("INSERT INTO shipments (ref_no, mode, hbl_no, agent_id) VALUES ('TESTNSC-3', 'FCL', 'NSCLGB26120001', ?)", other).lastInsertRowid);
  const user = { role: 'agent', company_id: nsc };
  assert.ok(S.find(a, user));
  assert.ok(S.list(user, {}).some((r) => r.id === a));
  assert.equal(S.find(a, { role: 'agent', company_id: other }) != null, true); // still its own agent's file too
});
