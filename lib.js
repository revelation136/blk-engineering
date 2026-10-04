/* Blk Books — pure logic, no DOM.
 *
 * Money maths (balances, billing, budget matching), the amount-expression parser, and the Excel importer.
 * Loaded in the browser as window.BkLib; require()-able from Node so the importer can be tested against real
 * workbooks without a browser.
 */
(function(root, factory){
  var lib = factory();
  if (typeof module === "object" && module.exports) module.exports = lib;
  else root.BkLib = lib;
})(typeof self !== "undefined" ? self : this, function(){
  "use strict";

  /* ============================= numbers ============================= */
  function round2(n){
    n = Number(n) || 0;
    return Math.round((Math.abs(n) + Number.EPSILON) * 100) / 100 * (n < 0 ? -1 : 1);
  }
  function cents(n){ return Math.round((Number(n) || 0) * 100); }
  function sameMoney(a, b){ return cents(a) === cents(b); }

  // Safe arithmetic for amount fields: "2100+1350+1000", "=17150-4500", "(275*20)-1000", "25.74%".
  // No eval/Function. Returns NaN for anything it can't parse.
  function evalExpr(input){
    if (typeof input === "number") return isFinite(input) ? input : NaN;
    var s = String(input == null ? "" : input).replace(/[\s,₱]/g, "").replace(/^PHP/i, "");
    if (s.charAt(0) === "=") s = s.slice(1);
    s = s.replace(/[x×]/gi, "*").replace(/÷/g, "/");
    if (!s) return NaN;
    var i = 0;
    function peek(){ return s.charAt(i); }
    function expr(){
      var v = term();
      while (peek() === "+" || peek() === "-"){ var op = s.charAt(i++); var r = term(); v = op === "+" ? v + r : v - r; }
      return v;
    }
    function term(){
      var v = factor();
      while (peek() === "*" || peek() === "/"){ var op = s.charAt(i++); var r = factor(); v = op === "*" ? v * r : v / r; }
      return v;
    }
    function factor(){
      if (peek() === "+"){ i++; return factor(); }
      if (peek() === "-"){ i++; return -factor(); }
      if (peek() === "("){
        i++; var v = expr();
        if (peek() !== ")") throw new Error("paren");
        i++; return pct(v);
      }
      var m = /^(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
      if (!m) throw new Error("num");
      i += m[0].length;
      return pct(parseFloat(m[1]));
    }
    function pct(v){ if (peek() === "%"){ i++; return v / 100; } return v; }
    try {
      var v = expr();
      if (i !== s.length) return NaN;
      return isFinite(v) ? v : NaN;
    } catch (e){ return NaN; }
  }
  // True when the text is a formula worth remembering (has an operator), not just a number.
  function isExpr(input){
    var s = String(input == null ? "" : input).replace(/[\s,₱]/g, "");
    if (s.charAt(0) === "=") s = s.slice(1);
    return /\d[+\-*/x×÷%(]|[)%]/.test(s) && isFinite(evalExpr(s));
  }

  /* ============================= dates ============================= */
  var MONTHS = ["january","february","march","april","may","june","july","august","september","october","november","december"];
  function pad2(n){ return (n < 10 ? "0" : "") + n; }
  function isoYmd(y, m, d){
    if (!(y > 1900 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return "";
    return y + "-" + pad2(m) + "-" + pad2(d);
  }
  function monthIndex(v){
    if (typeof v === "number") return v >= 1 && v <= 12 ? v : 0;
    var s = String(v || "").trim().toLowerCase();
    if (/^\d+$/.test(s)) return monthIndex(Number(s));
    for (var i = 0; i < 12; i++){ if (s.length >= 3 && MONTHS[i].indexOf(s) === 0) return i + 1; }
    return 0;
  }
  function isoFromParts(day, month, year){
    return isoYmd(Number(year), monthIndex(month), Number(day));
  }
  // Excel serial day → ISO date (1900 date system; serial 1 = 1900-01-01, with the 1900 leap-year quirk).
  function isoFromSerial(serial){
    if (!(serial > 0)) return "";
    var d = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
    return isoYmd(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  // "June 4, 2026", "4 June 2026", "2026-06-04", "6/4/2026", Date, or an Excel serial → "2026-06-04" ("" if unknown).
  function parseLooseDate(v){
    if (v == null || v === "") return "";
    if (v instanceof Date) return isoYmd(v.getFullYear(), v.getMonth() + 1, v.getDate());
    if (typeof v === "number") return isoFromSerial(v);
    var s = String(v).trim(), m;
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s))) return isoYmd(+m[1], +m[2], +m[3]);
    if ((m = /^([A-Za-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/.exec(s))) return isoYmd(+m[3], monthIndex(m[1]), +m[2]);
    if ((m = /^(\d{1,2})\s+([A-Za-z]+)\.?,?\s+(\d{4})$/.exec(s))) return isoYmd(+m[3], monthIndex(m[2]), +m[1]);
    if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) return isoYmd(+m[3], +m[1], +m[2]);
    return "";
  }
  function monthKey(iso){ return String(iso || "").slice(0, 7); }

  /* ============================= balances ============================= */
  // Every transaction moves money in or out of one (project, account) pocket:
  //   in       → +amount to (projectId, accountId)
  //   out      → −amount from (projectId, accountId)
  //   transfer → −amount from (projectId, accountId), +amount to (toProjectId, toAccountId)
  // A transfer inside one project (cash → bank) changes neither its received nor its spent totals;
  // a transfer between projects (a loan, a repayment) is counted as transferIn / transferOut.
  function computeBalances(txns){
    var pa = {}, byProject = {}, byAccount = {}, total = 0;
    function proj(pid){
      return byProject[pid] || (byProject[pid] = { received: 0, spent: 0, transferIn: 0, transferOut: 0, balance: 0 });
    }
    function move(pid, aid, amt){
      if (!pa[pid]) pa[pid] = {};
      pa[pid][aid] = (pa[pid][aid] || 0) + amt;
      byAccount[aid] = (byAccount[aid] || 0) + amt;
      proj(pid).balance += amt;
      total += amt;
    }
    (txns || []).forEach(function(t){
      var a = Number(t.amount) || 0;
      if (!a) return;
      if (t.kind === "in"){ move(t.projectId, t.accountId, a); proj(t.projectId).received += a; }
      else if (t.kind === "out"){ move(t.projectId, t.accountId, -a); proj(t.projectId).spent += a; }
      else if (t.kind === "transfer"){
        move(t.projectId, t.accountId, -a);
        move(t.toProjectId, t.toAccountId, a);
        if (t.projectId !== t.toProjectId){ proj(t.projectId).transferOut += a; proj(t.toProjectId).transferIn += a; }
      }
    });
    return { byProjectAccount: pa, byProject: byProject, byAccount: byAccount, total: total };
  }

  /* ============================= billing ============================= */
  // Progress billing: gross − retention − other deductions = net due. A "retention" billing is the
  // client releasing held retention at the end of the job: it adds to net due and reduces retention held.
  function billingCalc(b){
    if (b.type === "retention"){
      var amt = round2(b.amount);
      return { gross: 0, retention: -amt, deductions: 0, net: amt };
    }
    var g = round2(b.gross);
    var rp = b.retentionPct == null || b.retentionPct === "" ? 10 : Number(b.retentionPct) || 0;
    var ret = round2(g * rp / 100);
    var ded = round2(b.deductions);
    return { gross: g, retention: ret, deductions: ded, net: round2(g - ret - ded) };
  }

  /* ============================= budget ============================= */
  function norm(s){ return String(s == null ? "" : s).trim().toLowerCase().replace(/\s+/g, " "); }
  // A budget line counts an outgoing entry when its Care of is in the line's list (if any) AND its fund type
  // is in the line's list (if any) — the same test the spreadsheets' SUMIFS formulas make.
  // A line with neither list set is manual and matches nothing.
  function budgetMatches(line, t){
    if (!t || t.kind !== "out" || t.projectId !== line.projectId) return false;
    var m = line.match || {};
    var co = (m.careOf || []).map(norm).filter(Boolean);
    var ft = (m.fundTypes || []).map(norm).filter(Boolean);
    if (!co.length && !ft.length) return false;
    if (co.length && co.indexOf(norm(t.careOf)) < 0) return false;
    if (ft.length && ft.indexOf(norm(t.fundType)) < 0) return false;
    return true;
  }

  /* ============================= Excel import: reading sheets ============================= */
  function cellText(c){
    if (!c || c.v == null) return "";
    return String(c.v).trim();
  }
  // A sheet as rows of cell objects (or null). Needs SheetJS's utils for range decoding.
  function sheetGrid(X, ws){
    if (!ws || !ws["!ref"]) return [];
    var range = X.utils.decode_range(ws["!ref"]);
    var rows = [];
    for (var r = 0; r <= range.e.r; r++){
      var row = [];
      for (var c = 0; c <= range.e.c; c++) row.push(ws[X.utils.encode_cell({ r: r, c: c })] || null);
      rows.push(row);
    }
    return rows;
  }
  function headerKey(s){ return norm(s).replace(/[^a-z/ ]/g, "").trim(); }
  // Finds the first row (within the first 12) whose cells include all `required` header names; returns
  // { row, cols: {key: colIndex} } using the first matching column for each known key.
  function findHeader(grid, required, aliases){
    for (var r = 0; r < Math.min(grid.length, 12); r++){
      var cols = {};
      grid[r].forEach(function(c, ci){
        var k = headerKey(cellText(c));
        if (!k) return;
        Object.keys(aliases).forEach(function(key){
          if (cols[key] == null && aliases[key].indexOf(k) >= 0) cols[key] = ci;
        });
      });
      if (required.every(function(k){ return cols[k] != null; })) return { row: r, cols: cols };
    }
    return null;
  }
  var LOG_ALIASES = {
    no: ["no", "no.", "#"],
    ref: ["ref", "ref.", "reference", "or no", "or"],
    day: ["day"], month: ["month"], year: ["year"],
    date: ["date"],
    careOf: ["care of", "careof", "c/o"],
    party: ["received from", "from", "source", "payor", "payer"],
    fundType: ["fund", "fund type", "fundtype", "category"],
    description: ["purpose/description", "description", "purpose", "particulars", "details"],
    project: ["project", "projects"],
    amount: ["amount"]
  };
  function arithmeticFormula(c){
    // Keep "2100+1350+1000"; drop anything with a cell reference or function ("11650-I22", "SUM(…)").
    if (!c || !c.f) return "";
    var f = String(c.f).replace(/\s/g, "");
    return /^[\d.+\-*/()%]+$/.test(f) && /[+\-*/]/.test(f.replace(/^-/, "")) ? f : "";
  }
  function rowDate(row, cols){
    if (cols.date != null){
      var dc = row[cols.date];
      var iso = dc ? parseLooseDate(dc.v) : "";
      if (iso) return iso;
    }
    if (cols.day != null && cols.month != null && cols.year != null){
      return isoFromParts(row[cols.day] && row[cols.day].v, row[cols.month] && row[cols.month].v, row[cols.year] && row[cols.year].v);
    }
    return "";
  }
  function readLogRows(grid, header){
    var out = [], cols = header.cols;
    for (var r = header.row + 1; r < grid.length; r++){
      var row = grid[r];
      var ac = row[cols.amount];
      if (!ac || typeof ac.v !== "number" || !ac.v) continue;
      function txt(k){ return cols[k] == null ? "" : cellText(row[cols[k]]); }
      out.push({
        sheetRow: r + 1,
        date: rowDate(row, cols),
        ref: txt("ref"),
        careOf: txt("careOf"),
        party: txt("party"),
        fundType: txt("fundType"),
        description: txt("description"),
        project: txt("project"),
        amount: round2(ac.v),
        amountExpr: arithmeticFormula(ac)
      });
    }
    return out;
  }

  // "Income Comprehensive": one block per contract — a title row ("Main Contract" … 1,250,000.00), a header
  // row (Date | Description | % Progress | Gross | Retention | Net), then one row per progress invoice.
  function readContracts(grid){
    var aliases = { date: ["date"], description: ["description"], progress: ["% progress", "progress", "%"], gross: ["gross"], retention: ["retention"], net: ["net"] };
    var headers = [];
    grid.forEach(function(row, r){
      var cols = {};
      row.forEach(function(c, ci){
        var k = norm(cellText(c));
        Object.keys(aliases).forEach(function(key){ if (cols[key] == null && aliases[key].indexOf(k) >= 0) cols[key] = ci; });
      });
      if (cols.date != null && cols.gross != null && cols.description != null) headers.push({ row: r, cols: cols });
    });
    return headers.map(function(h, hi){
      var title = grid[h.row - 1] || [];
      var name = "", amount = 0;
      title.forEach(function(c){
        if (!c) return;
        if (typeof c.v === "number") amount = c.v;
        else if (!name && cellText(c)) name = cellText(c);
      });
      var end = hi + 1 < headers.length ? headers[hi + 1].row - 1 : grid.length;
      var billings = [], retPcts = [];
      for (var r = h.row + 1; r < end; r++){
        var row = grid[r] || [];
        var dc = row[h.cols.date], gc = row[h.cols.gross];
        var date = dc ? parseLooseDate(dc.v) : "";
        if (!date || !gc || typeof gc.v !== "number") continue;
        var rc = h.cols.retention != null ? row[h.cols.retention] : null;
        var pc = h.cols.progress != null ? row[h.cols.progress] : null;
        var gross = round2(gc.v);
        var ret = rc && typeof rc.v === "number" ? rc.v : null;
        var rp = ret != null && gross ? Math.round(ret / gross * 10000) / 100 : null;
        if (rp != null) retPcts.push(rp);
        billings.push({
          date: date,
          description: cellText(row[h.cols.description]) || "Progress Invoice",
          progressPct: pc && typeof pc.v === "number" ? Math.round(pc.v * 1000000) / 10000 : null,
          gross: gross,
          retentionPct: rp == null ? 10 : rp
        });
      }
      var contractRet = retPcts.length ? retPcts[0] : 10;
      return { name: name || ("Contract " + (hi + 1)), amount: round2(amount), retentionPct: contractRet, billings: billings };
    }).filter(function(c){ return c.amount || c.billings.length; });
  }

  // Turns an "Expended" formula into a budget rule.
  //   SUMIFS(Outgoing[Amount], Outgoing[Care of], "Juan", Outgoing[Fund], "Payroll") → careOf [Juan], fund [Payroll]
  //   SUMIF(Outgoing[Care of], C6, Outgoing[Amount])                                → careOf [value of C6]
  //   SUM(SUMIFS(…, Outgoing[Care of], C10:C11, …))                                 → careOf [C10, C11 values]
  function parseBudgetFormula(f, lookup){
    var rule = { careOf: [], fundTypes: [] };
    if (!f) return rule;
    var re = /[A-Za-z_][\w.]*\[([^\]]+)\]\s*,\s*("([^"]*)"|\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?)/g, m;
    while ((m = re.exec(f))){
      var col = norm(m[1]);
      var target = /care/.test(col) ? rule.careOf : /fund|type|category/.test(col) ? rule.fundTypes : null;
      if (!target) continue;
      var vals = [];
      if (m[3] != null) vals.push(m[3]);
      else {
        var c1 = m[4], r1 = +m[5], r2 = m[7] ? +m[7] : r1;
        for (var r = r1; r <= r2; r++){ var v = lookup(c1 + r); if (v) vals.push(v); }
      }
      vals.forEach(function(v){ if (target.indexOf(v) < 0) target.push(v); });
    }
    return rule;
  }

  // "Expenses Comprehensive": Description | Allowance | Expended | Remainder | %.
  function readBudget(X, ws, grid){
    var h = findHeader(grid, ["description", "allowance"], { description: ["description"], allowance: ["allowance", "budget"], expended: ["expended", "spent", "actual"] });
    if (!h) return [];
    var lines = [];
    for (var r = h.row + 1; r < grid.length; r++){
      var row = grid[r];
      var name = cellText(row[h.cols.description]);
      var ac = row[h.cols.allowance];
      if (!name){ if (ac && ac.f && /SUM\(/i.test(ac.f)) break; continue; }
      if (!ac || typeof ac.v !== "number") { if (/:$/.test(name)) break; continue; }
      var ec = h.cols.expended != null ? row[h.cols.expended] : null;
      var rule = parseBudgetFormula(ec && ec.f, function(addr){ return cellText(ws[addr]); });
      lines.push({ name: name, allowance: round2(ac.v), allowanceExpr: arithmeticFormula(ac), match: rule });
    }
    return lines;
  }

  function projectNameFromFile(fileName){
    return String(fileName || "").replace(/\.[^.]+$/, "").replace(/^\s*finances?\s*[-–—:]\s*/i, "").trim() || "Imported project";
  }

  // Reads one workbook. Returns {kind: "project" | "bank" | "unknown", …}.
  function parseWorkbook(X, wb, fileName){
    var names = wb.SheetNames || [];
    function sheet(re){ var n = names.filter(function(s){ return re.test(s.trim()); })[0]; return n ? wb.Sheets[n] : null; }
    var inc = sheet(/^incoming/i), out = sheet(/^outgoing/i);
    var dep = sheet(/^deposits?$/i), wd = sheet(/^withdrawals?$/i);
    if (inc || out){
      var res = { kind: "project", fileName: fileName, name: projectNameFromFile(fileName), incoming: [], outgoing: [], contracts: [], budget: [], warnings: [] };
      [[inc, "incoming"], [out, "outgoing"]].forEach(function(pair){
        if (!pair[0]) return;
        var grid = sheetGrid(X, pair[0]);
        var h = findHeader(grid, ["amount"], LOG_ALIASES);
        if (!h){ res.warnings.push("Couldn’t find the header row in " + pair[1] + " logs."); return; }
        res[pair[1]] = readLogRows(grid, h);
      });
      var ic = sheet(/^income/i), ec = sheet(/^expense/i);
      if (ic) res.contracts = readContracts(sheetGrid(X, ic));
      if (ec) res.budget = readBudget(X, ec, sheetGrid(X, ec));
      res.incoming.concat(res.outgoing).forEach(function(r){
        if (!r.date) res.warnings.push("Row " + r.sheetRow + " has no readable date.");
      });
      return res;
    }
    if (dep || wd){
      var bank = { kind: "bank", fileName: fileName, projects: [], deposits: [], withdrawals: [], warnings: [] };
      var acc = sheet(/^accounts?$/i);
      if (acc){
        var ag = sheetGrid(X, acc);
        var ah = findHeader(ag, ["project", "status"], { project: ["projects", "project"], status: ["status"] });
        if (ah){
          for (var r = ah.row + 1; r < ag.length; r++){
            var pn = cellText(ag[r][ah.cols.project]);
            if (pn) bank.projects.push({ name: pn, status: cellText(ag[r][ah.cols.status]) });
          }
        }
      }
      [[dep, "deposits"], [wd, "withdrawals"]].forEach(function(pair){
        if (!pair[0]) return;
        var grid = sheetGrid(X, pair[0]);
        var h = findHeader(grid, ["amount", "project"], LOG_ALIASES);
        if (!h){ bank.warnings.push("Couldn’t find the header row in " + pair[1] + "."); return; }
        bank[pair[1]] = readLogRows(grid, h);
      });
      bank.deposits.concat(bank.withdrawals).forEach(function(r){
        if (r.project && !bank.projects.some(function(p){ return norm(p.name) === norm(r.project); })) bank.projects.push({ name: r.project, status: "" });
      });
      return bank;
    }
    return { kind: "unknown", fileName: fileName, warnings: ["No Incoming/Outgoing Logs or Deposits/Withdrawals sheets found."] };
  }

  // Best match for `name` among candidate names: exact, then one name containing the other. Returns an index or -1.
  function matchName(name, candidates){
    var n = norm(name), i;
    if (!n) return -1;
    for (i = 0; i < candidates.length; i++) if (norm(candidates[i]) === n) return i;
    var best = -1, bestLen = 0;
    for (i = 0; i < candidates.length; i++){
      var c = norm(candidates[i]);
      if (c && (c.indexOf(n) >= 0 || n.indexOf(c) >= 0) && c.length > bestLen){ best = i; bestLen = c.length; }
    }
    return best;
  }

  /* ============================= Excel import: bank vs cash ============================= */
  // A smallest subset (2..maxK items) of `items` whose amounts sum exactly to `target`, or null.
  function findSubset(items, target, maxK){
    var t = cents(target), n = items.length, vals = items.map(function(x){ return cents(x.amount); });
    for (var k = 2; k <= Math.min(maxK, n); k++){
      var idx = [];
      var found = (function rec(start, left, sum){
        if (left === 0) return sum === t;
        for (var i = start; i <= n - left; i++){
          if (sum + vals[i] > t && vals[i] > 0) continue;
          idx.push(i);
          if (rec(i + 1, left - 1, sum + vals[i])) return true;
          idx.pop();
        }
        return false;
      })(0, k, 0);
      if (found) return idx.map(function(i){ return items[i]; });
    }
    return null;
  }

  // The logs don't say whether money went through the bank; the bank workbook does. For one project:
  //   a deposit that equals one incoming row on the same date (or a few of them together) → those rows landed in the bank;
  //   a withdrawal that equals one outgoing row on the same date (or a few non-payroll rows) → those were paid from the bank;
  //   anything left over is cash being moved: deposit = cash → bank, withdrawal = bank → cash.
  // Either reading gives the same bank and cash balances; matching just labels the rows more truthfully.
  function classifyBank(incoming, outgoing, deposits, withdrawals){
    var usedIn = [], usedOut = [];
    function take(list, used, d, filter){
      for (var i = 0; i < list.length; i++){
        var x = list[i];
        if (used.indexOf(x) < 0 && x.date === d.date && sameMoney(x.amount, d.amount) && (!filter || filter(x))) return [x];
      }
      return null;
    }
    function settle(moves, list, used, subsetFilter){
      var left = [];
      moves.forEach(function(d){ var m = take(list, used, d); if (m){ used.push(m[0]); d.matched = m; } else left.push(d); });
      var unmatched = [];
      left.forEach(function(d){
        var cands = list.filter(function(x){ return used.indexOf(x) < 0 && x.date === d.date && (!subsetFilter || subsetFilter(x)); }).slice(0, 18);
        var sub = cands.length >= 2 ? findSubset(cands, d.amount, 6) : null;
        if (sub){ sub.forEach(function(x){ used.push(x); }); d.matched = sub; } else unmatched.push(d);
      });
      return unmatched;
    }
    var unDep = settle(deposits, incoming, usedIn, null);
    var unWd = settle(withdrawals, outgoing, usedOut, function(x){ return !/payroll|salary|cash advance/i.test(x.fundType + " " + x.description); });
    return { bankIncoming: usedIn, bankOutgoing: usedOut, cashToBank: unDep, bankToCash: unWd };
  }

  /* ============================= Excel import: the plan ============================= */
  function statusFrom(s){
    s = norm(s);
    if (/complet|done|closed|finish/.test(s)) return "completed";
    if (/hold|pause/.test(s)) return "onhold";
    return "ongoing";
  }
  function mostCommon(values){
    var counts = {}, best = "", bestN = 0;
    values.forEach(function(v){ if (!v) return; counts[v] = (counts[v] || 0) + 1; if (counts[v] > bestN){ best = v; bestN = counts[v]; } });
    return best;
  }

  // Source projects found across the parsed files: one per project workbook, plus one per bank-workbook project
  // that no workbook matches. Each gets the existing app project it auto-matches (or null = create new).
  function importSources(parsed, existingProjects){
    var files = parsed.filter(function(p){ return p.kind === "project"; });
    var banks = parsed.filter(function(p){ return p.kind === "bank"; });
    var sources = files.map(function(f){
      return { key: "file:" + f.fileName, name: f.name, file: f, bankName: null, bankStatus: "" };
    });
    banks.forEach(function(b){
      b.projects.forEach(function(bp){
        var i = matchName(bp.name, sources.map(function(s){ return s.name; }));
        if (i >= 0 && !sources[i].bankName){ sources[i].bankName = bp.name; sources[i].bankStatus = bp.status; }
        else if (i < 0) sources.push({ key: "bank:" + bp.name, name: bp.name, file: null, bankName: bp.name, bankStatus: bp.status });
      });
    });
    var existingNames = (existingProjects || []).map(function(p){ return p.name; });
    sources.forEach(function(s){
      var i = matchName(s.name, existingNames);
      if (i < 0 && s.bankName) i = matchName(s.bankName, existingNames);
      s.existingId = i >= 0 ? existingProjects[i].id : null;
    });
    return sources;
  }

  // Builds every document the import will write, plus a per-project summary for the preview.
  // opts: { existingProjects, existingAccounts, cashAccountId, bankAccountId, targets: {sourceKey: projectId|"new"|"skip"},
  //         fundTypes, uid(), now (ISO), batchId }
  function buildImportPlan(parsed, opts){
    var uid = opts.uid, now = opts.now, batch = opts.batchId;
    var banks = parsed.filter(function(p){ return p.kind === "bank"; });
    var sources = importSources(parsed, opts.existingProjects);
    var plan = { accounts: [], projects: [], projectUpdates: [], txns: [], billings: [], budget: [], fundTypes: (opts.fundTypes || []).slice(), summary: [], warnings: [] };

    var accounts = opts.existingAccounts || [];
    var cashId = opts.cashAccountId, bankId = opts.bankAccountId;
    if (!cashId){
      cashId = uid();
      plan.accounts.push({ id: cashId, name: "Cash on hand", type: "cash", holder: "", reference: "", notes: "", archived: false, sortOrder: accounts.length, createdAt: now });
    }
    var needsBank = banks.some(function(b){ return b.deposits.length || b.withdrawals.length; });
    if (!bankId && needsBank){
      bankId = uid();
      plan.accounts.push({ id: bankId, name: "Bank", type: "bank", holder: "", reference: "", notes: "Projects bank account (from Projects On Going Bank Accounts)", archived: false, sortOrder: accounts.length + 1, createdAt: now });
    }

    parsed.forEach(function(p){ (p.warnings || []).forEach(function(w){ plan.warnings.push(p.fileName + ": " + w); }); });

    sources.forEach(function(src, si){
      var target = (opts.targets && opts.targets[src.key]) || (src.existingId || "new");
      if (target === "skip") return;
      var existing = (opts.existingProjects || []).filter(function(p){ return p.id === target; })[0] || null;
      var projectId = existing ? existing.id : uid();
      var f = src.file;
      var sum = { key: src.key, name: existing ? existing.name : src.name, target: existing ? "existing" : "new", fileName: f ? f.fileName : null,
        bankName: src.bankName, incoming: { n: 0, total: 0 }, outgoing: { n: 0, total: 0 }, bankRows: 0, cashToBank: 0, bankToCash: 0,
        contracts: 0, billings: 0, budgetLines: 0, balances: { cash: 0, bank: 0 }, expectedBank: null, linkedBillings: 0 };

      // Contracts (+ billings) — appended to an existing project unless one with the same name is already there.
      var contracts = existing ? (existing.contracts || []).slice() : [];
      var billingDocs = [];
      (f ? f.contracts : []).forEach(function(c){
        var have = contracts.filter(function(x){ return norm(x.name) === norm(c.name); })[0];
        var contractId = have ? have.id : uid();
        if (!have){ contracts.push({ id: contractId, name: c.name, amount: c.amount, retentionPct: c.retentionPct }); sum.contracts++; }
        c.billings.forEach(function(b){
          billingDocs.push({ id: uid(), projectId: projectId, contractId: contractId, type: "progress", date: b.date, description: b.description,
            progressPct: b.progressPct, gross: b.gross, retentionPct: b.retentionPct, deductions: 0, deductionsNote: "", amount: 0,
            notes: "", importBatch: batch, createdAt: now, updatedAt: now });
        });
      });

      var client = f ? mostCommon(f.incoming.filter(function(r){ return r.amount >= 20000; }).map(function(r){ return r.party; })) : "";
      if (existing){
        if (sum.contracts) plan.projectUpdates.push({ id: projectId, patch: { contracts: contracts, updatedAt: now } });
      } else {
        plan.projects.push({ id: projectId, name: src.name, client: client, location: "", status: statusFrom(src.bankStatus),
          contracts: contracts, notes: "", sortOrder: (opts.existingProjects || []).length + si, createdAt: now, updatedAt: now });
      }

      // Bank matching for this project.
      var deposits = [], withdrawals = [];
      if (src.bankName){
        banks.forEach(function(b){
          b.deposits.forEach(function(r){ if (norm(r.project) === norm(src.bankName)) deposits.push(Object.assign({}, r)); });
          b.withdrawals.forEach(function(r){ if (norm(r.project) === norm(src.bankName)) withdrawals.push(Object.assign({}, r)); });
        });
        sum.expectedBank = round2(deposits.reduce(function(a, r){ return a + r.amount; }, 0) - withdrawals.reduce(function(a, r){ return a + r.amount; }, 0));
      }
      var incoming = f ? f.incoming : deposits.map(function(d){ return Object.assign({}, d, { careOf: "", party: "", description: "Bank deposit (imported from bank workbook)" }); });
      var outgoing = f ? f.outgoing : withdrawals.map(function(w){ return Object.assign({}, w, { careOf: "", fundType: "Other", description: "Bank withdrawal (imported from bank workbook)" }); });
      var cls = f ? classifyBank(incoming, outgoing, deposits, withdrawals)
                  : { bankIncoming: incoming.slice(), bankOutgoing: outgoing.slice(), cashToBank: [], bankToCash: [] };

      function txn(kind, r, accountId){
        var d = { id: uid(), kind: kind, date: r.date, ref: r.ref || "", projectId: projectId, accountId: accountId,
          careOf: r.careOf || "", amount: r.amount, amountExpr: r.amountExpr || "", description: r.description || "",
          seq: r.sheetRow || 0, importBatch: batch, importSource: (r.sheetRow ? (src.file ? src.file.fileName : "") + " row " + r.sheetRow : ""), createdAt: now, updatedAt: now };
        if (kind === "in"){ d.party = r.party || ""; d.billingId = ""; }
        if (kind === "out"){ d.fundType = r.fundType || "Other"; if (plan.fundTypes.map(norm).indexOf(norm(d.fundType)) < 0) plan.fundTypes.push(d.fundType); }
        return d;
      }
      var inDocs = incoming.map(function(r){ var d = txn("in", r, cls.bankIncoming.indexOf(r) >= 0 ? bankId : cashId); r._doc = d; return d; });
      var outDocs = outgoing.map(function(r){ return txn("out", r, cls.bankOutgoing.indexOf(r) >= 0 ? bankId : cashId); });
      var trDocs = cls.cashToBank.map(function(d){
        return { id: uid(), kind: "transfer", date: d.date, ref: d.ref || "", projectId: projectId, accountId: cashId, toProjectId: projectId, toAccountId: bankId,
          careOf: "", amount: d.amount, amountExpr: "", description: "Cash deposited to bank", importBatch: batch, importSource: "bank workbook", createdAt: now, updatedAt: now };
      }).concat(cls.bankToCash.map(function(w){
        return { id: uid(), kind: "transfer", date: w.date, ref: w.ref || "", projectId: projectId, accountId: bankId, toProjectId: projectId, toAccountId: cashId,
          careOf: "", amount: w.amount, amountExpr: "", description: "Cash withdrawn from bank", importBatch: batch, importSource: "bank workbook", createdAt: now, updatedAt: now };
      }));

      // Link each billing to an incoming entry whose amount equals its net within 15 days.
      billingDocs.forEach(function(b){
        var net = billingCalc(b).net, bt = Date.parse(b.date);
        var hit = inDocs.filter(function(d){
          return !d.billingId && Math.abs(d.amount - net) <= 1 && Math.abs(Date.parse(d.date) - bt) <= 15 * 86400000;
        })[0];
        if (hit){ hit.billingId = b.id; sum.linkedBillings++; }
      });

      // Budget lines.
      (f ? f.budget : []).forEach(function(l, li){
        plan.budget.push({ id: uid(), projectId: projectId, name: l.name, allowance: l.allowance, allowanceExpr: l.allowanceExpr,
          match: l.match, notes: "", sortOrder: li, importBatch: batch, createdAt: now, updatedAt: now });
        sum.budgetLines++;
      });

      plan.txns = plan.txns.concat(inDocs, outDocs, trDocs);
      plan.billings = plan.billings.concat(billingDocs);

      sum.incoming = { n: inDocs.length, total: round2(inDocs.reduce(function(a, d){ return a + d.amount; }, 0)) };
      sum.outgoing = { n: outDocs.length, total: round2(outDocs.reduce(function(a, d){ return a + d.amount; }, 0)) };
      sum.bankRows = cls.bankIncoming.length + cls.bankOutgoing.length;
      sum.cashToBank = cls.cashToBank.length; sum.bankToCash = cls.bankToCash.length;
      sum.billings = billingDocs.length;
      var bal = computeBalances(inDocs.concat(outDocs, trDocs));
      var pb = bal.byProjectAccount[projectId] || {};
      sum.balances = { cash: round2(pb[cashId] || 0), bank: bankId ? round2(pb[bankId] || 0) : 0 };
      plan.summary.push(sum);
    });

    plan.cashAccountId = cashId; plan.bankAccountId = bankId;
    return plan;
  }

  return {
    round2: round2, cents: cents, sameMoney: sameMoney, evalExpr: evalExpr, isExpr: isExpr,
    MONTHS: MONTHS, isoYmd: isoYmd, isoFromParts: isoFromParts, parseLooseDate: parseLooseDate, monthKey: monthKey,
    computeBalances: computeBalances, billingCalc: billingCalc, norm: norm, budgetMatches: budgetMatches,
    parseBudgetFormula: parseBudgetFormula, parseWorkbook: parseWorkbook, matchName: matchName, findSubset: findSubset,
    classifyBank: classifyBank, importSources: importSources, buildImportPlan: buildImportPlan, projectNameFromFile: projectNameFromFile
  };
});
