/**
 * One-time data corrections asked for by the owner. Each runs once on start (guarded by a settings key) and
 * logs what it changed, so the server console shows what was found before the change.
 */
const store = require('./db');

const AIR_PREMIA_LAX = { firms: 'Z395', address: '6851 W. IMPERIAL HWY\nLOS ANGELES, CA 90045' };

/** AIR PREMIA - LAX cargo location: new address (saved location + open files using it). */
function airPremiaLax({ db = store.db } = {}) {
  const out = [];
  const locs = db.all("SELECT * FROM pickup_locations WHERE UPPER(name) LIKE 'AIR PREMIA%LAX%'");
  for (const l of locs) {
    db.run("UPDATE pickup_locations SET address = ?, firms_code = ?, updated_at = datetime('now') WHERE id = ?", AIR_PREMIA_LAX.address, AIR_PREMIA_LAX.firms, l.id);
    out.push(`location ${l.name}: ${JSON.stringify(l.address || '')} → new address`);
  }
  if (!locs.length) {
    db.run('INSERT INTO pickup_locations (name, firms_code, address, mode) VALUES (?, ?, ?, ?)', 'AIR PREMIA - LAX', AIR_PREMIA_LAX.firms, AIR_PREMIA_LAX.address, 'AIR');
    out.push('location AIR PREMIA - LAX added');
  }
  const r = db.run(`UPDATE shipments SET cfs_address = ?, firms_code = COALESCE(NULLIF(firms_code, ''), ?)
    WHERE UPPER(cfs_location) LIKE 'AIR PREMIA%LAX%' AND locked_at IS NULL AND COALESCE(cfs_address, '') <> ?`, AIR_PREMIA_LAX.address, AIR_PREMIA_LAX.firms, AIR_PREMIA_LAX.address);
  if (Number(r.changes)) out.push(`${r.changes} file(s) updated`);
  return out;
}

const NAVIKARA = {
  address: '1529 W COMMONWEALTH AVE, FULLERTON, CA 92833',
  emails: 'trade@navikaraglobal.com',
  cc: 'danny@solvenzatrade.com, Support@opulenglobal.com',
};

/** NAVIKARA GLOBAL INC: address check, notice email and standing CC. */
function navikara({ db = store.db } = {}) {
  const out = [];
  const rows = db.all("SELECT id, name, address, emails, cc_emails FROM companies WHERE UPPER(name) LIKE 'NAVIKARA GLOBAL%'");
  for (const c of rows) {
    const sameAddr = /1529\s+W(EST)?\.?\s+COMMONWEALTH/i.test(c.address || '') && /92833/.test(c.address || '');
    out.push(`${c.name}: address ${sameAddr ? 'already correct' : `${JSON.stringify(c.address || '')} → ${NAVIKARA.address}`}`);
    db.run('UPDATE companies SET address = ?, emails = ?, cc_emails = ? WHERE id = ?', sameAddr ? c.address : NAVIKARA.address, NAVIKARA.emails, NAVIKARA.cc, c.id);
    out.push(`${c.name}: emails ${JSON.stringify(c.emails || '')} → ${NAVIKARA.emails}; CC → ${NAVIKARA.cc}`);
  }
  if (!rows.length) out.push('NAVIKARA GLOBAL INC not found in Parties — nothing changed');
  return out;
}

/**
 * National Shipping (국민해운): the company record its portal login belongs to (else the first by that name).
 * House numbers starting NSC (NSCLGB…, NSCXA…) are theirs.
 */
function nscAgentId(db = store.db) {
  return db.get(`SELECT c.id FROM companies c WHERE UPPER(c.name) LIKE 'NATIONAL SHIPPING%'
    ORDER BY (SELECT COUNT(*) FROM users u WHERE u.company_id = c.id AND u.role = 'agent' AND u.active = 1) DESC, c.id LIMIT 1`)?.id || null;
}
const isNscHouse = (s) => [s?.hbl_no, s?.sub_bl_no].some((v) => /^\s*NSC/i.test(String(v || '')));
/** Agent for a new file with none given: National when the house no. is theirs. */
function agentForHouse(s, db = store.db) {
  return isNscHouse(s) ? nscAgentId(db) : null;
}

/** Files with an NSC house no. and no agent (or another "National Shipping" record): linked to National's login company. */
function nscAgent({ db = store.db } = {}) {
  const id = nscAgentId(db);
  if (!id) return ['NATIONAL SHIPPING not found in Parties — nothing changed'];
  const r = db.run(`UPDATE shipments SET agent_id = ? WHERE (UPPER(TRIM(hbl_no)) LIKE 'NSC%' OR UPPER(TRIM(sub_bl_no)) LIKE 'NSC%')
    AND (agent_id IS NULL OR agent_id IN (SELECT id FROM companies WHERE UPPER(name) LIKE 'NATIONAL SHIPPING%' AND id <> ?))`, id, id);
  return [`${r.changes} file(s) with an NSC house no. linked to agent #${id}`];
}

const FIXES = { air_premia_lax_fixed: airPremiaLax, navikara_contacts_set: navikara, nsc_agent_linked: nscAgent };

function runOnce({ db = store.db, log = console.log } = {}) {
  for (const [key, fn] of Object.entries(FIXES)) {
    if (db.setting(key)) continue;
    for (const line of fn({ db })) log(`Data fix (${key}): ${line}`);
    db.setSetting(key, '1');
  }
}

module.exports = { airPremiaLax, navikara, nscAgent, nscAgentId, agentForHouse, runOnce, AIR_PREMIA_LAX, NAVIKARA };
