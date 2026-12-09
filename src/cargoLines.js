/**
 * P/L lines from several documents describe the same goods: the Excel may have UPC / SKU / pallet while the PDF has
 * the HS code, price or weight. A line is "the same" when its UPC (else SKU, else product name) agrees and nothing
 * that both sides give contradicts it (invoice no., PO, pallet, container, quantity); the two are then combined into
 * one line, each filling the other's blanks.
 */
const FIELDS = ['invoice_no', 'po_no', 'upc', 'sku', 'description', 'hs_code', 'quantity', 'unit', 'packages', 'weight_kg', 'cbm',
  'unit_price', 'amount', 'buyer', 'pallet_no', 'container_no'];

const empty = (v) => v == null || String(v).trim() === '';
const txt = (v) => String(v ?? '').trim().toUpperCase().replace(/[^A-Z0-9가-힣]+/g, '');
const num = (v) => { const x = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(x) ? x : null; };

/** Both sides give it and they differ → not the same line. */
function clash(a, b, k, numeric = false) {
  if (empty(a[k]) || empty(b[k])) return false;
  if (numeric) { const x = num(a[k]); const y = num(b[k]); return x == null || y == null ? txt(a[k]) !== txt(b[k]) : Math.abs(x - y) > 0.01; }
  return txt(a[k]) !== txt(b[k]);
}

function sameLine(a, b) {
  if (['invoice_no', 'po_no', 'pallet_no', 'container_no'].some((k) => clash(a, b, k)) || clash(a, b, 'quantity', true)) return false;
  if (!empty(a.upc) && !empty(b.upc)) return txt(a.upc) === txt(b.upc) && !clash(a, b, 'sku');
  if (!empty(a.sku) && !empty(b.sku)) return txt(a.sku) === txt(b.sku);
  const da = txt(a.description); const db = txt(b.description);
  if (!da || !db) return false;
  return da === db || (Math.min(da.length, db.length) >= 6 && (da.includes(db) || db.includes(da)));
}

/** Documents a line came from, as "12,15" — both lines' together. */
const unionIds = (a, b) => [...new Set(`${a ?? ''},${b ?? ''}`.split(',').map((x) => x.trim()).filter(Boolean))].join(',') || null;

/** Fill the blanks of `into` from `from` (and remember both lines' documents); returns `into`. */
function fill(into, from) {
  for (const k of FIELDS) if (empty(into[k]) && !empty(from[k])) into[k] = from[k];
  const ids = unionIds(into.doc_ids, from.doc_ids);
  if (ids) into.doc_ids = ids;
  return into;
}

/**
 * Lines of several documents → one list. Lines of one document never merge with each other (two identical lines on
 * one list are two lines); a line of a later document joins the first unmatched line it agrees with.
 */
function combine(lists) {
  const out = []; let joined = 0;
  for (const list of lists) {
    const used = new Set();
    for (const line of list || []) {
      const k = out.findIndex((m, idx) => !used.has(idx) && sameLine(m, line));
      if (k >= 0) { fill(out[k], line); used.add(k); joined++; } else { out.push({ ...line }); used.add(out.length - 1); }
    }
  }
  return { lines: out, joined };
}

/**
 * Lines already on a file + lines of a newly uploaded document. The new document's lines replace those of the same
 * invoice (all lines when it names none) — a re-issued P/L wins — but each keeps the details only the matching old
 * line had (the PDF uploaded after the Excel keeps the Excel's UPC / pallet, and the other way round).
 */
function mergeIntoFile(existing, incoming) {
  if (!incoming.length) return existing;
  const inv = new Set(incoming.map((i) => txt(i.invoice_no)).filter(Boolean));
  const inScope = (i) => !inv.size || (i.invoice_no && inv.has(txt(i.invoice_no)));
  const scope = existing.filter(inScope);
  const others = existing.filter((i) => !inScope(i));
  const used = new Set();
  const lines = incoming.map((n) => {
    const k = scope.findIndex((o, idx) => !used.has(idx) && sameLine(n, o));
    if (k >= 0) { used.add(k); return fill({ ...n }, scope[k]); }
    return { ...n };
  });
  return [...others, ...lines];
}

module.exports = { FIELDS, sameLine, fill, combine, mergeIntoFile, unionIds };
