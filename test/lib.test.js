/* Tests for lib.js (pure logic). Run: node test/lib.test.js — no dependencies. All figures are made up. */
"use strict";
const assert = require("assert");
const L = require("../lib.js");

let passed = 0;
function test(name, fn){ fn(); passed++; console.log("ok  " + name); }

test("evalExpr reads amounts the way the spreadsheet cells were typed", () => {
  assert.strictEqual(L.evalExpr("2100+1350+1000"), 4450);
  assert.strictEqual(L.evalExpr("=(275*20)-1000"), 4500);
  assert.strictEqual(L.evalExpr("₱1,500.50"), 1500.5);
  assert.strictEqual(L.evalExpr("3x500"), 1500);
  assert.ok(Math.abs(L.evalExpr("25.74%-15%") - 0.1074) < 1e-12);
  assert.ok(isNaN(L.evalExpr("2+")) && isNaN(L.evalExpr("abc")) && isNaN(L.evalExpr("")));
  assert.ok(L.isExpr("30000+15000") && !L.isExpr("45000") && !L.isExpr("-5"));
});

test("dates: month names, ISO, US slashes and Excel serials", () => {
  assert.strictEqual(L.parseLooseDate("June 4, 2026"), "2026-06-04");
  assert.strictEqual(L.parseLooseDate("4 June 2026"), "2026-06-04");
  assert.strictEqual(L.parseLooseDate("6/4/2026"), "2026-06-04");
  assert.strictEqual(L.parseLooseDate(46198), "2026-06-25");
  assert.strictEqual(L.isoFromParts(11, "June", 2026), "2026-06-11");
  assert.strictEqual(L.isoFromParts(11, "Smarch", 2026), "");
});

test("computeBalances: in, out, cash→bank, and a loan between projects", () => {
  const t = [
    { kind: "in", projectId: "A", accountId: "cash", amount: 1000 },
    { kind: "out", projectId: "A", accountId: "cash", amount: 250 },
    { kind: "transfer", projectId: "A", accountId: "cash", toProjectId: "A", toAccountId: "bank", amount: 500 },
    { kind: "transfer", projectId: "A", accountId: "bank", toProjectId: "B", toAccountId: "bank", amount: 100 },
    { kind: "out", projectId: "B", accountId: "bank", amount: 40 }
  ];
  const b = L.computeBalances(t);
  assert.deepStrictEqual(b.byProjectAccount.A, { cash: 250, bank: 400 });
  assert.deepStrictEqual(b.byProjectAccount.B, { bank: 60 });
  assert.strictEqual(b.byProject.A.received, 1000);
  assert.strictEqual(b.byProject.A.spent, 250);
  assert.strictEqual(b.byProject.A.transferOut, 100);
  assert.strictEqual(b.byProject.B.transferIn, 100);
  assert.strictEqual(b.byAccount.bank, 460);
  assert.strictEqual(b.total, 710);
});

test("billingCalc: gross − 10% retention − deductions; retention release", () => {
  assert.deepStrictEqual(L.billingCalc({ gross: 100000, retentionPct: 10, deductions: 2500 }), { gross: 100000, retention: 10000, deductions: 2500, net: 87500 });
  assert.deepStrictEqual(L.billingCalc({ gross: 12345.67 }), { gross: 12345.67, retention: 1234.57, deductions: 0, net: 11111.1 }); // retention defaults to 10%, rounded to the centavo
  assert.deepStrictEqual(L.billingCalc({ type: "retention", amount: 5000 }), { gross: 0, retention: -5000, deductions: 0, net: 5000 });
});

test("budgetMatches: Care of AND fund type, either optional", () => {
  const out = (careOf, fundType) => ({ kind: "out", projectId: "A", careOf, fundType, amount: 1 });
  const pm = { projectId: "A", match: { careOf: ["Juan"], fundTypes: ["Payroll"] } };
  const tools = { projectId: "A", match: { careOf: [], fundTypes: ["Operation"] } };
  const crew = { projectId: "A", match: { careOf: ["Pedro Santos"], fundTypes: [] } };
  assert.ok(L.budgetMatches(pm, out("juan ", "payroll")));
  assert.ok(!L.budgetMatches(pm, out("Juan", "Operation")));
  assert.ok(L.budgetMatches(tools, out("Anyone", "Operation")));
  assert.ok(L.budgetMatches(crew, out("Pedro Santos", "Loan")));
  assert.ok(!L.budgetMatches({ projectId: "A", match: {} }, out("Juan", "Payroll")), "a line with no rule matches nothing");
  assert.ok(!L.budgetMatches(tools, { kind: "in", projectId: "A", fundType: "Operation" }));
});

test("parseBudgetFormula reads SUMIF/SUMIFS rules, cell refs and ranges", () => {
  const cells = { C6: "Pedro Santos", C10: "Ana Reyes", C11: "Ben Cruz" };
  const look = a => cells[a] || "";
  assert.deepStrictEqual(L.parseBudgetFormula('SUMIFS(Outgoing[Amount], Outgoing[Care of], "Juan", Outgoing[Fund], "Payroll")', look), { careOf: ["Juan"], fundTypes: ["Payroll"] });
  assert.deepStrictEqual(L.parseBudgetFormula('SUMIF(Outgoing[Fund Type], "Operation", Outgoing[Amount])', look), { careOf: [], fundTypes: ["Operation"] });
  assert.deepStrictEqual(L.parseBudgetFormula("SUMIF(Outgoing[Care of], C6, Outgoing[Amount])", look), { careOf: ["Pedro Santos"], fundTypes: [] });
  assert.deepStrictEqual(L.parseBudgetFormula('SUM(SUMIFS(Outgoing[Amount], Outgoing[Care of], C10:C11, Outgoing[Fund], "Payroll"))', look), { careOf: ["Ana Reyes", "Ben Cruz"], fundTypes: ["Payroll"] });
});

test("findSubset finds the smallest exact combination", () => {
  const items = [100, 467.2, 2062.54, 300, 50].map(amount => ({ amount }));
  assert.deepStrictEqual(L.findSubset(items, 2529.74, 6).map(x => x.amount), [467.2, 2062.54]);
  assert.strictEqual(L.findSubset(items, 7, 6), null);
});

test("classifyBank: exact matches, non-payroll subsets, leftovers become transfers", () => {
  const incoming = [{ date: "2026-07-22", amount: 77000, fundType: "", description: "Progress Invoice" }, { date: "2026-07-25", amount: 3000, fundType: "", description: "Loan payment" }];
  const outgoing = [
    { date: "2026-08-04", amount: 467.2, fundType: "Operation", description: "Folder" },
    { date: "2026-08-04", amount: 2062.54, fundType: "Operation", description: "Tile leveling" },
    { date: "2026-08-04", amount: 1000, fundType: "Payroll", description: "Weekly Payroll" },
    { date: "2026-08-04", amount: 1529.74, fundType: "Payroll", description: "Weekly Payroll" }
  ];
  const deposits = [{ date: "2026-07-22", amount: 77000 }, { date: "2026-07-29", amount: 2500 }];
  const withdrawals = [{ date: "2026-08-04", amount: 2529.74 }, { date: "2026-08-04", amount: 60000 }];
  const r = L.classifyBank(incoming, outgoing, deposits, withdrawals);
  assert.deepStrictEqual(r.bankIncoming, [incoming[0]]);
  assert.deepStrictEqual(r.bankOutgoing.map(x => x.description).sort(), ["Folder", "Tile leveling"]);
  assert.deepStrictEqual(r.cashToBank.map(x => x.amount), [2500]);
  assert.deepStrictEqual(r.bankToCash.map(x => x.amount), [60000]);
});

test("matchName pairs workbook and bank-sheet project names", () => {
  assert.strictEqual(L.matchName("Warehouse 4", ["Office Fit-out", "Warehouse 4 Restoration"]), 1);
  assert.strictEqual(L.matchName("Office Fit-out", ["office fit-out"]), 0);
  assert.strictEqual(L.matchName("Roof Repair", ["Office Fit-out"]), -1);
  assert.strictEqual(L.projectNameFromFile("Finances - Warehouse 4.xlsx"), "Warehouse 4");
});

console.log("\n" + passed + " tests passed");
