/**
 * Loading plan: which pallets are in which container, in what order, and what is on each pallet (UPC / SKU lines).
 * The goods come from the packing list (cargo_items: container_no + pallet_no + upc + sku); a pallet's loading order,
 * size and weight live in `pallets` and can be changed on the file.
 */
const store = require('./db');

const key = (c, p) => `${c || ''}|${p}`;

/** Make the pallets list match the P/L lines: new pallets get the next place in their container (P/L order). */
function sync(shipmentId, { db = store.db } = {}) {
  const lines = db.all(`SELECT COALESCE(container_no, '') AS c, pallet_no AS p, MIN(id) AS first FROM cargo_items
    WHERE shipment_id = ? AND pallet_no IS NOT NULL AND pallet_no <> '' GROUP BY COALESCE(container_no, ''), pallet_no ORDER BY first`, shipmentId);
  const have = new Map(db.all('SELECT * FROM pallets WHERE shipment_id = ?', shipmentId).map((p) => [key(p.container_no, p.pallet_no), p]));
  const wanted = new Set(lines.map((l) => key(l.c, l.p)));
  for (const [k, p] of have) if (!wanted.has(k)) db.run('DELETE FROM pallets WHERE id = ?', p.id);
  for (const l of lines) {
    if (have.has(key(l.c, l.p))) continue;
    const next = (db.get('SELECT MAX(seq) AS m FROM pallets WHERE shipment_id = ? AND container_no = ?', shipmentId, l.c).m || 0) + 1;
    db.run('INSERT INTO pallets (shipment_id, container_no, pallet_no, seq) VALUES (?, ?, ?, ?)', shipmentId, l.c, l.p, next);
  }
}

/**
 * The plan of a file: containers (in file order) → pallets in loading order → goods. Goods without a pallet no. are
 * listed per container as "not on a pallet". Totals per pallet / container.
 */
function plan(shipmentId, { db = store.db } = {}) {
  const items = db.all('SELECT * FROM cargo_items WHERE shipment_id = ? ORDER BY id', shipmentId);
  const pallets = db.all('SELECT * FROM pallets WHERE shipment_id = ? ORDER BY container_no, COALESCE(seq, 9999), id', shipmentId);
  const ctnOrder = db.all('SELECT container_no, size_type, seal_no FROM containers WHERE shipment_id = ? ORDER BY id', shipmentId);
  const byCtn = new Map();
  const box = (no) => {
    if (!byCtn.has(no)) { const c = ctnOrder.find((x) => x.container_no === no); byCtn.set(no, { container_no: no, size_type: c?.size_type || null, seal_no: c?.seal_no || null, pallets: [], loose: [] }); }
    return byCtn.get(no);
  };
  for (const c of ctnOrder) box(c.container_no);
  const pmap = new Map();
  for (const p of pallets) { const entry = { ...p, items: [] }; pmap.set(key(p.container_no, p.pallet_no), entry); box(p.container_no).pallets.push(entry); }
  for (const i of items) {
    const p = i.pallet_no ? pmap.get(key(i.container_no || '', i.pallet_no)) : null;
    if (p) p.items.push(i); else if (i.upc || i.sku || i.pallet_no || i.container_no) box(i.container_no || '').loose.push(i);
  }
  const sum = (list, k) => Math.round(list.reduce((a, x) => a + (Number(x[k]) || 0), 0) * 1000) / 1000;
  const containers = [...byCtn.values()].filter((c) => c.pallets.length || c.loose.length).map((c) => {
    for (const p of c.pallets) Object.assign(p, { cartons: sum(p.items, 'packages'), quantity: sum(p.items, 'quantity'), weight_items: sum(p.items, 'weight_kg') });
    const all = [...c.pallets.flatMap((p) => p.items), ...c.loose];
    return { ...c, total: { pallets: c.pallets.length, cartons: sum(all, 'packages'), quantity: sum(all, 'quantity'), weight_kg: sum(all, 'weight_kg') } };
  });
  return { containers, any: containers.length > 0, hasCodes: items.some((i) => i.upc || i.sku) };
}

/** Move a pallet one place up / down in its container's loading order. */
function move(palletId, dir, { db = store.db } = {}) {
  const p = db.get('SELECT * FROM pallets WHERE id = ?', palletId);
  if (!p) return null;
  const list = db.all('SELECT id FROM pallets WHERE shipment_id = ? AND container_no = ? ORDER BY COALESCE(seq, 9999), id', p.shipment_id, p.container_no).map((r) => r.id);
  const i = list.indexOf(p.id); const j = dir === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= list.length) return p.shipment_id;
  [list[i], list[j]] = [list[j], list[i]];
  db.tx(() => list.forEach((id, k) => db.run('UPDATE pallets SET seq = ? WHERE id = ?', k + 1, id)));
  return p.shipment_id;
}

/** Size / weight / note of a pallet. */
function update(palletId, { dims, weight_kg: w, note }, { db = store.db } = {}) {
  const v = (x) => (String(x ?? '').trim() || null);
  const kg = v(w) == null ? null : Number(String(w).replace(/,/g, ''));
  db.run('UPDATE pallets SET dims = ?, weight_kg = ?, note = ? WHERE id = ?', v(dims), Number.isFinite(kg) ? kg : null, v(note), palletId);
  return db.get('SELECT shipment_id FROM pallets WHERE id = ?', palletId)?.shipment_id;
}

/**
 * New layout from the screen (drag & drop): [{ container_no, ids: [palletId, …] }] — the order is the loading order,
 * a pallet dropped into another container moves there with its goods. Returns an error text or null.
 */
function reorder(shipmentId, layout, { db = store.db } = {}) {
  const mine = new Map(db.all('SELECT * FROM pallets WHERE shipment_id = ?', shipmentId).map((p) => [p.id, p]));
  for (const box of layout) {
    const names = box.ids.map((id) => mine.get(Number(id))?.pallet_no).filter(Boolean);
    if (new Set(names).size !== names.length) return `Two pallets named the same in ${box.container_no || 'one container'} — rename one first`;
  }
  db.tx(() => {
    for (const box of layout) {
      const c = String(box.container_no || '').toUpperCase();
      box.ids.forEach((raw, k) => {
        const p = mine.get(Number(raw));
        if (!p) return;
        if (p.container_no !== c) {
          db.run("UPDATE cargo_items SET container_no = ? WHERE shipment_id = ? AND COALESCE(container_no, '') = ? AND pallet_no = ?", c || null, shipmentId, p.container_no, p.pallet_no);
          db.run('UPDATE pallets SET container_no = ? WHERE id = ?', c, p.id);
        }
        db.run('UPDATE pallets SET seq = ? WHERE id = ?', k + 1, p.id);
      });
    }
  });
  return null;
}

// Excel columns of the loading plan — the download, the blank template and the upload use the same ones.
const COLS = [
  ['Container', 'c', 16, /^(CONTAINER|CNTR|CTNR)\s*(NO\.?|#)?$/i], ['Load order', 'seq', 11, /^(LOAD(ING)?\s*(ORDER|SEQ|SEQUENCE)|ORDER|SEQ|POSITION)$/i],
  ['Pallet', 'p', 11, /^(PALLET|PLT|SKID)\s*\/?\s*(NO\.?|#|ID)?$/i], ['UPC', 'upc', 16, /^(UPC|EAN|GTIN|BAR\s*-?CODE)/i],
  ['SKU', 'sku', 16, /^(SKU|ITEM\s*(NO|CODE|#)|STYLE)/i], ['Description', 'd', 44, /^(DESCRIPTION|PRODUCT|ITEM|GOODS)/i],
  ['PO', 'po', 14, /^(P\.?O\.?|PO\s*NO)/i], ['Qty', 'q', 10, /^(Q'?TY|QUANTITY|PCS)/i], ['Unit', 'u', 8, /^UNIT$/i],
  ['Cartons', 'ct', 9, /^(CARTONS?|CTNS?|BOX(ES)?)$/i], ['KG', 'kg', 10, /^(KG|G\.?\s*W|GROSS|WEIGHT)/i],
  ['Pallet size', 'dims', 16, /^PALLET\s*(SIZE|DIM)/i], ['Pallet note', 'note', 20, /^(PALLET\s*)?NOTE/i],
];

function sheet(wb) {
  const ws = wb.addWorksheet('Loading plan');
  ws.columns = COLS.map(([header, key, width]) => ({ header, key, width }));
  ws.getRow(1).font = { bold: true }; ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDE68A' } };
  ws.getColumn('upc').numFmt = '@';
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return ws;
}

/** Excel of the plan: one row per item in loading order (container → pallet → line) — edit it and upload it back. */
async function toXlsx(s, { db = store.db } = {}) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = sheet(wb);
  for (const c of plan(s.id, { db }).containers) {
    for (const p of c.pallets) for (const i of p.items) ws.addRow({ c: c.container_no, seq: p.seq, p: p.pallet_no, upc: i.upc, sku: i.sku, d: i.description, po: i.po_no, q: i.quantity, u: i.unit, ct: i.packages, kg: i.weight_kg, dims: p.dims, note: p.note });
    for (const i of c.loose) ws.addRow({ c: c.container_no, upc: i.upc, sku: i.sku, d: i.description, po: i.po_no, q: i.quantity, u: i.unit, ct: i.packages, kg: i.weight_kg });
  }
  return wb.xlsx.writeBuffer();
}

/** Blank Excel to fill in, with two example lines and a sheet of instructions. */
async function template() {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = sheet(wb);
  ws.addRow({ c: 'TCNU1234567', seq: 1, p: 'P1', upc: '012345678905', sku: 'SKU-001', d: 'Example product A', q: 1200, u: 'PCS', ct: 50, kg: 300, dims: '110x110x150 cm' });
  ws.addRow({ c: 'TCNU1234567', seq: 1, p: 'P1', upc: '012345678912', sku: 'SKU-002', d: 'Example product B (same pallet)', q: 240, u: 'PCS', ct: 10, kg: 60 });
  ws.addRow({ c: 'TCNU1234567', seq: 2, p: 'P2', upc: '012345678929', sku: 'SKU-003', d: 'Example product C', q: 600, u: 'PCS', ct: 25, kg: 150 });
  const help = wb.addWorksheet('How to fill in');
  help.getColumn(1).width = 110;
  ['One row per product on a pallet. A pallet with 3 products = 3 rows with the same Container, Load order and Pallet.',
    'Container: container no. (e.g. TCNU1234567). Leave the cells below empty to repeat the one above (merged cells are fine).',
    'Load order: 1 = loaded first, at the nose (front wall) of the container; the highest number is at the doors and comes out first.',
    'Pallet: the pallet no. as written on the pallet label (P1, 01, A-01 …). Also repeated downwards when left empty.',
    'UPC: the 12-digit barcode no. — keep it as text (this column is already set as text) so Excel does not turn it into 8.8E+11.',
    'SKU, Description, PO, Qty, Unit, Cartons, KG: as on the packing list. Pallet size / Pallet note: once per pallet is enough.',
    'Upload it on the file: P/L tab › Loading plan › "Upload Excel". It replaces the file\'s P/L lines; buyer, invoice no., HS code and price',
    'already on the file are kept for the same UPC / SKU. A PDF packing list can be uploaded as a document (PL) instead — it is read the same way.',
  ].forEach((t) => help.addRow([t]));
  return wb.xlsx.writeBuffer();
}

/** Rows of an uploaded loading-plan Excel → lines (container / order / pallet carried down empty cells). */
async function readXlsx(buffer) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets.find((w) => w.name.toLowerCase().includes('load')) || wb.worksheets[0];
  const text = (v) => { if (v == null) return ''; if (typeof v === 'object') v = v.text ?? v.result ?? (v.richText ? v.richText.map((r) => r.text).join('') : ''); return String(v).trim(); };
  let head = null; const map = {}; const lines = [];
  let carry = { c: '', seq: '', p: '' };
  ws.eachRow({ includeEmpty: false }, (row) => {
    const cells = []; row.eachCell({ includeEmpty: true }, (cell, k) => { cells[k] = text(cell.value); });
    if (!head) {
      cells.forEach((v, k) => { const col = COLS.find(([, , , re]) => re.test(v)); if (col && !(col[1] in map)) map[col[1]] = k; });
      if ('d' in map || 'upc' in map || 'sku' in map) head = true; else Object.keys(map).forEach((k) => delete map[k]);
      return;
    }
    const get = (k) => (k in map ? cells[map[k]] || '' : '');
    if (/^(TOTAL|합계)/i.test(cells.find(Boolean) || '')) return;
    for (const k of ['c', 'seq', 'p']) if (get(k)) carry[k] = get(k);
    if (!get('d') && !get('upc') && !get('sku')) return;
    const num = (k) => { const x = Number(String(get(k)).replace(/,/g, '')); return get(k) !== '' && Number.isFinite(x) ? x : null; };
    lines.push({ container_no: carry.c.toUpperCase().replace(/\s+/g, '') || null, seq: Number(carry.seq) || null, pallet_no: carry.p.toUpperCase().replace(/\s+/g, '') || null,
      upc: get('upc').replace(/\.0+$/, '').replace(/\s+/g, '') || null, sku: get('sku') || null, description: get('d') || get('sku') || get('upc'), po_no: get('po') || null,
      quantity: num('q'), unit: get('u') || null, packages: num('ct'), weight_kg: num('kg'), dims: get('dims') || null, note: get('note') || null });
  });
  if (!head) throw Object.assign(new Error('No header row found — the sheet needs at least a UPC, SKU or Description column (download the template)'), { status: 400, expose: true });
  return lines;
}

/**
 * Apply an uploaded loading plan: the file's P/L lines become the sheet's lines (buyer, invoice, HS code, price, CBM of
 * the same UPC / SKU are kept), pallets get the sheet's load order, size and note.
 */
async function importXlsx(shipmentId, buffer, { db = store.db, onlyCtns = null } = {}) {
  let lines = await readXlsx(buffer);
  let dropped = [];
  if (onlyCtns) ({ kept: lines, dropped } = require('./plCheck').keepOnly(lines, onlyCtns));
  if (!lines.length) throw Object.assign(new Error('No product rows in the sheet'), { status: 400, expose: true });
  const old = db.all('SELECT * FROM cargo_items WHERE shipment_id = ? ORDER BY id', shipmentId);
  const used = new Set();
  const match = (l) => old.find((o) => !used.has(o.id) && ((l.upc && o.upc === l.upc) || (l.sku && o.sku && o.sku.toUpperCase() === l.sku.toUpperCase())));
  db.tx(() => {
    db.run('DELETE FROM cargo_items WHERE shipment_id = ?', shipmentId);
    for (const l of lines) {
      const o = match(l) || {}; if (o.id) used.add(o.id);
      db.run(`INSERT INTO cargo_items (shipment_id, buyer, invoice_no, po_no, description, hs_code, quantity, unit, packages, weight_kg, cbm, unit_price, amount, upc, sku, pallet_no, container_no, doc_ids, source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'loadplan')`, shipmentId, o.buyer || null, o.invoice_no || null, l.po_no || o.po_no || null, l.description,
      o.hs_code || null, l.quantity ?? o.quantity ?? null, l.unit || o.unit || null, l.packages ?? o.packages ?? null, l.weight_kg ?? o.weight_kg ?? null, o.cbm ?? null,
      o.unit_price ?? null, o.amount ?? null, l.upc, l.sku, l.pallet_no, l.container_no, o.doc_ids || null);
    }
  });
  sync(shipmentId, { db });
  // Load order, size and note from the sheet (first row of each pallet that has them).
  const done = new Set();
  for (const l of lines) {
    if (!l.pallet_no) continue;
    const k = key(l.container_no || '', l.pallet_no);
    const sets = []; const vals = [];
    if (l.seq != null && !done.has(`${k}|seq`)) { sets.push('seq = ?'); vals.push(l.seq); done.add(`${k}|seq`); }
    if (l.dims && !done.has(`${k}|dims`)) { sets.push('dims = ?'); vals.push(l.dims); done.add(`${k}|dims`); }
    if (l.note && !done.has(`${k}|note`)) { sets.push('note = ?'); vals.push(l.note); done.add(`${k}|note`); }
    if (sets.length) db.run(`UPDATE pallets SET ${sets.join(', ')} WHERE shipment_id = ? AND container_no = ? AND pallet_no = ?`, ...vals, shipmentId, l.container_no || '', l.pallet_no);
  }
  // Containers named in the sheet but not on the file yet are added.
  for (const c of [...new Set(lines.map((l) => l.container_no).filter(Boolean))]) {
    if (!db.get('SELECT 1 FROM containers WHERE shipment_id = ? AND container_no = ?', shipmentId, c)) db.run('INSERT INTO containers (shipment_id, container_no) VALUES (?, ?)', shipmentId, c);
  }
  return { lines: lines.length, pallets: db.get('SELECT COUNT(*) AS n FROM pallets WHERE shipment_id = ?', shipmentId).n,
    dropped: dropped.length, foreign: [...new Set(dropped.map((l) => l.container_no))] };
}

module.exports = { sync, plan, move, update, reorder, toXlsx, template, readXlsx, importXlsx };
