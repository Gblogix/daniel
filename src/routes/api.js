/**
 * Partner API v1 — read-only, for a customer's ERP (e.g. Unlockt Brands) or a partner forwarder (e.g. 국민해운).
 * One key per company (Parties › API access). A key sees only that company's files and never anything from
 * accounting: no invoices, charges, prices, amounts, payments or accounting documents.
 *   GET /api/v1/shipments                  ?status=&updated_since=YYYY-MM-DD&limit=
 *   GET /api/v1/shipments/:ref             ref = file no., HB/L or MB/L
 *   GET /api/v1/documents/:id              the file itself (documents the company may see)
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const express = require('express');
const store = require('../db');
const auth = require('../auth');
const S = require('../shipments');
const P = require('../pallets');

const router = express.Router();
const hash = (k) => crypto.createHash('sha256').update(String(k)).digest('hex');

/** New key for a company — returned once, only its hash is stored. */
function createKey(companyId, { name = '', scope = 'customer', userId = null, db = store.db } = {}) {
  const key = `gbx_${crypto.randomBytes(24).toString('hex')}`;
  db.run('INSERT INTO api_keys (company_id, name, scope, prefix, key_hash, created_by) VALUES (?, ?, ?, ?, ?, ?)',
    companyId, name || null, scope === 'agent' ? 'agent' : 'customer', key.slice(0, 10), hash(key), userId);
  return key;
}

function keyAuth(req, res, next) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
  const k = m && store.db.get('SELECT k.*, c.name AS company_name FROM api_keys k JOIN companies c ON c.id = k.company_id WHERE k.key_hash = ? AND k.revoked_at IS NULL', hash(m[1]));
  if (!k) return res.status(401).json({ error: 'Missing or invalid API key (Authorization: Bearer gbx_…)' });
  store.db.run("UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?", k.id);
  req.apiKey = k;
  req.apiUser = { role: k.scope, company_id: k.company_id }; // same scope rules as the portal
  next();
}

const ACCT = () => auth.ACCOUNTING_DOCS.map((t) => `'${t}'`).join(',');
// What a partner may see of a file — no money anywhere.
const shipmentOut = (s) => ({
  file_no: s.ref_no, mode: s.mode, status: s.status, status_label: S.statusLabel(s.status), customs_status: s.customs_status,
  hbl_no: s.hbl_no, mbl_no: s.mbl_no, carrier: s.carrier, vessel: s.vessel, voyage: s.voyage, flight_no: s.flight_no,
  shipper: s.shipper_name, consignee: s.consignee_name, port_of_loading: s.pol, port_of_discharge: s.pod, place_of_delivery: s.place_of_delivery,
  etd: s.etd, eta: s.eta, atd: s.atd, ata: s.ata, last_free_day: s.last_free_day, holds: s.holds || null,
  pickup_location: s.cfs_location, picked_up: s.picked_up_at, delivery_to: s.delivery_address, delivery_date: s.delivery_date, delivery_time: s.delivery_time,
  pod_received: Boolean(s.pod_received), packages: s.packages, package_unit: s.package_unit, weight_kg: s.weight_kg, cbm: s.cbm, commodity: s.commodity,
  customer_ref: s.customer_ref, closed: Boolean(s.closed_at), updated_at: s.updated_at,
});

router.get('/api/v1/shipments', keyAuth, (req, res) => {
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
  let rows = S.list(req.apiUser, {});
  if (req.query.status) rows = rows.filter((s) => s.status === String(req.query.status).toUpperCase());
  if (req.query.updated_since) rows = rows.filter((s) => String(s.updated_at || '') >= String(req.query.updated_since));
  res.json({ company: req.apiKey.company_name, count: Math.min(rows.length, limit), shipments: rows.slice(0, limit).map((s) => ({
    ...shipmentOut(s), containers: (s.containers || []).map((c) => c.container_no) })) });
});

router.get('/api/v1/shipments/:ref', keyAuth, (req, res) => {
  const ref = String(req.params.ref).trim();
  const hit = store.db.get('SELECT id FROM shipments WHERE ref_no = ? OR hbl_no = ? OR mbl_no = ? ORDER BY id DESC', ref, ref, ref);
  const s = hit && S.find(hit.id, req.apiUser);
  if (!s) return res.status(404).json({ error: 'No such shipment for this key' });
  const db = store.db;
  const docs = db.all(`SELECT id, doc_type, filename, created_at FROM documents WHERE shipment_id = ? AND doc_type NOT IN (${ACCT()})
    ${req.apiKey.scope === 'customer' ? 'AND customer_visible = 1' : ''} ORDER BY id`, s.id);
  const hidePlan = req.apiKey.scope === 'customer' && require('../portal').hiddenFor(s.customer_id).has('pallets');
  const plan = hidePlan ? null : P.plan(s.id);
  res.json({
    ...shipmentOut(s),
    containers: (s.containers || []).map((c) => ({ container_no: c.container_no, size_type: c.size_type, seal_no: c.seal_no, packages: c.packages, weight_kg: c.weight_kg,
      cbm: c.cbm, last_free_day: c.pickup_lfd, status: c.current_status, discharged_at: c.discharged_at, picked_up_at: c.full_out_at, empty_returned_at: c.empty_returned_at })),
    items: (s.items || []).map((i) => ({ upc: i.upc, sku: i.sku, po_no: i.po_no, description: i.description, quantity: i.quantity, unit: i.unit, cartons: i.packages,
      weight_kg: i.weight_kg, cbm: i.cbm, container_no: i.container_no, pallet_no: i.pallet_no, final_buyer: i.buyer })),
    loading_plan: plan && plan.containers.map((c) => ({ container_no: c.container_no, pallets: c.pallets.map((p) => ({ load_order: p.seq, pallet_no: p.pallet_no, size: p.dims,
      weight_kg: p.weight_kg ?? p.weight_items, items: p.items.map((i) => ({ upc: i.upc, sku: i.sku, description: i.description, quantity: i.quantity, unit: i.unit, cartons: i.packages })) })) })),
    milestones: db.all('SELECT type, message, created_at FROM events WHERE shipment_id = ? AND customer_visible = 1 ORDER BY id', s.id),
    documents: docs.map((d) => ({ ...d, url: `/api/v1/documents/${d.id}` })),
  });
});

router.get('/api/v1/documents/:id', keyAuth, (req, res) => {
  const d = store.db.get(`SELECT * FROM documents WHERE id = ? AND doc_type NOT IN (${ACCT()})`, Number(req.params.id));
  const s = d?.shipment_id && S.find(d.shipment_id, req.apiUser);
  if (!d || !s || (req.apiKey.scope === 'customer' && !d.customer_visible) || !d.stored_path || !fs.existsSync(d.stored_path)) return res.status(404).json({ error: 'No such document for this key' });
  res.type(d.mime || 'application/octet-stream');
  res.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(d.filename)}`);
  fs.createReadStream(d.stored_path).pipe(res);
});

// ---------- staff: keys per party, and the reference page ----------
const flash = (req, type, msg) => { req.session.flash = { type, msg }; };
router.post('/companies/:id/api-keys', auth.requirePerm('settings'), (req, res) => {
  const cid = Number(req.params.id);
  const key = createKey(cid, { name: String(req.body.name || '').slice(0, 80), scope: req.body.scope, userId: req.user.id });
  req.session.newApiKey = { cid, key };
  flash(req, 'ok', 'API key created — copy it now, it is shown only once');
  res.redirect(`/companies/${cid}#api`);
});
router.post('/api-keys/:id/revoke', auth.requirePerm('settings'), (req, res) => {
  const k = store.db.get('SELECT company_id FROM api_keys WHERE id = ?', Number(req.params.id));
  if (!k) return res.status(404).end();
  store.db.run("UPDATE api_keys SET revoked_at = datetime('now') WHERE id = ?", Number(req.params.id));
  flash(req, 'ok', 'API key revoked — it stops working at once');
  res.redirect(`/companies/${k.company_id}#api`);
});
router.get('/api-docs', auth.requireInternal, (req, res) => res.render('admin/api-docs', { title: 'Partner API' }));

module.exports = router;
module.exports.createKey = createKey;
