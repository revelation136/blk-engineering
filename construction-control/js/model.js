/* model.js: every calculation in the app. No DOM and no storage, so it can be tested on its own. */
'use strict';
const COLLECTIONS = ['projects', 'contracts', 'categories', 'items', 'logs', 'requests', 'inventory', 'stockLog',
  'invoices', 'photos', 'settings', 'recipes', 'recipeTemplates'];

/* D holds the current records: D.items[id] = {...}. store.js fills it. */
const D = Object.fromEntries(COLLECTIONS.map(c => [c, {}]));

const GROUPS = ['Materials', 'Labour', 'Equipment', 'Overheads'];
const TYPES = ['Material', 'Labor', 'Equipment'];
const GROUP_TYPE = { Materials: 'Material', Labour: 'Labor', Equipment: 'Equipment' };
const STATUSES = {
  Material: ['Requested', 'Approved', 'Ordered', 'Delivered', 'Closed', 'Cancelled'],
  Labor: ['Requested', 'Approved', 'On Site', 'Released', 'Cancelled'],
  Equipment: ['Requested', 'Approved', 'Mobilized', 'On Site', 'Released', 'Cancelled'],
};
const RECEIVED = ['Delivered', 'Closed', 'On Site', 'Released'];

/* ---------- numbers and dates ---------- */
const r2 = n => Math.sign(n) * Math.round((Math.abs(n) + 1e-9) * 100) / 100 || 0;
const sum = (list, f) => list.reduce((t, x) => t + (f ? f(x) : x), 0);
const toNum = v => { const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : 0; };
const isoDay = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const today = () => isoDay(new Date());
const parseDay = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parseDay(s); d.setDate(d.getDate() + n); return isoDay(d); };

/* ---------- lookups ---------- */
const all = col => Object.values(D[col]);
const byOrder = (a, b) => (a.order || 0) - (b.order || 0) || (a.id < b.id ? -1 : 1);
const contractsOf = pid => all('contracts').filter(c => c.projectId === pid).sort(byOrder);
const categoriesOf = cid => all('categories').filter(c => c.contractId === cid).sort(byOrder);
const itemsOf = cid => all('items').filter(i => i.contractId === cid).sort(byOrder);
const itemsInCategory = catId => all('items').filter(i => i.categoryId === catId).sort(byOrder);
/* pid + cid: cid is null for "All contracts" */
const scopeItems = (pid, cid) => contractsOf(pid).filter(c => !cid || c.id === cid)
  .flatMap(c => categoriesOf(c.id).flatMap(k => itemsInCategory(k.id)));
const projectOfItem = it => D.projects[(D.contracts[it.contractId] || {}).projectId] || {};

/* ---------- cost model: direct + contingency + markup = contract value, then tax ---------- */
const blank = v => v === undefined || v === null || v === '';
const pctOf = (ct, field) => {
  const own = ct[field];
  return toNum(blank(own) ? (D.projects[ct.projectId] || {})[field] : own);
};
function sell(it) {
  const ct = D.contracts[it.contractId];
  if (!ct) return 0;
  return r2((it.amount || 0) * (1 + pctOf(ct, 'contingencyPct') / 100) * (1 + pctOf(ct, 'indirectMarkupPct') / 100));
}
const taxOnFor = ct => ct.taxMode === 'on' || (ct.taxMode !== 'off' && !!(D.projects[ct.projectId] || {}).taxOn);
const taxRateFor = ct => { const r = (D.projects[ct.projectId] || {}).taxRate; return blank(r) ? 12 : toNum(r); };
function buildUp(ct) {
  const items = itemsOf(ct.id);
  const direct = r2(sum(items, i => i.amount || 0));
  const groups = Object.fromEntries([...GROUPS, 'Ungrouped'].map(g => [g, r2(sum(items.filter(i => (i.group || 'Ungrouped') === g), i => i.amount || 0))]));
  const contingencyPct = pctOf(ct, 'contingencyPct');
  const markupPct = pctOf(ct, 'indirectMarkupPct');
  const contingency = r2(direct * contingencyPct / 100);
  const value = r2(sum(items, sell));
  const markup = r2(value - direct - contingency); // absorbs the per-item rounding
  const taxOn = taxOnFor(ct), taxRate = taxRateFor(ct);
  const tax = taxOn ? r2(value * taxRate / 100) : 0;
  return { direct, groups, contingencyPct, markupPct, contingency, markup, value, taxOn, taxRate, tax, total: r2(value + tax) };
}

/* ---------- progress ---------- */
const logsOf = itemId => all('logs').filter(l => l.itemId === itemId);
const plannedQty = it => it.qty || 1;
const doneQty = it => sum(logsOf(it.id), l => l.qty || 0);
const itemPct = it => Math.max(0, Math.min(100, doneQty(it) / plannedQty(it) * 100));
const earned = it => r2(sell(it) * itemPct(it) / 100);
function progress(items) {
  const value = sum(items, sell);
  return value ? sum(items, earned) / value * 100 : 0;
}

/* ---------- allowances: an allowance is a scope item's direct cost ---------- */
const reqCost = r => r2((r.qty || 0) * (r.unitCost || 0));
const isReceived = r => RECEIVED.includes(r.status);
const isOpen = r => r.status !== 'Cancelled' && !isReceived(r);
/* older requests may have no contract: use the item's, then the project's first */
const reqContract = r => r.contractId || (D.items[r.itemId] || {}).contractId || (contractsOf(r.projectId)[0] || {}).id;
const requestsOf = (pid, cid) => all('requests').filter(r => r.projectId === pid && (!cid || reqContract(r) === cid));
function allowances(pid, cid) {
  const out = { _none: { allow: 0, spent: 0, committed: 0, n: 0 } };
  for (const it of scopeItems(pid, cid)) out[it.id] = { allow: it.amount || 0, spent: 0, committed: 0, n: 0 };
  for (const r of requestsOf(pid, cid)) {
    if (r.status === 'Cancelled') continue;
    const a = out[r.itemId] || out._none;
    a.n++;
    if (isReceived(r)) a.spent = r2(a.spent + reqCost(r)); else a.committed = r2(a.committed + reqCost(r));
  }
  return out;
}
const allowLeft = a => r2(a.allow - a.spent - a.committed);
const allowTone = a => a.allow <= 0 ? 'none' : allowLeft(a) < 0 ? 'over' : allowLeft(a) < a.allow * 0.15 ? 'low' : 'ok';

/* ---------- recipes: planned cost of one unit ---------- */
function recipeUnitCost(rec) {
  if (!rec || !rec.lines) return 0;
  return sum(rec.lines, l => (l.qty || 0) * (l.cost || 0) * (l.kind === 'Material' ? 1 + (rec.wastePct || 0) / 100 : 1));
}
const recipeBudget = it => D.recipes[it.id] && (D.recipes[it.id].lines || []).length ? r2(recipeUnitCost(D.recipes[it.id]) * plannedQty(it)) : null;

/* ---------- invoices ---------- */
const invoicesOf = (pid, cid) => all('invoices').filter(i => i.projectId === pid && (!cid || i.contractId === cid))
  .sort((a, b) => (a.seq || 0) - (b.seq || 0));
const liveInvoices = (pid, cid) => invoicesOf(pid, cid).filter(i => i.status !== 'void');
const billed = it => r2(sum(liveInvoices(projectOfItem(it).id), inv => sum((inv.lines || []).filter(l => l.itemId === it.id), l => l.amount || 0)));
const readyFor = it => r2(earned(it) - billed(it));
const readyToBill = (pid, cid) => r2(sum(scopeItems(pid, cid), readyFor));
function invoiceTotals(inv) {
  const scope = r2(sum(inv.lines || [], l => l.amount || 0));
  const extras = r2(sum(inv.extras || [], l => l.amount || 0));
  const subtotal = r2(scope + extras);
  const retention = r2(scope * (inv.retentionPct || 0) / 100);
  const tax = inv.taxOn ? r2(subtotal * (inv.taxRate || 0) / 100) : 0;
  return { scope, extras, subtotal, retention, tax, due: r2(subtotal + tax - retention) };
}
function billStats(pid, cid) {
  const live = liveInvoices(pid, cid), due = i => invoiceTotals(i).due;
  const sent = live.filter(i => i.status === 'sent');
  return {
    billed: r2(sum(live, i => invoiceTotals(i).subtotal)),
    awaiting: r2(sum(sent, due)),
    paid: r2(sum(live.filter(i => i.status === 'paid'), due)),
    retention: r2(sum(live, i => invoiceTotals(i).retention)),
    overdue: sent.filter(i => i.due && i.due < today()),
  };
}
const extraAmount = r => r2(reqCost(r) * (1 + toNum((D.projects[r.projectId] || {}).markup) / 100));
/* billable deliveries from the invoice's own contract that no other live invoice carries */
function availableExtras(inv) {
  const used = new Set(liveInvoices(inv.projectId).flatMap(i => (i.extras || []).map(e => e.requestId)));
  return requestsOf(inv.projectId, inv.contractId).filter(r => r.billable && isReceived(r) && !used.has(r.id));
}
const initials = s => (String(s || '').match(/[A-Za-z0-9]+/g) || []).map(w => w[0]).join('').toUpperCase();
function projectCode(p) {
  const place = (String(p.location || '').match(/[A-Za-z]+/g) || []).join('').slice(0, 3).toUpperCase();
  return [initials(p.name) || 'PRJ', place, p.number].filter(Boolean).join('-');
}
function nextInvoiceNumber(p) {
  const seq = Math.max(0, ...invoicesOf(p.id).map(i => i.seq || 0)) + 1;
  return { seq, number: `INV-${projectCode(p)}-${String(seq).padStart(3, '0')}` };
}
/* each contract bills on its own periods */
function nextPeriod(pid, cid) {
  const ends = liveInvoices(pid, cid).map(i => i.to).filter(Boolean).sort();
  const from = ends.length ? addDays(ends[ends.length - 1], 1) : today().slice(0, 8) + '01';
  return { from, to: from > today() ? from : today() };
}
function draftInvoice(pid, cid, period) {
  const p = D.projects[pid], ct = D.contracts[cid];
  const lines = scopeItems(pid, cid).map(it => ({ it, amount: readyFor(it) })).filter(x => x.amount !== 0).map(({ it, amount }) => ({
    itemId: it.id, name: it.name, category: (D.categories[it.categoryId] || {}).name || '',
    contractAmount: sell(it), pct: r2(itemPct(it)), previous: billed(it), amount,
  }));
  return {
    projectId: pid, contractId: cid, ...nextInvoiceNumber(p), ...period, issued: today(),
    due: addDays(today(), blank(p.netDays) ? 15 : toNum(p.netDays)), status: 'draft',
    taxOn: taxOnFor(ct), taxRate: taxRateFor(ct),
    retentionPct: toNum(blank(ct.retentionPct) ? p.retentionPct : ct.retentionPct), lines, extras: [], notes: '',
  };
}

/* ---------- site stock ---------- */
const stockLogsOf = id => all('stockLog').filter(l => l.invId === id).sort((a, b) => a.date < b.date ? 1 : -1);
const onHand = inv => r2(sum(stockLogsOf(inv.id), l => l.qty || 0));

/* ---------- who sees what ---------- */
const VIS = [ /* key, label, Internal default, Client default, group, locked */
  ['tab.overview', 'Overview page', 1, 1, 'Pages'], ['tab.progress', 'Progress page', 1, 1, 'Pages'],
  ['tab.scope', 'Scope & Contract page', 1, 1, 'Pages'], ['tab.materials', 'Materials & Site page', 1, 0, 'Pages'],
  ['tab.invoices', 'Invoices page', 1, 1, 'Pages'],
  ['ov.money', 'Money figures on Overview', 1, 1, 'Overview'], ['ov.attention', 'Needs attention', 1, 0, 'Overview'],
  ['progress.log', 'Entry log', 1, 0, 'Progress'], ['progress.photos', 'Site photos', 1, 1, 'Progress'],
  ['scope.qty', 'Quantities', 1, 1, 'Scope'], ['scope.amounts', 'Amounts', 1, 1, 'Scope'],
  ['scope.direct', 'Direct cost and build-up', 1, 0, 'Scope'], ['scope.weight', 'Weight', 1, 1, 'Scope'],
  ['scope.recipe', 'Recipe, budget and margin', 0, 0, 'Scope'], ['scope.export', 'CSV export', 1, 1, 'Scope'],
  ['mat.costs', 'Costs', 0, 0, 'Materials'], ['mat.allow', 'Allowances', 1, 0, 'Materials'],
  ['mat.stock', 'Site stock', 1, 0, 'Materials'], ['mat.cvb', 'Cost vs budget', 0, 0, 'Materials'],
  ['inv.ready', 'Ready to bill', 1, 0, 'Invoices'], ['inv.drafts', 'Draft and void invoices', 1, 0, 'Invoices'],
  ['inv.pdf', 'PDF download', 1, 1, 'Invoices'],
];
function canSee(role, key) {
  if (role === 'owner') return true;
  const saved = (((D.settings.app || {}).access || {})[role] || {})[key];
  const def = VIS.find(v => v[0] === key);
  return saved === undefined ? !!def[role === 'internal' ? 2 : 3] : saved;
}
/* hide = {internal: ['row','qty','unit','amount'], client: [...]} on an item, its category or its contract */
function isHidden(role, rec, field) {
  if (role === 'owner' || !rec) return false;
  const has = d => ((d && d.hide && d.hide[role]) || []).includes(field);
  return has(rec) || has(D.categories[rec.categoryId]) || has(D.contracts[rec.contractId]);
}

/* ---------- text in and out ---------- */
function parseBoq(text) {
  return String(text).split(/\r?\n/).filter(l => l.trim()).map(line => {
    let cells = line.includes('\t') ? line.split('\t') : (line.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map(c => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
    cells = cells.map(c => c.trim());
    return { category: cells[0] || '', name: cells[1] || '', qty: toNum(cells[2]), unit: cells[3] || '', amount: r2(toNum(cells[4])), head: /^(category|section)$/i.test(cells[0] || '') };
  }).filter(r => r.name && !r.head).map(({ head, ...r }) => r);
}
const csvCell = v => {
  let s = String(v ?? '');
  if (typeof v !== 'number' && /^[=+\-@]/.test(s)) s = "'" + s; // keeps a spreadsheet from running it as a formula
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
const toCsv = rows => '\ufeff' + rows.map(r => r.map(csvCell).join(',')).join('\r\n');

if (typeof module !== 'undefined') module.exports = {
  D, COLLECTIONS, r2, sell, buildUp, progress, scopeItems, allowances, allowLeft, allowTone, readyToBill, billStats, draftInvoice,
  invoiceTotals, nextPeriod, projectCode, nextInvoiceNumber, availableExtras, parseBoq, toCsv, canSee, isHidden, itemPct, addDays, recipeBudget, billed, contractsOf, requestsOf,
};
