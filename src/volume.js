'use strict';
/**
 * Volume by customer, month or quarter: FCL containers (by size, TEU), LCL and air files.
 * A file counts in the month it arrived (ATA, else ETA, else ETD). Other / truck files are left out.
 */
const store = require('./db');

// ISO type codes too: 22G1 = 20', 42G1 = 40', 45G1 = 40'HC, L5G1 = 45'.
const SIZES = [
  { key: 'c20', label: "20'", teu: 1 },
  { key: 'c40hc', label: "40'HC", teu: 2 },
  { key: 'c40', label: "40'", teu: 2 },
  { key: 'c45', label: "45'", teu: 2.25 },
];
function sizeOf(t) {
  const v = String(t || '').toUpperCase().replace(/['’\s-]/g, '');
  if (!v) return null;
  if (/^(45|L5)/.test(v) && !/^45G/.test(v)) return SIZES[3];
  if (/HC|HQ|^4[05]G1|^45G/.test(v)) return SIZES[1];
  if (/^2/.test(v)) return SIZES[0];
  if (/^4/.test(v)) return SIZES[2];
  return null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const blank = () => ({ c20: 0, c40: 0, c40hc: 0, c45: 0, other: 0, ctns: 0, teu: 0, fcl: 0, lcl: 0, air: 0 });
function add(cell, x) { for (const k of Object.keys(cell)) cell[k] += x[k] || 0; }

/**
 * @param user   the viewer (customers only ever see their own files)
 * @param opts   { year, by: 'month'|'quarter', customerId }
 */
function report(user, { year, by = 'month', customerId } = {}, { db = store.db } = {}) {
  const y = /^\d{4}$/.test(String(year || '')) ? Number(year) : new Date().getFullYear();
  const per = by === 'quarter' ? 'quarter' : 'month';
  const labels = per === 'quarter' ? ['Q1', 'Q2', 'Q3', 'Q4'] : MONTHS;
  const periods = labels;
  const where = ["s.mode IN ('FCL', 'LCL', 'AIR')", 's.customer_id IS NOT NULL', "substr(COALESCE(s.ata, s.eta, s.etd), 1, 4) = ?"];
  const params = [String(y)];
  if (user.role === 'customer') { where.push('s.customer_id = ?'); params.push(user.company_id); } else if (!['admin', 'staff'].includes(user.role)) return null;
  else if (Number(customerId)) { where.push('s.customer_id = ?'); params.push(Number(customerId)); }
  const files = db.all(`SELECT s.id, s.mode, s.customer_id, c.name AS customer, COALESCE(s.ata, s.eta, s.etd) AS d FROM shipments s
    JOIN companies c ON c.id = s.customer_id WHERE ${where.join(' AND ')}`, ...params);
  const ids = files.map((f) => f.id);
  const ctns = ids.length ? db.all(`SELECT shipment_id, container_no, size_type FROM containers WHERE shipment_id IN (${ids.map(() => '?').join(',')})`, ...ids) : [];
  const byFile = new Map();
  for (const c of ctns) { if (!byFile.has(c.shipment_id)) byFile.set(c.shipment_id, []); byFile.get(c.shipment_id).push(c); }

  const customers = new Map();
  const total = { cells: periods.map(blank), sum: blank() };
  for (const f of files) {
    const m = Number(String(f.d).slice(5, 7));
    if (!m) continue;
    const pi = per === 'quarter' ? Math.floor((m - 1) / 3) : m - 1;
    const x = blank();
    if (f.mode === 'FCL') {
      x.fcl = 1;
      const seen = new Set();
      for (const c of byFile.get(f.id) || []) {
        const no = String(c.container_no || '').toUpperCase();
        if (no && seen.has(no)) continue; seen.add(no);
        const sz = sizeOf(c.size_type);
        x.ctns += 1;
        if (sz) { x[sz.key] += 1; x.teu += sz.teu; } else { x.other += 1; x.teu += 1; }
      }
    } else if (f.mode === 'LCL') x.lcl = 1;
    else x.air = 1;
    if (!customers.has(f.customer_id)) customers.set(f.customer_id, { id: f.customer_id, name: f.customer, cells: periods.map(blank), sum: blank() });
    const r = customers.get(f.customer_id);
    add(r.cells[pi], x); add(r.sum, x); add(total.cells[pi], x); add(total.sum, x);
  }
  const rows = [...customers.values()].sort((a, b) => b.sum.teu - a.sum.teu || b.sum.ctns - a.sum.ctns || (b.sum.lcl + b.sum.air) - (a.sum.lcl + a.sum.air) || a.name.localeCompare(b.name));
  return { year: y, by: per, labels, rows, total, sizes: SIZES };
}

/** Same report as an Excel workbook: one sheet per view (containers, TEU, detail). */
async function toXlsx(r) {
  const ExcelJS = require('exceljs');
  const wb = new ExcelJS.Workbook();
  const sheet = (name, pick) => {
    const ws = wb.addWorksheet(name);
    ws.addRow(['Customer', ...r.labels, 'Total']).font = { bold: true };
    for (const row of r.rows) ws.addRow([row.name, ...row.cells.map(pick), pick(row.sum)]);
    if (r.rows.length > 1) ws.addRow(['TOTAL', ...r.total.cells.map(pick), pick(r.total.sum)]).font = { bold: true };
    ws.columns.forEach((c, i) => { c.width = i ? 8 : 34; });
    ws.views = [{ state: 'frozen', xSplit: 1, ySplit: 1 }];
  };
  sheet('Containers', (c) => c.ctns);
  sheet('TEU', (c) => c.teu);
  const ws = wb.addWorksheet('Detail');
  ws.addRow(['Customer', r.by === 'quarter' ? 'Quarter' : 'Month', "20'", "40'", "40'HC", "45'", 'Other', 'Containers', 'TEU', 'FCL files', 'LCL files', 'Air files']).font = { bold: true };
  for (const row of r.rows) row.cells.forEach((c, i) => {
    if (c.ctns || c.lcl || c.air || c.fcl) ws.addRow([row.name, `${r.year} ${r.labels[i]}`, c.c20, c.c40, c.c40hc, c.c45, c.other, c.ctns, c.teu, c.fcl, c.lcl, c.air]);
  });
  ws.columns.forEach((c, i) => { c.width = i ? 10 : 34; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { report, toXlsx, sizeOf, SIZES };
