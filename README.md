# Blk Books

A project cash book for a small construction business (Philippine market, ₱). It replaces a set of per-project spreadsheets: **Finances – (project).xlsx** (Incoming Logs, Outgoing Logs, Income Comprehensive, Expenses Comprehensive) plus one **Projects On Going Bank Accounts.xlsx** that tracked how much of the bank account belonged to each project.

Companion to [Blk Estimator](https://github.com/revelation136/estimator). It uses the same design language and the same `db` interface, and runs in the same three places: as a Claude Artifact, on Firebase, or on localhost.

## Structure

```
index.html          page shell + script loader (Claude → Firebase → localhost test storage, whichever is present)
books.css           all CSS (design tokens shared with Blk Estimator, dark-mode variants, chart series colours)
lib.js              pure logic, no DOM: balances, billing, budget matching, amount-expression parser, Excel importer
books.js            the app: eight tabs, entry forms, import/export
db-local.js         localStorage-backed `db`, active on localhost only
db-firebase.js      Google sign-in gate + Firestore-backed `db` (outside Claude, once firebase-config.js is filled in)
firebase-config.js  your Firebase web config (null = Firebase off)
firestore.rules     only one verified Google account may read/write
firebase.json       Firestore rules + Hosting config
test/lib.test.js    tests for lib.js: `node test/lib.test.js`, no dependencies
```

Plain vanilla JavaScript, no build step, no framework. `books.js` is organized top to bottom as: constants & state → formatting → derived data → db (subscriptions, writes) → rendering → one section per tab → modals → import/export → events → theme & boot.

## The money model

Every entry sits in one *(project, account)* pocket. Incoming adds to it, outgoing subtracts, and a transfer moves money between pockets: cash → bank inside one project (a deposit or withdrawal), or from one project to another (a loan or repayment). Every balance on screen is derived from entries (`BkLib.computeBalances`); none is typed in. That replaces the spreadsheets' hand-typed `Bank Deposit:` formulas (`=…-60000+2500-I60-I61…`) and the separate Deposits/Withdrawals sheets.

## Tabs

- **Overview**: total funds, a project × account matrix, a monthly received-vs-spent chart, and a "needs attention" list (negative balances, budgets over 90%, billings unpaid for 30+ days, statement differences).
- **Incoming / Outgoing**: the logs, with filters by project, account, month and fund type, month subtotals, search and CSV export. Transfers between projects show on both sides.
- **Bank & Cash**: each account's balance split by project, a running statement, a check against the real statement balance, and a cash count by peso denomination.
- **Billing**: progress billing per contract, with retention (10% by default), other deductions, % this billing and % to date, and the incoming entries that paid each billing.
- **Budget**: allowance vs spent per line. Each line counts outgoing entries by Care of and/or Fund type, the same test as the spreadsheets' `SUMIFS`. Shows projected profit (contract value − allowance) and spending no line counts.
- **Reports**: month by month with running balance, spending by person × fund type, income by source, and Excel (.xlsx) and JSON backup export.
- **Setup**: projects and contracts, accounts, fund types, business details, Excel import (with undo), backup and restore.

Amount fields accept arithmetic (`2100+1350+1000`, `(275*20)-1000`) like the spreadsheet cells did. The expression is kept in `amountExpr` beside the computed `amount`.

## Excel import

Setup → Import from Excel (or the welcome screen) reads the workbooks in the browser with SheetJS 0.18.5, loaded from cdnjs only when needed. Pick the project workbooks and the bank workbook together.

- **Logs → entries.** The header row is found by name (No., Ref., Day, Month, Year, Care of, Received From / Fund Type, Purpose/Description, Amount), and arithmetic amount formulas are kept.
- **Bank or cash?** The logs don't say, so the importer matches them against the bank workbook. A deposit or withdrawal equal to one entry on the same date, or to a few non-payroll entries together, tags those entries Bank. Leftover bank lines become cash ↔ bank transfers, so each project's bank balance equals the bank workbook. The preview shows a ✓ per project when it does.
- **Income Comprehensive → contracts and billings.** Each billing is auto-linked to an incoming entry whose amount equals its net within 15 days.
- **Expenses Comprehensive → budget lines**, with rules read from the `Expended` formulas: `SUMIFS(Outgoing[Amount], Outgoing[Care of], "…", Outgoing[Fund], "Payroll")`, `SUMIF(Outgoing[Care of], C6, …)`, and ranges like `C10:C11`.
- Amounts are rounded to the centavo, so a sheet that carries values like `68682.096` totals a fraction of a centavo differently.
- Each import is recorded in `bk_imports` and can be undone from Setup.

SheetJS 0.18.5 is the last release on the allowed CDN and has known issues with maliciously crafted files. Only import your own workbooks.

## Data model

All collections are prefixed `bk_`, so Blk Books can share a Firestore database with Blk Estimator without collisions.

- `bk_settings/app`: `currencySymbol`, `businessName`, `defaultRetentionPct`, `fundTypes[]`.
- `bk_accounts/{id}`: `name`, `type` (`bank` | `cash` | `ewallet`), `holder`, `reference`, `notes`, `archived`, `sortOrder`, and optional `stmtDate`/`stmtBalance` from the last statement check.
- `bk_projects/{id}`: `name`, `client`, `location`, `status` (`ongoing` | `onhold` | `completed`), `notes`, `contracts: [{id, name, amount, amountExpr, retentionPct}]`.
- `bk_txns/{id}`: `kind` (`in` | `out` | `transfer`), `date` (`YYYY-MM-DD`), `projectId`, `accountId`, `amount`, `amountExpr`, `description`, `careOf`, `ref`, `seq` (orders same-day entries); `party` and `billingId` for `in`; `fundType` for `out`; `toProjectId`/`toAccountId` for `transfer`; `importBatch`/`importSource` when imported.
- `bk_billings/{id}`: `projectId`, `contractId`, `type` (`progress` | `retention`), `date`, `description`, `progressPct`, `gross`, `retentionPct`, `deductions`, `deductionsNote`, `amount` (retention releases). Net and collected are derived, never stored.
- `bk_budget/{id}`: `projectId`, `name`, `allowance`, `allowanceExpr`, `match: {careOf[], fundTypes[]}`, `notes`, `sortOrder`.
- `bk_cashcounts/{id}`: `accountId`, `date`, `counts: {denomination: n}`, `total`, `book` (the books' balance at count time), `note`.
- `bk_imports/{id}`: one per Excel import: `files[]`, `counts`, `createdProjectIds[]`, `createdAccountIds[]`, `summary`.

## Running it

**Claude Artifact.** Publish `index.html` with `books.css`, `lib.js` and `books.js` as files, declaring the `db`, `downloads` and `user` capabilities. The artifact's database holds the books, and everyone you share it with as an editor works on the same data.

**Firebase (any device).**

1. [console.firebase.google.com](https://console.firebase.google.com): create a project (or reuse Blk Estimator's), add a **Web app**, and paste its config into `firebase-config.js`.
2. **Build → Firestore Database**: create a database. **Build → Authentication**: enable the **Google** provider.
3. Put your Google email in `firestore.rules` (`OWNER_EMAIL`).
4. `npm i -g firebase-tools`, then `firebase login`, `firebase use --add`, and `firebase deploy`. If you reuse the estimator's Firebase project, add a second Hosting site so the two apps don't overwrite each other.

**Locally.** Run `python -m http.server 8765` here and open `http://localhost:8765`. With Firebase unconfigured, it uses `db-local.js`, so data stays in that browser only. The `.claude/launch.json` entry `blk-books` starts the same server from the Claude desktop app.

## Tests

```
node test/lib.test.js
```

The tests cover the expression parser, dates, balances, billing, budget matching, budget-formula parsing and bank matching, all with made-up figures. The importer was also checked against real workbooks: per-project bank balances, bank-paid rows, budget "spent" totals and projected profit matched the spreadsheets exactly.
