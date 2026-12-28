"use strict";
// Bank and cash: accounts, transfers, loans and statements. Uses the helpers in app.js.
const ACCOUNT_KIND = { bank: "Bank", cash: "Cash", ewallet: "E-wallet" };
const MOVE = { transfer: "Transfer", loan_in: "Loan money in", loan_out: "Loan money out", other_in: "Other money in", other_out: "Other money out" };
const COMPANY = "Company money";
let books;

const accountName = id => books.accounts.find(a => a.id === id)?.name || "";
const projectCode = id => id ? books.projects.find(p => p.id === id)?.code || "" : COMPANY;
const usable = current => Object.fromEntries(books.accounts.filter(a => a.status === "active" || a.id === current).map(a => [a.id, a.name]));
const projectOptions = () => Object.fromEntries(books.projects.map(p => [p.id, `${p.code} ${p.name}`]));
const checked = a => a.difference == null ? "Not checked yet" : a.difference ? `<span class="bad">${num(a.difference)} difference on ${a.statement_date}</span>` : `Matched on ${a.statement_date}`;

function accountForm(a) {
  openForm({
    title: a ? "Edit account" : "Add account",
    values: a ? { ...a, opening_balance: plain(a.opening_balance), statement_balance: plain(a.statement_balance) } : {},
    fields: [{ name: "name", label: "Name" }, { name: "kind", label: "Type", options: ACCOUNT_KIND }, { name: "currency", label: "Currency", value: "PHP", hint: "3-letter code" },
      { name: "opening_date", label: "Start date", type: "date", value: today(), hint: "On or before the first entry you will record" },
      { name: "opening_balance", label: "Balance at the start of that day", type: "money", value: "0" },
      ...(a ? [{ name: "statement_date", label: "Check on date", type: "date", optional: true, hint: "To check the account, enter the date and balance from the bank statement or your cash count" },
        { name: "statement_balance", label: "Actual balance on that date", type: "money", optional: true },
        { name: "status", label: "Status", options: { active: "Active", closed: "Closed" } }] : [])],
    save: body => api(a ? "PUT" : "POST", "/accounts" + (a ? "/" + a.id : ""), { status: "active", ...body }),
    remove: a && (async () => { await api("DELETE", `/accounts/${a.id}`); location.hash = "#/money"; })
  });
}
function moveForm(group, m) {
  const date = { name: "date", label: "Date", type: "date", value: today() }, amount = { name: "amount", label: "Amount", type: "money" };
  const account = (name, label) => ({ name, label, options: usable(m?.[name]) });
  const project = (name, label) => ({ name, label, options: projectOptions(), blank: COMPANY });
  const notes = [{ name: "reference", label: "Reference", optional: true }, { name: "description", label: "Description", optional: true }];
  const shape = {
    transfer: ["Transfer", "Move money between accounts, or from one project to another.", [date, amount, account("account_id", "From account"), project("project_id", "Whose money"),
      account("to_account_id", "To account"), project("to_project_id", "For which project"), ...notes]],
    loan: ["Loan", "Loans are kept apart from project income and costs.", [{ name: "kind", label: "Type", options: { loan_in: "Money in: we borrowed, or were paid back", loan_out: "Money out: we lent, or paid back" } }, date, amount,
      { name: "party", label: "Lender or borrower" }, account("account_id", "Account"), project("project_id", "Used for"), ...notes]],
    other: ["Other money", "For money that belongs to no project, such as office expenses or the owner's money. Record project costs in the project.",
      [{ name: "kind", label: "Type", options: { other_out: "Money out", other_in: "Money in" } }, date, amount, account("account_id", "Account"), { name: "party", label: "Paid to or received from", optional: true }, ...notes]]
  }[group];
  openForm({
    title: (m ? "Edit " : "Add ") + shape[0].toLowerCase(), note: shape[1], fields: shape[2], values: m ? { ...m, amount: plain(m.amount) } : {},
    save: body => api(m ? "PUT" : "POST", "/moves" + (m ? "/" + m.id : ""), { kind: "transfer", ...body }),
    remove: m && (() => api("DELETE", `/moves/${m.id}`))
  });
}
const editMove = id => { const m = books.moves.find(x => x.id === id); moveForm(m.kind.split("_")[0], m); };

async function moneyPage() {
  books = await api("GET", "/money");
  data = null;
  const list = books.accounts, currencies = [...new Set(list.map(a => a.currency))];
  const total = cur => list.filter(a => a.currency === cur).reduce((s, a) => s + a.balance, 0);
  const owed = books.loans.filter(l => l.borrowed > l.repaid);
  const buttons = canEdit() ? (list.length ? '<button data-move="transfer">Transfer</button><button data-move="loan">Loan</button><button data-move="other">Other money</button>' : "") + '<button class="primary" id="new">Add account</button>' : "";
  const holders = Object.keys(books.shares).filter(k => Object.values(books.shares[k]).some(Boolean)).sort((a, b) => (a === "company") - (b === "company"));
  const shareTotal = k => list.reduce((s, a) => s + (books.shares[k][a.id] || 0), 0);
  main.innerHTML = `<div class="bar"><h1>Money</h1>${buttons}</div>` + (!list.length ? empty("No accounts yet", "Add each bank account, cash fund or e-wallet you use, with its balance on the day you start.") :
    `<dl class="figures three">${figure("In all accounts", currencies.map(c => money(total(c), c)).join("<br>"), `${list.length} ${list.length === 1 ? "account" : "accounts"}`)}
      ${figure("Costs not paid yet", books.unpaid.filter(u => u.amount).map(u => money(u.amount, u.currency)).join("<br>") || "None", "Costs with no account chosen")}
      ${figure("Loans to repay", owed.map(l => money(l.borrowed - l.repaid, l.currency)).join("<br>") || "None", owed.map(l => esc(l.party)).join(", ") || "Nothing is owed")}</dl>
    ${books.unplaced ? `<p class="warn">${books.unplaced} client ${books.unplaced === 1 ? "payment has" : "payments have"} no account yet. Open the project's Client billing tab to choose one.</p>` : ""}
    <h2>Accounts</h2>${table([["Account", a => `<a href="#/money/${a.id}">${esc(a.name)}</a>`], ["Type", a => ACCOUNT_KIND[a.kind] + (a.status === "closed" ? ", closed" : "")], ["Last check", checked], ["Balance", a => `<span class="${a.balance < 0 ? "bad" : ""}">${money(a.balance, a.currency)}</span>`, true]], list)}
    <h2>Whose money it is</h2>${holders.length ? table([["Project", k => k === "company" ? COMPANY : `<a href="#/p/${k}/billings">${esc(projectCode(+k))}</a>`],
      ...list.map(a => [a.name, k => signed(books.shares[k][a.id] || 0), true]), ...(currencies.length === 1 ? [["Total", k => signed(shareTotal(k)), true]] : [])], holders) : '<p class="muted">Nothing in the accounts yet.</p>'}
    ${books.loans.length ? `<h2>Loans</h2>${table([["With", l => esc(l.party)], ["Money in", l => money(l.borrowed, l.currency), true], ["Money out", l => money(l.repaid, l.currency), true], ["Balance", l => l.borrowed === l.repaid ? "Settled" : l.borrowed > l.repaid ? `We owe ${money(l.borrowed - l.repaid, l.currency)}` : `Owed to us ${money(l.repaid - l.borrowed, l.currency)}`, true]], books.loans)}` : ""}
    <h2>Transfers, loans and other money</h2>${books.moves.length ? moveTable(books.moves) : '<p class="muted">None yet. Project costs and client payments are recorded in each project.</p>'}`);
  if (!canEdit()) return;
  $("#new").onclick = () => accountForm();
  main.querySelectorAll("[data-move]").forEach(b => b.onclick = () => moveForm(b.dataset.move));
  main.querySelectorAll("[data-edit-move]").forEach(b => b.onclick = () => editMove(+b.dataset.editMove));
}
const moveLink = (id, text) => canEdit() ? `<button class="link" data-edit-move="${id}">${text}</button>` : text;
function moveTable(moves) {
  const place = (account, project) => `${esc(accountName(account))}<br><span class="muted">${esc(projectCode(project))}</span>`;
  return table([["Date", m => moveLink(m.id, m.date)], ["Type", m => MOVE[m.kind]], ["Account", m => place(m.account_id, m.project_id)], ["To", m => m.kind === "transfer" ? place(m.to_account_id, m.to_project_id) : ""],
    ["Name", m => esc(m.party)], ["Description", m => esc([m.reference, m.description].filter(Boolean).join(" · "))], ["Amount", m => num(m.amount), true]], moves);
}
async function accountPage(id) {
  const [s, overview] = await Promise.all([api("GET", `/accounts/${id}`), api("GET", "/money")]);
  books = overview; data = null;
  const a = s.account, rows = [...s.entries].reverse();
  const kind = e => e.source === "costs" ? "Cost paid" : e.source === "payments" ? "Client payment" : MOVE[e.kind];
  const link = e => e.source === "moves" ? moveLink(e.id, e.date) : `<a href="#/p/${e.project_id}/${e.source === "costs" ? "costs" : "billings"}">${e.date}</a>`;
  main.innerHTML = `<div class="bar"><div><h1>${esc(a.name)}</h1><p class="muted"><a href="#/money">Money</a> · ${ACCOUNT_KIND[a.kind]}</p></div>${canEdit() ? '<button id="edit">Edit or check account</button>' : ""}</div>
    <dl class="figures three">${figure("Balance", money(a.balance, a.currency), "Worked out from the entries", a.balance < 0)}
      ${figure("Opening balance", money(a.opening_balance, a.currency), `Start of ${a.opening_date}`)}${figure("Last check", a.statement_date ? money(a.statement_balance, a.currency) : "None", checked(a))}</dl>` +
    (!rows.length ? empty("No entries yet", "Costs paid from this account and money received into it appear here.") :
      table([["Date", link], ["Type", kind], ["Project", e => esc(e.project || COMPANY)], ["Name", e => esc(e.party)], ["Description", e => esc([e.reference, e.description].filter(Boolean).join(" · "))],
        ["Amount", e => signed(e.amount), true], ["Balance", e => signed(e.balance), true]], rows));
  if (!canEdit()) return;
  $("#edit").onclick = () => accountForm(a);
  main.querySelectorAll("[data-edit-move]").forEach(b => b.onclick = () => editMove(+b.dataset.editMove));
}
