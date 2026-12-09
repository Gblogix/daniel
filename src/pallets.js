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

/** Excel: one row per item, in loading order (container → pallet → line). */
async function toXlsx(s, { db = store.db } = {}) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Loading plan');
  ws.columns = [
    { header: 'Container', key: 'c', width: 16 }, { header: 'Load order', key: 'seq', width: 10 }, { header: 'Pallet', key: 'p', width: 12 },
    { header: 'SKU', key: 'sku', width: 18 }, { header: 'UPC', key: 'upc', width: 16 }, { header: 'Description', key: 'd', width: 44 },
    { header: 'PO', key: 'po', width: 14 }, { header: 'Qty', key: 'q', width: 10 }, { header: 'Unit', key: 'u', width: 8 },
    { header: 'Cartons', key: 'ct', width: 9 }, { header: 'KG', key: 'kg', width: 10 }, { header: 'Pallet size', key: 'dims', width: 16 },
  ];
  ws.getRow(1).font = { bold: true };
  const { containers } = plan(s.id, { db });
  for (const c of containers) {
    for (const p of c.pallets) for (const i of p.items) ws.addRow({ c: c.container_no, seq: p.seq, p: p.pallet_no, sku: i.sku, upc: i.upc, d: i.description, po: i.po_no, q: i.quantity, u: i.unit, ct: i.packages, kg: i.weight_kg, dims: p.dims });
    for (const i of c.loose) ws.addRow({ c: c.container_no, seq: null, p: i.pallet_no || '(not on a pallet)', sku: i.sku, upc: i.upc, d: i.description, po: i.po_no, q: i.quantity, u: i.unit, ct: i.packages, kg: i.weight_kg });
  }
  ws.getColumn('upc').numFmt = '@';
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return wb.xlsx.writeBuffer();
}

module.exports = { sync, plan, move, update, toXlsx };
