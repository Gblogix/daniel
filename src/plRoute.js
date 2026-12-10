'use strict';
/**
 * P/L lines of containers that are not on this file's B/L: find the file that has the container and add the
 * lines there (with a copy of the P/L document, so deleting it there takes its lines along).
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const store = require('./db');
const config = require('./config');
const { norm } = require('./plCheck');

/** The one other file a container belongs to (open files first); null with none, or with several (LCL consol). */
function fileFor(containerNo, exceptId, db = store.db) {
  const rows = db.all(`SELECT DISTINCT s.id, s.ref_no, s.hbl_no, s.mbl_no, s.closed_at FROM containers k JOIN shipments s ON s.id = k.shipment_id
    WHERE UPPER(REPLACE(REPLACE(k.container_no, ' ', ''), '-', '')) = ? AND s.id <> ?`, norm(containerNo), exceptId);
  const open = rows.filter((r) => !r.closed_at);
  const pick = open.length ? open : rows;
  if (pick.length !== 1) return { file: null, count: pick.length };
  return { file: pick[0], count: 1 };
}

/** Where each foreign container would go: [{ container_no, file: {id, ref_no, hbl_no} | null, count }]. */
function targets(containers, exceptId, db = store.db) {
  return containers.map((c) => ({ container_no: norm(c), ...fileFor(c, exceptId, db) }));
}

/** Merge lines into a file's P/L (same invoice / same line combined) — as an upload on that file does. */
function addLines(id, items) {
  const S = require('./shipments');
  const cur = S.find(id, null).items;
  const merged = S.mergeItems(cur, items);
  const col = (k) => merged.map((i) => i[k] ?? '');
  S.saveLines(id, { item_buyer: col('buyer'), item_inv: col('invoice_no'), item_po: col('po_no'), item_desc: col('description'), item_hs: col('hs_code'),
    item_qty: col('quantity'), item_unit: col('unit'), item_pkgs: col('packages'), item_kg: col('weight_kg'), item_cbm: col('cbm'), item_price: col('unit_price'),
    item_amount: col('amount'), item_upc: col('upc'), item_sku: col('sku'), item_pallet: col('pallet_no'), item_ctn: col('container_no'), item_docs: col('doc_ids') });
  const joined = items.filter((n) => cur.some((o) => require('./cargoLines').sameLine(n, o))).length;
  return { added: items.length - joined, joined };
}

/**
 * Send lines to the files of their containers.
 * @returns { sent: [{ file, container_nos, lines }], notSent: [{ container_no, why }] }
 */
function send(sourceId, lines, { userId = null, db = store.db } = {}) {
  const S = require('./shipments');
  const source = db.get('SELECT ref_no, hbl_no FROM shipments WHERE id = ?', sourceId) || {};
  const groups = new Map(); const notSent = [];
  for (const c of [...new Set(lines.map((l) => norm(l.container_no)).filter(Boolean))]) {
    const t = fileFor(c, sourceId, db);
    if (!t.file) { notSent.push({ container_no: c, why: t.count ? `on ${t.count} files` : 'no file has it' }); continue; }
    try { require('./locks').assertUnlocked(t.file.id, db); } catch { notSent.push({ container_no: c, why: `${t.file.ref_no} is locked` }); continue; }
    if (!groups.has(t.file.id)) groups.set(t.file.id, { file: t.file, container_nos: [] });
    groups.get(t.file.id).container_nos.push(c);
  }
  const sent = [];
  for (const g of groups.values()) {
    const mine = lines.filter((l) => g.container_nos.includes(norm(l.container_no)));
    // A copy of each P/L document the lines came from, on the receiving file.
    const copied = new Map();
    for (const docId of [...new Set(mine.flatMap((l) => String(l.doc_ids || '').split(',').filter(Boolean)))]) {
      const d = db.get('SELECT * FROM documents WHERE id = ?', Number(docId));
      if (!d?.stored_path || !fs.existsSync(d.stored_path)) continue;
      const to = path.join(config.uploadDir, 'shipments', `${crypto.randomBytes(12).toString('hex')}${path.extname(d.filename || '').toLowerCase()}`);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(d.stored_path, to);
      copied.set(String(docId), Number(db.run(`INSERT INTO documents (shipment_id, doc_type, filename, stored_path, mime, size, customer_visible, uploaded_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, g.file.id, d.doc_type, d.filename, to, d.mime, d.size, d.customer_visible || 0, userId).lastInsertRowid));
    }
    const items = mine.map((l) => ({ ...l, doc_ids: String(l.doc_ids || '').split(',').map((x) => copied.get(x)).filter(Boolean).join(',') || null }));
    addLines(g.file.id, items);
    S.addEvent(g.file.id, 'PL', `P/L lines for ${g.container_nos.join(', ')} received from file ${source.ref_no || sourceId} (${mine.length} line(s))`, { userId, customerVisible: false });
    sent.push({ file: g.file, container_nos: g.container_nos, lines: mine.length });
  }
  if (sent.length) S.addEvent(sourceId, 'PL', `P/L lines sent to ${sent.map((x) => `${x.file.ref_no} (${x.container_nos.join(', ')})`).join(', ')}`, { userId, customerVisible: false });
  return { sent, notSent };
}

/** The one other file that has every one of these containers (the whole P/L goes there), else null. */
function wholeTarget(containers, exceptId, db = store.db) {
  const ts = targets(containers, exceptId, db);
  const ids = [...new Set(ts.map((x) => x.file?.id || 0))];
  return ts.length && ids.length === 1 && ids[0] ? ts[0].file : null;
}

/** Move this upload's P/L documents and their lines to another file (the P/L was for that file's containers). */
function moveWhole(sourceId, targetId, items, docIds, { userId = null, db = store.db } = {}) {
  const S = require('./shipments');
  require('./locks').assertUnlocked(targetId, db);
  const target = db.get('SELECT id, ref_no, hbl_no FROM shipments WHERE id = ?', targetId);
  if (!target || targetId === sourceId) throw Object.assign(new Error('That file was not found'), { status: 400, expose: true });
  for (const d of docIds) db.run('UPDATE documents SET shipment_id = ? WHERE id = ? AND shipment_id = ?', targetId, d, sourceId);
  const r = addLines(targetId, items);
  const source = db.get('SELECT ref_no FROM shipments WHERE id = ?', sourceId) || {};
  S.addEvent(targetId, 'PL', `P/L (${items.length} line(s)) received from file ${source.ref_no || sourceId} — uploaded there, its containers are on this file`, { userId, customerVisible: false });
  S.addEvent(sourceId, 'PL', `P/L uploaded here was for ${target.ref_no}'s containers — moved there (${items.length} line(s))`, { userId, customerVisible: false });
  return { target, ...r };
}

module.exports = { fileFor, targets, addLines, send, wholeTarget, moveWhole };
