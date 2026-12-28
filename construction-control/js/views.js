/* views.js: turns the records into HTML. Every value typed by a person goes through esc(). */
'use strict';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const NF2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = n => NF2.format(n || 0);
const cur = () => (D.projects[S.pid] || {}).currency || '₱';
const money = n => (n < 0 ? '−' : '') + cur() + fmt(Math.abs(n || 0));
const pc = n => (n || 0).toFixed(1) + '%';
const niceDate = s => s ? parseDay(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const safeUrl = u => /^https:\/\//i.test(u || '') ? u : '';

/* S is what is on screen; it is not saved with the records */
const S = { pid: '', cid: '', page: 'overview', sub: 'requests', viewAs: '', real: 'owner', edit: false, cost: false, open: {}, sel: {}, draft: {}, inv: '', modal: null, filter: 'all', newInv: false };
const role = () => S.real === 'owner' ? (S.viewAs || 'owner') : S.real;
const isOwner = () => role() === 'owner';
const canWork = () => role() !== 'client' && Store.ready(); // logs, requests, stock and photos
const see = key => canSee(role(), key);
const hid = (rec, f) => isHidden(role(), rec, f);
const editing = () => isOwner() && S.edit && Store.ready();
const project = () => D.projects[S.pid];
const contracts = () => contractsOf(S.pid).filter(c => !hid({ contractId: c.id }, 'row'));
const seenItems = cid => scopeItems(S.pid, cid).filter(i => !hid(i, 'row'));
/* the one selected contract, shared by Progress, Scope, Materials and Invoices; null means all */
const curCid = () => { const l = contracts(); return l.length === 1 ? l[0].id : l.some(c => c.id === S.cid) ? S.cid : null; };

/* ---------- small building blocks ---------- */
const btn = (act, label, cls = '', v = '', more = '') => `<button type="button" class="btn ${cls}" data-act="${act}" data-v="${esc(v)}" data-k="${esc(act + v)}" ${more}>${label}</button>`;
const opt = (v, label, sel) => `<option value="${esc(v)}"${String(v) === String(sel ?? '') ? ' selected' : ''}>${esc(label)}</option>`;
const tile = (label, value, note = '', cls = '') => `<div class="tile ${cls}"><span>${label}</span><b>${value}</b>${note ? `<small>${note}</small>` : ''}</div>`;
const bar = (n, cls = '') => `<span class="bar ${cls}"><i style="width:${Math.max(0, Math.min(100, n))}%"></i></span>`;
const empty = (title, text, action = '') => `<div class="empty"><b>${title}</b><p>${text}</p>${action}</div>`;
/* inputs that save straight into a record */
const field = (col, id, f, v, o = {}) => `<input class="cell ${o.num ? 'n' : ''}" type="${o.type || 'text'}" ${o.num ? 'inputmode="decimal"' : ''} data-set="${col}|${id}|${f}" data-t="${o.num ? 'num' : o.keepBlank ? 'blanknum' : 'text'}"
  data-k="${col}|${id}|${f}" ${o.num ? `data-raw="${v ?? ''}"` : ''} value="${esc(o.num ? fmt(v) : v)}" aria-label="${esc(o.label || f)}" ${o.ph ? `placeholder="${esc(o.ph)}"` : ''}>`;
/* inputs that belong to a form not yet submitted */
const dv = (k, def = '') => S.draft[k] ?? (S.draft[k] = def);
const draft = (k, label, o = {}) => `<label class="f ${o.cls || ''}"><span>${label}</span>${o.options
  ? `<select data-draft="${k}" data-k="${k}">${o.options}</select>`
  : `<input type="${o.type || 'text'}" data-draft="${k}" data-k="${k}" value="${esc(dv(k, o.def))}" ${o.num ? 'inputmode="decimal"' : ''} placeholder="${esc(o.ph || '')}">`}</label>`;
const selectSet = (col, id, f, options, label) => `<select class="cell" data-set="${col}|${id}|${f}" data-k="${col}|${id}|${f}" aria-label="${esc(label)}">${options}</select>`;

function hideTags(rec) {
  if (!isOwner() || !rec.hide) return '';
  const names = { row: 'hidden', qty: 'no qty', unit: 'no unit', amount: 'no amount' };
  return ['client', 'internal'].filter(r => (rec.hide[r] || []).length).map(r => `<span class="tag hide">${r}: ${rec.hide[r].includes('row') ? 'hidden' : rec.hide[r].map(f => names[f]).join(', ')}</span>`).join('');
}
function contractTabs(label) {
  const list = contracts();
  if (list.length < 2) return '';
  const tab = (id, name) => `<button type="button" role="tab" aria-selected="${(curCid() || '') === id}" data-act="contract" data-v="${id}"><b>${esc(name)}</b><small>${label(id || null)}</small></button>`;
  return `<div class="tabs" role="tablist" aria-label="Contracts">${tab('', 'All contracts')}${list.map(c => tab(c.id, c.name)).join('')}</div>`;
}
/* rows grouped by category; on "All contracts" the band also names the contract */
function bands(items, cols, row, foot) {
  const cid = curCid(); let last = '', out = '';
  for (const it of items) {
    if (it.categoryId !== last) {
      last = it.categoryId;
      const k = D.categories[last] || {};
      out += `<tr class="band"><td colspan="${cols}">${cid ? '' : esc((D.contracts[it.contractId] || {}).name) + ' · '}${esc(k.name)}</td></tr>`;
    }
    out += row(it);
  }
  return out + (foot || '');
}
function itemOptions(cid, sel, none) {
  const groups = {};
  seenItems(cid).forEach(i => { const c = D.contracts[i.contractId], k = D.categories[i.categoryId] || {}; const g = (cid ? '' : c.name + ' · ') + (k.name || ''); (groups[g] = groups[g] || []).push(i); });
  return opt('', none, sel) + Object.entries(groups).map(([g, l]) => `<optgroup label="${esc(g)}">${l.map(i => opt(i.id, i.name, sel)).join('')}</optgroup>`).join('');
}

/* ---------- frame ---------- */
const PAGES = [['overview', 'Overview'], ['progress', 'Progress'], ['scope', 'Scope & Contract'], ['materials', 'Materials & Site'], ['invoices', 'Invoices'], ['settings', 'Settings']];
const pages = () => PAGES.filter(([k]) => k === 'settings' ? isOwner() : see('tab.' + k));
function frame() {
  const list = all('projects').sort((a, b) => a.name < b.name ? -1 : 1), p = project();
  return `<header class="top"><div class="in">
    <div class="brand"><b>BlkLabs Engineering</b><span>Construction Control and Management</span></div>
    <div class="tools">
      ${list.length ? `<select data-act-change="project" aria-label="Project" data-k="project">${list.map(x => opt(x.id, x.name, S.pid)).join('')}</select>` : ''}
      ${S.real === 'owner' ? btn('new-project', '+ Project', 'on') : ''}
      ${S.real === 'owner' && p ? `<select data-act-change="viewas" aria-label="View as" data-k="viewas">${opt('', 'View as: Owner', S.viewAs)}${opt('internal', 'View as: Internal', S.viewAs)}${opt('client', 'View as: Client', S.viewAs)}</select>` : ''}
      ${canWork() ? `${btn('undo', 'Undo', 'on', '', `${Store.canUndo() ? '' : 'disabled'} title="${esc(Store.canUndo() || 'Nothing to undo')}"`)}${btn('redo', 'Redo', 'on', '', `${Store.canRedo() ? '' : 'disabled'} title="${esc(Store.canRedo() || 'Nothing to redo')}"`)}` : ''}
    </div></div>
    ${p ? `<nav class="in" aria-label="Pages">${pages().map(([k, n]) => `<button type="button" data-act="go" data-v="${k}" ${S.page === k ? 'aria-current="page"' : ''}>${n}</button>`).join('')}</nav>` : ''}
  </header>`;
}
function notices() {
  const m = Store.mode();
  return (m === 'slow' ? '<p class="note warn">The saved records are taking a while to load. You can look around, but changes are off until they arrive.</p>' : '')
    + (m === 'lost' ? '<p class="note bad">This page lost its connection to the saved records. Reload it before making changes.</p>' : '')
    + (m === 'local' ? '<p class="note">Records are saved in this browser on this device only. Download a backup in Settings now and then.</p>' : '')
    + (S.viewAs ? `<p class="note warn">You are viewing as ${S.viewAs === 'client' ? 'a client' : 'an internal member'}. ${btn('viewas-off', 'Back to owner', 'small')}</p>` : '');
}

/* ---------- overview ---------- */
function attention() {
  const out = [], pid = S.pid, a = allowances(pid, null), t = today();
  scopeItems(pid, null).filter(i => a[i.id].allow > 0 && allowTone(a[i.id]) === 'over').forEach(i => out.push(['bad', `${esc(i.name)} is over its allowance${moneyOk(i) ? ' by ' + money(-allowLeft(a[i.id])) : ''}`, 'materials', 'allowances']));
  if (see('tab.materials')) {
    const late = requestsOf(pid, null).filter(r => isOpen(r) && r.needed && r.needed < t);
    if (late.length) out.push(['bad', `${late.length} request${late.length > 1 ? 's are' : ' is'} past the date needed`, 'materials', 'requests']);
    all('inventory').filter(i => i.projectId === pid && i.min && onHand(i) < i.min).forEach(i => out.push(['warn', `${esc(i.name)} is low: ${fmt(onHand(i))} ${esc(i.unit)} on hand`, 'materials', 'stock']));
  }
  if (see('tab.invoices')) billStats(pid, null).overdue.forEach(i => out.push(['bad', `${esc(i.number)} was due ${niceDate(i.due)}`, 'invoices', '']));
  const pr = contracts().filter(c => !itemsOf(c.id).length);
  if (isOwner()) pr.forEach(c => out.push(['warn', `${esc(c.name)} has no scope yet`, 'scope', '']));
  return out;
}
function viewOverview() {
  const p = project(), cs = contracts(), items = seenItems(null), b = billStats(S.pid, null), show = see('ov.money') && !items.some(i => hid(i, 'amount'));
  const value = sum(items, sell), done = progress(items), att = see('ov.attention') ? attention() : null;
  return `<div class="head"><div><h1>${esc(p.name)}</h1><p>${esc([p.location, p.client, projectCode(p)].filter(Boolean).join(' · '))}</p></div></div>
  <section class="hero"><div><b class="big">${pc(done)}</b><span>complete</span></div>
    <div class="lines">${cs.map(c => { const v = progress(seenItems(c.id)); return `<button type="button" class="line" data-act="open-contract" data-v="${c.id}"><span>${esc(c.name)}</span>${bar(v)}<b>${pc(v)}</b></button>`; }).join('') || '<p>No contracts yet.</p>'}</div></section>
  ${show ? `<div class="tiles">${tile('Contract value', money(value))}${tile('Work done', money(sum(items, earned)))}${see('tab.invoices') ? tile('Billed', money(b.billed)) + (see('inv.ready') ? tile('Ready to bill', money(readyToBill(S.pid, null)), '', 'key') : '') : ''}</div>` : ''}
  ${att ? `<h2>Needs attention</h2>${att.length ? `<ul class="att">${att.map(([c, text, page, sub]) => `<li class="${c}"><span>${text}</span>${see('tab.' + page) ? btn('jump', 'Open', 'small', page + '|' + sub) : ''}</li>`).join('')}</ul>` : '<p class="muted">Nothing is late, over its allowance or running low.</p>'}` : ''}`;
}

/* ---------- progress ---------- */
function viewProgress() {
  const cid = curCid(), items = seenItems(cid), ids = new Set(items.map(i => i.id));
  const logs = all('logs').filter(l => ids.has(l.itemId)).sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? 1 : -1);
  const photos = all('photos').filter(f => f.projectId === S.pid && (f.itemId ? ids.has(f.itemId) : !cid)).sort((a, b) => a.date < b.date ? 1 : -1);
  const showQ = i => see('scope.qty') && !hid(i, 'qty');
  const it = D.items[S.draft['log.item']];
  return `<div class="head"><div><h1>Progress</h1><p>${pc(progress(items))} of ${cid ? esc(D.contracts[cid].name) : 'the project'} is done, weighted by contract value.</p></div></div>
  ${contractTabs(id => pc(progress(seenItems(id))) + ' complete')}
  ${!items.length ? empty('No scope items yet', 'Progress is logged against the items in Scope & Contract.', see('tab.scope') ? btn('go', 'Open Scope & Contract', 'pri', 'scope') : '') : `
  ${canWork() ? `<form class="panel form" data-form="log"><h2>Log today's work</h2><div class="grid">
    ${draft('log.item', 'Scope item', { cls: 'wide', options: itemOptions(cid, dv('log.item'), 'Choose an item') })}
    ${draft('log.date', 'Date', { type: 'date', def: today() })}
    ${draft('log.qty', `Quantity done${it ? ` (${esc(it.unit)}, ${fmt(Math.max(0, plannedQty(it) - doneQty(it)))} left)` : ''}`, { num: true, ph: '0.00' })}
    ${draft('log.by', 'Logged by')}${draft('log.note', 'Note', { cls: 'wide' })}
    ${draft('log.photo', 'Photo link (Google Drive or Photos)', { cls: 'wide', ph: 'https://' })}</div>
    <button class="btn pri">Save entry</button></form>` : ''}
  <div class="scroll"><table class="stack"><thead><tr><th>Item</th><th class="n">Planned</th><th class="n">Done</th><th>Progress</th></tr></thead><tbody>
  ${bands(items, 4, i => `<tr><td class="name">${esc(i.name)}</td><td class="n" data-l="Planned">${showQ(i) ? fmt(plannedQty(i)) + ' ' + esc(i.unit) : '—'}</td><td class="n" data-l="Done">${showQ(i) ? fmt(doneQty(i)) : '—'}</td><td data-l="Progress"><span class="pline">${bar(itemPct(i))}<b>${pc(itemPct(i))}</b></span>${doneQty(i) > plannedQty(i) ? '<small class="red">More logged than planned</small>' : ''}</td></tr>`)}</tbody></table></div>
  ${see('progress.log') ? `<h2>Entry log</h2>${logs.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Date</th><th>Item</th><th class="n">Quantity</th><th>Note</th><th></th></tr></thead><tbody>${logs.slice(0, S.moreLogs ? 1e4 : 15).map(l => `<tr><td data-l="Date" class="nw">${niceDate(l.date)}</td><td data-l="Item">${esc(D.items[l.itemId].name)}</td><td class="n" data-l="Quantity">${fmt(l.qty)} ${esc(D.items[l.itemId].unit)}</td><td data-l="Note">${esc([l.note, l.by].filter(Boolean).join(' · '))}</td><td>${canWork() ? btn('del', 'Delete', 'quiet', 'logs|' + l.id) : ''}</td></tr>`).join('')}</tbody></table></div>${logs.length > 15 && !S.moreLogs ? btn('more-logs', `Show all ${logs.length} entries`, 'small') : ''}` : '<p class="muted">No entries yet.</p>'}` : ''}
  ${see('progress.photos') ? `<h2>Site photos</h2>${photos.length ? `<ul class="plain">${photos.map(f => `<li><a href="${esc(safeUrl(f.url))}" target="_blank" rel="noopener noreferrer">${esc(f.caption || 'Site photo')}</a> <span class="muted">${niceDate(f.date)}${f.itemId ? ' · ' + esc((D.items[f.itemId] || {}).name) : ''}</span> ${canWork() ? btn('del', 'Remove', 'quiet', 'photos|' + f.id) : ''}</li>`).join('')}</ul>` : '<p class="muted">Photos stay in your own Drive. Paste a link when you log work and it is listed here.</p>'}` : ''}`}`;
}

/* ---------- scope & contract ---------- */
function costPanel(ct) {
  if (!see('scope.direct') || hid({ contractId: ct.id }, 'amount')) return '';
  const b = buildUp(ct), ed = editing(), P = D.projects[ct.projectId];
  const strip = `<span><small>Direct</small><b>${money(b.direct)}</b></span><i>+</i><span><small>Contingency ${b.contingencyPct}%</small><b>${money(b.contingency)}</b></span><i>+</i><span><small>Markup ${b.markupPct}%</small><b>${money(b.markup)}</b></span><i>=</i><span class="tot"><small>Contract value</small><b>${money(b.value)}</b></span>${b.taxOn ? `<span><small>With ${b.taxRate}% tax</small><b>${money(b.total)}</b></span>` : ''}`;
  const own = (f, follow) => `<input class="cell n short" inputmode="decimal" data-set="contracts|${ct.id}|${f}" data-t="blanknum" data-k="ct|${f}" value="${esc(ct[f] ?? '')}" placeholder="${follow}" aria-label="${f}">%`;
  return `<section class="cost">${S.cost ? `<table><tbody>
    ${Object.entries(b.groups).filter(([, v]) => v).map(([g, v]) => `<tr><td>${g}</td><td></td><td class="n">${money(v)}</td></tr>`).join('')}
    <tr class="tot"><td>Direct cost</td><td></td><td class="n">${money(b.direct)}</td></tr>
    <tr><td>Contingency <small>of direct cost</small></td><td class="n">${ed ? own('contingencyPct', P.contingencyPct || 0) : b.contingencyPct + '%'}</td><td class="n">${money(b.contingency)}</td></tr>
    <tr><td>Markup <small>of direct cost + contingency</small></td><td class="n">${ed ? own('indirectMarkupPct', P.indirectMarkupPct || 0) : b.markupPct + '%'}</td><td class="n">${money(b.markup)}</td></tr>
    <tr class="tot"><td>Contract value</td><td></td><td class="n">${money(b.value)}</td></tr>
    <tr><td>Tax ${b.taxOn ? b.taxRate + '%' : 'not included'}</td><td class="n">${ed ? selectSet('contracts', ct.id, 'taxMode', opt('', `Follow project (${P.taxOn ? 'on' : 'off'})`, ct.taxMode) + opt('on', 'Include tax', ct.taxMode) + opt('off', 'No tax', ct.taxMode), 'Tax') : ''}</td><td class="n">${money(b.tax)}</td></tr>
    ${b.taxOn ? `<tr class="tot"><td>Total with tax</td><td></td><td class="n">${money(b.total)}</td></tr>` : ''}</tbody></table>${ed ? '<p class="muted">Leave a percentage empty to follow the project setting.</p>' : ''}`
    : `<div class="strip">${strip}</div>`}${btn('cost', S.cost ? 'Hide build-up' : ed ? 'Edit build-up' : 'Show build-up', 'small')}</section>`;
}
function scopeTable(k, items, ed, ctValue) {
  const dir = see('scope.direct'), amt = see('scope.amounts'), q = see('scope.qty'), w = see('scope.weight') && amt && !ed, rec = see('scope.recipe'), mar = rec && !ed; /* editing leaves room for the row buttons */
  const cols = [ed ? '<th class="w0"></th>' : '', '<th>Item</th>', q ? '<th class="n">Qty</th><th>Unit</th>' : '', amt ? '<th class="n">Rate</th>' : '', amt && dir ? '<th class="n">Direct</th>' : '', amt ? `<th class="n">${dir ? 'Contract' : 'Amount'}</th>` : '', w ? '<th class="n">Weight</th>' : '', mar ? '<th class="n">Budget</th><th class="n">Margin</th>' : '', rec ? '<th></th>' : '', ed ? '<th></th>' : ''].join('');
  const n = (cols.match(/<th/g) || []).length;
  const row = i => {
    const noA = hid(i, 'amount'), bud = rec ? recipeBudget(i) : null, rate = (dir ? i.amount || 0 : sell(i)) / plannedQty(i);
    return `<tr ${ed ? `draggable="true" data-drag="${i.id}"` : ''} class="${S.sel[i.id] ? 'picked' : ''}">
    ${ed ? `<td class="w0"><span class="grip" title="Drag to move"></span><input type="checkbox" data-act="pick" data-v="${i.id}" ${S.sel[i.id] ? 'checked' : ''} aria-label="Select ${esc(i.name)}"></td>` : ''}
    <td class="name">${ed ? field('items', i.id, 'name', i.name, { label: 'Item name' }) : esc(i.name)}${hideTags(i)}</td>
    ${q ? `<td class="n" data-l="Qty">${hid(i, 'qty') ? '—' : ed ? field('items', i.id, 'qty', i.qty, { num: true, label: 'Quantity' }) : fmt(i.qty)}</td><td data-l="Unit">${hid(i, 'unit') ? '—' : ed ? field('items', i.id, 'unit', i.unit, { label: 'Unit' }) : esc(i.unit)}</td>` : ''}
    ${amt ? `<td class="n" data-l="Rate">${noA ? '—' : money(rate)}</td>` : ''}
    ${amt && dir ? `<td class="n" data-l="Direct">${noA ? '—' : ed ? field('items', i.id, 'amount', i.amount, { num: true, label: 'Direct cost' }) : money(i.amount)}</td>` : ''}
    ${amt ? `<td class="n" data-l="${dir ? 'Contract' : 'Amount'}">${noA ? '—' : money(sell(i))}</td>` : ''}
    ${w ? `<td class="n" data-l="Weight">${noA || !ctValue ? '—' : pc(sell(i) / ctValue * 100)}</td>` : ''}
    ${mar ? `<td class="n" data-l="Budget">${bud === null ? '—' : money(bud)}</td><td class="n ${bud !== null && bud > i.amount ? 'red' : ''}" data-l="Margin">${bud === null ? '—' : money(r2(i.amount - bud))}</td>` : ''}${rec ? `<td>${btn('recipe', bud === null ? 'Add recipe' : 'Recipe', 'quiet', i.id)}</td>` : ''}
    ${ed ? `<td class="acts">${btn('move', '↑', 'quiet', `items|${i.id}|-1`, `aria-label="Move ${esc(i.name)} up"`)}${btn('move', '↓', 'quiet', `items|${i.id}|1`, `aria-label="Move ${esc(i.name)} down"`)}${btn('vis', 'Visibility', 'quiet', 'items|' + i.id)}${btn('del-item', 'Delete', 'quiet danger', i.id)}</td>` : ''}</tr>`;
  };
  const grouped = items.some(i => i.group), order = [...GROUPS, ''];
  const body = !grouped ? items.map(row).join('') : order.map(g => { const l = items.filter(i => (i.group || '') === g); return l.length ? `<tr class="band"><td colspan="${n}">${g || 'Ungrouped'}${amt && dir ? ` <b>${money(sum(l, i => i.amount || 0))}</b>` : ''}</td></tr>` + l.map(row).join('') : ''; }).join('');
  const add = ed ? `<form class="additem" data-form="item" data-v="${k.id}">${draft('ni.name.' + k.id, 'New item', { cls: 'wide' })}${draft('ni.qty.' + k.id, 'Qty', { num: true })}${draft('ni.unit.' + k.id, 'Unit')}${draft('ni.amount.' + k.id, 'Direct cost', { num: true })}${draft('ni.group.' + k.id, 'Group', { options: opt('', 'Ungrouped', dv('ni.group.' + k.id)) + GROUPS.map(g => opt(g, g, dv('ni.group.' + k.id))).join('') })}<button class="btn">Add item</button></form>` : '';
  return (items.length ? `<div class="scroll"><table class="stack scope"><thead><tr>${cols}</tr></thead><tbody>${body}</tbody></table></div>` : '<p class="muted pad">No items yet.</p>') + add;
}
function viewScope() {
  const cs = contracts(), cid = curCid(), ed = editing(), ct = D.contracts[cid], amt = see('scope.amounts'), dir = see('scope.direct');
  const head = `<div class="scopehead ${ed ? 'editing' : ''}"><div class="head"><div><h1>Scope & Contract ${ed ? '<span class="tag edit">Editing</span>' : ''}</h1><p>${ed ? 'Changes save as you make them.' : isOwner() ? `Viewing ${ct ? esc(ct.name) : 'all contracts'}. Nothing here changes until you press Edit.` : ct ? esc(ct.name) : 'All contracts'}</p></div>
    <div class="acts">${isOwner() ? btn('edit', ed ? '✓ Done editing' : ct || !cs.length ? 'Edit contract' : 'Edit contracts', ed ? 'amber' : 'pri') : ''}${ed && ct ? btn('paste', 'Paste from spreadsheet') + btn('vis', 'Visibility', '', 'contracts|' + ct.id) : ''}${see('scope.export') && cs.length ? btn('csv', 'Export CSV') : ''}${isOwner() ? btn('add-contract', '+ Add contract') : ''}</div></div>
    ${contractTabs(id => amt && !contracts().some(c => (!id || c.id === id) && hid({ contractId: c.id }, 'amount')) ? money(sum(seenItems(id).filter(i => !hid(i, 'amount')), sell)) : seenItems(id).length + ' items')}</div>`;
  if (!cs.length) return head + empty('No contract yet', 'Start with the main contract, then add a new one for each variation order.', isOwner() ? btn('add-contract', '+ Add contract', 'pri') : '');
  if (!ct) return head + `<div class="scroll"><table class="stack"><thead><tr><th>Contract</th>${amt && dir ? '<th class="n">Direct</th><th class="n">Contingency</th><th class="n">Markup</th>' : ''}${amt ? '<th class="n">Contract value</th><th class="n">With tax</th>' : ''}<th class="n">Complete</th></tr></thead><tbody>
    ${cs.map(c => { const b = buildUp(c), h = hid({ contractId: c.id }, 'amount') || seenItems(c.id).some(i => hid(i, 'amount')), m = v => h ? '—' : money(v); return `<tr><td class="name"><button type="button" class="link" data-act="contract" data-v="${c.id}">${esc(c.name)}</button>${hideTags(c)}</td>${amt && dir ? `<td class="n" data-l="Direct">${m(b.direct)}</td><td class="n" data-l="Contingency">${m(b.contingency)}</td><td class="n" data-l="Markup">${m(b.markup)}</td>` : ''}${amt ? `<td class="n" data-l="Contract value">${m(b.value)}</td><td class="n" data-l="With tax">${b.taxOn ? m(b.total) : 'No tax'}</td>` : ''}<td class="n" data-l="Complete">${pc(progress(seenItems(c.id)))}</td></tr>`; }).join('')}
    </tbody></table></div>`;
  const value = sum(itemsOf(cid), sell), cats = categoriesOf(cid).filter(k => !hid({ contractId: cid, categoryId: k.id }, 'row')).map(k => [k, itemsInCategory(k.id).filter(i => !hid(i, 'row'))]).filter(([, l]) => ed || l.length);
  const adder = n => ed ? `<form class="addcat" data-form="category" data-v="${n}">${draft('nc.' + n, n === 'a' ? 'New category' : 'Another category', { cls: 'wide' })}<button class="btn">Add category</button></form>` : '';
  return head + (ed ? `<div class="rename">${field('contracts', cid, 'name', ct.name, { label: 'Contract name' })}${hideTags(ct)}${btn('move', '← Move earlier', 'quiet', `contracts|${cid}|-1`)}${btn('move', 'Move later →', 'quiet', `contracts|${cid}|1`)}${btn('del-contract', 'Delete contract', 'quiet danger', cid)}</div>` : '') + costPanel(ct) + adder('a')
    + (cats.map(([k, l]) => {
      const shut = !S.open[k.id], noA = !amt || l.some(i => hid(i, 'amount')), v = i => dir ? i.amount || 0 : sell(i);
      const chips = [...GROUPS, ''].map(g => [g, l.filter(i => (i.group || '') === g)]).filter(([, x]) => x.length);
      return `<section class="cat ${shut ? 'shut' : ''}" data-cat="${k.id}" ${ed ? `data-dropcat="${k.id}"` : ''}><div class="cathead">
        <button type="button" class="chev" data-act="fold" data-v="${k.id}" aria-expanded="${!shut}" aria-label="${esc(k.name)}: show or hide items"></button>
        ${ed ? `<input type="checkbox" data-act="pick-cat" data-v="${k.id}" ${l.length && l.every(i => S.sel[i.id]) ? 'checked' : ''} aria-label="Select all in ${esc(k.name)}">` : ''}
        ${ed ? field('categories', k.id, 'name', k.name, { label: 'Category name' }) : `<h2>${esc(k.name)}</h2>`}${hideTags(k)}<b class="n">${noA ? '' : money(sum(l, v))}</b>
        ${ed ? `<span class="acts">${btn('move', '↑', 'quiet', `categories|${k.id}|-1`, `aria-label="Move ${esc(k.name)} up"`)}${btn('move', '↓', 'quiet', `categories|${k.id}|1`, `aria-label="Move ${esc(k.name)} down"`)}${btn('vis', 'Visibility', 'quiet', 'categories|' + k.id)}${btn('del-cat', 'Delete', 'quiet danger', k.id)}</span>` : ''}</div>
        <div class="chips">${chips.map(([g, x]) => `<span class="${g ? '' : 'un'}">${g || (chips.length > 1 ? 'Ungrouped' : 'Items')} <b>${noA ? '' : money(sum(x, v))}</b> ${x.length} item${x.length > 1 ? 's' : ''}</span>`).join('') || '<span>No items yet</span>'}</div>
        <div class="foldw"><div>${scopeTable(k, l, ed, value)}</div></div></section>`;
    }).join('') || (ed ? '' : empty('No items in this contract yet', 'Add categories and items, or paste a bill of quantities.', isOwner() ? btn('edit', 'Edit contract to add its scope', 'pri') : ''))) + (cats.length ? adder('b') : '') + (ed ? selectBar(cid) : '');
}
function selectBar(cid) {
  const ids = Object.keys(S.sel).filter(id => S.sel[id] && D.items[id]);
  if (!ids.length) return '';
  const cats = contractsOf(S.pid).flatMap(c => categoriesOf(c.id).map(k => [k.id, (c.id === cid ? '' : c.name + ' · ') + k.name]));
  return `<div class="selbar" role="region" aria-label="Selection"><b>${ids.length} selected</b>${btn('sel-all', 'Select all', 'small', cid)}${btn('sel-none', 'Clear', 'small')}
    <select data-act-change="sel-group" aria-label="Move to group">${opt('', 'Move to group…')}${GROUPS.map(g => opt(g, g)).join('')}${opt('-', 'Ungrouped')}</select>
    <select data-act-change="sel-cat" aria-label="Move to category">${opt('', 'Move to category…')}${cats.map(([v, n]) => opt(v, n)).join('')}</select>
    <select data-act-change="sel-copyvis" aria-label="Copy visibility from">${opt('', 'Copy visibility from…')}${cats.map(([v, n]) => opt(v, n)).join('')}</select>
    ${btn('vis', 'Visibility', 'small', 'selection|')}${btn('sel-del', 'Delete', 'small danger')}</div>`;
}

/* ---------- materials & site ---------- */
const moneyOk = it => see('mat.costs') && see('scope.direct') && see('scope.amounts') && !hid(it, 'amount');
const TONE = { ok: 'On track', low: 'Running low', over: 'Over', none: 'No allowance' };
function allowBar(a, mine = 0) {
  const base = Math.max(a.allow, a.spent + a.committed + mine) || 1, w = n => (n / base * 100).toFixed(2) + '%';
  return `<span class="bar allow"><i style="width:${w(a.spent)}"></i><i class="ord" style="width:${w(a.committed)}"></i><i class="mine" style="width:${w(mine)}"></i>${a.spent + a.committed + mine > a.allow && a.allow > 0 ? `<u style="left:${w(a.allow)}"></u>` : ''}</span>`;
}
const blankLine = itemId => ({ type: 'Material', desc: '', itemId: itemId || '', qty: '', unit: '', unitCost: '' });
const reqLines = () => S.draft.reqLines || (S.draft.reqLines = [blankLine()]);
const reqFormCid = () => curCid() || S.draft['req.contract'] || (contracts()[0] || {}).id;
/* what each line would do to its allowance, counting the lines above it as on order */
function reqImpact() {
  const a = allowances(S.pid, null), out = reqLines().map(l => {
    const base = a[l.itemId]; if (!l.itemId || !base) return null;
    const mine = r2(toNum(l.qty) * toNum(l.unitCost)), before = { ...base };
    base.committed = r2(base.committed + mine);
    return { it: D.items[l.itemId], before, mine, left: allowLeft(base), after: { ...base } };
  });
  const over = [...new Set(out.filter(x => x && x.before.allow > 0 && x.left < 0).map(x => x.it.id))];
  return { lines: out, over, total: r2(sum(reqLines(), l => toNum(l.qty) * toNum(l.unitCost))), n: new Set(out.filter(Boolean).map(x => x.it.id)).size, after: a };
}
function impactHtml(x) {
  if (!x) return '';
  const { it, before: b, mine, left, after } = x, tone = allowTone(after), used = v => b.allow ? pc(v / b.allow * 100) : '—';
  return `<b>${esc(it.name)}</b> <span class="tag t-${tone}">${TONE[tone]}</span> ${allowBar(b, mine)} ${moneyOk(it) ? `Allowance ${money(b.allow)}, spent ${money(b.spent)}, on order ${money(b.committed)}. <b class="${left < 0 ? 'red' : ''}">${left < 0 ? money(-left) + ' over' : money(left) + ' left'} after this line.</b>` : `${used(b.spent + b.committed)} of allowance used, <b>${used(b.spent + b.committed + mine)} after this line.</b>`}`;
}
function impactSum() {
  const x = reqImpact();
  return `${see('mat.costs') ? `<p>This request comes to <b>${money(x.total)}</b>${x.n ? ` and draws from ${x.n} scope allowance${x.n > 1 ? 's' : ''}` : ''}.</p>` : ''}${x.over.map(id => `<p class="red">${esc(D.items[id].name)} would go over its allowance${moneyOk(D.items[id]) ? ' by ' + money(-allowLeft(x.after[id])) : ''}.</p>`).join('')}`;
}
function requestForm() {
  const cid = curCid(), fc = reqFormCid(), imp = reqImpact(), lines = reqLines();
  const li = (i, f, o = {}) => o.options ? `<select data-line="${i}|${f}" data-k="rl.${i}.${f}" aria-label="${o.label}">${o.options}</select>` : `<input data-line="${i}|${f}" data-k="rl.${i}.${f}" value="${esc(lines[i][f])}" aria-label="${o.label}" placeholder="${o.ph || o.label}" ${o.num ? 'inputmode="decimal" class="n"' : ''}>`;
  return `<form class="panel form" data-form="request"><h2>New request</h2><div class="grid">
    ${cid || contracts().length < 2 ? `<div class="f"><span>Contract</span><b class="fixed">${esc((D.contracts[fc] || {}).name)}</b></div>` : draft('req.contract', 'Contract', { options: contracts().map(c => opt(c.id, c.name, fc)).join('') })}
    ${draft('req.needed', 'Needed by', { type: 'date', def: addDays(today(), 7) })}<label class="f check"><input type="checkbox" data-draft="req.billable" data-k="req.billable" ${S.draft['req.billable'] ? 'checked' : ''}><span>Bill to the client as an extra</span></label></div>
    <div class="reqlines">${lines.map((l, i) => `<div class="rl">${li(i, 'type', { label: 'Type', options: TYPES.map(t => opt(t, t, l.type)).join('') })}${li(i, 'desc', { label: 'Description' })}${li(i, 'itemId', { label: 'Scope item', options: itemOptions(fc, l.itemId, 'Not linked to an item') })}${li(i, 'qty', { label: 'Qty', num: true })}${li(i, 'unit', { label: 'Unit' })}${li(i, 'unitCost', { label: 'Unit cost', num: true })}${lines.length > 1 ? btn('rl-del', '×', 'quiet', i, 'aria-label="Remove line"') : '<span></span>'}<div class="impact" data-impact="${i}">${impactHtml(imp.lines[i])}</div></div>`).join('')}</div>
    ${btn('rl-add', '+ Add line', 'small')}<div id="impactsum">${impactSum()}</div><button class="btn pri">Submit request</button></form>`;
}
function viewRequests() {
  const cid = curCid(), costs = see('mat.costs'), a = allowances(S.pid, null);
  const seen = new Set(contracts().map(c => c.id)), f = S.filter;
  const list = requestsOf(S.pid, cid).filter(r => seen.has(reqContract(r)) && (f === 'all' || (f === 'open') === isOpen(r))).sort((x, y) => (isOpen(y) - isOpen(x)) || (x.needed < y.needed ? 1 : -1));
  const row = r => {
    const it = D.items[r.itemId], late = isOpen(r) && r.needed && r.needed < today(), left = it && a[it.id] ? allowLeft(a[it.id]) : 0;
    return `<tr><td class="name"><b>${esc(r.desc)}</b><small><span class="tag">${r.type}</span> ${it ? esc(it.name) : 'Not linked to an item'}${it && a[it.id].allow > 0 ? ` · <span class="${left < 0 ? 'red' : ''}">${moneyOk(it) ? (left < 0 ? money(-left) + ' over' : money(left) + ' left') : pc((a[it.id].spent + a[it.id].committed) / a[it.id].allow * 100) + ' of allowance used'}</span>` : ''}${r.billable ? ' · Billable extra' : ''}</small></td>
    <td class="n" data-l="Qty">${fmt(r.qty)} ${esc(r.unit)}</td>${costs ? `<td class="n" data-l="Unit cost">${canWork() ? field('requests', r.id, 'unitCost', r.unitCost, { num: true, label: 'Unit cost' }) : money(r.unitCost)}</td><td class="n" data-l="Cost">${money(reqCost(r))}</td>` : ''}
    <td data-l="Status">${canWork() ? selectSet('requests', r.id, 'status', STATUSES[r.type].map(s => opt(s, s, r.status)).join(''), 'Status') : esc(r.status)}<small class="${late ? 'red' : ''}">${late ? 'Late, needed' : 'Needed'} ${niceDate(r.needed)}</small></td>
    <td>${canWork() ? (r.type === 'Material' && isReceived(r) && !r.stocked && see('mat.stock') ? btn('to-stock', 'Add to stock', 'quiet', r.id) : '') + btn('del', 'Delete', 'quiet danger', 'requests|' + r.id) : ''}</td></tr>`;
  };
  const cols = costs ? 6 : 4, groups = cid ? [[null, list]] : contracts().map(c => [c, list.filter(r => reqContract(r) === c.id)]).filter(([, l]) => l.length);
  return (canWork() && contracts().length ? requestForm() : '') + `<div class="filters">${[['all', 'All'], ['open', 'Open'], ['done', 'Received or cancelled']].map(([k, n]) => btn('filter', n, 'small ' + (f === k ? 'cur' : ''), k)).join('')}</div>`
    + (list.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Request</th><th class="n">Qty</th>${costs ? '<th class="n">Unit cost</th><th class="n">Cost</th>' : ''}<th>Status</th><th></th></tr></thead><tbody>${groups.map(([c, l]) => (c ? `<tr class="band"><td colspan="${cols}">${esc(c.name)}</td></tr>` : '') + l.map(row).join('')).join('')}</tbody></table></div>` : '<p class="muted">No requests here.</p>');
}
function viewAllowances() {
  const cid = curCid(), a = allowances(S.pid, cid), items = seenItems(cid), show = see('mat.costs') && see('scope.direct') && see('scope.amounts') && !items.some(i => hid(i, 'amount'));
  const T = k => r2(sum(items, i => a[i.id][k]) + a._none[k]), left = r2(T('allow') - T('spent') - T('committed'));
  const f = S.afilter || 'all', list = items.filter(i => f === 'all' || (f === 'req' ? a[i.id].n : ['low', 'over'].includes(allowTone(a[i.id]))));
  const row = i => { const x = a[i.id], t = allowTone(x), l = allowLeft(x); return `<tr><td class="name">${esc(i.name)}</td>${show ? `<td class="n" data-l="Allowance">${money(x.allow)}</td><td class="n" data-l="Spent">${money(x.spent)}</td><td class="n" data-l="On order">${money(x.committed)}</td><td class="n ${l < 0 ? 'red' : ''}" data-l="Remaining">${money(l)}</td>` : ''}<td data-l="Used"><span class="pline">${allowBar(x)}<b>${x.allow ? pc((x.spent + x.committed) / x.allow * 100) : '—'}</b></span></td><td data-l="Status"><span class="tag t-${t}">${TONE[t]}</span></td><td>${canWork() ? btn('req-for', 'Request', 'small', i.id) : ''}</td></tr>`; };
  const n = show ? 8 : 4;
  return (show ? `<div class="tiles">${tile('Allowances', money(T('allow')))}${tile('Spent', money(T('spent')))}${tile('On order', money(T('committed')))}${tile('Remaining', money(left), '', left < 0 ? 'neg' : 'key')}</div>` : '')
    + `<div class="filters">${[['all', 'All items'], ['req', 'With requests'], ['low', 'Low or over']].map(([k, t]) => btn('afilter', t, 'small ' + (f === k ? 'cur' : ''), k)).join('')}</div>
    ${list.length || a._none.n ? `<div class="scroll"><table class="stack"><thead><tr><th>Item</th>${show ? '<th class="n">Allowance</th><th class="n">Spent</th><th class="n">On order</th><th class="n">Remaining</th>' : ''}<th>Used</th><th>Status</th><th></th></tr></thead><tbody>${bands(list, n, row, (a._none.n && f !== 'low' ? `<tr class="band"><td colspan="${n}">Not linked to a scope item: ${a._none.n} request${a._none.n > 1 ? 's' : ''}${show ? ', ' + money(a._none.spent) + ' spent, ' + money(a._none.committed) + ' on order' : ''}</td></tr>` : '') + (show && f === 'all' ? `<tr class="tot"><td>All allowances</td><td class="n" data-l="Allowance">${money(T('allow'))}</td><td class="n" data-l="Spent">${money(T('spent'))}</td><td class="n" data-l="On order">${money(T('committed'))}</td><td class="n" data-l="Remaining">${money(left)}</td><td colspan="3"></td></tr>` : ''))}</tbody></table></div>` : '<p class="muted">No items match this filter.</p>'}`;
}
function viewStock() {
  const list = all('inventory').filter(i => i.projectId === S.pid).sort((a, b) => a.name < b.name ? -1 : 1);
  return `<p class="muted">Site stock covers the whole project, because there is one site.</p>
  ${canWork() ? `<form class="panel form" data-form="stock"><h2>Add a stock item</h2><div class="grid">${draft('st.name', 'Name', { cls: 'wide' })}${draft('st.unit', 'Unit')}${draft('st.qty', 'On hand now', { num: true })}${draft('st.min', 'Warn me below', { num: true })}</div><button class="btn pri">Add stock item</button></form>` : ''}
  ${list.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Item</th><th class="n">On hand</th><th>Last movement</th><th></th></tr></thead><tbody>${list.map(i => { const last = stockLogsOf(i.id)[0], h = onHand(i); return `<tr><td class="name">${esc(i.name)}</td><td class="n" data-l="On hand"><b class="${i.min && h < i.min ? 'red' : ''}">${fmt(h)}</b> ${esc(i.unit)}${i.min && h < i.min ? '<small class="red">Low</small>' : ''}</td><td data-l="Last movement">${last ? `${last.qty > 0 ? 'In' : 'Out'} ${fmt(Math.abs(last.qty))} on ${niceDate(last.date)}${last.note ? ', ' + esc(last.note) : ''}` : '—'}</td><td class="acts">${canWork() ? btn('stock-move', 'Stock in', 'small', i.id + '|1') + btn('stock-move', 'Use', 'small', i.id + '|-1') + btn('del-stock', 'Delete', 'quiet danger', i.id) : ''}</td></tr>`; }).join('')}</tbody></table></div>` : '<p class="muted">No stock items yet.</p>'}`;
}
function viewCvb() {
  const cid = curCid(), a = allowances(S.pid, cid), items = seenItems(cid).filter(i => !hid(i, 'amount'));
  const showB = see('scope.recipe'), bud = i => (showB ? recipeBudget(i) : null) ?? (i.amount || 0), T = f => r2(sum(items, f));
  const byType = t => r2(sum(requestsOf(S.pid, cid).filter(r => r.type === t && isReceived(r)), reqCost));
  return `<div class="tiles">${TYPES.map(t => tile(t + ' cost to date', money(byType(t)))).join('')}${tile('Total cost to date', money(TYPES.reduce((s, t) => s + byType(t), 0)), '', 'key')}</div>
  <p class="muted">Budget is the recipe cost where an item has a recipe, and its direct cost where it does not. Expected cost is the budget for the work done so far.</p>
  <div class="scroll"><table class="stack"><thead><tr><th>Item</th><th class="n">Budget</th><th class="n">Done</th><th class="n">Expected cost</th><th class="n">Actual cost</th><th class="n">Difference</th></tr></thead><tbody>
  ${bands(items, 6, i => { const e = r2(bud(i) * itemPct(i) / 100), d = r2(e - a[i.id].spent); return `<tr><td class="name">${esc(i.name)}${showB && recipeBudget(i) !== null ? ' <span class="tag">Recipe</span>' : ''}</td><td class="n" data-l="Budget">${money(bud(i))}</td><td class="n" data-l="Done">${pc(itemPct(i))}</td><td class="n" data-l="Expected cost">${money(e)}</td><td class="n" data-l="Actual cost">${money(a[i.id].spent)}</td><td class="n ${d < 0 ? 'red' : ''}" data-l="Difference">${money(d)}</td></tr>`; }, `<tr class="tot"><td>Total</td><td class="n" data-l="Budget">${money(T(bud))}</td><td></td><td class="n" data-l="Expected cost">${money(T(i => r2(bud(i) * itemPct(i) / 100)))}</td><td class="n" data-l="Actual cost">${money(T(i => a[i.id].spent))}</td><td></td></tr>`)}</tbody></table></div>`;
}
function viewMaterials() {
  const subs = [['requests', 'Requests', viewRequests, true], ['allowances', 'Allowances', viewAllowances, see('mat.allow')], ['stock', 'Site stock', viewStock, see('mat.stock')], ['cvb', 'Cost vs budget', viewCvb, see('mat.cvb') && see('scope.direct')]].filter(s => s[3]);
  const cur = subs.find(s => s[0] === S.sub) || subs[0];
  return `<div class="head"><div><h1>Materials & Site</h1><p>Requests draw on each scope item's allowance, which is its direct cost.</p></div></div>
  ${contractTabs(id => requestsOf(S.pid, id).filter(isOpen).length + ' open requests')}
  <div class="subs">${subs.map(s => `<button type="button" data-act="sub" data-v="${s[0]}" ${s === cur ? 'aria-current="true"' : ''}>${s[1]}</button>`).join('')}</div>${cur[2]()}`;
}

/* ---------- invoices ---------- */
const STAT = { draft: 'Draft', sent: 'Sent', paid: 'Paid', void: 'Void' };
const invVisible = i => (see('inv.drafts') || ['sent', 'paid'].includes(i.status)) && !hid({ contractId: i.contractId }, 'row');
function viewInvoices() {
  const inv = D.invoices[S.inv];
  if (inv && inv.projectId === S.pid && invVisible(inv)) return viewInvoice(inv);
  const cid = curCid(), st = billStats(S.pid, cid), list = invoicesOf(S.pid, cid).filter(invVisible).reverse(), ready = see('inv.ready');
  const c = cid || S.draft['inv.contract'] || (contracts()[0] || {}).id, per = c ? nextPeriod(S.pid, c) : {};
  const groups = cid ? [[null, list]] : contracts().map(k => [k, list.filter(i => i.contractId === k.id)]).filter(([, l]) => l.length);
  return `<div class="head"><div><h1>Invoices</h1><p>Progress billing. Each contract is billed on its own periods.</p></div>${isOwner() && contracts().length ? btn('new-inv', S.newInv ? 'Close' : '+ New invoice', S.newInv ? '' : 'pri') : ''}</div>
  ${contractTabs(id => { const n = invoicesOf(S.pid, id).filter(invVisible).length; return `${n} invoice${n === 1 ? '' : 's'}${ready ? ' · ' + money(readyToBill(S.pid, id)) + ' ready' : ''}`; })}
  <div class="tiles">${ready ? tile('Ready to bill', money(readyToBill(S.pid, cid)), '', 'key') : ''}${tile('Awaiting payment', money(st.awaiting), st.overdue.length ? st.overdue.length + ' overdue' : '', st.overdue.length ? 'neg' : '')}${tile('Paid', money(st.paid))}${tile('Retention held', money(st.retention))}</div>
  ${S.newInv && isOwner() ? `<form class="panel form" data-form="invoice"><h2>New invoice</h2><div class="grid">${cid || contracts().length < 2 ? `<div class="f"><span>Contract</span><b class="fixed">${esc(D.contracts[c].name)}</b></div>` : draft('inv.contract', 'Contract', { options: contracts().map(k => opt(k.id, k.name, c)).join('') })}
    ${draft('inv.from.' + c, 'Period from', { type: 'date', def: per.from })}${draft('inv.to.' + c, 'Period to', { type: 'date', def: per.to })}<div class="f"><span>Ready to bill</span><b class="fixed">${money(readyToBill(S.pid, c))}</b></div></div><button class="btn pri">Create draft</button></form>` : ''}
  ${list.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Number</th><th>Period</th><th>Due</th><th class="n">Amount due</th><th>Status</th></tr></thead><tbody>${groups.map(([k, l]) => (k ? `<tr class="band"><td colspan="5">${esc(k.name)}</td></tr>` : '') + l.map(i => `<tr><td class="name"><button type="button" class="link" data-act="inv" data-v="${i.id}">${esc(i.number)}</button></td><td data-l="Period">${niceDate(i.from)} to ${niceDate(i.to)}</td><td data-l="Due" class="nw">${niceDate(i.due)}</td><td class="n" data-l="Amount due">${money(invoiceTotals(i).due)}</td><td data-l="Status">${statusTag(i)}</td></tr>`).join('')).join('')}</tbody></table></div>` : empty('No invoices yet', ready && readyToBill(S.pid, cid) > 0 ? `${money(readyToBill(S.pid, cid))} of finished work is ready to bill.` : 'Log progress first. The finished work becomes ready to bill.')}`;
}
const statusTag = i => i.status === 'sent' && i.due && i.due < today() ? '<span class="tag t-over">Overdue</span>' : `<span class="tag s-${i.status}">${STAT[i.status]}</span>`;
function viewInvoice(i) {
  const t = invoiceTotals(i), ed = isOwner() && i.status === 'draft' && Store.ready(), p = project(), biz = D.settings.app || {}, extras = ed ? availableExtras(i) : [];
  const date = f => ed ? field('invoices', i.id, f, i[f], { type: 'date', label: f }) : `<b>${niceDate(i[f])}</b>`;
  return `<div class="head"><div>${btn('inv', '← All invoices', 'quiet', '')}<h1>${esc(i.number)} ${statusTag(i)}</h1></div><div class="acts">
    ${see('inv.pdf') ? btn('pdf', 'Download PDF', 'pri', i.id) : ''}${isOwner() ? (i.status === 'draft' ? btn('inv-status', 'Mark as sent', '', i.id + '|sent') : '') + (i.status === 'sent' ? btn('inv-status', 'Mark as paid', '', i.id + '|paid') + btn('inv-status', 'Back to draft', '', i.id + '|draft') : '') + (i.status === 'paid' ? btn('inv-status', 'Mark as unpaid', '', i.id + '|sent') : '') + (i.status !== 'void' ? btn('inv-status', 'Void', 'danger quiet', i.id + '|void') : '') + (['draft', 'void'].includes(i.status) ? btn('del-inv', 'Delete', 'danger quiet', i.id) : '') : ''}</div></div>
  <article class="paper"><div class="two"><div><h2>${esc(biz.company || 'BlkLabs Engineering')}</h2><p>${esc(biz.address)}${biz.tin ? `<br>TIN ${esc(biz.tin)}` : ''}</p></div><div class="right"><h2>Progress invoice</h2><p>${esc(i.number)}</p></div></div>
    <div class="two"><div><small>Bill to</small><p><b>${esc(p.client || 'Client name not set')}</b><br>${esc(p.clientAddress)}</p><small>Project</small><p>${esc(p.name)}, ${esc((D.contracts[i.contractId] || {}).name)}</p></div>
    <dl><dt>Period from</dt><dd>${date('from')}</dd><dt>Period to</dt><dd>${date('to')}</dd><dt>Issued</dt><dd>${date('issued')}</dd><dt>Due</dt><dd>${date('due')}</dd></dl></div>
    <div class="scroll"><table class="stack"><thead><tr><th>Work done</th><th class="n">Contract amount</th><th class="n">Complete</th><th class="n">Billed before</th><th class="n">This invoice</th>${ed ? '<th></th>' : ''}</tr></thead><tbody>
    ${(i.lines || []).map((l, n) => `<tr><td class="name">${esc(l.name)}${l.category ? `<small>${esc(l.category)}</small>` : ''}</td><td class="n" data-l="Contract amount">${money(l.contractAmount)}</td><td class="n" data-l="Complete">${pc(l.pct)}</td><td class="n" data-l="Billed before">${money(l.previous)}</td><td class="n" data-l="This invoice">${ed ? field('invoices', i.id, `lines.${n}.amount`, l.amount, { num: true, label: 'Amount' }) : money(l.amount)}</td>${ed ? `<td>${btn('inv-line-del', 'Remove', 'quiet', i.id + '|lines|' + n)}</td>` : ''}</tr>`).join('')}
    ${(i.extras || []).map((l, n) => `<tr><td class="name">${esc(l.name)}<small>Extra</small></td><td></td><td></td><td></td><td class="n" data-l="This invoice">${money(l.amount)}</td>${ed ? `<td>${btn('inv-line-del', 'Remove', 'quiet', i.id + '|extras|' + n)}</td>` : ''}</tr>`).join('')}
    ${!(i.lines || []).length && !(i.extras || []).length ? '<tr><td>No lines on this invoice.</td></tr>' : ''}</tbody></table></div>
    ${extras.length ? `<div class="extras"><b>Billable deliveries not yet billed</b>${extras.map(r => `<p>${esc(r.desc)}, ${money(extraAmount(r))} ${btn('inv-extra', 'Add', 'small', i.id + '|' + r.id)}</p>`).join('')}</div>` : ''}
    <table class="totals"><tbody><tr><td>Subtotal</td><td class="n">${money(t.subtotal)}</td></tr>
      ${ed ? `<tr><td><label class="check"><input type="checkbox" data-set="invoices|${i.id}|taxOn" data-t="bool" data-k="inv.tax" ${i.taxOn ? 'checked' : ''}> Tax ${i.taxRate}%</label></td><td class="n">${money(t.tax)}</td></tr><tr><td>Less retention ${field('invoices', i.id, 'retentionPct', i.retentionPct, { num: true, label: 'Retention percent' })}%</td><td class="n">${money(-t.retention)}</td></tr>` : (i.taxOn ? `<tr><td>Tax ${i.taxRate}%</td><td class="n">${money(t.tax)}</td></tr>` : '') + (t.retention ? `<tr><td>Less retention ${i.retentionPct}%</td><td class="n">${money(-t.retention)}</td></tr>` : '')}
      <tr class="tot"><td>Amount due</td><td class="n">${money(t.due)}</td></tr></tbody></table>
    ${ed ? `<label class="f wide"><span>Notes</span><textarea data-set="invoices|${i.id}|notes" data-k="inv.notes" rows="2">${esc(i.notes)}</textarea></label>` : i.notes ? `<p>${esc(i.notes)}</p>` : ''}${biz.payment ? `<small>Payment details</small><p class="pre">${esc(biz.payment)}</p>` : ''}</article>`;
}

/* ---------- settings ---------- */
function viewSettings() {
  const p = project(), app = D.settings.app || {};
  const pf = (f, label, o = {}) => `<label class="f ${o.cls || ''}"><span>${label}</span>${field('projects', p.id, f, p[f] ?? '', { keepBlank: o.num, type: o.type, ph: o.ph, label })}</label>`;
  const af = (f, label, o = {}) => `<label class="f ${o.cls || ''}"><span>${label}</span>${o.area ? `<textarea rows="3" data-set="settings|app|${f}" data-k="app.${f}">${esc(app[f])}</textarea>` : field('settings', 'app', f, app[f] ?? '', { label })}</label>`;
  let g = '';
  return `<div class="head"><div><h1>Settings</h1><p>${esc(p.name)} · ${esc(projectCode(p))}</p></div></div>
  <section class="panel"><h2>Project</h2><div class="grid">${pf('name', 'Project name', { cls: 'wide' })}${pf('location', 'Location')}${pf('number', 'Project number')}${pf('client', 'Client', { cls: 'wide' })}${pf('clientAddress', 'Client address', { cls: 'wide' })}${pf('currency', 'Currency symbol', { ph: '₱' })}</div></section>
  <section class="panel"><h2>Cost and billing defaults</h2><div class="grid">${pf('contingencyPct', 'Contingency % of direct cost', { num: 1, ph: '0' })}${pf('indirectMarkupPct', 'Markup % of direct cost + contingency', { num: 1, ph: '0' })}${pf('taxRate', 'Tax rate %', { num: 1, ph: '12' })}${pf('retentionPct', 'Retention % on invoices', { num: 1, ph: '0' })}${pf('markup', 'Markup % on billable extras', { num: 1, ph: '0' })}${pf('netDays', 'Days to pay', { num: 1, ph: '15' })}
    <label class="f check"><input type="checkbox" data-set="projects|${p.id}|taxOn" data-t="bool" data-k="p.tax" ${p.taxOn ? 'checked' : ''}><span>Include tax on this project</span></label></div><p class="muted">Changing these never rewrites an invoice you have already made. Any difference shows up as ready to bill.</p></section>
  <section class="panel"><h2>Your business, as printed on invoices</h2><div class="grid">${af('company', 'Business name')}${af('tin', 'TIN')}${af('address', 'Address', { cls: 'wide' })}${af('payment', 'Payment details', { cls: 'wide', area: 1 })}</div></section>
  <section class="panel"><h2>Who sees what</h2><p class="muted">Internal is anyone you give edit access when you share this page. Client is anyone who can only view it.</p><table class="vis"><thead><tr><th>Shown to</th><th>Internal</th><th>Client</th></tr></thead><tbody>
    ${VIS.map(([k, label, , , grp]) => (grp !== g ? `<tr class="band"><td colspan="3">${g = grp}</td></tr>` : '') + `<tr><td>${label}</td>${['internal', 'client'].map(r => `<td><input type="checkbox" data-act="access" data-v="${r}|${k}" ${canSee(r, k) ? 'checked' : ''} aria-label="${label} for ${r}"></td>`).join('')}</tr>`).join('')}</tbody></table>
    <p class="note warn">These switches hide things on screen. Someone with access to this page could still find hidden costs in its saved data, except recipes. Send clients a PDF instead of sharing the page if direct costs must stay private.</p>${btn('access-reset', 'Reset to defaults', 'small')}</section>
  <section class="panel"><h2>Backup</h2><p class="muted">A backup holds every project and can be restored here or in another account.</p><div class="acts">${btn('backup', 'Download backup', 'pri')}<label class="btn">Restore a backup<input type="file" id="restore" accept=".json,application/json" hidden></label>${btn('sample', 'Load sample project')}${btn('del-project', 'Delete this project', 'danger quiet', p.id)}</div></section>`;
}

/* ---------- dialogs ---------- */
function modalHtml() {
  const m = S.modal; if (!m) return '';
  const box = (title, body, foot) => `<div class="shade" data-act="modal-close"></div><div class="modal ${m.wide ? 'widem' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><h2>${esc(title)}</h2>${body}<div class="acts">${foot || ''}${btn('modal-close', foot ? 'Cancel' : 'Close')}</div></div>`;
  if (m.kind === 'confirm') return box(m.title, `<p>${m.text}</p>`, btn('confirm-yes', esc(m.yes), m.danger ? 'danger solid' : 'pri'));
  if (m.kind === 'project') return box('New project', `<form id="mform" data-form="project"><div class="grid">${draft('np.name', 'Project name', { cls: 'wide' })}${draft('np.location', 'Location')}${draft('np.number', 'Project number', { ph: '001' })}${draft('np.client', 'Client', { cls: 'wide' })}</div></form>`, '<button class="btn pri" form="mform">Create project</button>');
  if (m.kind === 'contract') return box('Add contract', `<form id="mform" data-form="contract">${draft('nk.name', 'Contract name', { def: contractsOf(S.pid).length ? 'Variation order ' + contractsOf(S.pid).length : 'Main contract' })}</form>`, '<button class="btn pri" form="mform">Add contract</button>');
  if (m.kind === 'stock') return box(m.dir > 0 ? 'Stock in' : 'Use stock', `<form id="mform" data-form="stockmove"><p>${esc(D.inventory[m.id].name)}, ${fmt(onHand(D.inventory[m.id]))} ${esc(D.inventory[m.id].unit)} on hand</p>${draft('sm.qty', 'Quantity', { num: true })}${draft('sm.note', 'Note')}</form>`, '<button class="btn pri" form="mform">Save</button>');
  if (m.kind === 'paste') { const rows = parseBoq(S.draft.paste || ''); return box('Paste from spreadsheet', `<p>Copy five columns: category, item, quantity, unit and direct cost. New categories are created for you.</p><textarea data-draft="paste" data-k="paste" data-live="1" rows="9" aria-label="Rows">${esc(S.draft.paste)}</textarea><p id="pastesum">${rows.length} items, ${money(sum(rows, r => r.amount))}</p>`, btn('paste-go', 'Add items', 'pri')); }
  if (m.kind === 'vis') {
    const recs = m.targets.map(([c, id]) => D[c][id]).filter(Boolean), F = [['row', 'Hide it completely'], ['qty', 'Hide quantity'], ['unit', 'Hide unit'], ['amount', 'Hide amount']];
    return box('Visibility' + (recs.length === 1 ? ': ' + recs[0].name : `: ${recs.length} items`), `<table class="vis"><thead><tr><th></th><th>Internal</th><th>Client</th></tr></thead><tbody>${F.map(([f, l]) => `<tr><td>${l}</td>${['internal', 'client'].map(r => `<td><input type="checkbox" data-act="vis-set" data-v="${r}|${f}" aria-label="${l} from ${r}" ${recs.every(x => ((x.hide || {})[r] || []).includes(f)) ? 'checked' : ''}></td>`).join('')}</tr>`).join('')}</tbody></table>`);
  }
  if (m.kind === 'recipe') {
    const it = D.items[m.id], rec = D.recipes[m.id] || { wastePct: 0, lines: [] }, ed = editing(), unit = recipeUnitCost(rec), temps = all('recipeTemplates');
    const set = (n, f, v, num) => ed ? `<input class="cell ${num ? 'n' : ''}" ${num ? 'inputmode="decimal"' : ''} data-recipe="${n}|${f}" data-k="rec.${n}.${f}" value="${esc(v)}" aria-label="${f}">` : num ? fmt(v) : esc(v);
    return box('Recipe: ' + it.name, `<p>What one ${esc(it.unit || 'unit')} should cost you. ${fmt(plannedQty(it))} ${esc(it.unit)} in this item.</p><div class="scroll"><table class="stack"><thead><tr><th>Type</th><th>Description</th><th class="n">Qty per ${esc(it.unit || 'unit')}</th><th>Unit</th><th class="n">Unit cost</th><th class="n">Cost</th><th></th></tr></thead><tbody>${rec.lines.map((l, n) => `<tr><td data-l="Type">${ed ? `<select class="cell" data-recipe="${n}|kind" data-k="rec.${n}.kind" aria-label="Type">${TYPES.map(t => opt(t, t, l.kind)).join('')}</select>` : l.kind}</td><td data-l="Description">${set(n, 'desc', l.desc)}</td><td class="n" data-l="Qty">${ed ? set(n, 'qty', l.qty, 1) : +(l.qty || 0).toFixed(4)}</td><td data-l="Unit">${set(n, 'unit', l.unit)}</td><td class="n" data-l="Unit cost">${set(n, 'cost', l.cost, 1)}</td><td class="n" data-l="Cost">${money((l.qty || 0) * (l.cost || 0))}</td><td>${ed ? btn('rec-del', 'Remove', 'quiet', n) : ''}</td></tr>`).join('') || '<tr><td colspan="7">No lines yet.</td></tr>'}</tbody></table></div>
      ${ed ? `<div class="acts">${btn('rec-add', '+ Add line', 'small')}<label class="inl">Material waste <input class="cell n short" inputmode="decimal" data-recipe="|wastePct" data-k="rec.waste" value="${rec.wastePct || 0}">%</label>${temps.length ? `<select data-act-change="rec-use" aria-label="Use a template">${opt('', 'Use a template…')}${temps.map(t => opt(t.id, t.name)).join('')}</select>` : ''}${rec.lines.length ? btn('rec-save', 'Save as template', 'small') : ''}</div>` : `<p>Material waste ${rec.wastePct || 0}%</p>`}
      <div class="strip"><span><small>Cost per ${esc(it.unit || 'unit')}</small><b>${money(unit)}</b></span><span><small>Budget</small><b>${money(unit * plannedQty(it))}</b></span><span><small>Direct cost</small><b>${money(it.amount)}</b></span><span class="tot"><small>Margin</small><b>${money(it.amount - unit * plannedQty(it))}</b></span></div>`, ed ? '' : isOwner() ? btn('rec-edit', 'Edit recipe', 'pri') : '');
  }
  return '';
}
function viewStart() {
  return `<section class="start"><h1>One record for the whole job</h1><p>Set up the contract scope once. Progress, material requests, allowances and invoices all work from it.</p>${S.real === 'owner' && Store.ready() ? `<div class="acts">${btn('new-project', '+ New project', 'pri')}${btn('sample', 'Load sample project')}<label class="btn">Restore a backup<input type="file" id="restore" accept=".json,application/json" hidden></label></div>` : '<p>No project has been set up yet.</p>'}</section>`;
}
