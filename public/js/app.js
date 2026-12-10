// ---------- keyboard shortcuts (the list is under ⌨ in the top bar) ----------
// The physical key decides (e.code), so they also work with the Korean keyboard in 한글 mode (Ctrl+ㅂ / Ctrl+ㄴ).
const gbKey = (e, letter) => (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey
  && (e.code === `Key${letter.toUpperCase()}` || String(e.key).toLowerCase() === letter);

// Ctrl+S: save what is on screen — the form being typed in, else the page's Save button. Never the browser's
// "Save page as…" box.
const SAVE_WORDS = /\b(save|create|book|apply|update|confirm|add)\b/i; // a form you are typing in
const MAIN_SAVE = /\b(save|create|book)\b/i; // nothing selected: the page's own Save button only
window.gbSave = () => {
  const buttons = (f, words) => {
    if (!f || (f.getAttribute('method') || '').toLowerCase() !== 'post') return [];
    return [...f.querySelectorAll('button:not([type=button]), input[type=submit]')]
      .filter((b) => !b.disabled && !b.classList.contains('danger') && !b.hasAttribute('formaction') && words.test(b.textContent || b.value || '') && b.offsetParent !== null);
  };
  const here = document.activeElement?.closest?.('form');
  const inForm = here && (here.querySelector('.save-bar .btn') || buttons(here, SAVE_WORDS)[0]);
  if (inForm) { inForm.click(); return true; }
  const bar = document.querySelector('.save-bar .btn:not([disabled])');
  if (bar) { bar.click(); return true; }
  // Only when the page has exactly one Save / Create / Book button — never a random "Add" (a task, a memo…).
  const all = [...document.querySelectorAll('form')].flatMap((f) => buttons(f, MAIN_SAVE));
  if (all.length === 1) { all[0].click(); return true; }
  return false;
};
window.addEventListener('keydown', (e) => {
  if (!gbKey(e, 's')) return;
  e.preventDefault();
  if (!window.gbSave()) { try { window.top.gbToast?.('Ctrl+S — nothing to save on this screen'); } catch (err) { /* not in the workspace */ } }
}, true);

// Tell the ⌨ box which keys reach the page (diagnosis when a shortcut seems dead).
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey || e.altKey || e.key === '/')) return;
  try { window.top.gbKeySeen?.(e, 'in the page'); } catch (err) { /* not in the workspace */ }
}, true);

// Alt+S: save, then close this tab — only once the save came back fine (an error keeps the tab open to read it).
const gbAlt = (e, letter) => e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === `Key${letter.toUpperCase()}` || String(e.key).toLowerCase() === letter);
window.gbSaveAndClose = () => {
  let frame = null;
  try { frame = window.top !== window && window.top.gbCloseFrame ? window.frameElement : null; } catch (err) { frame = null; }
  const pc = frame ? { frame, at: Date.now() } : null;
  if (pc) {
    window.top.gbPendingClose = pc;
    // Nothing loaded (a box the browser refused, a duplicate-invoice question left open): forget it, so a later
    // ordinary save does not close the tab.
    setTimeout(() => { try { if (window.top.gbPendingClose === pc) window.top.gbPendingClose = null; } catch (err) { /* gone */ } }, 15000);
  }
  if (window.gbSave()) return true;
  if (frame) window.top.gbPendingClose = null;
  try { window.top.gbToast?.('Alt+S — nothing to save on this screen'); } catch (err) { /* not in the workspace */ }
  return false;
};
window.addEventListener('keydown', (e) => {
  if (!gbAlt(e, 's')) return;
  e.preventDefault();
  window.gbSaveAndClose();
}, true);
// The page after an Alt+S save: close the tab when it says saved.
try {
  const pc = window.top !== window && window.top.gbPendingClose;
  if (pc && pc.frame === window.frameElement) {
    window.top.gbPendingClose = null;
    const ok = document.querySelector('.flash.ok') && !document.querySelector('.flash.err');
    if (ok && Date.now() - pc.at < 120000) { window.gbDirty = false; setTimeout(() => window.top.gbCloseFrame(window.frameElement, 'Saved and closed'), 500); }
    else window.top.gbToast?.('Not closed — the save needs a look (see the message)');
  }
} catch (err) { /* not in the workspace */ }

// Ctrl+Q inside a page: close its workspace tab.
window.addEventListener('keydown', (e) => {
  const altW = e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.code === 'KeyW' || String(e.key).toLowerCase() === 'w');
  if (!gbKey(e, 'q') && !altW) return;
  try { if (window.top !== window && window.top.gbCloseTab) { e.preventDefault(); window.top.gbCloseTab(); } } catch (err) { /* not in the workspace */ }
}, true);

// "/" inside a page: jump to the workspace search box.
window.addEventListener('keydown', (e) => {
  if ((e.key !== '/' && e.code !== 'Slash') || e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || e.target.isContentEditable) return;
  try { if (window.top !== window && window.top.gbFocusSearch) { e.preventDefault(); window.top.gbFocusSearch(); } } catch (err) { /* not in the workspace */ }
}, true);

// Small progressive enhancements: add/remove rows in line tables, confirm buttons.
document.addEventListener('click', (e) => {
  const add = e.target.closest('[data-add-row]');
  if (add) {
    const table = document.querySelector(`table[data-lines="${add.dataset.addRow}"] tbody`);
    const row = table.rows[table.rows.length - 1].cloneNode(true);
    row.querySelectorAll('input').forEach((i) => { i.value = ''; });
    table.appendChild(row);
    row.querySelector('input').focus();
  }
  const rm = e.target.closest('[data-remove-row]');
  if (rm) {
    const tbody = rm.closest('tbody');
    const tr = rm.closest('tr');
    if (tbody.rows.length > 1) tr.remove();
    else tr.querySelectorAll('input').forEach((i) => { i.value = ''; });
  }
  const confirmEl = e.target.closest('[data-confirm]');
  if (confirmEl && !window.confirm(confirmEl.dataset.confirm)) e.preventDefault();
});

// KG → LBS and CBM → FT³: the imperial boxes are read-only and follow the metric ones.
const CONV = { lbs: 2.20462, 'ft³': 35.3147 };
document.addEventListener('input', (e) => {
  const el = e.target;
  if (!el.name) return;
  const scope = el.closest('tr') || el.closest('fieldset') || el.form || document;
  const other = scope.querySelector(`[data-conv-of="${el.name}"]`);
  if (!other) return;
  const v = el.value.trim() === '' ? NaN : Number(el.value.replace(/,/g, ''));
  other.value = Number.isNaN(v) ? '' : Math.round(v * CONV[other.dataset.conv] * 100) / 100;
});

// Quick accounting entry on the shipment page: pick the usual party for the chosen type.
document.querySelectorAll('[data-kind-select]').forEach((sel) => {
  const party = sel.form.querySelector('select[name="company_id"]');
  const apply = () => { const id = sel.dataset[sel.value.toLowerCase()]; if (id) party.value = id; };
  sel.addEventListener('change', apply);
  apply();
});

// Checkbox settlement: live total of the checked items.
document.querySelectorAll('form[data-settle]').forEach((form) => {
  const out = form.querySelector('[data-settle-total]');
  const calc = () => {
    let t = 0;
    form.querySelectorAll('input[name="invoice_ids"]:checked').forEach((cb) => {
      const amt = form.querySelector(`input[name="amt_${cb.value}"]`);
      t += Number(String(amt ? amt.value : cb.dataset.balance).replace(/,/g, '')) * Number(cb.dataset.sign || 1) || 0;
    });
    out.textContent = t.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  form.addEventListener('input', calc);
  form.addEventListener('change', calc);
  form.querySelectorAll('[data-check-all]').forEach((all) => all.addEventListener('change', () => {
    form.querySelectorAll(`input[name="invoice_ids"][data-group="${all.dataset.checkAll}"]`).forEach((cb) => { cb.checked = all.checked; });
    calc();
  }));
  calc();
});

// Inside the workspace, detail pages open in their own tab (like OPUS): shipment, invoice, party / agent statement.
if (document.documentElement.classList.contains('embedded') && window.top.gbOpenTab) {
  const DETAIL = /^\/(shipments\/(\d+|new)|masters\/(\d+|new)|invoices\/(\d+|new)|billing\/(parties|agents)\/\d+|billing\/profit|history)(?:[?#]|$)/;
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[href]');
    if (!a || a.target || a.hasAttribute('download') || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    const here = location.pathname + location.search;
    const path = url.pathname + url.search;
    if (path === here) return; // in-page anchors
    // The Main tab stays the dashboard: whatever it links to opens in its own tab.
    let home = false;
    try { home = window.frameElement && window.frameElement.dataset.home === '1'; } catch (err) { home = false; }
    if (home && url.pathname !== '/dashboard' && !/\.xlsx|\.pdf|format=|\/logout/.test(path)) {
      e.preventDefault();
      window.top.gbOpenTab(path + url.hash, a.textContent.trim().replace(/\s+/g, ' ').slice(0, 40));
      return;
    }
    if (DETAIL.test(url.pathname + url.search) && !/\/preview|\.xlsx|format=/.test(path)) {
      e.preventDefault();
      window.top.gbOpenTab(path + url.hash, a.textContent.trim().slice(0, 40));
    }
  });
}

// Permissions matrix: header checkbox checks / unchecks the whole column.
document.querySelectorAll('input[data-col]').forEach((all) => {
  const boxes = () => [...document.querySelectorAll(`input[data-perm="${all.dataset.col}"]:not(:disabled)`)];
  all.checked = boxes().length > 0 && boxes().every((b) => b.checked);
  all.addEventListener('change', () => boxes().forEach((b) => { b.checked = all.checked; }));
});

// Vendor bill booking: live sum of lines vs the invoice total.
document.querySelectorAll('form[data-bill]').forEach((form) => {
  const sumEl = form.querySelector('[data-sum]'); const diffEl = form.querySelector('[data-diff]');
  let total = Number(form.querySelector('[data-total]').dataset.total);
  form.querySelector('[data-flip-sides]')?.addEventListener('click', () => {
    form.querySelectorAll('select[name="l_side"]').forEach((sel) => { sel.value = sel.value === 'CREDIT' ? 'DEBIT' : 'CREDIT'; });
    if (Number.isFinite(total)) total = -total;
    const tEl = form.querySelector('[data-total]');
    if (tEl.dataset.total !== '') tEl.textContent = total.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    calc();
  });
  const calc = () => {
    let s = 0;
    form.querySelectorAll('tbody tr').forEach((tr) => {
      const g = (n) => Number(String(tr.querySelector(`[name="${n}"]`).value || '').replace(/,/g, ''));
      const a = tr.querySelector('[name="l_amount"]').value.trim() ? g('l_amount') : g('l_rate') * (g('l_qty') || 1);
      // Debit / credit note: credit lines count against the debit lines.
      const credit = form.classList.contains('is-note') && tr.querySelector('[name="l_side"]')?.value === 'CREDIT';
      if (Number.isFinite(a)) s += credit ? -a : a;
    });
    sumEl.textContent = s.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const dir = form.querySelector('[data-note-dir]');
    if (dir) dir.textContent = !s ? '' : s > 0 ? '→ agent owes us' : '→ we owe the agent';
    const diff = Number.isFinite(total) && form.querySelector('[data-total]').dataset.total !== '' ? Math.round((s - total) * 100) / 100 : 0;
    diffEl.textContent = diff ? `Difference ${diff > 0 ? '+' : ''}${diff.toFixed(2)}` : '';
  };
  form.addEventListener('input', calc); form.addEventListener('click', () => setTimeout(calc)); calc();
  const kind = form.querySelector('[data-doc-kind]');
  kind?.addEventListener('change', () => { form.classList.toggle('is-note', kind.value === 'DN'); calc(); });
  form.addEventListener('change', calc);
});

// Inside a workspace tab: saving anything refreshes the bell ("/" for search is at the top of this file).
if (document.documentElement.classList.contains('embedded') && window.top.gbRefreshBell) window.top.gbRefreshBell();

// Drag & drop upload: drop a PDF / image — or the whole Outlook email (.msg / .eml) — onto any upload form marked
// data-drop. data-autosubmit sends it right away; data-drop-page also catches drops and Ctrl+V paste anywhere on the page.
(() => {
  const zones = [...document.querySelectorAll('form[data-drop]')];
  if (!zones.length) return;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  const put = (form, list) => {
    const input = form.querySelector('input[type=file]');
    if (!list || !list.length || !input) return;
    const dt = new DataTransfer();
    [...list].forEach((f) => dt.items.add(f));
    input.files = dt.files;
    const note = form.querySelector('[data-drop-files]');
    if (note) note.textContent = [...dt.files].map((f) => f.name).join(', ');
    if (form.dataset.autosubmit !== undefined) {
      form.classList.add('busy');
      if (note) note.textContent = `Reading ${dt.files.length} file(s)… ${note.textContent}`;
      form.submit();
    }
  };
  const pageZone = zones.find((f) => f.dataset.dropPage !== undefined);
  zones.forEach((form) => {
    const input = form.querySelector('input[type=file]');
    input?.addEventListener('change', () => {
      const note = form.querySelector('[data-drop-files]');
      if (note) note.textContent = [...input.files].map((f) => f.name).join(', ');
      if (form.dataset.autosubmit !== undefined && input.files.length) { form.classList.add('busy'); form.submit(); }
    });
    form.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); form.classList.add('over'); });
    form.addEventListener('dragleave', (e) => { if (!form.contains(e.relatedTarget)) form.classList.remove('over'); });
    form.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); form.classList.remove('over'); put(form, e.dataTransfer.files); });
  });
  // Never let a missed drop open the PDF in place of the page.
  document.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (pageZone) { pageZone.classList.add('over'); e.dataTransfer.dropEffect = 'copy'; } else e.dataTransfer.dropEffect = 'none';
  });
  document.addEventListener('dragleave', (e) => { if (pageZone && !e.relatedTarget) pageZone.classList.remove('over'); });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (pageZone) { pageZone.classList.remove('over'); put(pageZone, e.dataTransfer.files); }
  });
  if (pageZone) {
    document.addEventListener('paste', (e) => {
      if (e.target.closest?.('input:not([type=file]), textarea')) return;
      const files = e.clipboardData?.files;
      if (files && files.length) { e.preventDefault(); put(pageZone, files); }
    });
  }
})();

// Mode "Other" (non-shipment invoices): only the file name, customer, PIC and notes apply.
document.querySelectorAll('select[name="mode"]').forEach((sel) => {
  const form = sel.form;
  const apply = () => {
    const misc = sel.value === 'OTHER';
    form.querySelectorAll('[data-ship-only]').forEach((el) => { el.hidden = misc; });
    form.querySelectorAll('[data-misc-only]').forEach((el) => { el.hidden = !misc; });
    form.querySelectorAll('[data-air-only]').forEach((el) => { el.hidden = misc || sel.value !== 'AIR'; });
    form.querySelectorAll('[data-ocean-only]').forEach((el) => { el.hidden = misc || sel.value === 'AIR'; });
    form.querySelectorAll('[data-fcl-only]').forEach((el) => { el.hidden = misc || sel.value !== 'FCL'; });
  };
  sel.addEventListener('change', apply);
});

// ---------- type-ahead: a list of suggestions under the box while typing (↑ ↓ Enter, or click) ----------
function gbSuggestBox(input, source, pick) {
  const list = document.createElement('div');
  list.className = 'sugg'; list.hidden = true; list.setAttribute('role', 'listbox');
  document.body.appendChild(list);
  let items = []; let at = -1; let timer = null; let seq = 0;
  const place = () => {
    const r = input.getBoundingClientRect();
    const up = r.bottom + Math.min(list.offsetHeight || 260, 300) > window.innerHeight && r.top > 260; // no room below: open upwards
    Object.assign(list.style, { left: `${r.left + window.scrollX}px`, minWidth: `${Math.max(r.width, 220)}px`,
      top: up ? 'auto' : `${r.bottom + window.scrollY + 2}px`, bottom: up ? `${document.documentElement.clientHeight - r.top - window.scrollY + 2}px` : 'auto' });
  };
  const hide = () => { list.hidden = true; at = -1; };
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const mark = (label, q) => {
    const i = q ? label.toLowerCase().indexOf(q.toLowerCase()) : -1;
    return i < 0 ? esc(label) : `${esc(label.slice(0, i))}<b>${esc(label.slice(i, i + q.length))}</b>${esc(label.slice(i + q.length))}`;
  };
  const draw = (q) => {
    if (!items.length) { hide(); return; }
    list.innerHTML = items.map((it, i) => `<div class="sugg-item${i === at ? ' on' : ''}" data-i="${i}" role="option"><span>${mark(it.label, q)}</span>${it.sub ? `<span class="sugg-sub">${esc(it.sub)}</span>` : ''}</div>`).join('');
    list.hidden = false; place();
  };
  const run = () => {
    const q = input.value.trim(); const my = ++seq;
    Promise.resolve(source(q)).then((res) => { if (my !== seq || document.activeElement !== input) return; items = res || []; at = -1; draw(q); }).catch(() => {});
  };
  input.setAttribute('autocomplete', 'off');
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 140); });
  input.addEventListener('focus', () => { if (input.dataset.suggestOnFocus !== undefined) run(); });
  input.addEventListener('click', () => { if (input.dataset.suggestOnFocus !== undefined && list.hidden) run(); });
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { at = Math.min(items.length - 1, at + 1); draw(input.value.trim()); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { at = Math.max(0, at - 1); draw(input.value.trim()); e.preventDefault(); }
    else if (e.key === 'Enter' && (at >= 0 || items.length === 1)) { e.preventDefault(); pick(items[Math.max(at, 0)]); hide(); }
    else if (e.key === 'Escape' || e.key === 'Tab') hide();
  });
  list.addEventListener('mousedown', (e) => { const el = e.target.closest('[data-i]'); if (!el) return; e.preventDefault(); pick(items[Number(el.dataset.i)]); hide(); });
  input.addEventListener('blur', () => setTimeout(hide, 120));
  window.addEventListener('resize', () => { if (!list.hidden) place(); });
}

// Drop-downs with many choices (parties, users…): type a few letters, pick from the suggestions.
document.querySelectorAll('select[data-party-search], select:not([multiple])').forEach((sel) => {
  const opts = () => [...sel.querySelectorAll('option')].filter((o) => o.value && !o.disabled);
  if (sel.dataset.partySearch === undefined && (opts().length < 12 || sel.closest('table, .filters, .bulkbar, .tools-menu, .filebar'))) return;
  if (sel.previousElementSibling?.classList.contains('party-search')) return;
  // In the file form the box IS the drop-down (one line instead of two): it shows the chosen name, a click lists
  // everything, typing filters. Elsewhere it sits above the drop-down as a search helper.
  const compact = Boolean(sel.closest('.fileform'));
  const box = document.createElement('input');
  box.type = compact ? 'text' : 'search'; box.className = `party-search${compact ? ' combo' : ''}`;
  box.placeholder = compact ? '— type or pick —' : sel.dataset.partySearch !== undefined ? 'Type to find a party…' : 'Type to search…';
  sel.parentNode.insertBefore(box, sel);
  const chosen = () => { const o = sel.selectedOptions[0]; return o && o.value ? o.textContent.trim() : ''; };
  if (compact) {
    sel.classList.add('combo-hidden'); sel.tabIndex = -1;
    if (sel.id) { box.id = `${sel.id}_q`; const lab = sel.closest('.field')?.querySelector(`label[for="${sel.id}"]`); if (lab) lab.htmlFor = box.id; }
    box.value = chosen(); box.dataset.suggestOnFocus = '';
    box.addEventListener('focus', () => box.select());
    box.addEventListener('blur', () => setTimeout(() => {
      if (!box.value.trim() && sel.value) { sel.value = ''; sel.dispatchEvent(new Event('change', { bubbles: true })); }
      box.value = chosen();
    }, 160));
    sel.addEventListener('change', () => { if (document.activeElement !== box) box.value = chosen(); });
  }
  // A name typed in the box but not picked from the list: on Save, pick the matching party instead of the browser
  // silently refusing the form ("Please select an item" on the drop-down below the box).
  if (sel.form && !sel.dataset.typedPick) {
    sel.dataset.typedPick = '1';
    sel.form.addEventListener('click', (e) => {
      if (!e.target.closest?.('button:not([type=button]), input[type=submit]') || sel.value) return;
      const t = box.value.trim().toLowerCase();
      if (!t) return;
      const all = opts();
      const hit = all.find((o) => o.textContent.trim().toLowerCase() === t)
        || ((m) => (m.length === 1 ? m[0] : null))(all.filter((o) => o.textContent.trim().toLowerCase().startsWith(t)))
        || ((m) => (m.length === 1 ? m[0] : null))(all.filter((o) => o.textContent.trim().toLowerCase().includes(t)));
      if (hit) { sel.value = hit.value; sel.dispatchEvent(new Event('change', { bubbles: true })); if (compact) box.value = chosen(); }
    }, true);
    sel.addEventListener('invalid', () => { box.classList.add('missing-pick'); box.focus(); setTimeout(() => box.classList.remove('missing-pick'), 2500); });
  }
  gbSuggestBox(box, (q) => {
    const typed = compact && q === chosen() ? '' : q; // focusing a filled box lists everything
    if (!typed && !compact) return [];
    const ql = typed.toLowerCase();
    const hits = opts().map((o) => ({ o, t: o.textContent.trim(), g: o.parentElement.tagName === 'OPTGROUP' ? o.parentElement.label : '' }))
      .filter((x) => !ql || x.t.toLowerCase().includes(ql));
    if (ql) hits.sort((a, b) => Number(!a.t.toLowerCase().startsWith(ql)) - Number(!b.t.toLowerCase().startsWith(ql)));
    const out = hits.slice(0, ql ? 12 : 80).map((x) => ({ label: x.t, sub: x.g, value: x.o.value }));
    // A new delivery location (etc.): offered when the name typed is not on the list exactly.
    if (sel.dataset.newPartyType && typed.trim().length >= 2 && !hits.some((x) => x.t.toLowerCase() === ql.trim())) {
      out.push({ label: `＋ Add "${typed.trim()}" as a new ${sel.dataset.newPartyType === 'delivery' ? 'delivery location' : 'party'}`, sub: 'saved to Parties', add: typed.trim() });
    }
    return out;
  }, async (it) => {
    if (it.add) {
      const csrf = sel.form?.querySelector('input[name=_csrf]')?.value || document.querySelector('input[name=_csrf]')?.value || '';
      try {
        const r = await fetch('/parties/quick-add', { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ _csrf: csrf, name: it.add, type: sel.dataset.newPartyType }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.id) throw new Error(j.error || `error ${r.status}`);
        if (!sel.querySelector(`option[value="${j.id}"]`)) { const o = new Option(j.name, j.id); sel.insertBefore(o, sel.querySelector('optgroup') || null); }
        it = { value: String(j.id), label: j.name };
        (window.gbToast || window.parent?.gbToast)?.(j.existed ? `"${j.name}" was already on Parties — picked it` : `"${j.name}" added to Parties — Save the file to keep it`);
      } catch (err) { window.alert(`Could not add "${it.add}": ${err.message}`); return; }
    }
    sel.value = it.value; box.value = compact ? it.label : '';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    (compact ? box : sel).classList.add('just-picked'); setTimeout(() => (compact ? box : sel).classList.remove('just-picked'), 900);
  });
});

// Text fields: values used on earlier files (port, vessel, carrier, commodity, address, charge names…).
(() => {
  const meta = document.querySelector('meta[name="gb-suggest"]');
  if (!meta) return;
  const fields = new Set(meta.content.split(','));
  const cache = new Map();
  const attach = (input) => {
    if (input.dataset.sugg || input.dataset.partyLookup !== undefined || input.dataset.locationLookup !== undefined || input.dataset.locationFirms !== undefined || !fields.has(input.name) || !/^(text|search|)$/.test(input.type || '')) return;
    input.dataset.sugg = '1';
    const dl = input.getAttribute('list') && document.getElementById(input.getAttribute('list'));
    if (dl) input.removeAttribute('list'); // our list replaces the browser's (its values are merged in below)
    // A fixed list (charge items): the whole list opens on click, like a drop-down; typing filters by name or code.
    if (dl) input.dataset.suggestOnFocus = '';
    const fixed = dl ? [...dl.options].map((o) => ({ label: o.value, sub: o.label && o.label !== o.value ? o.label : '' })) : [];
    gbSuggestBox(input, async (q) => {
      const ql = q.toLowerCase();
      const local = fixed.filter((it) => !ql || it.label.toLowerCase().includes(ql) || it.sub.toLowerCase().includes(ql));
      if (q.length < 2 && !dl) return [];
      // Fixed lists also show items typed on earlier invoices (not in the list) — at the top, so they are seen on click.
      const key = `${input.name}|${ql}`;
      if (!cache.has(key)) cache.set(key, fetch(`/suggest.json?f=${encodeURIComponent(input.name)}&q=${encodeURIComponent(q)}${dl ? '&all=1' : ''}`).then((r) => r.json()).catch(() => []));
      const server = (await cache.get(key)).filter((v) => !fixed.some((it) => it.label.toLowerCase() === String(v).toLowerCase())).map((v) => ({ label: v, sub: 'used before' }));
      return dl ? [...server, ...local].filter((it) => it.label !== q).slice(0, 80) : [...local, ...server].filter((it) => it.label !== q).slice(0, 8);
    }, (it) => { input.value = it.label; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  document.querySelectorAll('input[name]').forEach(attach);
  // Rows added later (+ Line, + Container): attach when first focused.
  document.addEventListener('focusin', (e) => { if (e.target.matches?.('input[name]')) attach(e.target); });
})();

// "＋ New … from documents": show the editable name / address only while that option is picked.
document.querySelectorAll('select[data-new-party]').forEach((sel) => {
  const box = sel.closest('.field').querySelector('[data-new-party-box]');
  if (!box) return;
  const apply = () => { box.hidden = sel.value !== 'new'; };
  sel.addEventListener('change', apply);
  apply();
});

// Parties: read a dropped B/L / invoice / email and fill the "Add party" form from the party picked.
document.querySelectorAll('[data-party-reader]').forEach((zone) => {
  const form = document.getElementById('party-form');
  const out = zone.querySelector('[data-party-results]');
  const input = zone.querySelector('input[type=file]');
  const ROLE = { letterhead: 'Issuer (letterhead)', shipper: 'Shipper', consignee: 'Consignee', notify: 'Notify party', bill_to: 'Bill to' };
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const set = (name, v) => { const el = form.querySelector(`[name="${name}"]`); if (el && v) el.value = v; };
  const read = async (files) => {
    if (!files.length) return;
    const fd = new FormData();
    [...files].forEach((f) => fd.append('files', f));
    out.innerHTML = '<p class="small muted">Reading…</p>';
    zone.classList.add('busy');
    try {
      const r = await fetch(`/companies/read?_csrf=${encodeURIComponent(zone.dataset.csrf)}`, { method: 'POST', body: fd }).then((x) => x.json());
      if (!r.parties.length) { out.innerHTML = '<p class="small muted">No company names found — type them in the form.</p>'; return; }
      out.innerHTML = r.parties.map((p, i) => `<div class="party-cand">
        <div><span class="badge">${ROLE[p.role] || p.role}</span> <b>${esc(p.name)}</b>${p.address ? `<br><span class="small muted">${esc(p.address).replace(/\n/g, ', ')}</span>` : ''}${p.email ? `<br><span class="small">${esc(p.email)}</span>` : ''}</div>
        ${p.match ? `<a class="btn secondary small" href="/companies/${p.match.id}">Already on Parties — edit</a>` : `<button type="button" class="btn small" data-i="${i}">Use →</button>`}</div>`).join('');
      out.querySelectorAll('button[data-i]').forEach((b) => b.addEventListener('click', () => {
        const p = r.parties[Number(b.dataset.i)];
        set('name', p.name); set('address', p.address); set('country', p.country); set('phone', p.phone); set('emails', p.email);
        if (p.email && ['customer', 'agent'].includes(p.suggest)) set('billing_emails', p.email);
        set('type', p.suggest);
        form.scrollIntoView({ behavior: 'smooth', block: 'start' });
        form.querySelector('[name="name"]').focus();
      }));
    } catch (e) { out.innerHTML = `<p class="small late">Could not read the document (${esc(e.message)})</p>`; } finally { zone.classList.remove('busy'); }
  };
  input.addEventListener('change', () => read(input.files));
  zone.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', (e) => { if (!zone.contains(e.relatedTarget)) zone.classList.remove('over'); });
  zone.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); zone.classList.remove('over'); read(e.dataTransfer.files); });
});

// P/L: show one final buyer's lines (Target / Nordstrom …) or all.
document.querySelectorAll('[data-buyer-filter]').forEach((bar) => {
  const table = bar.parentNode.querySelector('table[data-lines="item"]');
  bar.addEventListener('click', (e) => {
    const chip = e.target.closest('.buyer-chip');
    if (!chip) return;
    bar.querySelectorAll('.buyer-chip').forEach((c) => c.classList.toggle('on', c === chip));
    const only = chip.dataset.only;
    table.querySelectorAll('tbody tr').forEach((tr) => { tr.hidden = Boolean(only) && tr.dataset.buyerRow !== only; });
  });
});

// Bulk selection: "select all" box, live count, button enabled only with a selection.
document.querySelectorAll('form[data-bulk]').forEach((form) => {
  const items = () => [...form.querySelectorAll('[data-bulk-item]')];
  const btn = form.querySelector('[data-bulk-btn]');
  const count = form.querySelector('[data-bulk-count]');
  const all = form.querySelector('[data-bulk-all]');
  const sync = () => { const n = items().filter((c) => c.checked).length; if (count) count.textContent = n; if (btn) btn.disabled = !n; if (all) all.checked = n && n === items().length; };
  all?.addEventListener('change', () => { items().forEach((c) => { c.checked = all.checked; }); sync(); });
  form.addEventListener('change', (e) => { if (e.target === form || e.target.matches('[data-bulk-item]')) sync(); });
  sync();
});

// Documents on a file: change type in place; "Select duplicates" ticks the extra copies.
document.querySelectorAll('select[data-doc-type]').forEach((sel) => {
  sel.addEventListener('change', () => {
    const f = document.createElement('form');
    f.method = 'post'; f.action = `/documents/${sel.dataset.docType}/type`;
    const csrf = sel.form?.querySelector('input[name="_csrf"]')?.value;
    f.innerHTML = `<input type="hidden" name="_csrf" value="${csrf}"><input type="hidden" name="doc_type" value="${sel.value}">`;
    document.body.appendChild(f); f.submit();
  });
});
document.querySelectorAll('[data-check-dups]').forEach((b) => b.addEventListener('click', () => {
  b.form.querySelectorAll('[data-dup]').forEach((c) => { c.checked = true; });
  b.form.dispatchEvent(new Event('change', { bubbles: true }));
}));

// Copy a reference number (file ref, invoice no.) with one click.
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (!b) return;
  navigator.clipboard?.writeText(b.dataset.copy).then(() => { const t = b.textContent; b.textContent = '✔'; setTimeout(() => { b.textContent = t; }, 1200); }).catch(() => {});
});

// Duplicate vendor / agent invoice numbers: checked while typing (box under the field) and on save (pop-up with the
// booked one, "Open it", "Cancel" or "Book anyway" for a genuinely different bill).
document.querySelectorAll('input[data-dup-check]').forEach((inp) => {
  const form = inp.form;
  const box = document.createElement('div');
  box.className = 'dup-box';
  inp.insertAdjacentElement('afterend', box);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const money = (v) => Math.abs(Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const row = (d) => `<b class="mono">${esc(d.number)}</b> · ${esc(d.party)} · USD ${money(d.total)} · ${esc(d.date || '')}${d.file_ref ? ` · file <span class="mono">${esc(d.file_ref)}</span>${d.file_name ? ` (${esc(d.file_name)})` : ''}` : ''}${d.status === 'PAID' ? ' · paid' : ''} <a href="/invoices/${d.id}">Open ↗</a>`;
  const total = () => {
    let t = 0; let any = false;
    form.querySelectorAll('input[name="l_amount"]').forEach((a) => {
      const v = Number(String(a.value || '').replace(/,/g, ''));
      if (!a.value || !Number.isFinite(v)) return;
      const credit = a.closest('tr')?.querySelector('[name="l_side"]')?.value === 'CREDIT';
      t += credit ? -v : v; any = true;
    });
    return any ? Math.round(t * 100) / 100 : '';
  };
  let last = { same: [], other: [], similar: [] };
  let timer = null;
  const isOurs = () => ['AR', 'DN', 'CN'].includes(form.querySelector('[name="kind"]')?.value); // our A/R, D/N, C/N numbers are automatic
  const check = async () => {
    if (isOurs()) { box.innerHTML = ''; last = { same: [], other: [], similar: [] }; return; }
    const number = inp.value.trim();
    const p = new URLSearchParams({ number, company_id: form.querySelector('[name="company_id"]')?.value || '', total: total(),
      date: form.querySelector('[name="invoice_date"]')?.value || '', exclude: inp.dataset.exclude || '' });
    if (!number && p.get('total') === '') { box.innerHTML = ''; last = { same: [], other: [], similar: [] }; return; }
    try { last = await fetch(`/invoices/duplicates.json?${p}`).then((r) => r.json()); } catch { return; }
    box.innerHTML = last.same.length ? `<div class="dup bad">⚠ Already booked from this party:<br>${last.same.map(row).join('<br>')}</div>`
      : last.similar.length ? `<div class="dup warn">Same amount already booked from this party — check it is not the same bill re-sent:<br>${last.similar.map(row).join('<br>')}</div>`
        : last.other.length ? `<div class="dup info">This number also exists for another party (${esc(last.other[0].party)}) — saved with the party name added.</div>` : '';
  };
  const soon = () => { clearTimeout(timer); timer = setTimeout(check, 350); };
  inp.addEventListener('input', soon);
  form.addEventListener('change', (e) => { if (e.target.matches('[name="company_id"], [name="invoice_date"], [name="l_amount"], [name="l_side"], [name="kind"]')) soon(); });
  if (inp.value.trim()) setTimeout(check, 300);
  form.addEventListener('submit', async (e) => {
    if (form.dataset.dupOk) return;
    e.preventDefault();
    const submitter = e.submitter;
    // Re-submit on a fresh task: while the first submit event is still being dispatched (an A/R has nothing to check,
    // so the await resolves at once) the browser silently ignores requestSubmit — the button then did nothing.
    const go = () => setTimeout(() => {
      form.dataset.dupOk = '1';
      if (submitter && submitter.form === form && form.requestSubmit) { form.requestSubmit(submitter); return; }
      // Older browsers (no requestSubmit / e.submitter): send the pressed button's value along by hand.
      if (submitter?.name) { const h = document.createElement('input'); h.type = 'hidden'; h.name = submitter.name; h.value = submitter.value; form.appendChild(h); }
      HTMLFormElement.prototype.submit.call(form);
    }, 0);
    await check();
    if (!last.same.length) return go();
    const dlg = document.createElement('dialog');
    dlg.className = 'dup-dialog';
    dlg.innerHTML = `<h3>⚠ This invoice is already booked</h3>
      <p>${last.same.map(row).join('<br>')}</p>
      <p class="small muted">Booking it again would count the cost twice. If it really is a different bill with the same number, choose "Book anyway" — it is saved as <b class="mono">${esc(inp.value.trim())}-2</b>.</p>
      <div class="actions"><a class="btn secondary" href="/invoices/${last.same[0].id}">Open the booked one</a>
        <button type="button" class="btn secondary" data-x="cancel">Cancel</button>
        <button type="button" class="btn danger" data-x="anyway">Book anyway</button></div>`;
    document.body.appendChild(dlg);
    dlg.showModal();
    dlg.addEventListener('click', (ev) => {
      const x = ev.target.closest('[data-x]')?.dataset.x;
      if (ev.target.closest('a')) { dlg.close(); dlg.remove(); return; }
      if (!x) return;
      dlg.close(); dlg.remove();
      if (x === 'anyway') {
        const h = document.createElement('input'); h.type = 'hidden'; h.name = 'allow_duplicate'; h.value = '1'; form.appendChild(h);
        go();
      }
    });
  });
});

// Shipper / Consignee / Notify: type a few letters → names from Parties and earlier files; picking one fills the
// address (and the Customer when the consignee is a customer). An address typed by hand is never overwritten silently.
document.querySelectorAll('input[data-party-lookup]').forEach((inp) => {
  const role = inp.dataset.partyLookup;
  const addr = document.getElementById(inp.dataset.address);
  const form = inp.form;
  const list = document.createElement('div');
  list.className = 'lookup-list';
  list.hidden = true;
  inp.parentNode.style.position = 'relative';
  inp.insertAdjacentElement('afterend', list);
  const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  let rows = []; let active = -1; let timer = null; let autoFilled = addr ? addr.value : '';
  const TYPE = { customer: 'customer', importer: 'importer', shipper: 'shipper', agent: 'agent', broker: 'broker', trucker: 'trucker', vendor: 'vendor', delivery: 'warehouse' };
  // Names only; the address shows in a small box beside the list for the row under the mouse / arrow keys.
  const pop = document.createElement('div');
  pop.className = 'lookup-pop'; pop.hidden = true;
  list.insertAdjacentElement('afterend', pop);
  const short = (a) => { const s = String(a || '').replace(/\s*\n\s*/g, ', ').replace(/\s+/g, ' ').trim(); return s.length > 140 ? `${s.slice(0, 140)}…` : s; };
  const showPop = (i) => {
    const r = rows[i]; const el = list.querySelector(`[data-i="${i}"]`);
    if (!r || !el || list.hidden) { pop.hidden = true; return; }
    pop.innerHTML = `<b>${esc(r.name)}</b><div>${r.address ? esc(short(r.address)) : '<span class="muted">no address on record</span>'}</div>`;
    pop.style.left = `${list.offsetLeft + list.offsetWidth + 6}px`;
    pop.style.top = `${list.offsetTop + el.offsetTop - list.scrollTop}px`;
    pop.hidden = false;
    if (pop.getBoundingClientRect().right > window.innerWidth - 8) pop.style.left = `${list.offsetLeft - pop.offsetWidth - 6}px`; // no room on the right
  };
  const render = () => {
    list.innerHTML = rows.map((r, i) => `<div class="lookup-item ${i === active ? 'on' : ''}" data-i="${i}" title="${esc(r.name)}"><b>${esc(r.name)}</b>
      <span class="muted small">${r.source === 'party' ? `Parties · ${TYPE[r.type] || r.type}` : 'used before'}</span></div>`).join('');
    list.hidden = !rows.length;
    if (active >= 0) showPop(active); else pop.hidden = true;
  };
  list.addEventListener('mouseover', (e) => { const it = e.target.closest('[data-i]'); if (it) showPop(Number(it.dataset.i)); });
  list.addEventListener('mouseleave', () => { if (active < 0) pop.hidden = true; else showPop(active); });
  list.addEventListener('scroll', () => { pop.hidden = true; });
  const pick = (r) => {
    inp.value = r.name;
    if (addr && r.address) {
      if (!addr.value.trim() || addr.value === autoFilled) { addr.value = r.address; autoFilled = r.address; flash(addr); }
      else if (addr.value.trim() !== r.address.trim()) offer(r.address);
    }
    if (role === 'consignee' && r.company_id && ['customer', 'importer'].includes(r.type)) {
      const cust = form.querySelector('[name="customer_id"]');
      if (cust && !cust.value && [...cust.options].some((o) => o.value === String(r.company_id))) { cust.value = String(r.company_id); cust.dispatchEvent(new Event('change', { bubbles: true })); flash(cust); }
    }
    rows = []; render();
  };
  const flash = (el) => { el.classList.add('autofilled'); setTimeout(() => el.classList.remove('autofilled'), 1600); };
  const offer = (address) => {
    let hint = addr.parentNode.querySelector('.addr-offer');
    if (!hint) { hint = document.createElement('div'); hint.className = 'addr-offer small'; addr.insertAdjacentElement('afterend', hint); }
    hint.innerHTML = `Saved address differs — <a href="#">use it</a>: <span class="muted">${esc(address).replace(/\n/g, ', ')}</span>`;
    hint.querySelector('a').onclick = (e) => { e.preventDefault(); addr.value = address; autoFilled = address; hint.remove(); flash(addr); };
  };
  const search = async () => {
    const q = inp.value.trim();
    if (q.length < 2) { rows = []; return render(); }
    try { rows = await fetch(`/parties/lookup.json?role=${role}&q=${encodeURIComponent(q)}`).then((r) => r.json()); } catch { rows = []; }
    active = -1; render();
  };
  inp.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 200); });
  inp.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); active = (active + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length; render(); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(rows[active]); }
    else if (e.key === 'Escape') { rows = []; render(); }
  });
  list.addEventListener('mousedown', (e) => { const it = e.target.closest('[data-i]'); if (it) { e.preventDefault(); pick(rows[Number(it.dataset.i)]); } });
  // Typed the whole name and left the field: fill an empty address from the exact match.
  inp.addEventListener('blur', async () => {
    setTimeout(() => { rows = []; render(); }, 150);
    if (!addr || addr.value.trim() || inp.value.trim().length < 3) return;
    const res = await fetch(`/parties/lookup.json?role=${role}&q=${encodeURIComponent(inp.value.trim())}`).then((r) => r.json()).catch(() => []);
    const norm = (v) => String(v).toUpperCase().replace(/[^A-Z0-9]+/g, '');
    const hit = res.find((r) => norm(r.name) === norm(inp.value)) || (res.length === 1 ? res[0] : null);
    if (hit && !addr.value.trim()) pick({ ...hit, name: inp.value.trim() });
  });
});

// Required fields for the chosen mode (OPUS dark-blue fields): bold label with ●, light-blue box; red edge while empty.
(() => {
  const cfg = document.getElementById('required-fields');
  if (!cfg) return;
  const REQ = JSON.parse(cfg.textContent);
  const form = cfg.closest('form');
  const mode = form?.querySelector('[name="mode"]');
  if (!form || !mode) return;
  const apply = () => {
    const keys = REQ[mode.value] || REQ.FCL || [];
    form.querySelectorAll('.field.req').forEach((f) => f.classList.remove('req', 'missing'));
    for (const k of keys) {
      const el = form.querySelector(`[name="${k}"]`);
      const field = el?.closest('.field');
      if (!field) continue;
      field.classList.add('req');
      field.classList.toggle('missing', !String(el.value || '').trim());
    }
  };
  mode.addEventListener('change', apply);
  form.addEventListener('input', (e) => { const f = e.target.closest('.field.req'); if (f) f.classList.toggle('missing', !String(e.target.value || '').trim()); });
  form.addEventListener('change', (e) => { const f = e.target.closest('.field.req'); if (f) f.classList.toggle('missing', !String(e.target.value || '').trim()); });
  apply();
})();

// Shipment form: as the B/L no., carrier, port, agent or customer is entered, fill the still-empty carrier /
// pick-up location / delivery fields from past files (the server decides; typed values are never overwritten).
(() => {
  const form = document.getElementById('f_delivery_address')?.form;
  if (!form || !form.querySelector('#f_mbl_no')) return;
  const val = (k) => form.querySelector(`[name="${k}"]`)?.value || '';
  const keys = ['mode', 'mbl_no', 'carrier', 'scac', 'pod', 'agent_id', 'customer_id', 'consignee_name',
    'cfs_location', 'firms_code', 'freight_location_tel', 'delivery_company_id', 'delivery_address', 'trucker_id', 'broker_id'];
  const group = { cfs_location: 'pickup', firms_code: 'pickup', freight_location_tel: 'pickup',
    delivery_company_id: 'delivery', delivery_address: 'delivery', trucker_id: 'delivery', broker_id: 'delivery', carrier: 'carrier', scac: 'carrier' };
  let timer;
  const run = async () => {
    const p = new URLSearchParams();
    for (const k of keys) p.set(k, val(k));
    p.set('ctn', val('ctn_no'));
    const id = /\/shipments\/(\d+)/.exec(location.pathname)?.[1];
    if (id) p.set('id', id);
    let r;
    try { r = await fetch(`/shipments/autofill.json?${p}`).then((x) => x.json()); } catch { return; }
    for (const [k, v] of Object.entries(r.fills || {})) {
      const el = form.querySelector(`[name="${k}"]`);
      if (!el || el.value) continue;
      if (el.tagName === 'SELECT' && ![...el.options].some((o) => o.value === String(v))) continue;
      el.value = v;
      el.classList.add('autofilled');
      el.dispatchEvent(new Event('change', { bubbles: true }));
      const g = group[k];
      const lab = form.querySelector(`label[for="${el.id}"]`);
      const text = g === 'carrier' ? `↺ ${r.from.carrier || ''}` : `↺ from ${r.from[g] || ''}`;
      if (lab && !lab.querySelector('.autofill-src')) { const sp = document.createElement('span'); sp.className = 'autofill-src'; sp.textContent = text; sp.title = 'Filled from past files — change it if this one is different'; lab.append(sp); }
    }
  };
  const trigger = () => { clearTimeout(timer); timer = setTimeout(run, 350); };
  for (const k of ['mode', 'mbl_no', 'carrier', 'pod', 'agent_id', 'customer_id', 'consignee_name']) {
    const el = form.querySelector(`[name="${k}"]`);
    if (el) { el.addEventListener('change', trigger); if (el.tagName === 'INPUT') el.addEventListener('blur', trigger); }
  }
  form.querySelector('[name="ctn_no"]')?.addEventListener('change', trigger);
  form.addEventListener('input', (e) => e.target.classList?.remove('autofilled'));
  if (!/\/shipments\/\d+/.test(location.pathname)) trigger();
})();

// Party types: several roles may be ticked; the radio marks the main one (ticking it ticks the role, unticking the
// main role moves "main" to the next ticked role).
document.querySelectorAll('.type-picks').forEach((box) => {
  const sync = () => {
    const picks = [...box.querySelectorAll('.type-pick')];
    if (!picks.some((p) => p.querySelector('[type=checkbox]').checked)) picks[0].querySelector('[type=checkbox]').checked = true;
    const main = picks.find((p) => p.querySelector('[type=radio]').checked && p.querySelector('[type=checkbox]').checked)
      || picks.find((p) => p.querySelector('[type=checkbox]').checked);
    for (const p of picks) {
      const on = p.querySelector('[type=checkbox]').checked;
      p.classList.toggle('on', on);
      p.querySelector('[type=radio]').checked = p === main;
      p.querySelector('[type=radio]').hidden = !on;
    }
  };
  box.addEventListener('change', (e) => {
    if (e.target.type === 'radio') e.target.closest('.type-pick').querySelector('[type=checkbox]').checked = true;
    sync();
  });
  sync();
});

// Work lists: inline notes / labels / flags save as you type (no Save button).
document.querySelectorAll('[data-quick]').forEach((el) => {
  const table = el.closest('[data-csrf]');
  const save = async () => {
    const body = { [el.dataset.field]: el.type === 'checkbox' ? el.checked : el.value };
    el.classList.remove('saved', 'failed');
    try {
      const r = await fetch(el.dataset.quick, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': table?.dataset.csrf || '' }, body: JSON.stringify(body) });
      el.classList.add(r.ok ? 'saved' : 'failed');
    } catch { el.classList.add('failed'); }
    if (el.tagName === 'SELECT') el.className = el.className.replace(/lab-\w+/, `lab-${el.value || 'none'}`);
  };
  el.addEventListener('change', save);
  if (el.tagName === 'INPUT' && el.type !== 'checkbox') el.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); el.blur(); } });
});

// File header OP / Sales and the same drop-downs in the file form stay in step — otherwise "Save changes" on the
// form would put back the old OP / Sales right after it was changed in the header.
document.querySelectorAll('select.fb-pick').forEach((pick) => {
  const twin = document.querySelector(`form select[name="${pick.dataset.field}"]:not(.fb-pick)`);
  if (!twin) return;
  const copy = (from, to) => { if (to.value !== from.value) { to.value = from.value; to.dispatchEvent(new Event('change')); } };
  pick.addEventListener('change', () => copy(pick, twin));
  twin.addEventListener('change', () => copy(twin, pick));
});

// Column settings: tick which columns a list shows (kept per list in this browser).
document.querySelectorAll('[data-colcfg]').forEach((btn) => {
  const key = `cols:${btn.dataset.colcfg}`;
  const table = document.querySelector(`[data-cols="${btn.dataset.colcfg}"]`);
  if (!table) return;
  const heads = [...table.querySelectorAll('thead th')];
  let hidden = [];
  try { hidden = JSON.parse(localStorage.getItem(key) || '[]'); } catch { hidden = []; }
  const apply = () => heads.forEach((th, i) => {
    const off = hidden.includes(th.textContent.trim());
    table.querySelectorAll(`tr > :nth-child(${i + 1})`).forEach((cell) => { cell.style.display = off ? 'none' : ''; });
  });
  apply();
  const panel = document.createElement('div'); panel.className = 'colcfg'; panel.hidden = true;
  heads.forEach((th) => {
    const name = th.textContent.trim(); if (!name) return;
    const l = document.createElement('label'); l.className = 'check small';
    const c = document.createElement('input'); c.type = 'checkbox'; c.checked = !hidden.includes(name);
    c.onchange = () => { hidden = c.checked ? hidden.filter((h) => h !== name) : [...hidden, name]; try { localStorage.setItem(key, JSON.stringify(hidden)); } catch { /* private mode */ } apply(); };
    l.append(c, ` ${name}`); panel.append(l);
  });
  btn.after(panel);
  btn.addEventListener('click', () => { panel.hidden = !panel.hidden; });
});

// ---------- unsaved input, saves, and new releases ----------
// gbDirty = something typed in a form that is not saved yet (the workspace then never reloads this page by itself).
(() => {
  const saving = (form) => (form.getAttribute('method') || 'get').toLowerCase() === 'post';
  document.addEventListener('input', (e) => {
    const f = e.target.closest?.('form');
    if (f && saving(f) && !e.target.matches('[data-quick], .party-search, [type=search]')) window.gbDirty = true;
  });
  document.addEventListener('submit', (e) => {
    window.gbDirty = false;
    if (saving(e.target)) { try { window.top.gbChanged?.(); } catch (err) { /* not in the workspace */ } }
  });
  // Inline saves (OP / Sales in the file bar, notes and labels in lists) count as changes too.
  document.addEventListener('change', (e) => { if (e.target.matches?.('[data-quick]')) { try { window.top.gbChanged?.(); } catch (err) { /* ignore */ } } });
  // After saving, the server shows the page again: tell the workspace (covers redirects after a POST).
  if (document.querySelector('.flash.ok')) { try { window.top.gbChanged?.(); } catch (err) { /* ignore */ } }
  // Pages outside the workspace (customer portal): reload by themselves after an update.
  if (window.top === window && !document.body.classList.contains('shell')) {
    const v = (document.querySelector('link[href*="app.css?v="]')?.getAttribute('href') || '').split('v=')[1];
    const check = async () => {
      try {
        const r = await (await fetch('/version.json', { cache: 'no-store' })).json();
        if (v && r.v && r.v !== v && !window.gbDirty) location.reload();
      } catch (err) { /* offline */ }
    };
    setInterval(check, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  }
})();

// Send window: the A/N preview follows the "show charges" tick.
document.querySelectorAll('[data-an-prices]').forEach((box) => {
  const link = document.querySelector('[data-an-preview]');
  if (!link) return;
  const base = link.getAttribute('href').split('?')[0];
  const sync = () => link.setAttribute('href', box.checked ? `${base}?prices=1` : base);
  box.addEventListener('change', sync); sync();
});

// File form: OPUS-style tabs (the open tab is kept after saving); Ctrl+S saves.
document.querySelectorAll('.fileform').forEach((wrap) => {
  const form = wrap.closest('form');
  const tabs = [...wrap.querySelectorAll('.ff-tabs [data-tab]')];
  const panes = [...wrap.querySelectorAll('.ff-pane')];
  if (tabs.length) {
    const key = `gb.tab.${location.pathname}`;
    const show = (name) => {
      if (!tabs.some((t) => t.dataset.tab === name && !t.hidden)) name = 'main'; // e.g. Containers after switching to air
      tabs.forEach((t) => { const on = t.dataset.tab === name; t.classList.toggle('on', on); t.setAttribute('aria-selected', String(on)); });
      panes.forEach((p) => { p.hidden = p.dataset.pane !== name; });
      // Cards outside the form that belong to one tab (the loading plan sits under Containers).
      document.querySelectorAll('[data-show-on-tab]').forEach((el) => { el.hidden = !el.dataset.showOnTab.split(' ').includes(name); });
      try { sessionStorage.setItem(key, name); } catch (err) { /* storage blocked */ }
    };
    tabs.forEach((t) => t.addEventListener('click', (e) => { e.preventDefault(); show(t.dataset.tab); }));
    let first = 'main';
    try { first = sessionStorage.getItem(key) || 'main'; } catch (err) { /* storage blocked */ }
    show(first);
    form?.querySelector('[name="mode"]')?.addEventListener('change', () => show(tabs.find((t) => t.classList.contains('on'))?.dataset.tab));
    // A box the browser rejects on save may sit on a closed tab: open that tab so the message can show.
    form?.addEventListener('invalid', (e) => { const p = e.target.closest?.('.ff-pane'); if (p && p.hidden) show(p.dataset.pane); }, true);
    // Links to a section (Next actions "Open file", #ctns, #pod…) open its tab and point at the box to fill.
    const SPOT = { pic: ['main', 'owner_id'], routing: ['main', 'mbl_no'], cargo: ['main', 'packages'], pickup: ['clear', 'pickup_appt'],
      delivery: ['clear', 'delivery_date'], pod: ['clear', 'pod_received'], ctns: ['ctns'], 'loading-plan': ['ctns'], items: ['items'], notes: ['notes', 'notes'], main: ['main'], clear: ['clear'] };
    const goTo = (h) => {
      const spot = SPOT[h];
      if (!spot) return false;
      show(spot[0]);
      const el = spot[1] && (wrap.querySelector(`#f_${spot[1]}_q`) || wrap.querySelector(`[name="${spot[1]}"]:not([type=hidden])`));
      const target = (h === 'loading-plan' && document.getElementById('loading-plan')) || el?.closest('.field, .check') || wrap;
      target.scrollIntoView({ block: 'center' });
      if (el) {
        try { el.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
        target.classList.add('spot-flash'); setTimeout(() => target.classList.remove('spot-flash'), 2200);
      }
      return true;
    };
    const fromHash = () => goTo(location.hash.slice(1));
    window.addEventListener('hashchange', fromHash); fromHash();
    // A link to this same page (e.g. "Open file" on the file itself) changes nothing in the address: handle it here.
    document.addEventListener('click', (e) => {
      const a = e.target.closest?.('a[href*="#"]');
      if (!a || a.dataset.tab || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const u = new URL(a.href, location.href);
      if (u.pathname !== location.pathname || !goTo(u.hash.slice(1))) return;
      e.preventDefault();
    });
  }
});

// Next actions / follow-ups: Done, Snooze and Bring back answer at once (the item fades out) without reloading the
// page; if the server refuses, the reason is shown instead of nothing happening.
document.addEventListener('submit', async (e) => {
  const form = e.target;
  if (!/\/followups\/(done|snooze|reopen)$/.test(form.getAttribute('action') || '')) return;
  e.preventDefault();
  const item = form.closest('.fu');
  const btn = form.querySelector('button');
  if (btn) btn.disabled = true;
  try {
    const r = await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)), credentials: 'same-origin' });
    if (!r.ok || /\/login/.test(r.url)) throw new Error(r.status === 403 ? 'Not allowed — sign in again and retry.' : /\/login/.test(r.url) ? 'Signed out — sign in again.' : `Server error ${r.status}`);
    if (item) {
      item.style.transition = 'opacity .3s'; item.style.opacity = '0';
      setTimeout(() => {
        const box = item.parentElement; item.remove();
        if (box && !box.querySelector('.fu')) location.reload(); // last one: show "Nothing pending"
      }, 300);
    } else location.reload();
    try { window.top.gbChanged?.(); } catch (err) { /* not in the workspace */ }
  } catch (err) {
    if (btn) btn.disabled = false;
    window.alert(`Could not save: ${err.message}`);
  }
});

// The message after saving sits at the top of the page; when the page opens further down (#accounting…), show it
// as a note in the corner too, so "nothing happened" never hides an error.
(() => {
  const f = document.querySelector('.flash');
  if (!f) return;
  requestAnimationFrame(() => setTimeout(() => {
    const r = f.getBoundingClientRect();
    if (r.bottom > 0 && r.top < window.innerHeight) return;
    const t = f.cloneNode(true);
    t.classList.add('flash-toast');
    t.addEventListener('click', () => t.remove());
    document.body.appendChild(t);
    setTimeout(() => t.remove(), f.classList.contains('err') ? 12000 : 6000);
  }, 150));
})();

// Quick accounting entry: a vendor bill needs the vendor's invoice number — ask for it before sending.
document.querySelectorAll('[data-kind-select]').forEach((sel) => {
  const num = sel.form.querySelector('input[name="number"]');
  if (!num) return;
  const apply = () => { num.required = sel.value === 'AP'; };
  sel.addEventListener('change', apply); apply();
});

// Pick-up location ↔ FIRMS code: type a terminal / CFS name or its FIRMS code, pick it, and the other box follows
// (address and tel too, unless typed by hand). A name or code typed in full without picking is matched on leaving the box.
document.querySelectorAll('input[data-location-lookup]').forEach((loc) => {
  const form = loc.form;
  const box = (n) => form?.querySelector(`[name="${n}"]`);
  const firms = box('firms_code'); const addr = box('cfs_address'); const tel = box('freight_location_tel');
  const mode = () => box('mode')?.value || '';
  const cache = new Map();
  const get = (q) => {
    const k = `${mode()}|${q.toLowerCase()}`;
    if (!cache.has(k)) cache.set(k, fetch(`/locations.json?q=${encodeURIComponent(q)}&mode=${encodeURIComponent(mode())}`).then((r) => r.json()).catch(() => []));
    return cache.get(k);
  };
  const auto = new WeakMap(); // what we filled last, so a later pick may replace it (but never a hand-typed value)
  const put = (el, v, always) => {
    if (!el || !v || el.value === v) return;
    if (!always && el.value.trim() && el.value !== auto.get(el)) return;
    el.value = v; auto.set(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.classList.add('just-picked'); setTimeout(() => el.classList.remove('just-picked'), 900);
  };
  const fill = (r) => { put(loc, r.name, true); put(firms, r.firms_code, true); put(addr, r.address, false); put(tel, r.tel, false); };
  const label = (r) => ({ label: r.name, sub: [r.firms_code || 'no FIRMS yet', r.mode === 'AIR' ? 'air' : r.mode === 'OCEAN' ? 'ocean' : ''].filter(Boolean).join(' · '), r });
  loc.dataset.suggestOnFocus = '';
  gbSuggestBox(loc, async (q) => (await get(q)).filter((r) => r.name !== q || r.firms_code !== firms?.value).map(label), (it) => fill(it.r));
  if (firms) gbSuggestBox(firms, async (q) => (q ? (await get(q)).filter((r) => r.firms_code).map((r) => ({ label: r.firms_code, sub: r.name, r })) : []), (it) => fill(it.r));
  loc.addEventListener('change', async () => {
    const t = loc.value.trim().toLowerCase();
    if (!t) return;
    const r = (await get(loc.value.trim())).find((x) => x.name.toLowerCase() === t);
    if (r) fill(r);
  });
  firms?.addEventListener('change', async () => {
    const c = firms.value.trim().toUpperCase();
    if (!c) return;
    const r = (await get(c)).find((x) => String(x.firms_code).toUpperCase() === c);
    if (r) { firms.value = c; put(loc, r.name, true); put(addr, r.address, false); put(tel, r.tel, false); }
  });
});

// B/L / AWB text in capitals while typing (shipper, consignee, ports, vessel, numbers, containers…), like OPUS.
(() => {
  const NAMES = new Set(['shipper_name', 'shipper_address', 'consignee_name', 'consignee_address', 'notify_party', 'notify_address',
    'mbl_no', 'hbl_no', 'sub_bl_no', 'ams_bl_no', 'isf_no', 'carrier', 'scac', 'vessel', 'voyage', 'flight_no', 'pol', 'pod', 'place_of_delivery',
    'final_destination', 'package_unit', 'commodity', 'marks', 'ctn_no', 'ctn_seal', 'ctn_size']);
  const upper = (el) => {
    const v = el.value; const u = v.toUpperCase();
    if (v === u) return;
    const a = el.selectionStart; const b = el.selectionEnd;
    el.value = u;
    try { el.setSelectionRange(a, b); } catch (err) { /* not a text box */ }
  };
  document.addEventListener('input', (e) => {
    const el = e.target;
    if (!el.name || !NAMES.has(el.name) || !el.closest?.('.fileform, form[action^="/masters"]') || e.isComposing) return;
    upper(el);
  }, true);
  document.addEventListener('compositionend', (e) => { if (e.target.name && NAMES.has(e.target.name)) upper(e.target); }, true);
})();



// Carrier Track & Trace without a direct link (e.g. HMM): copy the B/L number while the page opens.
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[data-copy-open]');
  if (a) navigator.clipboard?.writeText(a.dataset.copyOpen).catch(() => {});
});

// Notify party: copy the consignee, write SAME AS CONSIGNEE, or clear.
document.querySelectorAll('[data-notify]').forEach((b) => b.addEventListener('click', () => {
  const f = b.closest('form'); const v = (n) => f.querySelector(`[name="${n}"]`);
  const put = (n, val) => { const el = v(n); if (!el) return; el.value = val; el.dispatchEvent(new Event('input', { bubbles: true })); el.classList.add('just-picked'); setTimeout(() => el.classList.remove('just-picked'), 900); };
  if (b.dataset.notify === 'copy') { put('notify_party', v('consignee_name')?.value || ''); put('notify_address', v('consignee_address')?.value || ''); }
  else if (b.dataset.notify === 'same') { put('notify_party', 'SAME AS CONSIGNEE'); put('notify_address', ''); }
  else { put('notify_party', ''); put('notify_address', ''); }
}));

// Accounting on a file: tick 🗑 (in the P/L list or Review & send — the same invoice is ticked in both), then delete.
(() => {
  const boxes = [...document.querySelectorAll('input[data-del]')];
  if (!boxes.length) return;
  const btns = document.querySelectorAll('[data-del-btn]');
  const count = () => new Set(boxes.filter((b) => b.checked).map((b) => b.value)).size;
  const sync = () => { const n = count(); btns.forEach((b) => { b.classList.toggle('is-empty', !n); const c = b.querySelector('[data-del-count]'); if (c) c.textContent = n; }); };
  // Nothing ticked in the Delete column (e.g. only "Reviewed" ticked): say where to tick instead of doing nothing.
  btns.forEach((b) => b.addEventListener('click', (e) => {
    if (count()) return;
    e.preventDefault(); e.stopImmediatePropagation();
    document.querySelectorAll('.del-col').forEach((h) => { h.classList.add('spot-flash'); setTimeout(() => h.classList.remove('spot-flash'), 2200); });
    window.alert('Tick the box in the 🗑 Delete column for each document to delete (the Reviewed box is only for sending).');
  }, true));
  boxes.forEach((b) => b.addEventListener('change', () => { boxes.filter((x) => x.value === b.value).forEach((x) => { x.checked = b.checked; }); sync(); }));
  sync();
})();

// Send window: address suggestions — everyone emailed before and every party email (this file's parties first).
// Click a box for the list; type part of a name or an address to narrow it.
document.querySelectorAll('input[data-addr-suggest]').forEach((input) => {
  const sid = input.form?.dataset.sid || '';
  const cache = new Map();
  input.dataset.suggestOnFocus = '';
  gbSuggestBox(input, async (q) => {
    const k = q.toLowerCase();
    if (!cache.has(k)) cache.set(k, fetch(`/emails/suggest.json?sid=${encodeURIComponent(sid)}&q=${encodeURIComponent(q)}`).then((r) => r.json()).catch(() => []));
    const taken = new Set([...input.form.querySelectorAll('.chip')].map((c) => c.dataset.v));
    return (await cache.get(k)).filter((a) => !taken.has(a.email)).map((a) => ({ label: a.email, sub: [a.name, a.here ? 'this file' : a.n ? `used ${a.n}×` : ''].filter(Boolean).join(' · '), a }));
  }, (it) => {
    input.value = it.a.email;
    input.dispatchEvent(new Event('change')); // the chip box turns it into a chip
  });
});

// Deliver to: picking the place fills its address (last file delivered there, else its Parties address). An address
// typed by hand is kept; one filled for the previous pick is replaced.
(() => {
  const sel = document.querySelector('select[name="delivery_company_id"]');
  const addr = sel?.form?.querySelector('[name="delivery_address"]');
  if (!sel || !addr) return;
  let auto = '';
  sel.addEventListener('change', async () => {
    if (!sel.value) return;
    if (addr.value.trim() && addr.value !== auto && !addr.classList.contains('autofilled')) return;
    const id = /\/shipments\/(\d+)/.exec(location.pathname)?.[1] || '';
    let r = {};
    try { r = await (await fetch(`/delivery-address.json?company=${encodeURIComponent(sel.value)}&id=${id}`)).json(); } catch (err) { return; }
    if (!r.address) return;
    addr.value = r.address; auto = r.address;
    addr.classList.add('autofilled'); addr.dispatchEvent(new Event('input', { bubbles: true }));
    addr.classList.add('autofilled');
    const lab = sel.form.querySelector(`label[for="${addr.id}"]`);
    if (lab) { lab.querySelector('.autofill-src')?.remove(); const sp = document.createElement('span'); sp.className = 'autofill-src'; sp.textContent = `↺ ${r.from === 'Parties' ? 'Parties' : `from ${r.from}`}`; lab.append(sp); }
  });
})();

// File form columns follow the form's own width (2 columns from 760px, 4 from 1180px): side-by-side review screens
// are narrower than the file page. A class instead of CSS containers, which Safari did not always paint.
document.querySelectorAll('.fileform.opus').forEach((wrap) => {
  const fit = () => { const w = wrap.clientWidth; wrap.classList.toggle('ff-w2', w >= 760); wrap.classList.toggle('ff-w4', w >= 1180); };
  fit();
  if ('ResizeObserver' in window) new ResizeObserver(fit).observe(wrap); else window.addEventListener('resize', fit);
});

// Loading plan: find a SKU / UPC / product — only the pallets holding it stay, their boxes in the container strip light up.
document.querySelectorAll('[data-loadplan]').forEach((root) => {
  const input = root.querySelector('[data-lp-find]');
  if (!input) return;
  const apply = () => {
    const q = input.value.trim().toLowerCase();
    let any = false;
    root.querySelectorAll('[data-lp-ctn]').forEach((c) => {
      let inCtn = false;
      c.querySelectorAll('[data-lp-pallet]').forEach((tb) => {
        const rows = [...tb.querySelectorAll('[data-lp-line]')];
        const hits = rows.filter((r) => q && r.dataset.lpLine.includes(q));
        rows.forEach((r) => r.classList.toggle('lp-hit', hits.includes(r)));
        const show = !q || hits.length > 0;
        tb.hidden = !show; if (show) inCtn = true;
        const box = c.querySelector(`[data-lp-box="${tb.dataset.lpPallet}"]`);
        if (box) box.classList.toggle('lp-hit', Boolean(q) && hits.length > 0);
      });
      c.hidden = !inCtn; if (inCtn) any = true;
    });
    const none = root.querySelector('[data-lp-none]'); if (none) none.hidden = any || !q;
  };
  input.addEventListener('input', apply);
  // Nose → Doors (loading order) or Doors → Nose (as it comes out of the container).
  root.querySelectorAll('[data-lp-dir]').forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    const out = a.dataset.lpDir === 'unload';
    root.querySelectorAll('[data-lp-dir]').forEach((x) => x.classList.toggle('on', x === a));
    root.classList.toggle('lp-unload', out);
    root.querySelectorAll('.lp-table').forEach((t) => {
      const bodies = [...t.querySelectorAll('tbody.lp-pallet:not(.lp-loose)')];
      bodies.sort((x, y) => Number(x.querySelector('.lp-seq b').textContent) - Number(y.querySelector('.lp-seq b').textContent));
      if (out) bodies.reverse();
      const loose = t.querySelector('tbody.lp-loose');
      bodies.forEach((b) => t.insertBefore(b, loose));
    });
  }));
  // Staff: drag a pallet box to its place, or onto another container's strip; saved at once.
  let dragged = null;
  root.querySelectorAll('.lp-box[draggable]').forEach((box) => {
    box.addEventListener('dragstart', (e) => { dragged = box; box.classList.add('lp-dragging'); e.dataTransfer.effectAllowed = 'move'; });
    box.addEventListener('dragend', () => { box.classList.remove('lp-dragging'); dragged = null; });
  });
  root.querySelectorAll('[data-lp-boxes]').forEach((zone) => {
    zone.addEventListener('dragover', (e) => {
      if (!dragged) return;
      e.preventDefault();
      const after = [...zone.querySelectorAll('.lp-box:not(.lp-dragging)')].find((b) => { const r = b.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
      zone.insertBefore(dragged, after || null);
    });
    zone.addEventListener('drop', async (e) => {
      e.preventDefault();
      const layout = [...root.querySelectorAll('[data-lp-strip]')].map((s) => ({ container_no: s.dataset.lpStrip, ids: [...s.querySelectorAll('.lp-box')].map((b) => b.dataset.lpBox) }));
      root.classList.add('lp-saving');
      try {
        const r = await fetch(`/shipments/${root.dataset.sid}/loading/order`, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ _csrf: root.dataset.csrf, layout: JSON.stringify(layout) }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) window.alert(j.error || `Could not save (${r.status})`);
      } catch (err) { window.alert('Could not save the new order — check the connection'); }
      location.reload();
    });
  });
});

// P/L / loading-plan upload: the server compares its containers and pallet count with the B/L first.
// A mismatch is shown once: import only the B/L's containers, import everything, or cancel.
const gbPlAsk = (warnings, only, whole) => new Promise((resolve) => {
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const d = document.createElement('dialog');
  d.className = 'pl-ask';
  d.innerHTML = `<h3>⚠ Check before importing</h3><ul>${warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>
    ${only ? `<p class="small">Only the B/L's containers: <b class="mono">${only.containers.map(esc).join(', ')}</b> — ${only.kept} line(s) kept,
      ${only.dropped} line(s) of <span class="mono">${only.foreign.map(esc).join(', ')}</span> left out${only.pallets ? ` · ${only.pallets} pallet(s)${only.blPallets ? ` (B/L ${only.blPallets})` : ''}` : ''}.</p>` : ''}
    ${only?.targets?.length ? `<div class="small pl-targets"><b>Other containers:</b><ul>${only.targets.map((x) => `<li><span class="mono">${esc(x.container_no)}</span> → ${x.file
      ? `file <b>${esc(x.file.ref_no)}</b>${x.file.hbl_no ? ` · HBL ${esc(x.file.hbl_no)}` : ''}${x.file.mbl_no ? ` · MBL ${esc(x.file.mbl_no)}` : ''}`
      : `<span class="muted">${x.count ? `on ${x.count} files — not sent automatically` : 'no file has this container yet'}</span>`}</li>`).join('')}</ul></div>` : ''}
    ${whole ? `<p class="small">The P/L lines have no container column — <span class="mono">${whole.containers.map(esc).join(', ')}</span> come from its header, so the lines cannot be split by container.</p>
      ${whole.targets?.length ? `<div class="small pl-targets"><ul>${whole.targets.map((x) => `<li><span class="mono">${esc(x.container_no)}</span> → ${x.file
        ? `file <b>${esc(x.file.ref_no)}</b>${x.file.hbl_no ? ` · HBL ${esc(x.file.hbl_no)}` : ''}${x.file.mbl_no ? ` · MBL ${esc(x.file.mbl_no)}` : ''}`
        : `<span class="muted">${x.count ? `on ${x.count} files` : 'no file has this container yet'}</span>`}</li>`).join('')}</ul></div>` : ''}` : ''}
    <div class="actions">${whole?.file ? `<button type="button" class="btn" data-a="whole">✓ Move this P/L to file ${esc(whole.file.ref_no)}</button>` : ''}
      ${whole ? '<button type="button" class="btn secondary" data-a="nolines">Keep the document only (no P/L lines)</button>' : ''}
      ${only?.targets?.some((x) => x.file) ? '<button type="button" class="btn" data-a="route">✓ B/L containers here + send the rest to their files</button>' : ''}
      ${only ? `<button type="button" class="btn ${only.targets?.some((x) => x.file) ? 'secondary' : ''}" data-a="only">Import only the B/L containers</button>` : ''}
      <button type="button" class="btn ${only || whole?.file ? 'secondary' : ''}" data-a="all">Import ${only ? 'everything' : 'anyway'}${whole ? ' here' : ''}</button>
      <button type="button" class="btn secondary" data-a="">Cancel</button></div>`;
  document.body.appendChild(d);
  const done = (v) => { d.close(); d.remove(); resolve(v); };
  d.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b) done(b.dataset.a); });
  d.addEventListener('cancel', (e) => { e.preventDefault(); done(''); });
  d.showModal();
  d.querySelector('[data-a]')?.focus();
});
document.querySelectorAll('form[data-pl-check]').forEach((form) => {
  form.addEventListener('submit', async (e) => {
    if (form.dataset.plOk) return;
    const kind = form.dataset.plKind || '';
    const type = form.querySelector('select[name=doc_type]')?.value;
    if (!kind && !['PL', 'CI', 'CIPL'].includes(type)) return;
    const input = form.querySelector('input[type=file]');
    if (!input || !input.files.length) return;
    e.preventDefault();
    const btn = form.querySelector('button');
    const label = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = 'Checking against the B/L…'; }
    let res = { warnings: [] };
    try {
      const fd = new FormData();
      [...input.files].forEach((f) => fd.append('files', f));
      if (type) fd.append('doc_type', type);
      if (kind) fd.append('kind', kind);
      const r = await fetch(form.dataset.plCheck, { method: 'POST', body: fd, credentials: 'same-origin' });
      if (r.ok) res = await r.json();
    } catch { res = { warnings: [] }; }
    if (btn) { btn.disabled = false; btn.textContent = label; }
    form.querySelectorAll('input[data-pl-added]').forEach((h) => h.remove());
    if ((res.warnings || []).length) {
      const a = await gbPlAsk(res.warnings, res.only, res.whole);
      if (!a) return;
      const hidden = (name, value) => { const h = document.createElement('input'); h.type = 'hidden'; h.name = name; h.value = value; h.dataset.plAdded = ''; form.appendChild(h); };
      if ((a === 'only' || a === 'route') && res.only) hidden('only_ctns', res.only.containers.join(','));
      if (a === 'route') hidden('route_rest', '1');
      if (a === 'whole' && res.whole?.file) hidden('whole_to', res.whole.file.id);
      if (a === 'nolines') hidden('no_lines', '1');
    }
    form.dataset.plOk = '1';
    form.classList.add('busy');
    form.submit();
  });
});
