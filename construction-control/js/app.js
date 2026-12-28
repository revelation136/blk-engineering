/* app.js: draws the page and answers clicks, typing and forms. */
'use strict';
{
  const $ = (q, el = document) => el.querySelector(q);
  const app = $('#app'), modal = $('#modal'), copy = Store.copy;
  let pointerDown = false, wanted = false, timer = 0, opener = null;

  /* ---------- drawing ---------- */
  function render() {
    wanted = false;
    if (!project()) S.pid = (all('projects').sort((a, b) => a.name < b.name ? -1 : 1)[0] || {}).id || '';
    if (S.pid && !pages().some(p => p[0] === S.page)) S.page = (pages()[0] || [''])[0];
    const a = document.activeElement, key = a && a.dataset && a.dataset.k, typed = key && 'value' in a && a.type !== 'checkbox' ? a.value : null;
    let range = null; try { range = key && a.selectionStart !== null ? [a.selectionStart, a.selectionEnd] : null; } catch (e) { /* date inputs have none */ }
    const y = scrollY, mscroll = ($('.modal') || {}).scrollTop, hadModal = !!$('.modal');
    const views = { overview: viewOverview, progress: viewProgress, scope: viewScope, materials: viewMaterials, invoices: viewInvoices, settings: viewSettings };
    const loading = !Store.ready() && !all('projects').length;
    const hidden = S.pid && !S.page;
    app.innerHTML = frame() + `<main class="in">${notices()}${loading ? '<p class="muted pad">Loading your records…</p>' : hidden ? '<p class="muted pad">The owner has not shared any pages with you yet.</p>' : S.pid ? views[S.page]() : viewStart()}</main>`;
    modal.innerHTML = modalHtml();
    app.inert = !!S.modal;
    if (S.modal && !hadModal) { const f = $('.modal input, .modal select, .modal textarea, .modal button'); if (f) f.focus(); }
    else if (key) {
      const el = document.querySelector(`[data-k="${CSS.escape(key)}"]`);
      if (el) { el.focus({ preventScroll: true }); if (a.dataset.dirty && typed !== null) { el.value = typed; el.dataset.dirty = 1; } if (range) try { el.setSelectionRange(...range); } catch (e) { /* not a text input */ } }
    }
    if ($('.modal') && mscroll) $('.modal').scrollTop = mscroll;
    scrollTo(0, y);
  }
  /* Redrawing between mouse-down and mouse-up would swallow the click, and redrawing under an open
     list or a half-typed figure would lose it, so those wait. */
  function schedule(fromDatabase) {
    const a = document.activeElement;
    if (pointerDown || (fromDatabase && a && (a.tagName === 'SELECT' || a.dataset.dirty))) { wanted = true; return; }
    clearTimeout(timer); timer = setTimeout(render, 0);
  }
  addEventListener('pointerdown', () => { pointerDown = true; }, true);
  ['pointerup', 'pointercancel', 'dragend'].forEach(n => addEventListener(n, () => setTimeout(() => { pointerDown = false; if (wanted) schedule(); }, 0), true));

  let toastTimer = 0;
  function toast(text, sticky) {
    const t = $('#toast'); t.textContent = text; t.className = 'show' + (sticky ? ' bad' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, sticky ? 9000 : 3500);
  }
  const ask = (title, text, yes, run, danger = true) => { S.modal = { kind: 'confirm', title, text, yes, run, danger }; };
  const patch = (c, id, change) => [c, id, { ...copy(D[c][id] || {}), ...change }];
  const nextOrder = list => Math.max(-1, ...list.map(x => x.order || 0)) + 1;
  const clearDraft = prefix => Object.keys(S.draft).filter(k => k.startsWith(prefix)).forEach(k => delete S.draft[k]);
  const remember = () => { try { localStorage.setItem('bcc_view', JSON.stringify({ pid: S.pid, cid: S.cid, page: S.page })); } catch (e) { /* private mode */ } };
  const itemDeletes = id => [['items', id, null], ...(D.recipes[id] ? [['recipes', id, null]] : []), ...logsOf(id).map(l => ['logs', l.id, null]),
    ...all('requests').filter(r => r.itemId === id).map(r => patch('requests', r.id, { itemId: '', contractId: reqContract(r) }))];
  const contractDeletes = cid => [['contracts', cid, null], ...categoriesOf(cid).map(k => ['categories', k.id, null]), ...itemsOf(cid).flatMap(i => itemDeletes(i.id))];
  const isBilled = ids => all('invoices').some(v => v.status !== 'void' && (v.lines || []).some(l => ids.includes(l.itemId)));
  const picked = () => Object.keys(S.sel).filter(id => S.sel[id] && D.items[id]);

  async function saveFile(filename, blob) {
    if (window.claude && claude.use) {
      const dl = await claude.use('downloads').catch(() => null);
      if (!dl) return toast('Downloads are not available in this view.', true);
      try { await dl.save({ filename, data: blob }); } catch (e) { toast('The file was not saved.', true); }
      return;
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  function exportCsv() {
    const dir = see('scope.direct'), amt = see('scope.amounts'), q = see('scope.qty');
    const rows = [['Contract', 'Category', 'Item', ...(q ? ['Qty', 'Unit'] : []), ...(amt && dir ? ['Group', 'Direct cost'] : []), ...(amt ? ['Contract amount'] : []), 'Complete %']];
    seenItems(curCid()).forEach(i => { const h = hid(i, 'amount'); rows.push([D.contracts[i.contractId].name, D.categories[i.categoryId].name, i.name, ...(q ? [hid(i, 'qty') ? '' : i.qty, hid(i, 'unit') ? '' : i.unit] : []), ...(amt && dir ? [i.group || '', h ? '' : i.amount] : []), ...(amt ? [h ? '' : sell(i)] : []), r2(itemPct(i))]); });
    saveFile(projectCode(project()) + '-scope.csv', new Blob([toCsv(rows)], { type: 'text/csv' }));
  }

  /* ---------- clicks ---------- */
  const acts = {
    go: v => { S.page = v; S.inv = ''; scrollTo(0, 0); },
    jump: v => { const [p, s] = v.split('|'); S.page = p; if (s) S.sub = s; S.inv = ''; S.cid = ''; scrollTo(0, 0); },
    contract: v => { S.cid = v; S.sel = {}; S.inv = ''; if (v) keepContract(v); },
    'open-contract': v => { S.cid = v; S.page = see('tab.progress') ? 'progress' : S.page; },
    sub: v => { S.sub = v; }, filter: v => { S.filter = v; }, afilter: v => { S.afilter = v; }, 'more-logs': () => { S.moreLogs = true; },
    undo: () => { const l = Store.undo(); if (l) toast('Undone: ' + l); }, redo: () => { const l = Store.redo(); if (l) toast('Redone: ' + l); },
    'viewas-off': () => { S.viewAs = ''; },
    'new-project': () => { S.modal = { kind: 'project' }; }, 'add-contract': () => { delete S.draft['nk.name']; S.modal = { kind: 'contract' }; },
    'modal-close': () => { S.modal = null; }, 'confirm-yes': () => { const run = S.modal.run; S.modal = null; run(); },
    edit: () => {
      const mark = [...document.querySelectorAll('[data-cat]')].find(e => e.getBoundingClientRect().bottom > 160), id = mark && mark.dataset.cat, top = mark && mark.getBoundingClientRect().top;
      S.edit = !S.edit; S.sel = {}; render();
      const now = id && $(`[data-cat="${id}"]`); if (now && scrollY) scrollBy(0, now.getBoundingClientRect().top - top);
    },
    cost: () => { S.cost = !S.cost; },
    fold: (v, el) => { S.open[v] = !S.open[v]; const c = el.closest('.cat'); c.classList.remove('peek'); c.classList.toggle('shut', !S.open[v]); el.setAttribute('aria-expanded', S.open[v]); return false; },
    pick: (v, el) => { S.sel[v] = el.checked; },
    'pick-cat': (v, el) => { itemsInCategory(v).forEach(i => { S.sel[i.id] = el.checked; }); },
    'sel-all': v => { itemsOf(v).forEach(i => { S.sel[i.id] = true; }); }, 'sel-none': () => { S.sel = {}; },
    'sel-del': () => { const ids = picked(); confirmItems(ids, `Delete ${ids.length} items?`); },
    'del-item': v => confirmItems([v], `Delete ${D.items[v].name}?`),
    'del-cat': v => { const l = itemsInCategory(v).map(i => i.id); if (l.length) confirmItems(l, `Delete ${D.categories[v].name}?`, [['categories', v, null]]); else Store.tx('Delete category', [['categories', v, null]]); },
    'del-contract': v => {
      if (all('invoices').some(i => i.contractId === v) || all('requests').some(r => reqContract(r) === v)) return toast('This contract has invoices or requests. Delete those first.', true);
      ask('Delete this contract?', `${esc(D.contracts[v].name)}, its scope and its progress entries will be deleted. You can undo this.`, 'Delete contract', () => { Store.tx('Delete contract', contractDeletes(v)); S.cid = ''; });
    },
    move: v => {
      const [c, id, d] = v.split('|'), r = D[c][id];
      let l = c === 'items' ? itemsInCategory(r.categoryId).filter(i => (i.group || '') === (r.group || '')) : c === 'categories' ? categoriesOf(r.contractId) : contractsOf(r.projectId);
      const i = l.findIndex(x => x.id === id), j = i + Number(d); if (j < 0 || j >= l.length) return false;
      l = l.slice(); l.splice(j, 0, l.splice(i, 1)[0]);
      const slots = l.map(x => x.order || 0).sort((a, b) => a - b).map((o, n, all) => n && o <= all[n - 1] ? null : o);
      Store.tx('Move', l.map((x, n) => patch(c, x.id, { order: slots.includes(null) ? n : slots[n] })));
    },
    vis: v => { const [c, id] = v.split('|'); S.modal = { kind: 'vis', targets: c === 'selection' ? picked().map(i => ['items', i]) : [[c, id]] }; },
    'vis-set': (v, el) => {
      const [r, f] = v.split('|');
      Store.tx('Visibility', S.modal.targets.map(([c, id]) => { const hide = copy(D[c][id].hide) || {}; hide[r] = (hide[r] || []).filter(x => x !== f); if (el.checked) hide[r].push(f); return patch(c, id, { hide }); }));
    },
    paste: () => { S.draft.paste = ''; S.modal = { kind: 'paste', wide: true }; },
    'paste-go': () => {
      const rows = parseBoq(S.draft.paste || ''), cid = curCid(); if (!rows.length) return toast('No rows found. Copy five columns: category, item, quantity, unit, direct cost.', true);
      const ops = [], cats = Object.fromEntries(categoriesOf(cid).map(k => [k.name.toLowerCase(), k.id])); let o = nextOrder(categoriesOf(cid)), n = nextOrder(itemsOf(cid));
      rows.forEach(({ category, ...r }) => { const name = category || 'General', key = name.toLowerCase(); if (!cats[key]) { cats[key] = Store.newId(); ops.push(['categories', cats[key], { projectId: S.pid, contractId: cid, name, order: o++ }]); } ops.push(['items', Store.newId(), { contractId: cid, categoryId: cats[key], group: '', order: n++, ...r }]); });
      Store.tx('Paste items', ops); S.modal = null; toast(`${rows.length} items added`);
    },
    csv: () => { exportCsv(); return false; },
    recipe: v => { S.modal = { kind: 'recipe', id: v, wide: true }; }, 'rec-edit': () => { S.edit = true; },
    'rec-add': () => saveRecipe(r => { r.lines.push({ kind: 'Material', desc: '', qty: 0, unit: '', cost: 0 }); }), 'rec-del': v => saveRecipe(r => { r.lines.splice(Number(v), 1); }),
    'rec-save': () => { const it = D.items[S.modal.id]; Store.tx('Save template', [['recipeTemplates', Store.newId(), { ...copy(D.recipes[it.id]), name: it.name }]]); toast('Saved as a template'); },
    del: v => { const [c, id] = v.split('|'); Store.tx('Delete', [[c, id, null]]); toast('Deleted. Press Undo to bring it back.'); },
    'rl-add': () => { reqLines().push(blankLine()); }, 'rl-del': v => { reqLines().splice(Number(v), 1); },
    'req-for': v => {
      const it = D.items[v], l = reqLines(); let n = l.findIndex(x => !x.itemId && !x.desc); if (n < 0) n = l.push(blankLine()) - 1;
      if (curCid() && curCid() !== it.contractId) S.cid = it.contractId; S.draft['req.contract'] = it.contractId; keepContract(it.contractId);
      Object.assign(l[n], { itemId: v, type: GROUP_TYPE[it.group] || l[n].type, unit: it.unit }); S.sub = 'requests'; render();
      const el = $(`[data-line="${n}|desc"]`); if (el) { el.focus(); el.scrollIntoView({ block: 'center' }); } return false;
    },
    'to-stock': v => {
      const r = D.requests[v], have = all('inventory').find(i => i.projectId === S.pid && i.name.toLowerCase() === r.desc.toLowerCase() && i.unit === r.unit), id = have ? have.id : Store.newId();
      Store.tx('Add to stock', [...(have ? [] : [['inventory', id, { projectId: S.pid, name: r.desc, unit: r.unit, min: 0 }]]), ['stockLog', Store.newId(), { projectId: S.pid, invId: id, date: today(), qty: r.qty, note: 'Delivered' }], patch('requests', v, { stocked: true })]); toast('Added to site stock');
    },
    'stock-move': v => { const [id, d] = v.split('|'); clearDraft('sm.'); S.modal = { kind: 'stock', id, dir: Number(d) }; },
    'del-stock': v => ask('Delete this stock item?', `${esc(D.inventory[v].name)} and its movements will be deleted.`, 'Delete', () => Store.tx('Delete stock item', [['inventory', v, null], ...stockLogsOf(v).map(l => ['stockLog', l.id, null])])),
    'new-inv': () => { S.newInv = !S.newInv; clearDraft('inv.'); }, inv: v => { S.inv = v; scrollTo(0, 0); },
    'inv-status': v => { const [id, status] = v.split('|'), set = () => Store.tx('Invoice ' + STAT[status].toLowerCase(), [patch('invoices', id, { status })]); if (status === 'void') ask('Void this invoice?', 'Its number stays used, and the work on it becomes ready to bill again.', 'Void invoice', set); else set(); },
    'del-inv': v => ask('Delete this invoice?', `${esc(D.invoices[v].number)} will be deleted and its work becomes ready to bill again.`, 'Delete invoice', () => { S.inv = ''; Store.tx('Delete invoice', [['invoices', v, null]]); }),
    'inv-line-del': v => { const [id, k, n] = v.split('|'), l = copy(D.invoices[id][k]); l.splice(Number(n), 1); Store.tx('Remove line', [patch('invoices', id, { [k]: l })]); },
    'inv-extra': v => { const [id, rid] = v.split('|'), r = D.requests[rid]; Store.tx('Add extra', [patch('invoices', id, { extras: [...(D.invoices[id].extras || []), { requestId: rid, name: r.desc, amount: extraAmount(r) }] })]); },
    pdf: v => { try { saveFile(D.invoices[v].number + '.pdf', invoicePdf(D.invoices[v])); } catch (e) { toast('The PDF could not be made. Check your connection and try again.', true); } return false; },
    access: (v, el) => { const [r, k] = v.split('|'), access = copy((D.settings.app || {}).access) || {}; access[r] = { ...access[r], [k]: el.checked }; Store.tx('Who sees what', [patch('settings', 'app', { access })]); },
    'access-reset': () => Store.tx('Reset visibility', [patch('settings', 'app', { access: {} })]),
    backup: () => { saveFile(`BlkLabs-backup-${today()}.json`, new Blob([JSON.stringify({ app: 'blklabs-construction-control', version: 1, saved: new Date().toISOString(), data: D }, null, 1)], { type: 'application/json' })); return false; },
    sample: () => { const s = sampleProject(); Store.tx('Load sample', s.ops); S.pid = s.pid; S.cid = s.main; S.page = 'overview'; toast('Sample project loaded'); },
    'del-project': v => {
      ask('Delete this project?', `Everything in ${esc(D.projects[v].name)} will be deleted: contracts, progress, requests, stock and invoices. Download a backup first if you may need it.`, 'Delete project', () => {
        const ops = [['projects', v, null], ...contractsOf(v).flatMap(c => contractDeletes(c.id))], done = new Set(ops.map(o => o[0] + o[1]));
        ['requests', 'inventory', 'stockLog', 'invoices', 'photos', 'logs'].forEach(c => all(c).filter(x => x.projectId === v && !done.has(c + x.id)).forEach(x => ops.push([c, x.id, null])));
        const last = new Map(ops.map(o => [o[0] + o[1], o])); all('requests').filter(x => x.projectId === v).forEach(x => last.set('requests' + x.id, ['requests', x.id, null]));
        S.pid = ''; S.page = 'overview'; Store.tx('Delete project', [...last.values()]);
      });
    },
  };
  function confirmItems(ids, title, more = []) {
    if (isBilled(ids)) return toast('Some of this work is on an invoice, so it cannot be deleted. Void the invoice first.', true);
    ask(title, 'Progress entries and recipes for it are deleted too. Requests stay, without a scope item. You can undo this.', 'Delete', () => { S.sel = {}; Store.tx('Delete items', [...ids.flatMap(itemDeletes), ...more]); });
  }
  function saveRecipe(change) { const r = copy(D.recipes[S.modal.id]) || { wastePct: 0, lines: [] }; delete r.id; change(r); Store.tx('Recipe', [['recipes', S.modal.id, r]]); }
  /* a request holds items from one contract only */
  function keepContract(cid) { let n = 0; (S.draft.reqLines || []).forEach(l => { if (l.itemId && (D.items[l.itemId] || {}).contractId !== cid) { l.itemId = ''; n++; } }); if (n) toast(`Cleared the scope item on ${n} line${n > 1 ? 's' : ''} from another contract`); if (S.draft['log.item'] && (D.items[S.draft['log.item']] || {}).contractId !== cid) S.draft['log.item'] = ''; }

  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
    if (S.modal && el.closest('#app')) return;
    const f = acts[el.dataset.act]; if (!f) return;
    if (f(el.dataset.v, el) !== false) { remember(); schedule(); }
  });

  /* ---------- typing and choosing ---------- */
  const selects = {
    project: v => { S.pid = v; S.cid = S.inv = ''; S.sel = {}; S.draft = {}; }, viewas: v => { S.viewAs = v; S.sel = {}; S.draft = {}; },
    'sel-group': v => { if (v) Store.tx('Move to group', picked().map(id => patch('items', id, { group: v === '-' ? '' : v }))); S.sel = {}; },
    'sel-cat': v => {
      if (!v) return; const contractId = D.categories[v].contractId, ids = picked();
      if (ids.some(id => D.items[id].contractId !== contractId) && isBilled(ids)) return toast('Work already invoiced cannot move to another contract.', true);
      let o = nextOrder(itemsInCategory(v)); Store.tx('Move to category', ids.flatMap(id => [patch('items', id, { categoryId: v, contractId, order: o++ }), ...all('requests').filter(r => r.itemId === id).map(r => patch('requests', r.id, { contractId }))])); S.sel = {}; S.open[v] = true;
    },
    'sel-copyvis': v => { if (v) { Store.tx('Copy visibility', picked().map(id => patch('items', id, { hide: copy(D.categories[v].hide) || {} }))); toast('Visibility copied'); } },
    'rec-use': v => { if (v) { const { name, id, ...r } = copy(D.recipeTemplates[v]); Store.tx('Use template', [['recipes', S.modal.id, r]]); } },
  };
  function commit(el) {
    const [c, id, f] = el.dataset.set.split('|'), t = el.dataset.t, raw = el.value;
    let v = t === 'num' ? r2(Math.max(f.includes('lines.') ? -Infinity : 0, toNum(raw))) : t === 'blanknum' ? (blank(raw.trim()) ? '' : Math.max(0, toNum(raw))) : t === 'bool' ? el.checked : raw.trim();
    delete el.dataset.dirty;
    if (f === 'name' && !v) { toast('A name is needed.', true); return schedule(); }
    if (el.type === 'date' && !v) return schedule();
    const old = D[c][id]; if (!old && c !== 'settings') return schedule();
    if (f.startsWith('lines.')) { const n = Number(f.split('.')[1]), lines = copy(old.lines); lines[n].amount = v; return Store.tx('Invoice line', [patch(c, id, { lines })]); }
    if (old && old[f] === v) return schedule();
    Store.tx('Edit', [patch(c, id, { [f]: v })]);
  }
  function refreshImpact() {
    const x = reqImpact(); document.querySelectorAll('[data-impact]').forEach(el => { el.innerHTML = impactHtml(x.lines[el.dataset.impact]); });
    const s = $('#impactsum'); if (s) s.innerHTML = impactSum();
  }
  document.addEventListener('input', e => {
    const el = e.target, d = el.dataset; if (d.set) d.dirty = 1;
    if (d.draft && el.tagName !== 'SELECT') { S.draft[d.draft] = el.type === 'checkbox' ? el.checked : el.value; if (d.live) { const r = parseBoq(el.value); $('#pastesum').textContent = `${r.length} items, ${money(sum(r, x => x.amount))}`; } }
    if (d.line && el.tagName !== 'SELECT') { const [n, f] = d.line.split('|'); reqLines()[n][f] = el.value; refreshImpact(); }
  });
  document.addEventListener('change', async e => {
    const el = e.target, d = el.dataset;
    if (el.id === 'restore') return restore(el);
    if (d.set) return commit(el);
    if (d.recipe) { const [n, f] = d.recipe.split('|'); return saveRecipe(r => { const v = ['qty', 'cost', 'wastePct'].includes(f) ? Math.max(0, toNum(el.value)) : el.value.trim(); if (n === '') r[f] = v; else r.lines[n][f] = f === 'qty' ? Math.round(v * 1e4) / 1e4 : f === 'cost' ? r2(v) : v; }); }
    if (d.actChange) { selects[d.actChange](el.value); remember(); return schedule(); }
    if (d.draft && el.tagName === 'SELECT') { S.draft[d.draft] = el.value; if (d.draft === 'req.contract') keepContract(el.value); return schedule(); }
    if (d.line && el.tagName === 'SELECT') { const [n, f] = d.line.split('|'), l = reqLines()[n]; l[f] = el.value; if (f === 'itemId' && D.items[el.value] && !l.unit) l.unit = D.items[el.value].unit; schedule(); }
  });
  /* figures show 1,234.00 at rest and the plain number, selected, while you type */
  document.addEventListener('focusin', e => { const el = e.target; if (el.dataset && 'raw' in el.dataset && !el.dataset.dirty) { el.value = el.dataset.raw; el.select(); el.dataset.jf = 1; } });
  document.addEventListener('mouseup', e => { if (e.target.dataset && e.target.dataset.jf) { e.preventDefault(); delete e.target.dataset.jf; } }, true);
  document.addEventListener('focusout', e => { const el = e.target; if (el.dataset && 'raw' in el.dataset && !el.dataset.dirty) el.value = fmt(toNum(el.dataset.raw)); if (el.dataset && el.dataset.set && el.dataset.dirty) commit(el); if (wanted) schedule(); });
  document.addEventListener('keydown', e => {
    const el = e.target;
    if (S.modal) {
      if (e.key === 'Escape') { S.modal = null; schedule(); }
      if (e.key === 'Tab') { const f = [...document.querySelectorAll('.modal button, .modal input, .modal select, .modal textarea')], i = f.indexOf(document.activeElement); if (e.shiftKey ? i <= 0 : i === f.length - 1) { e.preventDefault(); f[e.shiftKey ? f.length - 1 : 0].focus(); } }
    }
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.type !== 'checkbox';
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing && !S.modal && canWork()) { e.preventDefault(); acts[e.shiftKey ? 'redo' : 'undo'](); schedule(); }
    if (el.matches && el.matches('.scope .cell') && ['ArrowUp', 'ArrowDown', 'Enter'].includes(e.key)) {
      const col = [...el.closest('section').querySelectorAll('.scope .cell')].filter(x => x.dataset.set.split('|')[2] === el.dataset.set.split('|')[2]), next = col[col.indexOf(el) + (e.key === 'ArrowUp' ? -1 : 1)];
      e.preventDefault(); if (next) { next.focus(); next.select(); } else el.blur();
    }
  });

  /* ---------- forms ---------- */
  const forms = {
    project: () => {
      const g = k => String(S.draft['np.' + k] || '').trim(); if (!g('name')) return toast('Give the project a name.', true);
      const id = Store.newId(), cid = Store.newId(), keep = { taxRate: 12, netDays: 15 };
      Store.tx('New project', [['projects', id, { name: g('name'), location: g('location'), number: g('number'), client: g('client'), contingencyPct: 0, indirectMarkupPct: 0, taxOn: false, retentionPct: 0, markup: 0, ...keep }], ['contracts', cid, { projectId: id, name: 'Main contract', taxMode: '', order: 0 }], ['categories', Store.newId(), { projectId: id, contractId: cid, name: 'Preliminaries', order: 0 }]]);
      S.draft = {}; S.modal = null; S.pid = id; S.cid = cid; S.page = 'scope'; S.edit = true;
    },
    contract: () => {
      const name = String(S.draft['nk.name'] || '').trim(); if (!name) return toast('Give the contract a name.', true); const id = Store.newId(), cat = Store.newId();
      Store.tx('Add contract', [['contracts', id, { projectId: S.pid, name, taxMode: '', order: nextOrder(contractsOf(S.pid)) }], ['categories', cat, { projectId: S.pid, contractId: id, name: 'Preliminaries', order: 0 }]]);
      S.modal = null; S.cid = id; S.edit = true; S.open[cat] = true;
    },
    category: v => { const k = 'nc.' + v, name = String(S.draft[k] || '').trim(); if (!name) return; const id = Store.newId(), l = categoriesOf(curCid()); Store.tx('Add category', [['categories', id, { projectId: S.pid, contractId: curCid(), name, order: nextOrder(l) }]]); S.draft[k] = ''; S.open[id] = true; focusAfter('ni.name.' + id); },
    item: v => {
      const g = k => S.draft[`ni.${k}.${v}`] || '', name = String(g('name')).trim(); if (!name) return toast('Give the item a name.', true);
      Store.tx('Add item', [['items', Store.newId(), { contractId: D.categories[v].contractId, categoryId: v, name, qty: r2(Math.max(0, toNum(g('qty')))) || 1, unit: String(g('unit')).trim(), amount: r2(Math.max(0, toNum(g('amount')))), group: g('group'), order: nextOrder(itemsInCategory(v)) }]]);
      ['name', 'qty', 'unit', 'amount'].forEach(k => { S.draft[`ni.${k}.${v}`] = ''; }); focusAfter('ni.name.' + v);
    },
    log: () => {
      const g = k => S.draft['log.' + k] || '', it = D.items[g('item')], qty = r2(toNum(g('qty'))), url = String(g('photo')).trim();
      if (!it) return toast('Choose a scope item.', true); if (!qty && !url) return toast('Enter the quantity done, or paste a photo link.', true); if (!g('date')) return toast('Choose a date.', true); if (url && !safeUrl(url)) return toast('A photo link must start with https://', true);
      const ops = []; if (qty) ops.push(['logs', Store.newId(), { projectId: S.pid, itemId: it.id, date: g('date'), qty, note: String(g('note')).trim(), by: String(g('by')).trim() }]);
      if (url) ops.push(['photos', Store.newId(), { projectId: S.pid, itemId: it.id, date: g('date'), url, caption: String(g('note')).trim() || it.name }]);
      Store.tx('Log work', ops); ['qty', 'note', 'photo'].forEach(k => { S.draft['log.' + k] = ''; }); toast(`Saved. ${it.name} is at ${pc(itemPct(it))}.`);
    },
    request: (v, force) => {
      const lines = reqLines().filter(l => l.desc.trim() || l.itemId || l.qty), x = reqImpact(); if (!lines.length) return toast('Add at least one line.', true);
      if (lines.some(l => !l.desc.trim() || !(toNum(l.qty) > 0))) return toast('Every line needs a description and a quantity.', true);
      if (x.over.length && force !== true) return ask('Over allowance', x.over.map(id => esc(D.items[id].name)).join(', ') + ' would go over the allowance. Submit it anyway?', 'Submit anyway', () => forms.request('', true), false);
      Store.tx('Submit request', lines.map(l => ['requests', Store.newId(), { projectId: S.pid, contractId: reqFormCid(), itemId: l.itemId, type: l.type, desc: l.desc.trim(), qty: r2(toNum(l.qty)), unit: l.unit.trim(), unitCost: r2(Math.max(0, toNum(l.unitCost))), status: 'Requested', needed: S.draft['req.needed'], created: today(), billable: !!S.draft['req.billable'] }]));
      delete S.draft.reqLines; S.draft['req.billable'] = false; toast('Request submitted');
    },
    stock: () => { const g = k => S.draft['st.' + k] || '', name = String(g('name')).trim(), q = r2(toNum(g('qty'))); if (!name) return toast('Give the stock item a name.', true); const id = Store.newId(); Store.tx('Add stock item', [['inventory', id, { projectId: S.pid, name, unit: String(g('unit')).trim(), min: r2(Math.max(0, toNum(g('min')))) }], ...(q ? [['stockLog', Store.newId(), { projectId: S.pid, invId: id, date: today(), qty: q, note: 'Opening count' }]] : [])]); clearDraft('st.'); },
    stockmove: () => { const { id, dir } = S.modal, q = r2(toNum(S.draft['sm.qty'])); if (!(q > 0)) return toast('Enter a quantity.', true); if (dir < 0 && q > onHand(D.inventory[id])) return toast('That is more than you have on hand.', true); Store.tx(dir > 0 ? 'Stock in' : 'Use stock', [['stockLog', Store.newId(), { projectId: S.pid, invId: id, date: today(), qty: q * dir, note: String(S.draft['sm.note'] || '').trim() }]]); S.modal = null; },
    invoice: () => {
      const c = curCid() || S.draft['inv.contract'] || contracts()[0].id, from = S.draft['inv.from.' + c], to = S.draft['inv.to.' + c]; if (!from || !to || to < from) return toast('Check the period dates.', true);
      const id = Store.newId(); Store.tx('Create invoice', [['invoices', id, draftInvoice(S.pid, c, { from, to })]]); S.newInv = false; clearDraft('inv.'); S.inv = id;
    },
  };
  let focusKey = '';
  function focusAfter(k) { focusKey = k; }
  document.addEventListener('submit', e => { e.preventDefault(); const f = e.target; forms[f.dataset.form](f.dataset.v); remember(); pointerDown = false; render(); if (focusKey) { const el = $(`[data-k="${CSS.escape(focusKey)}"]`); if (el) { el.focus(); el.scrollIntoView({ block: 'center' }); } focusKey = ''; } });

  async function restore(el) {
    const file = el.files[0]; el.value = ''; if (!file) return;
    let data; try { const j = JSON.parse(await file.text()); if (j.app !== 'blklabs-construction-control' || !j.data || typeof j.data !== 'object') throw 0; data = j.data; } catch (e) { return toast('That file is not a backup from this app.', true); }
    const ops = COLLECTIONS.flatMap(c => Object.entries(data[c] || {}).filter(([id, d]) => /^[\w-]+$/.test(id) && d && typeof d === 'object').map(([id, d]) => [c, id, d]));
    const same = ops.filter(([c, id]) => D[c][id]).length;
    ask('Restore this backup?', `${ops.length} records will be added${same ? `, and ${same} that already exist will be replaced by the backup's copy` : ''}. You can undo this.`, 'Restore', () => { Store.tx('Restore backup', ops); toast('Backup restored'); }, false); schedule();
  }

  /* ---------- rest the pointer on a folded category to look inside ---------- */
  let peekTimer = 0;
  document.addEventListener('mouseover', e => { const c = e.target.closest && e.target.closest('.cat.shut'); if (!c || c.contains(e.relatedTarget)) return; clearTimeout(peekTimer); peekTimer = setTimeout(() => c.classList.add('peek'), 700); });
  document.addEventListener('mouseout', e => { const c = e.target.closest && e.target.closest('.cat'); if (!c || c.contains(e.relatedTarget)) return; clearTimeout(peekTimer); if (!c.contains(document.activeElement)) c.classList.remove('peek'); });
  document.addEventListener('mousedown', e => { const c = e.target.closest && e.target.closest('.cat.peek'); if (c && !e.target.closest('.cathead')) { S.open[c.dataset.cat] = true; c.classList.remove('peek', 'shut'); } });

  /* ---------- drag an item onto another to place it there ---------- */
  let dragged = '';
  document.addEventListener('dragstart', e => { const r = e.target.closest && e.target.closest('[data-drag]'); if (!r) return; if (document.activeElement.tagName === 'INPUT' && r.contains(document.activeElement)) return e.preventDefault(); dragged = r.dataset.drag; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragged); });
  document.addEventListener('dragover', e => { if (dragged && e.target.closest('[data-drag],[data-dropcat]')) e.preventDefault(); });
  document.addEventListener('dragend', () => { dragged = ''; });
  document.addEventListener('drop', e => {
    const row = e.target.closest('[data-drag]'), cat = e.target.closest('[data-dropcat]'); if (!dragged || !cat) return; e.preventDefault();
    const id = dragged, on = row && D.items[row.dataset.drag]; dragged = ''; if (on && on.id === id) return;
    const l = itemsInCategory(cat.dataset.dropcat).filter(i => i.id !== id), at = on ? l.findIndex(i => i.id === on.id) : l.length; l.splice(at, 0, D.items[id]);
    Store.tx('Move item', l.map((i, order) => patch('items', i.id, i.id === id ? { order, categoryId: cat.dataset.dropcat, group: on ? on.group || '' : i.group || '' } : { order }))); setTimeout(() => { pointerDown = false; schedule(); }, 0);
  });

  /* ---------- start ---------- */
  try { Object.assign(S, JSON.parse(localStorage.getItem('bcc_view') || '{}')); } catch (e) { /* nothing remembered */ }
  /* a new version reloads the page, so hand over what was being typed */
  const hot = window.claude && claude.hot, KEEP = ['pid', 'cid', 'page', 'sub', 'edit', 'open', 'draft', 'inv', 'newInv'];
  if (hot && hot.snapshot) { hot.snapshot(() => copy(Object.fromEntries(KEEP.map(k => [k, S[k]])))); if (hot.ready) hot.ready(d => { if (d) { KEEP.forEach(k => { if (k in d) S[k] = d[k]; }); schedule(); } }); }
  render();
  Store.start({ onChange: schedule, onNote: toast }).then(async () => {
    if (Store.mode() === 'local') return;
    const user = await claude.use('user').catch(() => null);
    if (user) S.real = await user.isOwner() ? 'owner' : await user.can('data.write') === false ? 'client' : 'internal';
    else S.real = 'client';
    schedule();
  });
}
