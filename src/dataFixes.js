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

const FIXES = { air_premia_lax_fixed: airPremiaLax, navikara_contacts_set: navikara };

function runOnce({ db = store.db, log = console.log } = {}) {
  for (const [key, fn] of Object.entries(FIXES)) {
    if (db.setting(key)) continue;
    for (const line of fn({ db })) log(`Data fix (${key}): ${line}`);
    db.setSetting(key, '1');
  }
}

module.exports = { airPremiaLax, navikara, runOnce, AIR_PREMIA_LAX, NAVIKARA };
