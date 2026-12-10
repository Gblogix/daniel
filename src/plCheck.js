'use strict';
// Before a P/L goes onto a file: does it name the B/L's containers, and does it count the B/L's pallets?
// Returns plain-English warnings; staff see them once and import anyway on OK.

const PALLET_UNIT = /^(PLTS?|PALLETS?|PALETTES?|SKIDS?|PLT\(S\)|PL)$/i;
const norm = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const isCtn = (c) => /^[A-Z]{4}\d{7}$/.test(norm(c));

/** Pallets the B/L (file) declares: the Pallets box, else the packages when counted in pallets. */
function blPallets(s) {
  if (Number(s.pallets) > 0) return Number(s.pallets);
  if (Number(s.packages) > 0 && PALLET_UNIT.test(String(s.package_unit || '').trim())) return Number(s.packages);
  return null;
}

/** Pallets on the P/L: distinct (container, pallet no.); else the P/L's own total when its unit is pallets. */
function plPallets(lines, docs = []) {
  const keys = new Set(lines.filter((l) => l.pallet_no).map((l) => `${norm(l.container_no)}|${norm(l.pallet_no)}`));
  if (keys.size) return keys.size;
  const sum = docs.filter((d) => Number(d.packages) > 0 && PALLET_UNIT.test(String(d.package_unit || '').trim())).reduce((a, d) => a + Number(d.packages), 0);
  return sum || null;
}

/**
 * @param bl    { containers: [container_no…], pallets: n|null }
 * @param pl    { lines: [{container_no, pallet_no}], containers: [extra container nos. read off the P/L header], pallets?: n }
 */
function compare(bl, pl) {
  const warnings = [];
  const blCtns = [...new Set((bl.containers || []).map(norm).filter(Boolean))];
  // The P/L's container column; container nos. read off its header text only when the lines name none.
  let plCtns = [...new Set((pl.lines || []).map((l) => norm(l.container_no)).filter(isCtn))];
  if (!plCtns.length) plCtns = [...new Set((pl.containers || []).map(norm).filter(isCtn))];
  if (blCtns.length && plCtns.length) {
    const notOnBl = plCtns.filter((c) => !blCtns.includes(c));
    const notOnPl = blCtns.filter((c) => !plCtns.includes(c));
    if (notOnBl.length) warnings.push(`Container mismatch — the P/L has ${notOnBl.join(', ')}, which is not on the B/L (B/L: ${blCtns.join(', ')})`);
    else if (notOnPl.length) warnings.push(`The P/L does not list ${notOnPl.join(', ')} from the B/L (P/L: ${plCtns.join(', ')})`);
  }
  const plCount = pl.pallets ?? plPallets(pl.lines || []);
  if (bl.pallets && plCount && bl.pallets !== plCount) warnings.push(`Pallet count mismatch — P/L ${plCount} pallet(s) vs B/L ${bl.pallets} pallet(s)`);
  return warnings;
}

/** The file's side of the check. */
function blOf(s) {
  return { containers: (s.containers || []).map((c) => c.container_no), pallets: blPallets(s) };
}

/** Only the lines of the given containers (lines with no container no. stay: they cannot be told apart). */
function keepOnly(lines, ctns) {
  const ok = new Set([].concat(ctns || []).map(norm).filter(Boolean));
  const kept = []; const dropped = [];
  for (const l of lines) (!norm(l.container_no) || ok.has(norm(l.container_no)) ? kept : dropped).push(l);
  return { kept, dropped };
}
/** "TCNU1,TCNU2" from a form → container nos. (null when not given). */
const parseList = (v) => (v ? String(v).split(/[,;\n]+/).map(norm).filter(isCtn) : null);

/** The check page's answer: warnings, plus what "only the B/L's containers" would keep. */
function summary(bl, pl, incoming) {
  const warnings = compare(bl, pl);
  const blCtns = [...new Set((bl.containers || []).map(norm).filter(Boolean))];
  // No container column on the P/L lines: the containers come from its header text, so the lines cannot be split —
  // the whole P/L is for those containers.
  if (blCtns.length && !(incoming || []).some((l) => isCtn(norm(l.container_no)))) {
    const hdr = [...new Set((pl.containers || []).map(norm).filter(isCtn))];
    const foreign = hdr.filter((c) => !blCtns.includes(c));
    return foreign.length ? { warnings, whole: { containers: hdr, foreign, all: foreign.length === hdr.length, lines: (incoming || []).length } } : { warnings };
  }
  const { kept, dropped } = keepOnly(incoming, blCtns);
  if (!blCtns.length || !dropped.length) return { warnings };
  const keptAll = keepOnly(pl.lines || [], blCtns).kept;
  return { warnings, only: { containers: blCtns, foreign: [...new Set(dropped.map((l) => norm(l.container_no)))], kept: kept.length, dropped: dropped.length,
    pallets: plPallets(keptAll), blPallets: bl.pallets || null } };
}

module.exports = { compare, blOf, blPallets, plPallets, keepOnly, parseList, summary, norm, PALLET_UNIT };
