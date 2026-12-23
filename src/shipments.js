const store = require('./db');

const MODES = {
  AIR: { label: 'Air', icon: '✈' },
  FCL: { label: 'Ocean (FCL)', icon: '🚢' },
  LCL: { label: 'Ocean (LCL)', icon: '🚢' },
  TRUCK: { label: 'Inland Trucking (CFS→CFS)', icon: '🚚' },
  // Not a shipment: a file to hold invoices / bills that belong to no shipment, so their A/R, A/P and profit sit together.
  OTHER: { label: 'Other (non-shipment invoices)', icon: '📁', misc: true },
};
const isMisc = (s) => s?.mode === 'OTHER';

/**
 * Required fields per mode (the dark-blue fields of the OPUS entry screens). Highlighted on the form; a file missing
 * any of them gets a follow-up. Saving is never blocked — documents often arrive in pieces.
 * AIR (OPUS AIH AWB Entry): HAWB, MAWB, customer, carrier, arrival date, departure, destination. File no. is automatic.
 */
const REQUIRED = {
  AIR: [['hbl_no', 'HAWB No.'], ['mbl_no', 'MAWB No.'], ['customer_id', 'Customer'], ['carrier', 'Carrier / Airline'], ['eta', 'Arrival date (ETA)'], ['pol', 'Departure'], ['pod', 'Destination']],
  // OPUS OIH B/L Entry: HB/L, filing (= master MB/L), customer, POL / POD with ETD / ETA, carrier.
  FCL: [['hbl_no', 'HBL No.'], ['mbl_no', 'MBL No.'], ['customer_id', 'Customer'], ['pol', 'POL'], ['pod', 'POD'], ['etd', 'ETD'], ['eta', 'ETA'], ['carrier', 'Carrier']],
  LCL: [['hbl_no', 'HBL No.'], ['mbl_no', 'MBL No.'], ['customer_id', 'Customer'], ['pol', 'POL'], ['pod', 'POD'], ['etd', 'ETD'], ['eta', 'ETA'], ['carrier', 'Carrier']],
  TRUCK: [['customer_id', 'Customer']],
  OTHER: [],
};
/** OPUS OIM / AIM master entry: MB/L (MAWB), carrier, ETD, ETA, POL, POD. */
const MASTER_REQUIRED = [['mbl_no', 'MB/L No.'], ['carrier', 'Carrier'], ['etd', 'ETD'], ['eta', 'ETA'], ['pol', 'POL'], ['pod', 'POD']];
function missingRequired(s) {
  return (REQUIRED[s?.mode] || REQUIRED.FCL).filter(([k]) => s[k] == null || String(s[k]).trim() === '')
    .filter(([k]) => !(k === 'hbl_no' && Number(s.direct_shipment) === 1)).map(([, label]) => label);
}

// Ordered milestones. Index is used for progress display.
const STATUSES = [
  { code: 'BOOKED', label: 'Booked', ko: '부킹 완료' },
  { code: 'CARGO_READY', label: 'Cargo Ready / Loaded', ko: '공장 적입' },
  { code: 'DEPARTED', label: 'Departed', ko: '출항' },
  { code: 'IN_TRANSIT', label: 'In Transit', ko: '운송중' },
  { code: 'ARRIVED', label: 'Arrived', ko: '도착' },
  { code: 'CUSTOMS_CLEARED', label: 'Customs Released', ko: '통관 완료' },
  { code: 'OUT_FOR_DELIVERY', label: 'Out for Delivery', ko: '배송중' },
  { code: 'DELIVERED', label: 'Delivered', ko: '배송 완료' },
];
const STATUS_INDEX = Object.fromEntries(STATUSES.map((s, i) => [s.code, i]));
const statusLabel = (code) => STATUSES.find((s) => s.code === code)?.label || code;

// Customs: FILED = entry filed, EXAM = 1H/CES exam, HOLD = other CBP/agency hold, RELEASED = 1C posted.
const CUSTOMS_STATUSES = ['PENDING', 'FILED', 'EXAM', 'HOLD', 'RELEASED'];
// Common holds seen on terminals / airlines / CES.
const HOLD_TYPES = ['1H (exam)', 'CBP hold', 'Freight/BL hold', 'Lien', 'USDA', 'FDA', 'Line hold'];

// Fields a staff member can edit on the shipment form / an intake can populate.
const EDITABLE_FIELDS = [
  'mode', 'title', 'origin_country', 'status', 'customer_id', 'agent_id', 'broker_id', 'trucker_id', 'delivery_company_id',
  'shipper_name', 'shipper_address', 'consignee_name', 'notify_party', 'mbl_no', 'hbl_no', 'carrier', 'vessel',
  'voyage', 'flight_no', 'pol', 'pod', 'place_of_delivery', 'cfs_location', 'cfs_address', 'etd', 'eta', 'atd', 'ata',
  'packages', 'package_unit', 'weight_kg', 'cbm', 'chargeable_weight', 'commodity', 'delivery_address',
  'delivery_date', 'delivery_time', 'last_free_day', 'customs_status', 'isf_filed', 'service_price',
  'invoice_no', 'invoice_amount', 'paid', 'notes',
  'scac', 'direct_shipment', 'isf_no', 'telex_release', 'firms_code', 'entry_no', 'css_no', 'holds', 'cargo_value',
  'ci_invoice_no', 'freight_paid', 'pierpass_paid', 'carrier_released', 'storage_start', 'available_for_pickup', 'pickup_appt',
  'picked_up_at', 'pallets', 'pod_received', 'empty_returned_at', 'tracking_enabled', 'vessel_imo', 'vessel_mmsi',
  'master_id', 'ams_bl_no', 'customer_ref', 'sub_bl_no', 'it_no', 'it_place', 'it_date', 'devan_location', 'freight_location_tel',
  'available_date', 'go_date', 'final_destination', 'service_term', 'release_type', 'consignee_address', 'notify_address',
  'marks', 'agent_ref', 'owner_id', 'bill_to_id', 'sales_id',
];
const NUMERIC_FIELDS = new Set(['owner_id', 'bill_to_id', 'sales_id', 'customer_id', 'agent_id', 'broker_id', 'trucker_id', 'delivery_company_id',
  'packages', 'weight_kg', 'cbm', 'chargeable_weight', 'service_price', 'invoice_amount', 'cargo_value', 'pallets']);
const BOOL_FIELDS = new Set(['isf_filed', 'paid', 'direct_shipment', 'telex_release', 'freight_paid', 'pierpass_paid', 'carrier_released',
  'pod_received', 'tracking_enabled']);

// What is written on the B/L / AWB: always capitals, however it was typed or read.
const UPPER_FIELDS = new Set(['shipper_name', 'shipper_address', 'consignee_name', 'consignee_address', 'notify_party', 'notify_address',
  'mbl_no', 'hbl_no', 'sub_bl_no', 'ams_bl_no', 'isf_no', 'carrier', 'scac', 'vessel', 'voyage', 'flight_no', 'pol', 'pod', 'place_of_delivery',
  'final_destination', 'package_unit', 'commodity', 'marks', 'service_term', 'release_type']);

function normalizeInput(input) {
  const out = {};
  for (const f of EDITABLE_FIELDS) {
    if (!(f in input)) continue;
    let v = input[f];
    if (typeof v === 'string') v = v.trim();
    if (Array.isArray(v)) v = v.filter(Boolean).join(', ');
    if (BOOL_FIELDS.has(f)) v = v === true || v === '1' || v === 'on' || v === 1 ? 1 : 0;
    else if (f === 'available_for_pickup') v = v === '' || v == null ? null : v === '1' || v === 1 || v === true ? 1 : 0;
    else if (v === '' || v === undefined) v = null;
    else if (NUMERIC_FIELDS.has(f)) { v = Number(String(v).replace(/,/g, '')); if (!Number.isFinite(v)) v = null; }
    else if (UPPER_FIELDS.has(f) && typeof v === 'string') v = v.toUpperCase();
    out[f] = v;
  }
  return out;
}

/** The file's unique system reference: GBL-OI10001 (ocean), GBL-AI10001 (air), GBL-OT10001 (trucking / other). */
function nextRefNo(db, mode = 'FCL') {
  const code = mode === 'AIR' ? 'AI' : mode === 'TRUCK' || mode === 'OTHER' ? 'OT' : 'OI';
  return require('./company').nextRef(code, { db, table: 'shipments', column: 'ref_no' });
}

// Air files count pieces: PKGS when the unit is left empty.
function airUnit(data, current = {}) {
  const mode = data.mode || current.mode;
  const pkgs = 'packages' in data ? data.packages : current.packages;
  const unit = 'package_unit' in data ? data.package_unit : current.package_unit;
  if (mode === 'AIR' && pkgs != null && !unit) data.package_unit = 'PKGS';
}

function create(input, { db = store.db, userId } = {}) {
  const data = normalizeInput(input);
  airUnit(data);
  // No agent given: a house no. starting NSC is National Shipping's (so their portal login sees the file).
  if (!data.agent_id) { const a = require('./dataFixes').agentForHouse(data, db); if (a) data.agent_id = a; }
  // Person in charge: as given, else the customer's default PIC, else whoever created it.
  if (!data.owner_id) {
    const pic = data.customer_id ? db.get('SELECT default_pic_id FROM companies WHERE id = ?', data.customer_id)?.default_pic_id : null;
    const creator = userId ? db.get("SELECT id FROM users WHERE id = ? AND role IN ('admin', 'staff')", userId)?.id : null;
    if (pic || creator) data.owner_id = pic || creator;
  }
  let ref = input.ref_no && String(input.ref_no).trim();
  if (!ref || db.get('SELECT 1 FROM shipments WHERE ref_no = ?', ref)) ref = nextRefNo(db, data.mode || 'FCL');
  const cols = ['ref_no', ...Object.keys(data)];
  const res = db.run(`INSERT INTO shipments (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
    ref, ...Object.values(data));
  const id = Number(res.lastInsertRowid);
  addEvent(id, 'CREATED', `Shipment ${ref} created`, { db, userId, customerVisible: false });
  require('./masters').linkHouse(id, { db });
  require('./autofill').apply(id, { db });
  learnPickup(id, { db });
  return id;
}

// Pick-up location + FIRMS code typed on a file go to the location list (name ↔ FIRMS look-up).
const PICKUP_KEYS = ['cfs_location', 'firms_code', 'cfs_address', 'freight_location_tel'];
function learnPickup(id, { db = store.db } = {}) {
  const s = db.get('SELECT cfs_location, firms_code, cfs_address, freight_location_tel, mode FROM shipments WHERE id = ?', id);
  if (s?.cfs_location) require('./locations').learn({ name: s.cfs_location, firms_code: s.firms_code, address: s.cfs_address, tel: s.freight_location_tel, mode: s.mode }, { db });
}

// A change to any of these can make the history suggest a carrier / pick-up location / delivery address.
const AUTOFILL_KEYS = ['mbl_no', 'mode', 'master_id', 'customer_id', 'consignee_name', 'carrier', 'pod', 'agent_id', 'cfs_location'];

/** Updates a shipment and returns the list of changed fields ({field, from, to}). */
function update(id, input, { db = store.db } = {}) {
  const current = db.get('SELECT * FROM shipments WHERE id = ?', id);
  if (!current) throw new Error('Shipment not found');
  if (current.locked_at) return []; // accounting lock: tracking / sync / master changes leave a finished file alone
  const data = normalizeInput(input);
  if ('packages' in data || 'package_unit' in data || 'mode' in data) airUnit(data, current);
  if (!('status' in data) || data.status === current.status) {
    const next = inferStatus({ ...current, ...data }, db);
    if (next) data.status = next;
  }
  const changes = [];
  for (const [k, v] of Object.entries(data)) {
    const before = current[k] ?? null;
    // eslint-disable-next-line eqeqeq
    if (before != v && !(before === null && v === null)) changes.push({ field: k, from: before, to: v });
  }
  if (changes.length) {
    const sets = changes.map((c) => `${c.field} = ?`).join(', ');
    db.run(`UPDATE shipments SET ${sets}, updated_at = datetime('now') WHERE id = ?`, ...changes.map((c) => c.to), id);
    if (changes.some((c) => c.field === 'status')) refreshClosed(id, { db });
    const ata = changes.find((c) => c.field === 'ata');
    if (ata && (data.mode || current.mode) === 'AIR') closeOnAta(id, ata.to, { db });
  }
  if (!current.master_id || changes.some((c) => ['mbl_no', 'mode', 'master_id'].includes(c.field))) require('./masters').linkHouse(id, { db });
  if (changes.some((c) => AUTOFILL_KEYS.includes(c.field))) require('./autofill').apply(id, { db });
  if (changes.some((c) => c.field === 'cfs_location' || c.field === 'cfs_address')) require('./autofill').spreadPickup(id, { db });
  if (changes.some((c) => PICKUP_KEYS.includes(c.field))) learnPickup(id, { db });
  return changes;
}

function addEvent(shipmentId, type, message, { db = store.db, userId = null, customerVisible = true } = {}) {
  db.run('INSERT INTO events (shipment_id, type, message, customer_visible, user_id) VALUES (?, ?, ?, ?, ?)',
    shipmentId, type, message, customerVisible ? 1 : 0, userId);
}

// Invoices that bring money in for a file: AR to the customer, D/N (debit balance) to the agent.
const RECEIVABLE = "i.status <> 'VOID' AND (i.kind = 'AR' OR (i.kind = 'DN' AND i.total > 0))";

const BASE_SELECT = `
  SELECT s.*, c.name AS customer_name, a.name AS agent_name, b.name AS broker_name, t.name AS trucker_name,
         d.name AS delivery_company_name, o.name AS owner_name,
         (SELECT name FROM companies WHERE id = s.bill_to_id) AS bill_to_name, (SELECT name FROM users WHERE id = s.sales_id) AS sales_name,
         (SELECT k.container_no FROM containers k WHERE k.shipment_id = s.id ORDER BY k.id LIMIT 1) AS first_ctn,
         (SELECT COUNT(*) FROM containers k WHERE k.shipment_id = s.id) AS ctn_count,
         (SELECT COUNT(*) FROM invoices i WHERE i.shipment_id = s.id AND ${RECEIVABLE}) AS bill_count,
         (SELECT COUNT(*) FROM invoices i WHERE i.shipment_id = s.id AND ${RECEIVABLE} AND i.status = 'OPEN' AND i.sent_at IS NULL) AS bill_unsent,
         (SELECT ROUND(SUM(ABS(i.total) - i.paid_amount), 2) FROM invoices i WHERE i.shipment_id = s.id AND ${RECEIVABLE} AND i.status = 'OPEN') AS bill_open,
         (SELECT MIN(i.due_date) FROM invoices i WHERE i.shipment_id = s.id AND ${RECEIVABLE} AND i.status = 'OPEN') AS bill_due,
         (SELECT COUNT(*) FROM invoices i WHERE i.shipment_id = s.id AND i.kind = 'AP' AND i.status <> 'VOID') AS cost_count,
         (SELECT COUNT(*) FROM documents d WHERE d.shipment_id = s.id AND d.doc_type = 'VINV' AND d.invoice_id IS NULL) AS vinv_pending
  FROM shipments s
  LEFT JOIN companies c ON c.id = s.customer_id
  LEFT JOIN companies a ON a.id = s.agent_id
  LEFT JOIN companies b ON b.id = s.broker_id
  LEFT JOIN companies t ON t.id = s.trucker_id
  LEFT JOIN companies d ON d.id = s.delivery_company_id
  LEFT JOIN users o ON o.id = s.owner_id`;

/**
 * Status follows the facts (only ever forward): ATD → Departed, ATA → Arrived, 1C → Customs released,
 * picked up → Out for delivery, POD → Delivered. Returns the new status or null. Off with setting auto_status = 0.
 */
function inferStatus(s, db = store.db) {
  if (db.setting('auto_status') === '0') return null;
  const cur = STATUS_INDEX[s.status] ?? 0;
  let want = cur;
  const at = (code) => { want = Math.max(want, STATUS_INDEX[code]); };
  const today = isoDay(todayUTC());
  if (s.atd && s.atd <= today) at('DEPARTED');
  if (s.ata && s.ata <= today) at('ARRIVED');
  if (s.customs_status === 'RELEASED' && want >= STATUS_INDEX.ARRIVED) at('CUSTOMS_CLEARED');
  if (s.picked_up_at) at('OUT_FOR_DELIVERY');
  if (Number(s.pod_received) === 1) at('DELIVERED');
  return want > cur ? STATUSES[want].code : null;
}

/** Returns SQL WHERE fragment + params restricting shipments to what the user may see. */
function scopeFor(user) {
  switch (user.role) {
    case 'admin':
    case 'staff': return { where: '1=1', params: [] };
    case 'customer': return { where: 's.customer_id = ?', params: [user.company_id] };
    case 'agent': {
      // The agent's files: those it is agent on, plus every house B/L / HAWB starting with its prefix (NSC… = National Shipping).
      const pre = String(store.db.get('SELECT house_prefix FROM companies WHERE id = ?', user.company_id || 0)?.house_prefix || '').trim().toUpperCase();
      if (!pre) return { where: 's.agent_id = ?', params: [user.company_id] };
      return { where: "(s.agent_id = ? OR UPPER(LTRIM(COALESCE(s.hbl_no, ''))) LIKE ? OR UPPER(LTRIM(COALESCE(s.sub_bl_no, ''))) LIKE ?)", params: [user.company_id, `${pre}%`, `${pre}%`] };
    }
    case 'broker': return { where: 's.broker_id = ?', params: [user.company_id] };
    case 'trucker': return { where: 's.trucker_id = ?', params: [user.company_id] };
    default: return { where: '0', params: [] };
  }
}

/**
 * Lists run in ETA order (actual arrival when known): the next arrival first; files without an ETA go last.
 * Closed history defaults to the latest arrival first. `sort` = 'asc' | 'desc' overrides.
 */
function etaOrder(alias, dir) {
  const d = dir === 'desc' ? 'DESC' : 'ASC';
  return `(COALESCE(${alias}.ata, ${alias}.eta) IS NULL OR COALESCE(${alias}.ata, ${alias}.eta) = ''), COALESCE(${alias}.ata, ${alias}.eta) ${d}, ${alias}.created_at ${d}, ${alias}.id ${d}`;
}

function list(user, { q, status, mode, active, stage, owner, sort, noCustomer, db = store.db } = {}) {
  const scope = scopeFor(user);
  const where = [scope.where];
  const params = [...scope.params];
  if (q) {
    where.push(`(s.ref_no LIKE ? OR s.mbl_no LIKE ? OR s.hbl_no LIKE ? OR c.name LIKE ? OR s.shipper_name LIKE ? OR s.sub_bl_no LIKE ?
      OR s.agent_ref LIKE ? OR s.ci_invoice_no LIKE ? OR a.name LIKE ?
      OR EXISTS (SELECT 1 FROM containers k WHERE k.shipment_id = s.id AND k.container_no LIKE ?))`);
    params.push(...Array(10).fill(`%${q}%`));
  }
  if (status) { where.push('s.status = ?'); params.push(status); }
  if (owner) { where.push('s.owner_id = ?'); params.push(owner); }
  if (noCustomer) where.push("s.customer_id IS NULL AND s.mode <> 'OTHER'");
  if (mode === 'OCEAN') where.push("s.mode IN ('FCL', 'LCL')");
  else if (mode) { where.push('s.mode = ?'); params.push(mode); }
  if (active) stage = 'active';
  if (active || user.role !== 'admin' && user.role !== 'staff') where.push("s.mode <> 'OTHER'");
  if (stage === 'active') where.push("s.status <> 'DELIVERED' AND s.closed_at IS NULL");
  if (stage === 'delivered') where.push("s.status = 'DELIVERED' AND s.closed_at IS NULL");
  if (stage === 'open') where.push('s.closed_at IS NULL');
  if (stage === 'closed') where.push('s.closed_at IS NOT NULL');
  // Partners (no stage tabs): files still moving first, next arrival on top; then finished files, the latest first.
  const partner = !['admin', 'staff'].includes(user.role) && !sort;
  const order = partner
    ? "(s.status = 'DELIVERED' OR s.closed_at IS NOT NULL), CASE WHEN s.status = 'DELIVERED' OR s.closed_at IS NOT NULL THEN -julianday(COALESCE(s.ata, s.eta, s.created_at)) ELSE julianday(COALESCE(s.ata, s.eta, '9999-12-31')) END, s.id DESC"
    : etaOrder('s', sort || (stage === 'closed' ? 'desc' : 'asc'));
  const rows = db.all(`${BASE_SELECT} WHERE ${where.join(' AND ')} ORDER BY ${order}`, ...params);
  const ids = rows.map((r) => r.id);
  if (ids.length) {
    const ph = ids.map(() => '?').join(',');
    const ctns = db.all(`SELECT * FROM containers WHERE shipment_id IN (${ph}) ORDER BY id`, ...ids);
    const items = db.all(`SELECT shipment_id, description, quantity, unit, packages, invoice_no, buyer FROM cargo_items WHERE shipment_id IN (${ph}) ORDER BY id`, ...ids);
    for (const r of rows) {
      r.containers = ctns.filter((c) => c.shipment_id === r.id);
      r.items = items.filter((i) => i.shipment_id === r.id);
    }
  }
  return rows;
}

function find(id, user, { db = store.db } = {}) {
  const scope = user ? scopeFor(user) : { where: '1=1', params: [] };
  const s = db.get(`${BASE_SELECT} WHERE s.id = ? AND ${scope.where}`, id, ...scope.params);
  if (!s) return null;
  s.containers = db.all('SELECT * FROM containers WHERE shipment_id = ? ORDER BY id', id);
  // Sorted by final buyer, then invoice (Target lines together, Nordstrom lines together…).
  s.items = db.all("SELECT * FROM cargo_items WHERE shipment_id = ? ORDER BY COALESCE(buyer, 'zzz') COLLATE NOCASE, COALESCE(invoice_no, ''), id", id);
  s.charges = db.all('SELECT * FROM charges WHERE shipment_id = ? ORDER BY id', id);
  return s;
}

/** Replace containers / cargo lines from the form's parallel arrays. */
function saveLines(id, body, { db = store.db } = {}) {
  if (require('./locks').isLocked(id, db)) return;
  const arr = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
  const n = (v) => { if (v == null || String(v).trim() === '') return null; const x = Number(String(v).replace(/,/g, '')); return Number.isFinite(x) ? x : null; };
  if ('ctn_no' in body) {
    const kept = new Map(db.all('SELECT * FROM containers WHERE shipment_id = ?', id).map((c) => [c.container_no, c]));
    db.tx(() => {
      db.run('DELETE FROM containers WHERE shipment_id = ?', id);
      const no = arr(body.ctn_no);
      no.forEach((c, i) => {
        if (!String(c).trim()) return;
        const no = String(c).trim().toUpperCase().replace(/[\s-]/g, '');
        // Keep tracking data (discharge / LFD / holds) that came from the provider for containers that stay.
        const prev = kept.get(no) || {};
        db.run(`INSERT INTO containers (shipment_id, container_no, seal_no, size_type, packages, weight_kg, cbm, pickup_lfd,
            available, holds, discharged_at, full_out_at, empty_returned_at, current_status, location, pickup_no, remark, internal_note, color_label) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, no, String(arr(body.ctn_seal)[i] || '').trim().toUpperCase() || null, String(arr(body.ctn_size)[i] || '').trim().toUpperCase() || null,
          n(arr(body.ctn_pkgs)[i]), n(arr(body.ctn_kg)[i]), n(arr(body.ctn_cbm)[i]), arr(body.ctn_lfd)[i] || prev.pickup_lfd || null,
          prev.available ?? null, prev.holds ?? null, prev.discharged_at ?? null, prev.full_out_at ?? null,
          prev.empty_returned_at ?? null, prev.current_status ?? null, prev.location ?? null, arr(body.ctn_pickup)[i] || prev.pickup_no || null,
          prev.remark ?? null, prev.internal_note ?? null, prev.color_label ?? null);
      });
    });
  }
  if ('item_desc' in body) {
    db.tx(() => {
      db.run('DELETE FROM cargo_items WHERE shipment_id = ?', id);
      arr(body.item_desc).forEach((d, i) => {
        if (!String(d).trim()) return;
        const t = (k) => String(arr(body[k])[i] ?? '').trim() || null;
        const up = (k) => (t(k) ? t(k).toUpperCase().replace(/\s+/g, '') : null);
        db.run(`INSERT INTO cargo_items (shipment_id, buyer, invoice_no, po_no, description, hs_code, quantity, unit, packages, weight_kg, cbm, unit_price, amount,
            upc, sku, pallet_no, container_no, doc_ids) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, t('item_buyer'), t('item_inv'), t('item_po'), String(d).trim(), t('item_hs'), n(arr(body.item_qty)[i]),
          t('item_unit'), n(arr(body.item_pkgs)[i]), n(arr(body.item_kg)[i]), n(arr(body.item_cbm)[i]),
          n(arr(body.item_price)[i]), n(arr(body.item_amount)[i]),
          t('item_upc') ? t('item_upc').replace(/\s+/g, '') : null, t('item_sku'), up('item_pallet'), up('item_ctn'), t('item_docs'));
      });
    });
    require('./pallets').sync(id, { db });
  }
  // Containers just saved may be what finds the master (house B/L without the MB/L no.).
  if ('ctn_no' in body && !db.get('SELECT master_id FROM shipments WHERE id = ?', id)?.master_id) require('./masters').linkHouse(id, { db });
  if ('ctn_no' in body) require('./autofill').apply(id, { db });
  if ('charge_desc' in body) {
    db.tx(() => {
      db.run('DELETE FROM charges WHERE shipment_id = ?', id);
      arr(body.charge_desc).forEach((d, i) => {
        if (!String(d).trim()) return;
        db.run('INSERT INTO charges (shipment_id, description, amount) VALUES (?, ?, ?)', id, String(d).trim(), n(arr(body.charge_amt)[i]) ?? 0);
      });
      const total = db.get('SELECT SUM(amount) AS t FROM charges WHERE shipment_id = ?', id).t;
      if (total != null) db.run('UPDATE shipments SET invoice_amount = ? WHERE id = ?', Math.round(total * 100) / 100, id);
    });
  }
}

/**
 * Clearance & release checklist — the steps staff chase on every import (from the real email flow).
 * Returns [{key, label, done, date?}] in order; the first not-done step is the "next action".
 */
function checklist(s) {
  const air = s.mode === 'AIR';
  const fcl = s.mode === 'FCL';
  const steps = [];
  const add = (key, label, done, extra = {}) => steps.push({ key, label, done: Boolean(done), ...extra });
  if (!air) add('isf', 'ISF filed', s.isf_filed);
  if (!air) add('telex', 'Telex release / OBL received', s.telex_release);
  add('an', 'A/N sent to broker & customer', s.an_sent_at, { date: s.an_sent_at });
  if (!air) add('freight', 'Carrier freight & fees paid', s.freight_paid);
  add('customs', 'Customs cleared (1C)', s.customs_status === 'RELEASED');
  add('holds', 'No holds (exam / lien / BL hold)', !s.holds && s.customs_status !== 'EXAM' && s.customs_status !== 'HOLD', { note: s.holds || null });
  // Air: the airline's Import Service Fee is the charge to pay before release (same flag as ocean freight paid).
  if (air) add('freight', 'Import Service Fee paid', s.freight_paid);
  if (fcl) add('pierpass', 'PierPass / CTF paid', s.pierpass_paid);
  add('release', air ? 'Airline / terminal released' : 'Carrier & terminal released', s.carrier_released || s.available_for_pickup === 1);
  add('do', air ? 'D/O + ATME sent to trucker' : 'D/O sent to trucker', s.do_sent_at, { date: s.do_sent_at });
  add('appt', 'Pickup appointment', s.pickup_appt, { date: s.pickup_appt });
  add('pickup', 'Picked up', s.picked_up_at, { date: s.picked_up_at });
  add('pod', 'Delivered — POD received', s.pod_received || s.status === 'DELIVERED');
  if (fcl) add('empty', 'Empty returned (EIR)', s.empty_returned_at, { date: s.empty_returned_at });
  const next = steps.find((x) => !x.done);
  if (next) next.next = true;
  return steps;
}

/** Earliest last-free-day across shipment and containers, with days remaining. */
function lfdInfo(s, now = new Date()) {
  const dates = [s.last_free_day, ...(s.containers || []).map((c) => c.pickup_lfd)].filter(Boolean).sort();
  if (!dates.length || s.picked_up_at || s.status === 'DELIVERED') return null;
  const days = Math.round((parseDate(dates[0]) - todayUTC(now)) / DAY);
  return { date: dates[0], days, level: days < 0 ? 'over' : days <= 1 ? 'urgent' : days <= 3 ? 'soon' : 'ok' };
}

function parseDate(d) {
  if (!d) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
}
const DAY = 86400000;
function todayUTC(now = new Date()) { return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()); }
function isoDay(ms) { return new Date(ms).toISOString().slice(0, 10); }

/**
 * Tracking bar model: one cell per day from ETD (or ATD) to ETA (or ATA).
 * Cells before today are "done", today's cell is "current" (blinks), after are "todo".
 */
function tracking(s, now = new Date()) {
  const start = parseDate(s.atd || s.etd);
  const end = parseDate(s.ata || s.eta);
  const today = todayUTC(now);
  const idx = STATUS_INDEX[s.status] ?? 0;
  const out = {
    statusIndex: idx, statusLabel: statusLabel(s.status), days: [], percent: 0,
    daysLeft: null, totalDays: null, phase: 'unscheduled', mode: MODES[s.mode] || MODES.FCL,
  };
  if (start == null || end == null || end < start) {
    out.percent = Math.round((idx / (STATUSES.length - 1)) * 100);
    return out;
  }
  const total = Math.round((end - start) / DAY);
  out.totalDays = total;
  out.daysLeft = Math.max(0, Math.round((end - today) / DAY));
  out.daysToDeparture = Math.max(0, Math.round((start - today) / DAY));
  const arrived = idx >= STATUS_INDEX.ARRIVED;
  const departed = idx >= STATUS_INDEX.DEPARTED || today >= start;
  out.phase = arrived ? 'arrived' : departed ? (today > end ? 'delayed' : 'sailing') : 'waiting';
  // Cap very long spans so the bar stays readable (air shipments are short, ocean ~14-40 days).
  const step = total > 60 ? Math.ceil(total / 60) : 1;
  for (let t = start; t <= end; t += DAY * step) {
    let state = 'todo';
    if (arrived || t < today) state = 'done';
    if (!arrived && t <= today && today < t + DAY * step) state = 'current';
    out.days.push({ date: isoDay(t), state });
  }
  if (arrived) out.percent = 100;
  else if (today <= start) out.percent = 0;
  else out.percent = Math.min(99, Math.round(((today - start) / (end - start || 1)) * 100));
  return out;
}

/**
 * Dashboard schedule: one shared calendar across the top, one line per shipment (ETD → ETA on the same day grid).
 * Range: earliest departure (max 3 weeks back) to the latest ETA / delivery (max 5 weeks ahead).
 */
function timeline(list, now = new Date()) {
  const today = todayUTC(now);
  const span = (s) => ({ a: parseDate(s.atd || s.etd), b: parseDate(s.ata || s.eta) });
  const dated = list.map((s) => ({ s, ...span(s) })).filter((x) => x.a != null && x.b != null && x.b >= x.a);
  let start = Math.min(today - 3 * DAY, ...dated.map((x) => x.a));
  let end = Math.max(today + 10 * DAY, ...dated.map((x) => x.b), ...list.map((s) => parseDate(s.delivery_date) || 0));
  start = Math.max(start, today - 21 * DAY);
  end = Math.min(end, today + 35 * DAY);
  const n = Math.round((end - start) / DAY) + 1;
  const idx = (t) => Math.round((t - start) / DAY);
  const WD = 'SMTWTFS';
  const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const days = [];
  for (let i = 0; i < n; i += 1) {
    const d = new Date(start + i * DAY);
    days.push({ date: isoDay(start + i * DAY), day: d.getUTCDate(), dow: WD[d.getUTCDay()], weekend: [0, 6].includes(d.getUTCDay()),
      today: start + i * DAY === today, month: i === 0 || d.getUTCDate() === 1 ? MONTHS[d.getUTCMonth()] : null });
  }
  const pct = (i) => Math.round((i / n) * 100000) / 1000;
  const rows = list.map((s) => {
    const { a, b } = span(s);
    const row = { s, tr: tracking(s, now), markers: [] };
    const mark = (t, kind, title) => { if (t != null && t >= start && t <= end) row.markers.push({ kind, title, left: pct(idx(t) + 0.5) }); };
    mark(parseDate(s.delivery_date), 'delivery', `Delivery ${s.delivery_date}`);
    const lfd = lfdInfo(s, now);
    if (lfd) mark(parseDate(lfd.date), 'lfd', `LFD ${lfd.date}`);
    if (a == null || b == null || b < a) return { ...row, tba: true };
    const arrived = (STATUS_INDEX[s.status] ?? 0) >= STATUS_INDEX.ARRIVED;
    const last = !arrived && today > b ? today : b; // past ETA and not arrived: stretch to today
    const from = Math.max(a, start); const to = Math.min(last, end);
    if (to < from) return { ...row, out: a > end ? 'later' : 'earlier' };
    const cells = [];
    for (let t = from; t <= to; t += DAY) {
      let state = 'todo';
      if (arrived) state = 'arr';
      else if (t > b) state = t === today ? 'current late' : 'late';
      else if (t < today) state = 'done';
      else if (t === today) state = 'current';
      cells.push(state);
    }
    return { ...row, left: pct(idx(from)), width: pct(idx(to) - idx(from) + 1), cells, clipL: a < start, clipR: last > end,
      arrived, late: !arrived && today > b };
  });
  return { days, rows, n, todayLeft: today >= start && today <= end ? pct(idx(today)) : null };
}

// ---------- file name, billing state, closing ----------
const COMPANY_SUFFIX = /[\s,.]*\b(CO\.?,?\s*LTD\.?|CO\.?|LTD\.?|LIMITED|INC\.?|CORP(ORATION)?\.?|LLC|L\.L\.C\.|COMPANY|INTERNATIONAL|INT'?L|TRADING|IMPORT AND EXPORT|주식회사|\(주\)|㈜)\s*$/i;

/** Shipper name without the legal suffix: "Hanil Cosmetics Co., Ltd." → "HANIL COSMETICS". */
function shortParty(name) {
  let n = String(name || '').split('\n')[0].trim().toUpperCase();
  for (let i = 0; i < 3; i += 1) n = n.replace(COMPANY_SUFFIX, '').trim();
  n = n.replace(/[\s,.]+$/, '');
  return n.length > 28 ? `${n.slice(0, 27).trim()}…` : n;
}

/**
 * How staff name a file: shipper + container ("HANIL COSMETICS · TCLU1234567", "+1" for more boxes).
 * Air / no container yet: shipper + HAWB / MAWB. Falls back to the file number (OI-11828) when nothing is known.
 */
function fileName(s) {
  if (isMisc(s)) return s.title || shortParty(s.customer_name) || s.ref_no;
  const shipper = shortParty(s.shipper_name);
  const ctn = s.first_ctn || s.containers?.[0]?.container_no;
  const count = s.ctn_count ?? s.containers?.length ?? 0;
  const box = ctn ? `${ctn}${count > 1 ? ` +${count - 1}` : ''}` : (s.hbl_no || s.mbl_no || '');
  const label = [shipper, box].filter(Boolean).join(' · ');
  return label || s.ref_no;
}

/**
 * Billing state of a file (accounting users only): closed, not invoiced yet after delivery, invoice not emailed,
 * awaiting payment, overdue.
 */
function billingState(s, now = new Date()) {
  if (s.closed_at) return { code: 'closed', label: 'Closed', level: 'paid' };
  const delivered = s.status === 'DELIVERED';
  if (!s.bill_count) return delivered ? { code: 'not_invoiced', label: 'Not invoiced', level: 'bad' } : null;
  if (!s.bill_open) return { code: 'paid', label: 'Paid', level: 'paid' };
  if (s.bill_unsent) return { code: 'unsent', label: 'Invoice not sent', level: 'warn', amount: s.bill_open };
  const late = s.bill_due && s.bill_due < isoDay(todayUTC(now));
  return late
    ? { code: 'overdue', label: `Overdue since ${s.bill_due}`, level: 'bad', amount: s.bill_open }
    : { code: 'awaiting', label: `Awaiting payment${s.bill_due ? ` · due ${s.bill_due}` : ''}`, level: 'warn', amount: s.bill_open };
}

/** Plain-language "where is it / what's next" for customers. */
function customerStep(s, now = new Date()) {
  const md = (x) => (x ? `${Number(x.slice(5, 7))}/${Number(x.slice(8, 10))}` : 'TBA');
  const T = todayUTC(now);
  const daysTo = (x) => (x ? Math.round((parseDate(x) - T) / DAY) : null);
  const air = s.mode === 'AIR';
  const when = s.delivery_date ? `${md(s.delivery_date)}${s.delivery_time ? ` ${s.delivery_time}` : ''}` : null;
  switch (s.status) {
    case 'BOOKED': case 'CARGO_READY':
      return { icon: '📦', text: `Departing ${md(s.etd)} from ${(s.pol || 'origin').split(',')[0]}`, ask: false };
    case 'DEPARTED': case 'IN_TRANSIT': {
      const n = daysTo(s.eta);
      return { icon: air ? '✈' : '🚢', text: `${air ? 'In the air' : 'On the water'} — arriving ${md(s.eta)}${n != null && n >= 0 ? ` (${n} day${n === 1 ? '' : 's'})` : ''}`, ask: n != null && n <= 7 && !s.delivery_date };
    }
    case 'ARRIVED':
      if (s.customs_status === 'EXAM' || s.customs_status === 'HOLD') return { icon: '🛃', text: 'Arrived — held for customs exam; we will update you on release', ask: !s.delivery_date };
      return { icon: '⚓', text: `Arrived ${md(s.ata || s.eta)} — customs clearance in progress`, ask: !s.delivery_date };
    case 'CUSTOMS_CLEARED':
      return when ? { icon: '✅', text: `Customs released — delivery ${when}`, ask: false } : { icon: '✅', text: 'Customs released — scheduling delivery', ask: true };
    case 'OUT_FOR_DELIVERY':
      return { icon: '🚚', text: `On the truck${when ? ` — delivery ${when}` : ''}`, ask: false };
    case 'DELIVERED':
      return { icon: '🏁', text: `Delivered${s.delivery_date ? ` ${md(s.delivery_date)}` : ''}`, ask: false };
    default:
      return { icon: '•', text: statusLabel(s.status), ask: false };
  }
}

/** Cost side of a file: vendor invoice received but not booked yet, or delivered with no vendor cost at all. */
function costState(s) {
  if (s.vinv_pending) return { code: 'to_book', label: `Vendor invoice to book${s.vinv_pending > 1 ? ` (${s.vinv_pending})` : ''}`, level: 'warn' };
  if (!s.cost_count && s.status === 'DELIVERED' && !s.closed_at) return { code: 'no_cost', label: 'No cost booked', level: 'warn' };
  return null;
}

/** active → delivered (billing open) → closed (customer paid; lives in Shipment history). */
function stage(s) {
  if (s.closed_at) return 'closed';
  return s.status === 'DELIVERED' ? 'delivered' : 'active';
}

/**
 * Close a delivered file once every invoice to the customer / agent is paid; reopen it if a new open invoice appears.
 * Manually closed files stay closed. Returns 'closed' | 'reopened' | null.
 */
function refreshClosed(id, { db = store.db } = {}) {
  const s = db.get('SELECT id, ref_no, status, closed_at, closed_by FROM shipments WHERE id = ?', id);
  if (!s) return null;
  const b = db.get(`SELECT COUNT(*) AS n, SUM(CASE WHEN i.status = 'OPEN' THEN 1 ELSE 0 END) AS open FROM invoices i
    WHERE i.shipment_id = ? AND ${RECEIVABLE}`, id);
  if (!s.closed_at && s.status === 'DELIVERED' && b.n > 0 && !b.open) {
    db.run("UPDATE shipments SET closed_at = datetime('now'), closed_by = NULL WHERE id = ?", id);
    addEvent(id, 'CLOSED', 'File closed — all invoices paid (moved to Shipment history)', { db, customerVisible: false });
    return 'closed';
  }
  if (s.closed_at && s.closed_by == null && (b.open > 0 || s.status !== 'DELIVERED')) {
    db.run('UPDATE shipments SET closed_at = NULL WHERE id = ?', id);
    addEvent(id, 'REOPENED', 'File reopened — open invoice or not delivered', { db, customerVisible: false });
    return 'reopened';
  }
  return null;
}

/**
 * Air files: the ATA (actual arrival) finishes the file — it moves to Shipment history. Clearing the ATA brings it
 * back if it was closed that way. closed_by = 0 marks a system close that refreshClosed leaves alone.
 */
function closeOnAta(id, ata, { db = store.db } = {}) {
  const s = db.get('SELECT closed_at FROM shipments WHERE id = ?', id);
  if (ata && !s.closed_at) {
    db.run("UPDATE shipments SET closed_at = datetime('now'), closed_by = 0 WHERE id = ?", id);
    addEvent(id, 'CLOSED', `File closed — ATA ${ata} entered (air; moved to Shipment history)`, { db, customerVisible: false });
  } else if (!ata && s.closed_at) {
    const last = db.get("SELECT message FROM events WHERE shipment_id = ? AND type IN ('CLOSED', 'REOPENED') ORDER BY id DESC LIMIT 1", id);
    if (!/ATA/.test(last?.message || '')) return;
    db.run('UPDATE shipments SET closed_at = NULL, closed_by = NULL WHERE id = ?', id);
    addEvent(id, 'REOPENED', 'File reopened — ATA cleared', { db, customerVisible: false });
  }
}

/** Manual close / reopen by accounting staff (e.g. no invoice needed, or written off). */
/**
 * Customer for a file that has none yet — mostly "Other" files named like "Annual Bond - Unlockt Brands":
 * the customer party whose short name or first word(s) appear in the file name.
 */
function guessCustomer(s, db = store.db) {
  if (!s || s.customer_id) return s?.customer_id || null;
  const text = ` ${String(s.title || s.consignee_name || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ')} `;
  if (!text.trim()) return null;
  const words = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  const hits = db.all(`SELECT id, name, short_name FROM companies WHERE ${require('./partyTypes').sql('customer')}`).filter((c) => {
    const keys = [words(c.short_name), words(shortParty(c.name)), words(c.name).split(' ')[0]].filter((k) => k.length >= 3);
    return keys.some((k) => text.includes(` ${k} `));
  });
  return hits.length === 1 ? hits[0].id : null;
}

/**
 * Cargo lines after adding a P/L: lines of the invoices in `incoming` are replaced, other invoices' lines are kept
 * (a second P/L uploaded later does not wipe the first). Without invoice numbers the new list replaces the old one.
 */
/**
 * A P/L / C/I document deleted from a file: its lines go too (unless another document still has them). When no
 * packing list is left on the file, lines read before lines were tied to documents go as well; lines typed by hand
 * on a file that still has its documents, and loading-plan Excel lines, stay.
 */
function removeDocLines(shipmentId, docIds, { db = store.db } = {}) {
  const gone = new Set(docIds.map(String));
  const lines = db.all('SELECT id, doc_ids, source FROM cargo_items WHERE shipment_id = ?', shipmentId);
  const plLeft = db.get("SELECT 1 FROM documents WHERE shipment_id = ? AND doc_type IN ('PL', 'CI', 'CIPL')", shipmentId);
  let removed = 0;
  db.tx(() => {
    for (const l of lines) {
      if (l.doc_ids) {
        const rest = l.doc_ids.split(',').filter((x) => x && !gone.has(x));
        if (rest.length === l.doc_ids.split(',').filter(Boolean).length) continue;
        if (rest.length) db.run('UPDATE cargo_items SET doc_ids = ? WHERE id = ?', rest.join(','), l.id);
        else { db.run('DELETE FROM cargo_items WHERE id = ?', l.id); removed++; }
      } else if (!plLeft && !['loadplan', 'sheet'].includes(l.source)) { db.run('DELETE FROM cargo_items WHERE id = ?', l.id); removed++; }
    }
  });
  if (removed) require('./pallets').sync(shipmentId, { db });
  return removed;
}

/** Lines on the file + lines of a new document: same goods combined, a re-issued P/L replaces (see cargoLines). */
function mergeItems(existing, incoming) {
  return require('./cargoLines').mergeIntoFile(existing, incoming);
}

function setClosed(id, closed, { db = store.db, userId = null } = {}) {
  require('./locks').assertUnlocked(id, db);
  if (closed) db.run("UPDATE shipments SET closed_at = datetime('now'), closed_by = ? WHERE id = ?", userId || 0, id);
  else db.run('UPDATE shipments SET closed_at = NULL, closed_by = NULL WHERE id = ?', id);
  addEvent(id, closed ? 'CLOSED' : 'REOPENED', closed ? 'File closed manually' : 'File reopened', { db, userId, customerVisible: false });
}

module.exports = { etaOrder,
  MODES, isMisc, REQUIRED, MASTER_REQUIRED, missingRequired, STATUSES, STATUS_INDEX, CUSTOMS_STATUSES, HOLD_TYPES, EDITABLE_FIELDS, checklist, lfdInfo,
  statusLabel, normalizeInput, saveLines, nextRefNo, create, update, addEvent, list, find, scopeFor, tracking,
  removeDocLines, UPPER_FIELDS, inferStatus, mergeItems, guessCustomer, shortParty, fileName, billingState, stage, refreshClosed, setClosed, RECEIVABLE, timeline, costState, customerStep,
};
