"use strict";
const $ = (s, root = document) => root.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const main = $("#main"), dialog = $("#dialog");
let me, data, toastTimer;

const ROLE = { general_contractor: "General contractor", subcontractor: "Subcontractor", manager: "Project/construction manager", design: "Design/engineering" };
const PSTATUS = { active: "Active", on_hold: "On hold", complete: "Complete" };
const CATEGORY = { labor: "Labor", material: "Material", equipment: "Equipment", subcontract: "Subcontract", other: "Other" };
const CHANGE = { pending: "Pending", approved: "Approved", rejected: "Rejected" };
const KIND = { purchase_order: "Purchase order", subcontract: "Subcontract", allowance: "Allowance" };
const CSTATUS = { draft: "Draft", approved: "Approved", closed: "Closed" };
const BSTATUS = { draft: "Draft", submitted: "Submitted", approved: "Approved" };
const ACCESS = { admin: "Admin", manager: "Can edit", viewer: "View only" };
const TABS = { contracts: "Contracts", cashflow: "Cash flow", budget: "Budget and forecast", changes: "Change orders", commitments: "Commitments", costs: "Actual costs", billings: "Client billing", history: "History" };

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
function openForm({ title, note, fields, values = {}, save, remove, removeForm, extra, action = "Save", message = "Saved" }) {
  dialog.innerHTML = `<h2>${esc(title)}</h2>${note ? `<p class="muted">${esc(note)}</p>` : ""}<form>${fields.map(f => field(f, values)).join("")}
    <p class="error" role="alert"></p><div class="actions"><button class="primary">${esc(action)}</button><button type="button" data-close>Cancel</button>
    ${extra ? `<button type="button" id="extra">${esc(extra.label)}</button>` : ""}${remove || removeForm ? '<button type="button" class="danger">Delete</button>' : ""}</div></form>`;
  const form = $("form", dialog);
  const done = async (work, message) => { await work; dialog.close(); toast(message); await route(); };
  wireForm(form, body => done(save(body), message));
  $("[data-close]", dialog).onclick = () => dialog.close();
  if (extra) {
    const saved = JSON.stringify([...new FormData(form)]);
    $("#extra", dialog).onclick = () => {
      if (JSON.stringify([...new FormData(form)]) !== saved) return $(".error", form).textContent = "Save your changes first, then open it again to split it";
      dialog.close(); extra.run();
    };
  }
  if (removeForm) $(".danger", dialog).onclick = () => { dialog.close(); removeForm(); };
  if (remove) $(".danger", dialog).onclick = async e => {
    if (e.target.textContent === "Delete") { e.target.textContent = "Confirm delete"; return; }
    try { await done(remove(), "Deleted"); } catch (x) { $(".error", form).textContent = x.message; }
  };
  dialog.showModal();
}

const CODE_HINT = "Filled in from the name, city and year. You can type your own.";
function suggestCode(form, parent) {
  const code = form.elements.code, hint = $("small", code.parentElement);
  let own = false, timer, latest = 0;
  code.oninput = () => { own = code.value.trim() !== ""; hint.textContent = CODE_HINT; };
  const from = ["name", "location", "award_year", "several"].filter(name => form.elements[name]);
  for (const name of from) form.elements[name].oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const turn = ++latest;
      if (own) return;
      const values = { parent_id: parent?.id, ...Object.fromEntries(from.map(k => [k, form.elements[k].value])) };
      const s = await api("POST", "/projects/suggest-code", values).catch(() => null);  // an unfinished year is not an error yet
      if (s && !own && turn === latest) { code.value = s.code; hint.textContent = s.meaning || CODE_HINT; }
    }, 250);
  };
  if (parent) form.elements.name.oninput();
}
function deleteProject(p) {
  const kind = p.parent_id ? "contract" : "project", t = data.totals, one = data.contracts.length === 1;
  if (data.contracts.length) {
    dialog.innerHTML = `<h2>Delete project</h2><p>${esc(p.code)} has ${data.contracts.length} ${one ? "contract" : "contracts"}. Open ${one ? "it" : "each one"} and delete ${one ? "it" : "them"} first.</p><div class="actions"><button data-close>Close</button></div>`;
    $("[data-close]", dialog).onclick = () => dialog.close();
    return dialog.showModal();
  }
  const count = (list, name) => list.length ? [`${list.length} ${name}${list.length === 1 ? "" : "s"}`] : [];
  const holds = [...count(data.lines, "cost code"), ...count(data.changes, "change order"), ...count(data.commitments, "commitment"), ...count(data.costs, "cost"), ...count(data.billings, "billing"), ...count(data.payments, "client payment"), ...count(data.moves, "loan or transfer").map(x => x.replace("loan or transfers", "loans and transfers"))];
  const paid = data.payments.filter(x => x.account_id).reduce((s, x) => s + x.amount, 0) - (t.actual - t.unpaid_costs) + t.moves;
  openForm({
    title: `Delete ${kind}`, action: `Delete ${kind}`, message: "Deleted. A backup was made first.",
    note: `${p.code} ${p.name} ${holds.length ? `and everything in it will be deleted: ${holds.join(", ")}.` : "will be deleted. It has no records."}${paid ? ` Your bank and cash total will ${paid > 0 ? "go down" : "go up"} by ${money(Math.abs(paid), p.currency)}, because its entries are removed.` : ""} A backup is made first.`,
    fields: [{ name: "confirm", label: `Type ${p.code} to confirm`, auto: "off" }],
    save: async body => { await api("DELETE", `/projects/${p.id}`, body); location.hash = p.parent_id ? `#/p/${p.parent_id}/contracts` : "#/"; }
  });
  $(".primary", dialog).classList.add("delete");
}
// p = the project being edited; parent = the main project when adding a contract to it
async function projectForm(p, parent) {
  let mains = {};
  if (p && !data.contracts.length) mains = Object.fromEntries((await api("GET", "/projects")).filter(d => !d.project.parent_id && d.project.id !== p.id).map(d => [d.project.id, `${d.project.code} ${d.project.name}`]));
  const inside = parent || p?.parent_id, several = !!(p && data.contracts.length);
  openForm({
    title: (p ? "Edit " : parent ? "Add " : "New ") + (inside ? "contract" : "project"),
    note: parent ? `Part of ${parent.code} ${parent.name}` : "",
    values: p ? { ...p, contract_value: plain(p.contract_value) } : parent ? { location: parent.location, client: parent.client, role: parent.role, currency: parent.currency } : {},
    fields: [
      { name: "name", label: inside ? "Contract name" : "Project name" },
      ...(p || parent ? [] : [{ name: "several", label: "Contracts in this project", options: { "": "One contract", 1: "Several contracts" }, hint: "With several, create the main project here, then add each contract inside it" }]),
      ...(Object.keys(mains).length ? [{ name: "parent_id", label: "Part of", options: mains, blank: "Nothing, it stands on its own" }] : []),
      { name: "location", label: "City or municipality", optional: true },
      { name: "award_year", label: "Year awarded", type: "number", value: p ? "" : new Date().getFullYear(), optional: true },
      { name: "code", label: "Project code", optional: !p, hint: p ? "" : CODE_HINT },
      { name: "client", label: "Client", optional: true },
      { name: "role", label: "Your role on this project", options: ROLE },
      { name: "contract_value", label: "Contract value", type: "money", value: p || parent ? "" : "0", hint: several ? "Only what is not already in the contracts inside, usually 0" : "What your client pays you, before change orders. Use 0 if you will add several contracts." },
      { name: "currency", label: "Currency", value: "PHP", hint: "3-letter code" },
      { name: "status", label: "Status", options: PSTATUS }],
    removeForm: p && me.access === "admin" && (() => deleteProject(p)),
    save: async body => {
      const r = await api(p ? "PUT" : "POST", "/projects" + (p ? "/" + p.id : ""), { ...(parent ? { parent_id: parent.id } : {}), ...body });
      if (parent) location.hash = `#/p/${parent.id}/contracts`;
      else if (!p) location.hash = `#/p/${r.id}/${body.several ? "contracts" : "budget"}`;
    }
  });
  if (!p) suggestCode($("form", dialog), parent);
}
const FORMS = {
  lines: { title: "cost code", fields: () => [
    { name: "code", label: "Cost code" }, { name: "name", label: "Description" },
    { name: "category", label: "Category", options: CATEGORY },
    { name: "budget", label: "Original budget", type: "money" },
    { name: "remaining", label: "Still to commit", type: "money", optional: true, hint: "Leave empty to use the unspent budget. Enter your own estimate if you expect more or less." }] },
  changes: { title: "change order", fields: () => [
    { name: "number", label: "Number" }, { name: "title", label: "Title" }, { name: "date", label: "Date", type: "date", value: today() },
    { name: "revenue", label: "Contract change", type: "money", value: "0", hint: "Added to what your client pays you" },
    { name: "cost", label: "Budget change", type: "money", value: "0", hint: "Added to your cost budget" },
    { name: "line_id", label: "Cost code", options: lineOptions(), blank: "None" },
    { name: "status", label: "Status", options: CHANGE }] },
  commitments: { title: "commitment", fields: () => [
    { name: "number", label: "Number" }, { name: "kind", label: "Type", options: KIND }, { name: "vendor", label: "Vendor or subcontractor" },
    { name: "line_id", label: "Cost code", options: lineOptions() }, { name: "amount", label: "Amount", type: "money" },
    { name: "date", label: "Date", type: "date", value: today() },
    { name: "status", label: "Status", options: CSTATUS, hint: "Drafts are left out of the forecast. Closed means nothing more will be billed." }] },
  costs: { title: "cost", fields: item => [
    { name: "date", label: "Date", type: "date", value: today() }, { name: "amount", label: "Amount", type: "money", hint: "Use a minus sign for a credit" },
    { name: "commitment_id", label: "Against commitment", blank: "None", options: Object.fromEntries(data.commitments.filter(c => c.status !== "draft").map(c => [c.id, `${c.number} ${c.vendor}`])) },
    { name: "line_id", label: "Cost code", options: lineOptions() },
    { name: "account_id", label: "Paid from", blank: "Not paid yet", options: accountOptions(item?.account_id), hint: data.accounts.length ? "" : "Add your bank and cash accounts under Money first" },
    { name: "paid_on", label: "Paid on", type: "date", optional: true, hint: "Leave empty if paid on the date above" },
    { name: "vendor", label: "Vendor", optional: true }, { name: "reference", label: "Invoice or reference", optional: true },
    { name: "description", label: "Description", optional: true }] },
  billings: { title: "billing", fields: () => [
    { name: "number", label: "Number" }, { name: "date", label: "Date", type: "date", value: today() },
    { name: "description", label: "Description", optional: true },
    { name: "work", label: "Work billed", type: "money", value: "0", hint: "This billing only, before retention and before tax" },
    { name: "retention_rate", label: "Retention %", type: "money", value: plain(data.billings.at(-1)?.retention_rate ?? 0), hint: "Kept back by the client from this billing" },
    { name: "released", label: "Retention released", type: "money", value: "0", hint: `Earlier retention you are now claiming. The client holds ${num(data.totals.retention_held)}.` },
    { name: "deductions", label: "Other deductions", type: "money", value: "0", hint: "Anything else the client takes off, such as an advance" },
    { name: "status", label: "Status", options: BSTATUS, hint: "Drafts are left out of the totals" }] },
  payments: { title: "payment", fields: item => [
    { name: "date", label: "Date received", type: "date", value: today() }, { name: "amount", label: "Amount", type: "money" },
    { name: "account_id", label: "Received into", options: accountOptions(item?.account_id) },
    { name: "billing_id", label: "For billing", blank: "No billing (advance or direct payment)", options: Object.fromEntries(data.billings.filter(b => b.status !== "draft").map(b => [b.id, `${b.number} ${b.description}`.trim()])) },
    { name: "party", label: "Received from", optional: true, value: data.project.client }, { name: "reference", label: "Reference", optional: true }, { name: "description", label: "Description", optional: true }] }
};
const accountOptions = current => Object.fromEntries(data.accounts.filter(a => a.status === "active" || a.id === current).map(a => [a.id, a.name]));
const nameOfAccount = id => data.accounts.find(a => a.id === id)?.name || "";
const contractOptions = list => Object.fromEntries(list.map(p => [p.id, p.parent_id || list.length === 1 ? `${p.code} ${p.name}` : `${p.code} Shared by all contracts`]));
function recordForm(table, item, preset = {}) {
  const base = `/projects/${data.project.id}/${table}`, values = { ...preset, ...item }, here = data.project.id;
  const movable = item && data.family.length > 1 && (table === "billings" || table === "costs" && !item.commitment_id || table === "payments" && !item.billing_id);
  for (const k of ["budget", "remaining", "revenue", "cost", "amount", "work", "retention_rate", "released", "deductions"]) if (item && k in item) values[k] = plain(item[k]);
  openForm({
    title: (item ? "Edit " : "Add ") + FORMS[table].title, values,
    fields: [...FORMS[table].fields(item), ...(movable ? [{ name: "move_to", label: "Contract", value: here, options: contractOptions(data.family), hint: table === "billings" ? "Its payments move with it" : "" }] : [])],
    save: async body => {
      await api(item ? "PUT" : "POST", base + (item ? "/" + item.id : ""), body);
      if (movable && +body.move_to !== here) await api("POST", `${base}/${item.id}/move`, { project_id: +body.move_to });
    },
    remove: item && (() => api("DELETE", `${base}/${item.id}`)),
    extra: item && table === "costs" && data.contracts.length > 1 && { label: "Split between contracts", run: () => splitRecorded([item]) }
  });
  const link = $("[name=commitment_id]", dialog);
  if (link) link.onchange = () => {
    const c = data.commitments.find(x => x.id === +link.value);
    if (c) { $("[name=line_id]", dialog).value = c.line_id; $("[name=vendor]", dialog).value = c.vendor; }
  };
}

// Open a record's form from a page that shows several contracts, then refresh that page.
async function openRecord(projectId, table, id, preset) {
  data = await api("GET", `/projects/${projectId}`);
  if (table === "costs" && !data.lines.length) { toast(`Add a cost code to ${data.project.code} first, under Budget and forecast`); return route(); }
  recordForm(table, id && data[table].find(x => x.id === id), preset);
  dialog.addEventListener("close", route, { once: true });
}
// Divide cents by weight so the parts always add up to the total exactly.
function divide(cents, weights) {
  const all = weights.reduce((a, b) => a + b, 0), total = Math.abs(cents), parts = weights.map(w => Math.floor(total * w / all));
  let left = total - parts.reduce((a, b) => a + b, 0);
  for (let i = 0; left > 0; i = (i + 1) % parts.length) if (weights[i]) { parts[i]++; left--; }
  return parts.map(p => cents < 0 ? -p : p);
}
async function splitForm(account) {
  const inside = data.contracts.map(c => c.project), id = data.project.id, codes = {};
  const lines = [...data.lines, ...(await Promise.all(inside.map(p => api("GET", `/projects/${p.id}`)))).flatMap(d => d.lines)];
  for (const l of lines) codes[`${l.code} ${l.name}`.toLowerCase()] ||= l;
  const choices = Object.values(codes).sort((a, b) => a.code.localeCompare(b.code));
  if (!choices.length) return toast("Add a cost code first, under Budget and forecast");
  const worth = contractWorth();
  const [date, amount, , , paidFrom, ...rest] = FORMS.costs.fields();
  // The leading 0 keeps the codes in this order; plain number keys would be sorted by id.
  openForm({
    title: "Split between contracts", values: { account_id: account }, message: "Split and saved",
    note: "Each contract gets its own cost entry for its share.",
    fields: [date, { ...amount, label: "Total amount" },
      { name: "line_id", label: "Cost code", options: Object.fromEntries(choices.map(l => [`0${l.id}`, `${l.code} ${l.name}`])), hint: "A contract without this code gets it, with no budget" },
      paidFrom, ...rest,
      howField(worth, true), ...shareFields(inside)],
    save: body => {
      const shares = Object.fromEntries(inside.map(p => [p.id, body[`share_${p.id}`]]));
      return api("POST", `/projects/${id}/split`, { ...body, shares });
    }
  });
  const total = $("form", dialog).elements.amount;
  total.oninput = wireShares(inside, worth, () => total.value ? cents(total) : null);
}
const cents = box => Math.round(Number(box.value.replace(/,/g, "")) * 100) || 0;
const contractWorth = () => data.contracts.map(c => Math.max(c.totals.revised_contract, 0));
const howField = (worth, own) => ({ name: "how", label: "How to split", options: { even: "Evenly", ...(worth.filter(Boolean).length > 1 ? { value: "By contract value" } : {}), ...(own ? { own: "My own amounts" } : {}) } });
const shareFields = inside => inside.map(p => ({ name: `share_${p.id}`, label: `${p.code} ${p.name}`, type: "money", optional: true }));
// Keep the share boxes in step with the total and say what is left. Returns what to run when the total changes.
function wireShares(inside, worth, total) {
  const form = $("form", dialog), how = form.elements.how, boxes = inside.map(p => form.elements[`share_${p.id}`]);
  $(".error", form).insertAdjacentHTML("beforebegin", '<p id="left" class="muted" role="status"></p>');
  const check = () => {
    $(".error", form).textContent = "";
    const all = total(), left = all - boxes.reduce((t, b) => t + cents(b), 0);
    $("#left").textContent = all === null ? "" : left ? `${num(Math.abs(left))} ${left > 0 === all > 0 ? "still to share out" : "too much shared out"}` : "The shares add up to the total.";
  };
  const fill = () => {
    if (how.value !== "own") divide(total() || 0, how.value === "even" ? boxes.map(() => 1) : worth).forEach((c, i) => boxes[i].value = c ? plain(c) : "");
    check();
  };
  how.onchange = fill;
  boxes.forEach(b => b.oninput = () => { how.value = "own"; check(); });
  return fill;
}
const SPLIT_NOTE = "Any budget and commitment for it move too, so the totals of the whole project stay the same.";
// Split costs already entered as shared: one with any amounts, or many at once by the same rule.
function splitRecorded(costs) {
  const inside = data.contracts.map(c => c.project), id = data.project.id, worth = contractWorth();
  const send = list => api("POST", `/projects/${id}/split-costs`, { costs: list });
  if (costs.length === 1) {
    const [c] = costs;
    openForm({
      title: "Split between contracts", action: "Split", message: "Split and saved",
      note: `${[c.date, c.vendor, c.description].filter(Boolean).join(" · ")}: ${num(c.amount)}. This shared cost is replaced by one cost in each contract. ${SPLIT_NOTE}`,
      fields: [howField(worth, true), ...shareFields(inside)],
      save: body => send([{ id: c.id, shares: Object.fromEntries(inside.map(p => [p.id, body[`share_${p.id}`]])) }])
    });
    return wireShares(inside, worth, () => c.amount)();
  }
  const sum = list => list.reduce((t, c) => t + c.amount, 0), count = list => `${list.length} ${list.length === 1 ? "cost" : "costs"}, ${num(sum(list))}`;
  const codes = data.lines.map(l => [l, costs.filter(c => c.line_id === l.id)]).filter(([, list]) => list.length);
  // Costs of a cent or two cannot be shared, so they stay as they are.
  const parts = how => costs.map(c => [c, divide(c.amount, how === "even" ? inside.map(() => 1) : worth)]).filter(([, p]) => p.filter(Boolean).length > 1);
  const chosen = form => parts(form.elements.how.value).filter(([c]) => !form.elements.line.value || `0${c.line_id}` === form.elements.line.value);
  openForm({
    title: "Split shared costs", action: "Split", message: "Split and saved. A backup was made first.",
    note: `Each shared cost is replaced by one cost in each contract. The budgets and commitments move with them, so the totals of the whole project stay the same. A backup is made first, because this cannot be undone in one step.`,
    fields: [{ name: "line", label: "Which costs", blank: `All shared costs (${count(costs)})`, options: Object.fromEntries(codes.map(([l, list]) => [`0${l.id}`, `${l.code} ${l.name} (${count(list)})`])) }, { ...howField(worth), value: "value" }],
    save: () => send(chosen(form).map(([c, p]) => ({ id: c.id, shares: Object.fromEntries(inside.map((x, i) => [x.id, plain(p[i])])) })))
  });
  const form = $("form", dialog);
  $(".error", form).insertAdjacentHTML("beforebegin", '<ul id="left" class="muted" role="status"></ul>');
  const show = () => {
    const list = chosen(form);
    $("#left").innerHTML = inside.map((p, i) => `<li>${esc(`${p.code} ${p.name}`)}: ${num(list.reduce((t, [, x]) => t + x[i], 0))}</li>`).join("");
  };
  form.elements.line.onchange = form.elements.how.onchange = show;
  show();
}
function pickContract(title, then, split) {
  if (data.family.length === 1 || data.project.parent_id) return then(data.project.id);
  dialog.innerHTML = `<h2>${esc(title)}</h2><p class="muted">Which contract is it for?</p><div class="choices">${[...data.family.slice(1), data.family[0]].map(p => `<button data-pick="${p.id}">${esc(contractOptions(data.family)[p.id])}</button>`).join("")}${split && data.contracts.length > 1 ? '<button id="split">Split between contracts</button>' : ""}</div>
    <div class="actions"><button data-close>Cancel</button></div>`;
  dialog.querySelectorAll("[data-pick]").forEach(b => b.onclick = () => { dialog.close(); then(+b.dataset.pick); });
  if ($("#split", dialog)) $("#split", dialog).onclick = () => { dialog.close(); split(); };
  $("[data-close]", dialog).onclick = () => dialog.close();
  dialog.showModal();
}

// ---------- tables ----------
const figure = (label, value, note, bad) => `<div><dt>${label}</dt><dd>${value}<small class="${bad ? "bad" : ""}">${note}</small></dd></div>`;
// Column: [heading, cell html, is number, tooltip]. The tooltip is text, or a function that draws one from a row (from no row for the heading and total).
function table(cols, items, foot) {
  const tip = (c, item) => c[3] ? `data-tip="${esc(typeof c[3] === "function" ? c[3](item) : esc(c[3]))}"` : "";
  const cell = (c, html, item) => `<td data-label="${esc(c[0])}" class="${c[2] ? "n" : /^(Date|Number|Code|Project|Contract|Month)$/.test(c[0]) ? "nb" : ""}" ${tip(c, item)}>${html}</td>`;
  return `<div class="table"><table><thead><tr>${cols.map(c => `<th class="${c[2] ? "n" : ""}">${c[3] ? `<button type="button" class="tip" ${tip(c)} aria-describedby="tip">${esc(c[0])}</button>` : esc(c[0])}</th>`).join("")}</tr></thead>
    <tbody>${items.map(i => `<tr>${cols.map(c => cell(c, c[1](i), i)).join("")}</tr>`).join("")}</tbody>
    ${foot ? `<tfoot><tr>${cols.map((c, i) => cell(c, foot[i])).join("")}</tr></tfoot>` : ""}</table></div>`;
}
// Pictures for tooltips. A bar is a list of [color class, cents]; every part with an amount stays visible, however small.
function drawBar(parts) {
  const drawn = parts.filter(([, v]) => v > 0), all = drawn.reduce((s, [, v]) => s + v, 0), room = 256 - 2 * (drawn.length - 1);
  const widths = drawn.map(([, v]) => Math.max(v / all * room, 3)), scale = room / widths.reduce((a, b) => a + b, 0);
  let x = 0;
  return `<svg viewBox="0 0 256 12" aria-hidden="true">${drawn.map(([color], i) => { const w = widths[i] * scale, r = `<rect class="${color}" x="${x.toFixed(1)}" width="${w.toFixed(1)}" height="12" rx="2"/>`; x += w + 2; return r; }).join("")}</svg>`;
}
// Rows: [color class, label, cents]. The last one is the result. d = a contract's row, or nothing for the whole project.
const picture = (d, bars, rows) => `<div class="sum"><p>${d ? esc(d.project ? d.project.name : "Shared") : "Whole project"}</p>${bars.map(drawBar).join("")}
  <dl>${rows.map(([color, name, v], i) => { const last = i === rows.length - 1 ? ' class="all"' : ""; return `<dt${last}><svg viewBox="0 0 10 10" aria-hidden="true">${color ? `<rect class="${color}" width="10" height="10" rx="2"/>` : ""}</svg>${name}</dt><dd${last}>${num(v)}</dd>`; }).join("")}</dl></div>`;
function forecastPicture(d) {
  const t = d ? d.totals : data.group;
  return picture(d, [[["spent", t.actual], ["ordered", t.open_commitment], ["expected", t.to_commit]]],
    [["spent", "Cost so far", t.actual], ["ordered", "+ Left on commitments", t.open_commitment], ["expected", "+ Still to commit", t.to_commit], ["", "= Forecast cost", t.forecast]]);
}
// Contract above, forecast cost below. The gap between them is the profit, or the loss.
function marginPicture(d) {
  const t = d ? d.totals : data.group, m = t.margin;
  return picture(d, [[["earned", t.revised_contract], ["loss", -m]], [["spent", t.forecast], ["profit", m]]],
    [["earned", "Contract", t.revised_contract], ["spent", "− Forecast cost", t.forecast], [m < 0 ? "loss" : "profit", `= Forecast margin${m && (!d || d.project) ? m < 0 ? " (loss)" : " (profit)" : ""}`, m]]);
}
// Tooltips: hover, focus or click a heading. On a phone the headings are inside the cells, so tap the cell.
let tipFor = null;
function showTip(el) {
  const tip = $("#tip");
  tipFor = el?.isConnected ? el : null;
  tip.hidden = !tipFor;
  if (!tipFor) return;
  tip.innerHTML = el.dataset.tip;  // made by table(), with every value already escaped
  const at = el.getBoundingClientRect(), size = tip.getBoundingClientRect(), below = at.bottom + 8;
  tip.style.left = `${Math.max(8, Math.min(at.right - size.width, document.documentElement.clientWidth - size.width - 8))}px`;
  tip.style.top = `${below + size.height > innerHeight ? at.top - size.height - 8 : below}px`;
}
const tipAt = e => e.target.closest?.(matchMedia("(max-width:760px)").matches ? "td[data-tip]" : ".tip");
main.addEventListener("pointerover", e => { if (e.pointerType === "mouse" && tipAt(e)) showTip(tipAt(e)); });
main.addEventListener("pointerout", e => { if (e.pointerType === "mouse" && tipFor && !tipFor.contains(e.relatedTarget)) showTip(null); });
main.addEventListener("focusin", e => showTip(tipAt(e)));
main.addEventListener("focusout", () => showTip(null));
document.addEventListener("click", e => showTip(tipAt(e)));
document.addEventListener("keydown", e => { if (e.key === "Escape") showTip(null); });
addEventListener("scroll", () => { if (tipFor) showTip(tipFor); }, true);
addEventListener("hashchange", () => showTip(null));
const opener = (tableName, key) => i => canEdit() ? `<button class="link" data-edit="${tableName}" data-id="${i.id}">${esc(i[key])}</button>` : esc(i[key]);
// A commitment's status can be changed in the table. One with costs cannot go back to draft.
const statusMenu = c => !canEdit() ? CSTATUS[c.status] : `<select data-status="${c.id}" aria-label="Status of ${esc(c.number)}">${Object.entries(CSTATUS).map(([k, v]) =>
  `<option value="${k}" ${k === c.status ? "selected" : ""} ${k === "draft" && c.billed ? "disabled" : ""}>${v}</option>`).join("")}</select>`;
async function changeStatus(menu) {
  const pid = data.project.id, id = +menu.dataset.status, status = menu.value;
  menu.disabled = true;
  try {
    // Read it again first, so a change someone else just made to its other details is kept.
    const c = (await api("GET", `/projects/${pid}`)).commitments.find(x => x.id === id);
    if (!c) throw new Error("This commitment was deleted");
    await api("PUT", `/projects/${pid}/commitments/${id}`, { ...c, amount: plain(c.amount), status });
    toast(`${c.number} is now ${CSTATUS[status].toLowerCase()}`);
  } catch (x) { toast(x.message); }
  await route();
  $(`[data-status="${id}"]`)?.focus();
}
const signed = v => `<span class="${v < 0 ? "bad" : ""}">${num(v)}</span>`;
const empty = (message, hint) => `<div class="empty"><strong>${message}</strong><p class="muted">${hint}</p></div>`;

// The cash flow entries: everything with a running balance, or only one direction with its total.
const FLOW = { all: "All", in: "Incoming", out: "Outgoing" };
let flowShown = "all", picked = {}, search = "", pickedFor;
const monthName = m => new Date(m + "-15").toLocaleDateString("en-US", { month: "short", year: "numeric" });
// Each filter: [label, the entry's value, how the value is shown]
const FILTERS = {
  month: ["Month", e => e.date.slice(0, 7), monthName],
  contract: ["Contract", e => String(e.project_id), id => contractOptions(data.family)[id]],
  party: ["From or to", e => e.party],
  kind: ["Type", e => e.kind, k => ({ payment: "Client payment", cost: "Cost" }[k] || MOVE[k])],
  line: ["Cost code", e => e.line],
  account: ["Account", e => e.account]
};
const words = e => [e.date, e.code, e.party, e.reference, e.description, e.account, e.line, num(Math.abs(e.amount)), plain(Math.abs(e.amount))].join(" ").toLowerCase();
// Entries that match the search and every filter, leaving out one filter when listing that filter's own choices.
const matching = except => data.flow.entries.filter(e => search.toLowerCase().split(/\s+/).every(w => words(e).includes(w)) &&
  Object.entries(picked).every(([k, v]) => k === except || !v || FILTERS[k][1](e) === v));
function drawEntries() {
  const box = $("#entries");
  if (!box) return;
  if (pickedFor !== data.project.id) { picked = {}; search = ""; pickedFor = data.project.id; }
  box.innerHTML = `<div class="bar entries"></div><div class="filters"><label>Search<input type="search" id="search" value="${esc(search)}" placeholder="Name, reference, amount"></label><div id="picks"></div></div><div id="shown"></div>`;
  $("#search").oninput = e => { search = e.target.value.trim(); drawShown(); };
  drawShown();
}
function drawPicks() {
  $("#picks").innerHTML = Object.entries(FILTERS).map(([k, [label, value, show = v => v]]) => {
    const all = new Set(data.flow.entries.map(value).filter(Boolean)), counts = {};
    if (all.size < 2 && !picked[k]) return "";
    if (picked[k]) counts[picked[k]] = 0;
    for (const e of matching(k)) if ((flowShown === "all" || e.amount > 0 === (flowShown === "in")) && value(e)) counts[value(e)] = (counts[value(e)] || 0) + 1;
    const options = Object.keys(counts).map(v => [v, show(v) || v]).sort((a, b) => k === "month" ? a[0].localeCompare(b[0]) : a[1].localeCompare(b[1]));
    return `<label>${label}<select data-pick-by="${k}" class="${picked[k] ? "on" : ""}"><option value="">All</option>${options.map(([v, text]) =>
      `<option value="${esc(v)}" ${v === picked[k] ? "selected" : ""}>${esc(text)} (${counts[v]})</option>`).join("")}</select></label>`;
  }).join("");
  $("#picks").querySelectorAll("select").forEach(s => s.onchange = () => { picked[s.dataset.pickBy] = s.value; drawShown(); $(`[data-pick-by=${s.dataset.pickBy}]`)?.focus(); });
}
function drawShown() {
  const box = $("#entries"), f = data.flow, group = data.contracts.length > 0, all = flowShown === "all";
  const filtered = !!search || Object.values(picked).some(Boolean), found = matching(), one = way => found.filter(e => e.amount > 0 === (way === "in"));
  const list = (all ? found : one(flowShown)).reverse(), sum = way => one(way).reduce((t, e) => t + Math.abs(e.amount), 0);
  const cols = [["Date", e => canEdit() ? `<button class="link" data-flow="${e.source}" data-project="${e.project_id}" data-id="${e.id}">${e.date}</button>` : e.date], ...(group ? [["Contract", e => e.project_id === data.project.id ? "Shared" : esc(e.code)]] : []),
    [{ all: "From or to", in: "Received from", out: "Paid to" }[flowShown], e => esc(e.party)], ["Description", e => esc([e.source === "moves" && !e.description ? MOVE[e.kind] : "", e.reference, e.description].filter(Boolean).join(" · "))], ["Account", e => esc(e.account)]];
  const foot = ["Total", ...cols.slice(1).map(() => "")];
  if (flowShown !== "out") { cols.push(["Incoming", e => e.amount > 0 ? num(e.amount) : "", true]); foot.push(num(sum("in"))); }
  if (flowShown !== "in") { cols.push(["Outgoing", e => e.amount < 0 ? num(-e.amount) : "", true]); foot.push(num(sum("out"))); }
  // The running balance only makes sense when every entry is listed.
  if (all && !filtered) { cols.push(["Balance", e => signed(e.balance), true]); foot.push(signed(f.balance)); }
  $(".entries", box).innerHTML = `<h3>Entries</h3>${Object.entries(FLOW).map(([k, v]) => `<button data-show="${k}" aria-pressed="${k === flowShown}">${v} (${k === "all" ? found.length : one(k).length})</button>`).join("")}`;
  drawPicks();
  $("#shown").innerHTML = (filtered ? `<div class="bar"><p role="status">Showing <strong>${list.length}</strong> of ${f.entries.length} entries${all ? ` · ${num(sum("in"))} in, ${num(sum("out"))} out, net ${signed(sum("in") - sum("out"))}` : ` · total ${num(sum(flowShown))}`}</p><button id="clear">Clear filters</button></div>` : "") +
    (list.length ? table(cols, list, foot) : `<p class="muted">${filtered ? "No entries match these filters." : `No ${FLOW[flowShown].toLowerCase()} entries yet.`}</p>`);
  if (filtered) $("#clear").onclick = () => { picked = {}; search = ""; drawEntries(); $("#search").focus(); };
  box.querySelectorAll("[data-show]").forEach(b => b.onclick = () => { flowShown = b.dataset.show; drawShown(); $(`[data-show=${flowShown}]`, box).focus(); });
  box.querySelectorAll("[data-flow]").forEach(b => b.onclick = async () => {
    if (b.dataset.flow !== "moves") return openRecord(+b.dataset.project, b.dataset.flow, +b.dataset.id);
    books = await api("GET", "/money"); editMove(+b.dataset.id);
  });
}

const VIEWS = {
  contracts() {
    if (!data.contracts.length) return empty("No contracts yet", "Add each contract your client awarded for this project. Each has its own billing, costs and profit.");
    const own = data.totals, g = data.group, shared = { project: null, totals: own };
    const hasShared = own.revised_contract || own.forecast || own.billed || own.cash || data.costs.length || data.payments.length;
    const col = (head, key, tip, show = num) => [head, d => show(d.totals[key]), true, tip];
    return table([["Code", d => d.project ? `<a href="#/p/${d.project.id}/cashflow">${esc(d.project.code)}</a>` : "Shared"], ["Name", d => esc(d.project ? d.project.name : "Not tied to one contract")],
      col("Contract", "revised_contract", "What your client pays you, including approved change orders."),
      col("Billed", "billed", "Work you have billed so far, before retention and deductions. Draft billings are not counted."),
      ["Received", d => num(d.totals.received + d.totals.other_received), true, "Money your client has paid you so far, including advances."],
      col("Cost so far", "actual", "Costs you have recorded so far, whether already paid or not."),
      col("Forecast cost", "forecast", forecastPicture),
      col("Forecast margin", "margin", marginPicture, signed)],
      [...data.contracts, ...(hasShared ? [shared] : [])], ["Total", "", num(g.revised_contract), num(g.billed), num(g.received + g.other_received), num(g.actual), num(g.forecast), signed(g.margin)]) +
      (hasShared ? '<p class="muted">Shared costs, such as allowances and fuel, are for the whole project. They lower the total margin but no single contract\'s.</p>' : "");
  },
  cashflow() {
    const f = data.flow;
    if (!f.entries.length) return empty("No money in or out yet", "Client payments, paid costs, loans and transfers appear here by date.");
    const loans = f.loans_in || f.loans_out, dash = v => v ? signed(v) : "", other = f.months.some(m => m.loans), moved = f.months.some(m => m.transfers);
    return `<dl class="figures three">${figure("Incoming", money(f.money_in), f.loans_in ? `Including ${num(f.loans_in)} in loans` : "From your client")}
      ${figure("Outgoing", money(f.money_out), f.loans_out ? `Including ${num(f.loans_out)} in loans` : "Costs paid")}
      ${figure("Money left", money(f.balance), f.balance < 0 ? "More went out than came in" : "Incoming less outgoing", f.balance < 0)}</dl>
      <h3>By month</h3>${table([["Month", m => monthName(m.month)], ["Client payments", m => dash(m.client), true], ["Costs paid", m => dash(m.costs), true],
        ...(other ? [["Loans, net", m => dash(m.loans), true]] : []), ...(moved ? [["Transfers, net", m => dash(m.transfers), true]] : []), ["Net", m => signed(m.net), true], ["Balance at month end", m => signed(m.balance), true]], f.months)}
      <div id="entries"></div>
      <p class="muted">Costs appear once you choose the account that paid them.${loans ? " Loans are included here but are not income or costs." : ""} Add loans and transfers under <a href="#/money">Money</a>.</p>`;
  },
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
    table([["Number", opener("commitments", "number")], ["Vendor", c => esc(c.vendor)], ["Type", c => KIND[c.kind]], ["Cost code", c => esc(lineCode(c.line_id))], ["Status", statusMenu],
      ["Amount", c => num(c.amount), true], ["Billed", c => num(c.billed), true], ["Left to bill", c => signed(c.amount - c.billed), true]], data.commitments) +
      '<p class="muted">Approved: what is left to bill counts in the forecast. Closed: nothing more will be billed. Draft: left out of the forecast.</p>',
  costs: () => !data.costs.length ? empty("No costs yet", "Record invoices, payroll and other costs here.") :
    table([["Date", opener("costs", "date")], ["Vendor", c => esc(c.vendor)], ["Reference", c => esc(c.reference)], ["Description", c => esc(c.description)], ["Cost code", c => esc(lineCode(c.line_id))],
      ["Paid from", c => c.account_id ? esc(nameOfAccount(c.account_id)) : '<span class="warn">Not paid</span>'], ["Commitment", c => esc(data.commitments.find(x => x.id === c.commitment_id)?.number)], ["Amount", c => signed(c.amount), true]], data.costs),
  billings() {
    const t = data.totals;
    return `<dl class="figures">${figure("Work billed", money(t.billed), t.left_to_bill < 0 ? `${num(-t.left_to_bill)} more than the contract` : `${num(t.left_to_bill)} left to bill`, t.left_to_bill < 0)}
      ${figure("Retention held by client", money(t.retention_held), "Not yet released")}${figure("Unpaid by client", money(t.unpaid), "Not including retention held")}
      ${figure("Cash position", money(t.cash), `${num(t.received + t.other_received)} received, ${num(t.actual - t.unpaid_costs)} costs paid`, t.cash < 0)}</dl>` +
      (!data.billings.length ? empty("No billings yet", "Record each progress billing you send to your client.") :
        table([["Number", opener("billings", "number")], ["Date", b => b.date], ["Description", b => esc(b.description)], ["Status", b => b.status !== "draft" && b.net > 0 && !b.unpaid ? "Paid" : BSTATUS[b.status]],
          ["Work billed", b => num(b.work), true], ["Retention", b => `${num(b.retention)} (${b.retention_rate / 100}%)`, true], ["Deductions", b => num(b.deductions), true], ["Released", b => num(b.released), true],
          ["Amount due", b => num(b.net), true], ["Received", b => num(b.received), true], ["Unpaid", b => b.status === "draft" ? "" : num(b.unpaid), true]], data.billings)) +
      `<h3>Money received</h3>` + (!data.payments.length ? '<p class="muted">No payments recorded yet.</p>' : table([["Date", opener("payments", "date")], ["For", p => esc(data.billings.find(b => b.id === p.billing_id)?.number || "No billing")],
        ["Received from", p => esc(p.party)], ["Into", p => p.account_id ? esc(nameOfAccount(p.account_id)) : '<span class="warn">No account yet</span>'], ["Description", p => esc([p.reference, p.description].filter(Boolean).join(" · "))], ["Amount", p => num(p.amount), true]], data.payments)) +
      (!data.moves.length ? "" : `<h3>Loans and transfers for this project</h3>` + table([["Date", m => m.date], ["Type", m => MOVE[m.kind]], ["Name", m => esc(m.party)], ["Description", m => esc(m.description)], ["Effect", m => signed(m.effect), true]], data.moves) +
        '<p class="muted">These change the project\'s cash but not its costs or profit. Edit them under <a href="#/money">Money</a>.</p>');
  }
};
const ENTITY = { projects: "project", lines: "cost code", changes: "change order", commitments: "commitment", costs: "cost", billings: "billing", payments: "client payment", moves: "transfer or loan" };
const MONEY_KEYS = ["budget", "remaining", "revenue", "cost", "amount", "contract_value", "work", "released", "deductions", "received", "opening_balance", "statement_balance"];
function historyDetail(h) {
  const before = JSON.parse(h.before || "{}"), after = JSON.parse(h.after || "{}");
  const show = (k, v) => k === "parent_id" && v ? data.family.find(p => p.id === v)?.code || "another project" : /account_id$/.test(k) && v ? nameOfAccount(v) || "a deleted account" : k === "billing_id" && v ? data.billings.find(b => b.id === v)?.number || "a deleted billing" : k === "line_id" && v ? lineCode(v) || "a deleted code" : k === "commitment_id" && v ? data.commitments.find(c => c.id === v)?.number || "a deleted commitment" : v == null || v === "" ? "empty" : k === "retention_rate" ? v / 100 + "%" : MONEY_KEYS.includes(k) ? num(v) : String(v);
  if (h.action === "changed") return Object.keys(after).map(k => esc(`${{ line_id: "cost code", commitment_id: "commitment", account_id: "account", to_account_id: "to account", billing_id: "billing", parent_id: "part of" }[k] || k.replaceAll("_", " ")}: ${show(k, before[k])} → ${show(k, after[k])}`)).join("<br>");
  const r = h.after ? after : before;
  return esc([r.code || r.number || r.reference, r.name || r.title || r.vendor, (r.amount ?? r.work) != null ? num(r.amount ?? r.work) : "", r.released ? `${num(r.released)} retention released` : ""].filter(Boolean).join(", "));
}

// ---------- pages ----------
function header() {
  $("#top").innerHTML = me ? `<div><a class="brand" href="#/">BlkLabs Construction Oversight</a><a href="#/">Projects</a><a href="#/money">Money</a><a href="/construction-control/">Construction Control (this browser only)</a>${me.access === "admin" ? '<a href="#/team">Team</a>' : ""}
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
  const all = await api("GET", "/projects");
  const list = all.filter(d => !d.project.parent_id).flatMap(d => [d, ...all.filter(c => c.project.parent_id === d.project.id)]);
  const holds = new Set(all.map(d => d.project.parent_id));
  main.innerHTML = `<div class="bar"><h1>Projects</h1>${canEdit() ? '<button id="sample">Load sample project</button><button class="primary" id="new">New project</button>' : ""}</div>` +
    (!list.length ? empty("No projects yet", "Create your first project, or load the sample to look around.") :
      table([["Project", d => `<a class="${d.project.parent_id ? "sub" : ""}" href="#/p/${d.project.id}/${holds.has(d.project.id) ? "contracts" : "cashflow"}">${esc(d.project.code)}</a>`], ["Name", d => d.project.parent_id ? `<span class="sub">${esc(d.project.name)}</span>` : holds.has(d.project.id) ? `<strong>${esc(d.project.name)}</strong>` : esc(d.project.name)], ["Your role", d => ROLE[d.project.role]], ["Status", d => PSTATUS[d.project.status]],
        ["Contract", d => money(d.totals.revised_contract, d.project.currency), true], ["Forecast cost", d => money(d.totals.forecast, d.project.currency), true],
        ["Budget variance", d => d.totals.revised_budget ? signed(d.totals.variance) : '<span class="muted">No budget</span>', true], ["Forecast margin", d => signed(d.totals.margin), true]], list)) + (all.length > list.filter(d => !d.project.parent_id).length ? '<p class="muted">A project with contracts shows their combined figures. The contracts are listed under it.</p>' : "");
  if (!canEdit()) return;
  $("#new").onclick = () => projectForm();
  $("#sample").hidden = list.some(d => d.project.code === "SAMPLE");
  $("#sample").onclick = async () => { try { location.hash = `#/p/${(await api("POST", "/sample")).id}/budget`; } catch (x) { toast(x.message); } };
}
async function projectPage(id, tab) {
  data = await api("GET", "/projects/" + id);
  const p = data.project, t = data.group, group = data.contracts.length > 0, parent = p.parent_id && data.family.find(x => x.id === p.parent_id), pct = t.revised_contract ? ` (${(t.margin / t.revised_contract * 100).toFixed(1)}%)` : "";
  // A main project's own records are only what its contracts share, so empty tabs are left out.
  const shown = Object.keys(TABS).filter(k => k === tab || (k === "contracts" ? group : !group || ["cashflow", "budget", "costs", "history"].includes(k) || data[k].length));
  const label = k => group && ["budget", "costs", "changes", "commitments", "billings"].includes(k) ? { budget: "Shared budget", costs: "Shared costs" }[k] || `Shared ${TABS[k].toLowerCase()}` : TABS[k];
  let body, buttons = "";
  if (tab === "contracts" || tab === "cashflow") {
    if (tab === "cashflow") data.flow = await api("GET", `/projects/${id}/cashflow`);
    body = VIEWS[tab]();
    if (canEdit() && tab === "contracts") buttons = '<button class="primary" id="contract">Add contract</button>';
    if (canEdit() && tab === "cashflow") buttons = data.accounts.length ? '<button id="out">Money out</button><button class="primary" id="in">Money in</button>' : '<a class="button" href="#/money">Add an account to record money</a>';
  } else if (tab === "history") {
    const h = await api("GET", `/projects/${id}/history`);
    body = table([["When", x => esc(new Date(x.at.replace(" ", "T") + "Z").toLocaleString())], ["Who", x => esc(x.user_name)], ["What", x => `${esc(x.action)} ${ENTITY[x.entity]}`], ["Details", historyDetail]], h);
  } else {
    body = VIEWS[tab]();
    if (tab === "budget") buttons = `<a class="button" href="/api/projects/${id}/export.csv">Export to Excel (CSV)</a>` + (canEdit() ? '<button id="paste">Paste from Excel</button>' : "");
    if (canEdit() && tab === "costs" && data.contracts.length > 1 && data.costs.length > 1) buttons += '<button id="splitall">Split shared costs</button>';
    if (canEdit() && tab === "billings") buttons += data.accounts.length ? '<button id="pay">Record payment</button>' : '<a class="button" href="#/money">Add an account to record payments</a>';
    if (canEdit() && (tab === "budget" || tab === "billings" || data.lines.length)) buttons += `<button class="primary" id="add">Add ${FORMS[tab === "budget" ? "lines" : tab].title}</button>`;
    else if (canEdit()) buttons = '<span class="muted">Add a cost code first</span>';
  }
  main.innerHTML = `<div class="bar"><div>${parent ? `<p><a href="#/p/${parent.id}/contracts">${esc(`${parent.code} ${parent.name}`)}</a></p>` : ""}<h1>${esc(p.name)}</h1><p class="muted">${esc([p.code, p.client, p.location, ROLE[p.role], PSTATUS[p.status]].filter(Boolean).join(" · "))}</p></div>${canEdit() ? `${!parent && !group && tab !== "contracts" ? `<button id="contract">Add contract</button>` : ""}<button id="edit">Edit ${parent ? "contract" : "project"}</button>` : ""}</div>
    <dl class="figures">${figure("Contract value", money(t.revised_contract), t.pending_revenue ? `${num(t.pending_revenue)} pending` : "Including approved changes")}
    ${figure("Revised budget", money(t.revised_budget), t.pending_cost ? `${num(t.pending_cost)} pending` : "Including approved changes")}
    ${figure("Forecast cost", money(t.forecast), !t.revised_budget ? "No budget entered" : t.variance < 0 ? `${num(-t.variance)} over budget` : t.variance ? `${num(t.variance)} under budget` : "On budget", t.revised_budget && t.variance < 0)}
    ${figure("Forecast margin", money(t.margin), `Contract less forecast${pct}`, t.margin < 0)}</dl>
    <nav aria-label="Project">${shown.map(k => `<a href="#/p/${id}/${k}" ${k === tab ? 'aria-current="page"' : ""}>${label(k)}</a>`).join("")}</nav>
    <div class="bar"><h2>${label(tab)}</h2>${buttons}</div>${body}`;
  if (tab === "cashflow") drawEntries();
  if (!canEdit()) return;
  $("#edit").onclick = () => projectForm(p);
  if ($("#contract")) $("#contract").onclick = () => projectForm(null, p);
  const account = data.accounts.find(a => a.status === "active")?.id;
  if ($("#in")) $("#in").onclick = () => pickContract("Money in", pid => openRecord(pid, "payments", null, { account_id: account }));
  if ($("#out")) $("#out").onclick = () => pickContract("Money out", pid => openRecord(pid, "costs", null, { account_id: account }), () => splitForm(account).catch(x => toast(x.message)));
  if ($("#add")) $("#add").onclick = () => recordForm(tab === "budget" ? "lines" : tab);
  if ($("#splitall")) $("#splitall").onclick = () => splitRecorded(data.costs);
  if ($("#pay")) $("#pay").onclick = () => recordForm("payments");
  if ($("#paste")) $("#paste").onclick = () => openForm({
    title: "Paste budget from Excel", action: "Import",
    note: "Copy four columns: code, description, category, budget. Category must be labor, material, equipment, subcontract or other.",
    fields: [{ name: "text", label: "Rows", type: "area" }], save: body => api("POST", `/projects/${id}/import`, body)
  });
  main.querySelectorAll("[data-status]").forEach(s => s.onchange = () => changeStatus(s));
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
    else if (page === "money") await (/^\d+$/.test(id) ? accountPage(id) : moneyPage());
    else if (page === "team" && me.access === "admin") await teamPage();
    else await projectsPage();
  } catch (x) { main.innerHTML = empty("This page could not be loaded", esc(x.message)); }
}
window.addEventListener("hashchange", () => { if (dialog.open) dialog.close(); route(); });
route();
