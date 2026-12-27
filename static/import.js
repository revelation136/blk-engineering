"use strict";
// The Blk Books import screen. Uses the helpers in app.js.
let blkFile = null;

const KIND_NAMES = { costs: "costs", billings: "billings", receipts: "other money entries", lines: "budget lines" };
function countText(changes) {
  const say = (i, word) => {
    const parts = Object.keys(KIND_NAMES).filter(k => changes[k][i]).map(k => `${changes[k][i]} ${KIND_NAMES[k]}`);
    return parts.length ? `<li><strong>${word}:</strong> ${parts.join(", ")}</li>` : "";
  };
  return say(0, "New") + say(1, "Changed") + say(2, "No longer in Blk Books") || "<li>No records to add or change</li>";
}
function questionRow(p, q) {
  const options = Object.entries(p.options).map(([v, name]) => `<option value="${esc(v)}" ${v === q.suggested ? "selected" : ""}>${esc(name)}</option>`).join("");
  const label = [q.care || "No name", q.fund || "no fund type"].join(" / ");
  return `<label>${esc(label)}<small>${q.count} ${q.count === 1 ? "cost" : "costs"}, ${esc(money(q.total, p.currency))}. ${q.matched ? `Counts in ${q.matched} budget lines, so choose one` : "Not in any budget line"}</small>
    <select data-question="${esc(q.key)}"><option value="">Choose a cost code</option>${options}</select></label>`;
}
function projectCard(p) {
  const several = p.questions.filter(q => q.matched), none = p.questions.filter(q => !q.matched), blocked = p.problem_count > 0;
  return `<section class="card" data-project="${esc(p.source)}">
    <label class="check"><input type="checkbox" ${blocked ? "disabled" : "checked"}><span>${esc(p.name)} <span class="muted">${p.project_id ? "update" : "new project"}</span></span></label>
    <p class="muted">Contract ${esc(p.contract_value == null ? "unknown" : money(p.contract_value, p.currency))}. Balance in Blk Books ${esc(money(p.balance, p.currency))}.</p>
    ${p.warnings.map(w => `<p class="warn">${esc(w)}.</p>`).join("")}
    ${blocked ? `<p class="bad"><strong>Fix ${p.problem_count === 1 ? "this" : "these"} in Blk Books first:</strong></p><ul class="bad">${p.problems.map(x => `<li>${esc(x)}</li>`).join("")}</ul>${p.problem_count > p.problems.length ? `<p class="bad">And ${p.problem_count - p.problems.length} more.</p>` : ""}`
      : `<ul>${countText(p.changes)}</ul>
        ${several.length ? `<h3>Choose where these costs belong</h3><div class="questions">${several.map(q => questionRow(p, q)).join("")}</div>` : ""}
        ${none.length ? `<details><summary>${none.length} ${none.length === 1 ? "group" : "groups"} of costs not in any budget line</summary><div class="questions">${none.map(q => questionRow(p, q)).join("")}</div></details>` : ""}`}
  </section>`;
}
async function readBackup(file) {
  let raw;
  try { raw = JSON.parse(await file.text()); } catch { throw new Error("That file cannot be read as a Blk Books backup"); }
  // Send only what the import uses.
  const { app, version, exportedAt, settings, projects, txns, billings, budget } = raw || {};
  return { app, version, exportedAt, settings: { currencySymbol: settings?.currencySymbol }, projects, txns, billings, budget };
}
function importPage() {
  blkFile = null;
  main.innerHTML = `<div class="bar"><h1>Import from Blk Books</h1></div>
    <p>In Blk Books, open <strong>Setup</strong> or <strong>Reports</strong> and download the JSON backup. Choose that file here. You will see what changes before anything is saved.</p>
    <p class="muted">Keep entering money in Blk Books. Import a newer backup whenever you want Construction Oversight to catch up.</p>
    <div class="pick"><label>Backup file<input type="file" id="file" accept=".json,application/json"></label></div><p class="error" id="import-error" role="alert"></p><div id="preview"></div>`;
  const error = $("#import-error"), preview = $("#preview");
  $("#file").onchange = async e => {
    error.textContent = ""; preview.innerHTML = "";
    if (!e.target.files[0]) return;
    preview.innerHTML = '<p class="muted">Checking the file…</p>';
    try {
      blkFile = await readBackup(e.target.files[0]);
      const plan = await api("POST", "/blk-books/preview", { backup: blkFile });
      preview.innerHTML = `<div class="bar"><h2>Backup made ${esc(new Date(plan.exported).toLocaleString())}</h2></div>
        ${plan.strays ? `<p class="warn">${plan.strays} entries belong to no project in this backup and will be left out.</p>` : ""}
        ${plan.projects.map(projectCard).join("") || empty("No projects in this backup", "Add a project in Blk Books first.")}
        ${plan.projects.length ? '<div class="actions"><button class="primary" id="run">Import selected projects</button><a class="button" href="#/">Cancel</a></div><p class="error" id="run-error" role="alert"></p>' : ""}`;
      if ($("#run")) $("#run").onclick = runImport;
    } catch (x) { preview.innerHTML = ""; error.textContent = x.message; }
  };
}
async function runImport() {
  const error = $("#run-error"), button = $("#run"), projects = [], choices = {};
  error.textContent = "";
  for (const card of main.querySelectorAll("[data-project]")) {
    if (!$("[type=checkbox]", card).checked) continue;
    const id = card.dataset.project;
    projects.push(id); choices[id] = {};
    for (const s of card.querySelectorAll("[data-question]")) {
      if (!s.value) { s.closest("details")?.setAttribute("open", ""); s.focus(); error.textContent = "Choose a cost code for every group in the selected projects"; return; }
      choices[id][s.dataset.question] = s.value;
    }
  }
  if (!projects.length) { error.textContent = "Select at least one project"; return; }
  button.disabled = true;
  try {
    const { projects: done } = await api("POST", "/blk-books/import", { backup: blkFile, projects, choices });
    toast(`Imported ${done.length} ${done.length === 1 ? "project" : "projects"}. The balances match Blk Books.`);
    location.hash = done.length === 1 ? `#/p/${done[0].id}/budget` : "#/";
  } catch (x) { error.textContent = x.message; button.disabled = false; }
}
