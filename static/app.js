"use strict";
const $ = (s, root = document) => root.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const main = $("#main"), dialog = $("#dialog");
let me, data, toastTimer;

const ROLE = { general_contractor: "General contractor", subcontractor: "Subcontractor", manager: "Project/construction manager", design: "Design/engineering" };
const PSTATUS = { active: "Active", on_hold: "On hold", complete: "Complete" };
const CATEGORY = { labor: "Labor", material: "Material", equipment: "Equipment", subcontract: "Subcontract", other: "Other" };
const CHANGE = { pending: "Pending", approved: "Approved", rejected: "Rejected" };
const KIND = { purchase_order: "Purchase order", subcontract: "Subcontract" };
const CSTATUS = { draft: "Draft", approved: "Approved", closed: "Closed" };
const BSTATUS = { draft: "Draft", submitted: "Submitted", approved: "Approved" };
const ACCESS = { admin: "Admin", manager: "Can edit", viewer: "View only" };
const TABS = { budget: "Budget and forecast", changes: "Change orders", commitments: "Commitments", costs: "Actual costs", billings: "Client billing", history: "History" };

async function api(method, path, body) {
  const r = await fetch("/api" + path, method === "GET" ? {} : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  const out = await r.json().catch(() => ({ error: "The server did not respond properly" }));
  if (!r.ok) throw Object.assign(new Error(out.error), { status: r.status });
  return out;
}
const money = (cents, cur = data?.project?.currency) =>
  (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + (cur ? " " + cur : "");
const num = cents => money(cents, "");
const plain = cents => cents == null ? "" : (cents / 100).toFixed(2);
const today = () => new Date().toLocaleDateString("en-CA");
const canEdit = () => me.access !== "viewer";
const lineCode = id => data.lines.find(l => l.id === id)?.code || "";
const lineOptions = () => Object.fromEntries(data.lines.map(l => [l.id, `${l.code} ${l.name}`]));
function toast(message) { $("#toast").textContent = message; clearTimeout(toastTimer); toastTimer = setTimeout(() => $("#toast").textContent = "", 3500); }

// ---------- forms ----------
function field(f, values) {
  const value = values[f.name] ?? f.value ?? "", hint = f.hint ? `<small>${esc(f.hint)}</small>` : "";
  let input;
  if (f.locked) {
    const shown = f.options ? f.options[value] ?? "None" : f.type === "money" ? num(Math.round(value * 100)) : value || "None";
    return `<label>${esc(f.label)}<input type="hidden" name="${f.name}" value="${esc(value)}"><span class="locked">${esc(shown)}</span></label>`;
  }
  if (f.options) {
    const options = Object.entries(f.options).map(([k, v]) => `<option value="${esc(k)}" ${k === String(value) ? "selected" : ""}>${esc(v)}</option>`);
    input = `<select name="${f.name}">${f.blank ? `<option value="">${esc(f.blank)}</option>` : ""}${options.join("")}</select>`;
  } else if (f.type === "area") input = `<textarea name="${f.name}" required></textarea>`;
  else input = `<input name="${f.name}" type="${f.type === "money" ? "text" : f.type || "text"}" ${f.type === "money" ? 'inputmode="decimal"' : ""} value="${esc(value)}" ${f.optional ? "" : "required"} ${f.auto ? `autocomplete="${f.auto}"` : ""}>`;
  return `<label>${esc(f.label)}${input}${hint}</label>`;
}
function wireForm(form, submit) {
  form.onsubmit = async e => {
    e.preventDefault();
    const button = $(".primary", form), error = $(".error", form);
    button.disabled = true; error.textContent = "";
    try { await submit(Object.fromEntries(new FormData(form))); }
    catch (x) { error.textContent = x.message; }
    button.disabled = false;
  };
}
function openForm({ title, note, fields, values = {}, save, remove, action = "Save", wrap }) {
  if (wrap) fields = wrap(fields);
  dialog.innerHTML = `<h2>${esc(title)}</h2>${note ? `<p class="muted">${esc(note)}</p>` : ""}<form>${fields.map(f => field(f, values)).join("")}
    <p class="error" role="alert"></p><div class="actions"><button class="primary">${esc(action)}</button><button type="button" data-close>Cancel</button>
    ${remove ? '<button type="button" class="danger">Delete</button>' : ""}</div></form>`;
  const form = $("form", dialog);
  const done = async (work, message) => { await work; dialog.close(); toast(message); await route(); };
  wireForm(form, body => done(save(body), "Saved"));
  $("[data-close]", dialog).onclick = () => dialog.close();
  if (remove) $(".danger", dialog).onclick = async e => {
    if (e.target.textContent === "Delete") { e.target.textContent = "Confirm delete"; return; }
    try { await done(remove(), "Deleted"); } catch (x) { $(".error", form).textContent = x.message; }
  };
  dialog.showModal();
}

// Records from Blk Books keep their Blk Books details; only what Construction Oversight adds can be edited.
const FROM_BLK = "Details from Blk Books are shown but can only be changed there.";
const fromBlk = (table, item) => !!item && !!data?.blk_books?.records[table]?.includes(item.id);
const lock = (table, fields) => fields.map(f => ({ ...f, locked: data.blk_books.managed[table].includes(f.name) }));
function projectForm(p) {
  const linked = p && data.blk_books;
  openForm({
    title: p ? "Edit project" : "New project", note: linked ? FROM_BLK : "", wrap: linked && (fields => lock("projects", fields)),
    values: p ? { ...p, contract_value: plain(p.contract_value) } : {},
    fields: [
      { name: "code", label: "Project code" }, { name: "name", label: "Project name" },
      { name: "client", label: "Client", optional: true },
      { name: "role", label: "Your role on this project", options: ROLE },
      { name: "contract_value", label: "Contract value", type: "money", hint: "What your client pays you, before change orders" },
      { name: "currency", label: "Currency", value: "PHP", hint: "3-letter code" },
      { name: "status", label: "Status", options: PSTATUS }],
    save: async body => { const r = await api(p ? "PUT" : "POST", "/projects" + (p ? "/" + p.id : ""), body); if (!p) location.hash = `#/p/${r.id}/budget`; }
  });
}
const FORMS = {
  lines: { title: "cost code", fields: () => [
    { name: "code", label: "Cost code" }, { name: "name", label: "Description" },
    { name: "category", label: "Category", options: CATEGORY },
    { name: "budget", label: "Original budget", type: "money" },
    { name: "remaining", label: "Still to commit", type: "money", optional: true, hint: "Leave empty to use the unspent budget. Enter your own estimate if you expect more or less." }] },
  changes: { title: "change order", fields: () => [
    { name: "number", label: "Number" }, { name: "title", label: "Title" }, { name: "date", label: "Date", type: "date", value: today() },
    { name: "revenue", label: "Contract change", type: "money", value: "0", hint: data.blk_books ? "Leave at 0 if this is already a contract in Blk Books, or it counts twice" : "Added to what your client pays you" },
    { name: "cost", label: "Budget change", type: "money", value: "0", hint: data.blk_books ? "Leave at 0 if the Blk Books allowance already includes this" : "Added to your cost budget" },
    { name: "line_id", label: "Cost code", options: lineOptions(), blank: "None" },
    { name: "status", label: "Status", options: CHANGE }] },
  commitments: { title: "commitment", fields: () => [
    { name: "number", label: "Number" }, { name: "kind", label: "Type", options: KIND }, { name: "vendor", label: "Vendor or subcontractor" },
    { name: "line_id", label: "Cost code", options: lineOptions() }, { name: "amount", label: "Amount", type: "money" },
    { name: "date", label: "Date", type: "date", value: today() },
    { name: "status", label: "Status", options: CSTATUS, hint: "Drafts are left out of the forecast. Closed means nothing more will be billed." }] },
  costs: { title: "cost", fields: () => [
    { name: "date", label: "Date", type: "date", value: today() }, { name: "amount", label: "Amount", type: "money", hint: "Use a minus sign for a credit" },
    { name: "commitment_id", label: "Against commitment", blank: "None", options: Object.fromEntries(data.commitments.filter(c => c.status !== "draft").map(c => [c.id, `${c.number} ${c.vendor}`])) },
    { name: "line_id", label: "Cost code", options: lineOptions() },
    { name: "vendor", label: "Vendor", optional: true }, { name: "reference", label: "Invoice or reference", optional: true },
    { name: "description", label: "Description", optional: true }] },
  billings: { title: "billing", fields: () => [
    { name: "number", label: "Number" }, { name: "date", label: "Date", type: "date", value: today() },
    { name: "description", label: "Description", optional: true },
    { name: "work", label: "Work billed", type: "money", value: "0", hint: "This billing only, before retention and before tax" },
    { name: "retention_rate", label: "Retention %", type: "money", value: plain(data.billings.at(-1)?.retention_rate ?? 0), hint: "Kept back by the client from this billing" },
    { name: "released", label: "Retention released", type: "money", value: "0", hint: `Earlier retention you are now claiming. The client holds ${num(data.totals.retention_held)}.` },
    { name: "deductions", label: "Other deductions", type: "money", value: "0", hint: "Anything else the client takes off, such as an advance" },
    { name: "status", label: "Status", options: BSTATUS, hint: "Drafts are left out of the totals" },
    { name: "received", label: "Received so far", type: "money", value: "0" }] }
};
function recordForm(table, item) {
  const base = `/projects/${data.project.id}/${table}`, values = { ...item }, imported = fromBlk(table, item);
  for (const k of ["budget", "remaining", "revenue", "cost", "amount", "work", "retention_rate", "released", "deductions", "received"]) if (item && k in item) values[k] = plain(item[k]);
  openForm({
    title: (item ? "Edit " : "Add ") + FORMS[table].title, fields: FORMS[table].fields(), values, note: imported ? FROM_BLK : "",
    wrap: imported && (fields => lock(table, fields)),
    save: body => api(item ? "PUT" : "POST", base + (item ? "/" + item.id : ""), body),
    remove: item && !imported && (() => api("DELETE", `${base}/${item.id}`))
  });
  const link = $("[name=commitment_id]", dialog);
  if (link) link.onchange = () => {
    const c = data.commitments.find(x => x.id === +link.value);
    if (c) { $("[name=line_id]", dialog).value = c.line_id; $("[name=vendor]", dialog).value = c.vendor; }
  };
}

// ---------- tables ----------
const figure = (label, value, note, bad) => `<div><dt>${label}</dt><dd>${value}<small class="${bad ? "bad" : ""}">${note}</small></dd></div>`;
// Column: [heading, cell html, is number]
function table(cols, items, foot) {
  const cell = (c, html) => `<td data-label="${esc(c[0])}" class="${c[2] ? "n" : /^(Date|Number|Code)$/.test(c[0]) ? "nb" : ""}">${html}</td>`;
  return `<div class="table"><table><thead><tr>${cols.map(c => `<th class="${c[2] ? "n" : ""}">${esc(c[0])}</th>`).join("")}</tr></thead>
    <tbody>${items.map(i => `<tr>${cols.map(c => cell(c, c[1](i))).join("")}</tr>`).join("")}</tbody>
    ${foot ? `<tfoot><tr>${cols.map((c, i) => cell(c, foot[i])).join("")}</tr></tfoot>` : ""}</table></div>`;
}
const opener = (tableName, key) => i => canEdit() && !(tableName === "billings" && fromBlk(tableName, i)) ? `<button class="link" data-edit="${tableName}" data-id="${i.id}">${esc(i[key])}</button>` : esc(i[key]);
const signed = v => `<span class="${v < 0 ? "bad" : ""}">${num(v)}</span>`;
const empty = (message, hint) => `<div class="empty"><strong>${message}</strong><p class="muted">${hint}</p></div>`;

const VIEWS = {
  budget() {
    const t = data.totals, keys = ["budget", "approved_changes", "revised_budget", "committed", "actual", "open_commitment", "to_commit", "forecast"];
    const heads = ["Budget", "Changes", "Revised", "Committed", "Actual", "Open commitments", "Still to commit", "Forecast"];
    if (!data.lines.length) return empty("No cost codes yet", "Add them one at a time, or paste your budget from Excel.");
    return table([["Code", opener("lines", "code")], ["Description", l => esc(l.name)],
      ...keys.map((k, i) => [heads[i], l => num(l[k]) + (k === "to_commit" && l.remaining != null ? " (set)" : ""), true]), ["Variance", l => signed(l.variance), true]],
      data.lines, ["Total", "", ...keys.map(k => num(t[k])), signed(t.variance)])
      + `<p class="muted">Forecast = actual + open commitments + still to commit. A negative variance means over budget.</p>`;
  },
  changes: () => !data.changes.length ? empty("No change orders yet", "Approved changes update the contract value and budget.") :
    table([["Number", opener("changes", "number")], ["Title", c => esc(c.title)], ["Date", c => c.date], ["Cost code", c => esc(lineCode(c.line_id))], ["Status", c => CHANGE[c.status]],
      ["Contract change", c => num(c.revenue), true], ["Budget change", c => num(c.cost), true]], data.changes),
  commitments: () => !data.commitments.length ? empty("No commitments yet", "Record purchase orders and subcontracts here.") :
    table([["Number", opener("commitments", "number")], ["Vendor", c => esc(c.vendor)], ["Type", c => KIND[c.kind]], ["Cost code", c => esc(lineCode(c.line_id))], ["Status", c => CSTATUS[c.status]],
      ["Amount", c => num(c.amount), true], ["Billed", c => num(c.billed), true], ["Left to bill", c => signed(c.amount - c.billed), true]], data.commitments),
  costs: () => !data.costs.length ? empty("No costs yet", "Record invoices, payroll and other costs here.") :
    table([["Date", opener("costs", "date")], ["Vendor", c => esc(c.vendor)], ["Reference", c => esc(c.reference)], ["Description", c => esc(c.description)], ["Cost code", c => esc(lineCode(c.line_id))],
      ["Commitment", c => esc(data.commitments.find(x => x.id === c.commitment_id)?.number)], ["Amount", c => signed(c.amount), true]], data.costs),
  billings() {
    const t = data.totals;
    return `<dl class="figures">${figure("Work billed", money(t.billed), t.left_to_bill < 0 ? `${num(-t.left_to_bill)} more than the contract` : `${num(t.left_to_bill)} left to bill`, t.left_to_bill < 0)}
      ${figure("Retention held by client", money(t.retention_held), "Not yet released")}${figure("Unpaid by client", money(t.unpaid), "Not including retention held")}
      ${figure("Cash position", money(t.cash), `${num(t.received + t.other_received)} received less costs recorded`, t.cash < 0)}</dl>` +
      (!data.billings.length ? empty("No billings yet", "Record each progress billing you send to your client.") :
        table([["Number", opener("billings", "number")], ["Date", b => b.date], ["Description", b => esc(b.description)], ["Status", b => b.status !== "draft" && b.net > 0 && !b.unpaid ? "Paid" : BSTATUS[b.status]],
          ["Work billed", b => num(b.work), true], ["Retention", b => `${num(b.retention)} (${b.retention_rate / 100}%)`, true], ["Deductions", b => num(b.deductions), true], ["Released", b => num(b.released), true],
          ["Amount due", b => num(b.net), true], ["Received", b => num(b.received), true], ["Unpaid", b => b.status === "draft" ? "" : num(b.unpaid), true]], data.billings)) +
      (!data.receipts.length ? "" : `<h3>Other money in and out</h3>` + table([["Date", r => r.date], ["From or care of", r => esc(r.party)], ["Reference", r => esc(r.reference)],
        ["Description", r => esc(r.description)], ["Amount", r => signed(r.amount), true]], data.receipts) + '<p class="muted">Money received without a billing, and transfers between projects.</p>');
  }
};
const ENTITY = { projects: "project", lines: "cost code", changes: "change order", commitments: "commitment", costs: "cost", billings: "billing" };
const MONEY_KEYS = ["budget", "remaining", "revenue", "cost", "amount", "contract_value", "work", "released", "deductions", "received"];
function historyDetail(h) {
  const before = JSON.parse(h.before || "{}"), after = JSON.parse(h.after || "{}");
  const show = (k, v) => k === "line_id" && v ? lineCode(v) || "a deleted code" : k === "commitment_id" && v ? data.commitments.find(c => c.id === v)?.number || "a deleted commitment" : v == null || v === "" ? "empty" : k === "retention_rate" ? v / 100 + "%" : MONEY_KEYS.includes(k) ? num(v) : String(v);
  if (h.action === "changed") return Object.keys(after).map(k => esc(`${{ line_id: "cost code", commitment_id: "commitment" }[k] || k.replaceAll("_", " ")}: ${show(k, before[k])} → ${show(k, after[k])}`)).join("<br>");
  const r = h.after ? after : before;
  return esc([r.code || r.number || r.reference, r.name || r.title || r.vendor, (r.amount ?? r.work) != null ? num(r.amount ?? r.work) : "", r.released ? `${num(r.released)} retention released` : ""].filter(Boolean).join(", "));
}

// ---------- pages ----------
function header() {
  $("#top").innerHTML = me ? `<div><a class="brand" href="#/">BlkLabs Construction Oversight</a><a href="#/">Projects</a>${me.access === "admin" ? '<a href="#/team">Team</a>' : ""}
    <span class="push">${esc(me.company)}, ${esc(me.name)}</span><button id="password">Password</button><button id="logout">Sign out</button></div>` : "";
  if (me) $("#password").onclick = () => openForm({ title: "Change your password", note: "This signs you out on your other devices.", save: body => api("POST", "/password", body), fields: [
    { name: "current", label: "Current password", type: "password", auto: "current-password" },
    { name: "password", label: "New password", type: "password", auto: "new-password", hint: "At least 10 characters" }] });
  if (me) $("#logout").onclick = async () => { await api("POST", "/logout"); location.hash = "#/"; route(); };
}
function resetPage(token) {
  me = null; header();
  main.innerHTML = `<div class="sign"><h1>Choose a new password</h1><form>${field({ name: "password", label: "New password", type: "password", auto: "new-password", hint: "At least 10 characters" }, {})}
    <p class="error" role="alert"></p><button class="primary">Save password</button></form></div>`;
  wireForm($("form", main), async body => { await api("POST", "/reset", { ...body, token }); toast("Password saved. Sign in with it now."); location.replace("#/"); });
}
function signPage(setup, needsCode) {
  const fields = [...(setup ? [{ name: "company", label: "Company", auto: "organization" }, { name: "name", label: "Your name", auto: "name" }, ...(needsCode ? [{ name: "setup_code", label: "Setup code", auto: "off", hint: "BLK_SETUP_CODE in your hosting settings" }] : [])] : []),
    { name: "email", label: "Email", type: "email", auto: "username" },
    { name: "password", label: "Password", type: "password", auto: setup ? "new-password" : "current-password", hint: setup ? "At least 10 characters" : "" }];
  main.innerHTML = `<div class="sign"><h1>${setup ? "Set up BlkLabs Construction Oversight" : "Sign in"}</h1>${setup ? '<p class="muted">This creates your company and its admin account.</p>' : ""}
    <form>${fields.map(f => field(f, {})).join("")}<p class="error" role="alert"></p><button class="primary">${setup ? "Create account" : "Sign in"}</button></form>${setup ? "" : '<p class="muted">Forgot your password? Ask your company admin for a reset link.</p>'}</div>`;
  wireForm($("form", main), async body => { await api("POST", setup ? "/setup" : "/login", body); await route(); });
}
async function projectsPage() {
  const list = await api("GET", "/projects");
  main.innerHTML = `<div class="bar"><h1>Projects</h1>${canEdit() ? '<button id="sample">Load sample project</button><a class="button" href="#/import">Import from Blk Books</a><button class="primary" id="new">New project</button>' : ""}</div>` +
    (!list.length ? empty("No projects yet", "Create your first project, or load the sample to look around.") :
      table([["Project", d => `<a href="#/p/${d.project.id}/budget">${esc(d.project.code)}</a>`], ["Name", d => esc(d.project.name)], ["Your role", d => ROLE[d.project.role]], ["Status", d => PSTATUS[d.project.status]],
        ["Contract", d => money(d.totals.revised_contract, d.project.currency), true], ["Forecast cost", d => money(d.totals.forecast, d.project.currency), true],
        ["Budget variance", d => signed(d.totals.variance), true], ["Forecast margin", d => signed(d.totals.margin), true]], list));
  if (!canEdit()) return;
  $("#new").onclick = () => projectForm();
  $("#sample").hidden = list.some(d => d.project.code === "SAMPLE");
  $("#sample").onclick = async () => { try { location.hash = `#/p/${(await api("POST", "/sample")).id}/budget`; } catch (x) { toast(x.message); } };
}
async function projectPage(id, tab) {
  data = await api("GET", "/projects/" + id);
  const p = data.project, t = data.totals, pct = t.revised_contract ? ` (${(t.margin / t.revised_contract * 100).toFixed(1)}%)` : "";
  let body, buttons = "";
  if (tab === "history") {
    const h = await api("GET", `/projects/${id}/history`);
    body = table([["When", x => esc(new Date(x.at.replace(" ", "T") + "Z").toLocaleString())], ["Who", x => esc(x.user_name)], ["What", x => `${esc(x.action)} ${ENTITY[x.entity]}`], ["Details", historyDetail]], h);
  } else {
    body = VIEWS[tab]();
    if (tab === "budget") buttons = `<a class="button" href="/api/projects/${id}/export.csv">Export to Excel (CSV)</a>` + (canEdit() ? '<button id="paste">Paste from Excel</button>' : "");
    if (canEdit() && data.blk_books && ["costs", "billings"].includes(tab)) buttons += '<a class="button" href="#/import">Import a newer backup</a>';
    else if (canEdit() && (tab === "budget" || tab === "billings" || data.lines.length)) buttons += `<button class="primary" id="add">Add ${FORMS[tab === "budget" ? "lines" : tab].title}</button>`;
    else if (canEdit()) buttons = '<span class="muted">Add a cost code first</span>';
  }
  main.innerHTML = `<div class="bar"><div><h1>${esc(p.name)}</h1><p class="muted">${esc([p.code, p.client, ROLE[p.role], PSTATUS[p.status]].filter(Boolean).join(" · "))}</p>${data.blk_books ? `<p class="muted">From the Blk Books backup of ${esc(new Date(data.blk_books.exported).toLocaleString())}</p>` : ""}</div>${canEdit() ? '<button id="edit">Edit project</button>' : ""}</div>
    <dl class="figures">${figure("Contract value", money(t.revised_contract), t.pending_revenue ? `${num(t.pending_revenue)} pending` : "Including approved changes")}
    ${figure("Revised budget", money(t.revised_budget), t.pending_cost ? `${num(t.pending_cost)} pending` : "Including approved changes")}
    ${figure("Forecast cost", money(t.forecast), t.variance < 0 ? `${num(-t.variance)} over budget` : t.variance ? `${num(t.variance)} under budget` : "On budget", t.variance < 0)}
    ${figure("Forecast margin", money(t.margin), `Contract less forecast${pct}`, t.margin < 0)}</dl>
    <nav aria-label="Project">${Object.entries(TABS).map(([k, v]) => `<a href="#/p/${id}/${k}" ${k === tab ? 'aria-current="page"' : ""}>${v}</a>`).join("")}</nav>
    <div class="bar"><h2>${TABS[tab]}</h2>${buttons}</div>${body}`;
  if (!canEdit()) return;
  $("#edit").onclick = () => projectForm(p);
  if ($("#add")) $("#add").onclick = () => recordForm(tab === "budget" ? "lines" : tab);
  if ($("#paste")) $("#paste").onclick = () => openForm({
    title: "Paste budget from Excel", action: "Import",
    note: "Copy four columns: code, description, category, budget. Category must be labor, material, equipment, subcontract or other.",
    fields: [{ name: "text", label: "Rows", type: "area" }], save: body => api("POST", `/projects/${id}/import`, body)
  });
  main.querySelectorAll("[data-edit]").forEach(b => b.onclick = () => recordForm(b.dataset.edit, data[b.dataset.edit].find(x => x.id === +b.dataset.id)));
}
async function teamPage() {
  const users = await api("GET", "/users");
  main.innerHTML = `<div class="bar"><h1>Team</h1><button class="primary" id="new">Add person</button></div>` +
    table([["Name", u => esc(u.name)], ["Email", u => esc(u.email)], ["Access", u => u.id === me.id ? ACCESS[u.access] : `<button class="link" data-access="${u.id}">${ACCESS[u.access]}</button>`],
      ["Password", u => u.id === me.id ? "" : `<button class="link" data-reset="${u.id}">Create reset link</button>`]], users);
  const person = id => users.find(u => u.id === +id);
  main.querySelectorAll("[data-access]").forEach(b => b.onclick = () => { const u = person(b.dataset.access); openForm({
    title: `Access for ${u.name}`, values: u, fields: [{ name: "access", label: "Access", options: ACCESS }],
    save: body => api("PUT", `/users/${u.id}`, body), remove: () => api("DELETE", `/users/${u.id}`) }); });
  main.querySelectorAll("[data-reset]").forEach(b => b.onclick = async () => {
    const u = person(b.dataset.reset);
    try {
      const { token } = await api("POST", `/users/${u.id}/reset`);
      dialog.innerHTML = `<h2>Reset link for ${esc(u.name)}</h2><p class="muted">Send this to them privately. It works once, for 24 hours, and replaces any earlier link.</p>
        <form><label>Link<input readonly value="${esc(`${location.origin}/#/reset/${token}`)}"></label><div class="actions"><button type="button" class="primary">Copy link</button><button type="button" data-close>Close</button></div></form>`;
      const input = $("input", dialog);
      $(".primary", dialog).onclick = async () => { input.select(); try { await navigator.clipboard.writeText(input.value); toast("Copied"); } catch { toast("Press Ctrl+C to copy"); } };
      $("[data-close]", dialog).onclick = () => dialog.close();
      dialog.showModal();
    } catch (x) { toast(x.message); }
  });
  $("#new").onclick = () => openForm({ title: "Add person", save: body => api("POST", "/users", body), fields: [
    { name: "name", label: "Name", auto: "off" }, { name: "email", label: "Email", type: "email", auto: "off" }, { name: "access", label: "Access", options: ACCESS, value: "manager" },
    { name: "password", label: "Password", type: "password", auto: "new-password", hint: "At least 10 characters. Share it with them privately." }] });
}
async function route() {
  try {
    const reset = location.hash.match(/^#\/reset\/([\w-]+)$/);
    if (reset) return resetPage(reset[1]);
    const state = await api("GET", "/me");
    me = state.user; header();
    if (!me) return signPage(state.setup, state.setup_code);
    const [page, id, tab] = location.hash.replace(/^#\//, "").split("/");
    if (page === "p" && /^\d+$/.test(id)) await projectPage(id, Object.hasOwn(TABS, tab) ? tab : "budget");
    else if (page === "import" && canEdit()) importPage();
    else if (page === "team" && me.access === "admin") await teamPage();
    else await projectsPage();
  } catch (x) { main.innerHTML = empty("This page could not be loaded", esc(x.message)); }
}
window.addEventListener("hashchange", () => { if (dialog.open) dialog.close(); route(); });
route();
