/* Blk Books — the app. Vanilla JS, no build step, same conventions as Blk Estimator's app.js.
 *
 * Organized top to bottom: constants & state → formatting → derived data → db (subscriptions, writes) →
 * rendering (tabs, shell, content) → one section per tab → modals → import/export → events → theme & boot.
 *
 * Money model (see lib.js computeBalances): every entry sits in one (project, account) pocket. Incoming adds,
 * outgoing subtracts, a transfer moves money between pockets — cash → bank inside a project, or a loan from one
 * project to another. Every balance on screen is derived from entries; none is typed in.
 */
(function(){
  "use strict";
  var L = window.BkLib;

  /* ============================= constants & state ============================= */
  var COL = {
    settings: "bk_settings", accounts: "bk_accounts", projects: "bk_projects", txns: "bk_txns",
    billings: "bk_billings", budget: "bk_budget", counts: "bk_cashcounts", imports: "bk_imports"
  };
  var DEFAULT_SETTINGS = { currencySymbol: "₱", businessName: "", defaultRetentionPct: 10, fundTypes: ["Payroll", "Operation", "Loan", "Payment", "Other"] };
  var ACCOUNT_TYPES = [["bank", "Bank"], ["cash", "Cash"], ["ewallet", "E-wallet"]];
  var STATUSES = [["ongoing", "On going"], ["onhold", "On hold"], ["completed", "Completed"]];
  var STATUS_ORDER = { ongoing: 0, onhold: 1, completed: 2 };
  var TYPE_ORDER = { bank: 0, cash: 1, ewallet: 2 };
  // Philippine notes and coins in circulation (New Generation Currency).
  var DENOMS = [
    { key: "1000", v: 1000, kind: "Bill" }, { key: "500", v: 500, kind: "Bill" }, { key: "200", v: 200, kind: "Bill" },
    { key: "100", v: 100, kind: "Bill" }, { key: "50", v: 50, kind: "Bill" }, { key: "20b", v: 20, kind: "Bill" },
    { key: "20c", v: 20, kind: "Coin" }, { key: "10", v: 10, kind: "Coin" }, { key: "5", v: 5, kind: "Coin" },
    { key: "1", v: 1, kind: "Coin" }, { key: "0.25", v: 0.25, kind: "Coin" }
  ];
  var VIEWS = [["overview", "Overview"], ["incoming", "Incoming"], ["outgoing", "Outgoing"], ["bank", "Bank & Cash"],
    ["billing", "Billing"], ["budget", "Budget"], ["reports", "Reports"], ["setup", "Setup"]];
  var PREFS_KEY = "blk-books-prefs";
  var THEME_KEY = "blk-theme";
  var ROW_LIMIT = 250;
  var XLSX_SRC = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";

  var state = {
    view: "overview",
    mode: "none",                 // claude | firebase | local | none
    db: null,
    readOnly: false,
    loaded: {},
    settings: normalizeSettings({}),
    accounts: [], projects: [], txns: [], billings: [], budget: [], counts: [], imports: [],
    f: { project: "", account: "", month: "", fund: "", q: "", sort: "desc" },   // Incoming/Outgoing filters
    focus: { project: "", account: "", reportProject: "" },
    stmt: { project: "", month: "" },
    showAll: false,
    last: {}                      // last-used values per entry kind, so repeat entry is fast
  };
  var idx = { project: {}, account: {}, billing: {} };

  function normalizeSettings(d){
    var s = {};
    Object.keys(DEFAULT_SETTINGS).forEach(function(k){ s[k] = d && d[k] != null ? d[k] : DEFAULT_SETTINGS[k]; });
    if (!Array.isArray(s.fundTypes) || !s.fundTypes.length) s.fundTypes = DEFAULT_SETTINGS.fundTypes.slice();
    s.currencySymbol = s.currencySymbol || "₱";
    return s;
  }
  function loadPrefs(){
    try {
      var p = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
      if (p.view && VIEWS.some(function(v){ return v[0] === p.view; })) state.view = p.view;
      if (p.f) ["project", "account", "month", "fund", "sort"].forEach(function(k){ if (p.f[k] != null) state.f[k] = p.f[k]; });
      if (p.focus) Object.assign(state.focus, p.focus);
      if (p.last) state.last = p.last;
    } catch (e){ /* storage blocked: defaults are fine */ }
  }
  function savePrefs(){
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ view: state.view, focus: state.focus, last: state.last,
        f: { project: state.f.project, account: state.f.account, month: state.f.month, fund: state.f.fund, sort: state.f.sort } }));
    } catch (e){ /* storage blocked */ }
  }

  /* ============================= small helpers ============================= */
  function uid(){
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "id-" + Date.now() + "-" + Math.random().toString(16).slice(2);
  }
  function clone(v){ return JSON.parse(JSON.stringify(v)); }
  function esc(s){
    return String(s == null ? "" : s).replace(/[&<>"']/g, function(c){
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function qs(sel, root){ return (root || document).querySelector(sel); }
  function qsa(sel, root){ return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function cmp(a, b){ a = a == null ? "" : a; b = b == null ? "" : b; return a < b ? -1 : a > b ? 1 : 0; }
  function byId(list){ var m = {}; list.forEach(function(x){ m[x.id] = x; }); return m; }
  function nowIso(){ return new Date().toISOString(); }
  function todayIso(){ var d = new Date(); return L.isoYmd(d.getFullYear(), d.getMonth() + 1, d.getDate()); }
  function sleep(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
  function sum(list, fn){ var s = 0; list.forEach(function(x){ s += fn ? (Number(fn(x)) || 0) : (Number(x) || 0); }); return s; }
  function cleanExpr(s){ return String(s || "").replace(/\s+/g, "").replace(/^=/, ""); }
  function stripId(o){ var c = Object.assign({}, o); delete c.id; return c; }

  function toast(msg, isErr){
    var t = document.createElement("div");
    t.className = "toast" + (isErr ? " err" : "");
    t.textContent = msg;
    qs("#toast-root").appendChild(t);
    setTimeout(function(){ t.remove(); }, isErr ? 5200 : 3200);
  }

  /* ============================= formatting ============================= */
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var MONTH_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function sym(){ return state.settings.currencySymbol || "₱"; }
  function fmtPlain(n){ return Math.abs(L.round2(n)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function money(n){ var r = L.round2(n); return (r < 0 ? "−" : "") + sym() + fmtPlain(r); }
  function moneyHtml(n, cls){
    var r = L.round2(n);
    return '<span class="num ' + (r < 0 ? "neg" : r === 0 ? "zero" : (cls || "")) + '">' + money(r) + "</span>";
  }
  function compact(n){
    var a = Math.abs(n), s = n < 0 ? "−" : "";
    function t(x){ return String(x >= 100 ? Math.round(x) : x >= 10 ? Math.round(x * 10) / 10 : Math.round(x * 100) / 100); }
    if (a >= 1e6) return s + sym() + t(a / 1e6) + "M";
    if (a >= 1e3) return s + sym() + t(a / 1e3) + "K";
    return s + sym() + Math.round(a);
  }
  function parts(iso){ var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ""); return m ? { y: +m[1], m: +m[2], d: +m[3] } : null; }
  function fmtDate(iso){ var p = parts(iso); return p ? MON[p.m - 1] + " " + p.d + ", " + p.y : "—"; }
  function fmtDay(iso){ var p = parts(iso); return p ? MON[p.m - 1] + " " + p.d : "—"; }
  function fmtMonth(key){ var m = /^(\d{4})-(\d{2})/.exec(key || ""); return m ? MONTH_FULL[+m[2] - 1] + " " + m[1] : "No date"; }
  function fmtMonthShort(key){ var m = /^(\d{4})-(\d{2})/.exec(key || ""); return m ? MON[+m[2] - 1] : "?"; }
  function fmtPct(n, d){ n = Number(n) || 0; return n.toFixed(d == null ? 2 : d).replace(/\.0+$/, "").replace(/(\.\d*[1-9])0+$/, "$1") + "%"; }
  function daysSince(iso){ var t = Date.parse(iso); return isNaN(t) ? 0 : Math.floor((Date.now() - t) / 86400000); }

  /* ============================= derived data ============================= */
  function reindex(){ idx.project = byId(state.projects); idx.account = byId(state.accounts); idx.billing = byId(state.billings); }
  var balMemo = { txns: null, val: null };
  function balances(){
    if (balMemo.txns !== state.txns){ balMemo.txns = state.txns; balMemo.val = L.computeBalances(state.txns); }
    return balMemo.val;
  }
  function sortedProjects(){
    return state.projects.slice().sort(function(a, b){
      return (STATUS_ORDER[a.status] || 0) - (STATUS_ORDER[b.status] || 0) || (a.sortOrder || 0) - (b.sortOrder || 0) || cmp(a.name, b.name);
    });
  }
  function sortedAccounts(includeArchived){
    return state.accounts.filter(function(a){ return includeArchived || !a.archived; }).sort(function(a, b){
      return (a.sortOrder || 0) - (b.sortOrder || 0) || (TYPE_ORDER[a.type] || 0) - (TYPE_ORDER[b.type] || 0) || cmp(a.name, b.name);
    });
  }
  function projName(id){ var p = idx.project[id]; return p ? p.name : "(removed project)"; }
  function acctName(id){ var a = idx.account[id]; return a ? a.name : "(removed account)"; }
  function acctChip(id){
    var a = idx.account[id];
    return '<span class="acct acct-' + esc(a ? a.type : "") + '">' + esc(a ? a.name : "—") + "</span>";
  }
  function statusLabel(s){ var m = STATUSES.filter(function(x){ return x[0] === s; })[0]; return m ? m[1] : "On going"; }
  function statusPill(s){ return '<span class="pill ' + (s === "completed" ? "" : s === "onhold" ? "pill-warn" : "pill-info") + '">' + statusLabel(s) + "</span>"; }
  function firstActiveProjectId(){ var p = sortedProjects()[0]; return p ? p.id : ""; }
  function defaultAccountId(){
    var a = sortedAccounts().filter(function(x){ return x.type === "cash"; })[0] || sortedAccounts()[0];
    return a ? a.id : "";
  }
  function isEmptyBooks(){ return !state.projects.length && !state.txns.length && !state.accounts.length; }
  function txnSort(a, b){ return cmp(a.date, b.date) || (a.seq || 0) - (b.seq || 0) || cmp(a.createdAt, b.createdAt); }
  function monthsInData(){
    var m = {};
    state.txns.forEach(function(t){ var k = L.monthKey(t.date); if (k) m[k] = 1; });
    return Object.keys(m).sort().reverse();
  }
  function contractValue(p){ return sum((p && p.contracts) || [], function(c){ return c.amount; }); }
  function collectedFor(billingId){ return sum(state.txns.filter(function(t){ return t.kind === "in" && t.billingId === billingId; }), function(t){ return t.amount; }); }
  function budgetSpent(line){ return sum(state.txns.filter(function(t){ return L.budgetMatches(line, t); }), function(t){ return t.amount; }); }

  var listMemo = { txns: null, val: null };
  // Names and phrases already used, most frequent first — feeds the form autocompletes.
  function suggestions(){
    if (listMemo.txns === state.txns) return listMemo.val;
    function top(fn, n){
      var c = {};
      state.txns.forEach(function(t){ var v = fn(t); if (v) c[v] = (c[v] || 0) + 1; });
      return Object.keys(c).sort(function(a, b){ return c[b] - c[a] || cmp(a, b); }).slice(0, n || 400);
    }
    listMemo.txns = state.txns;
    listMemo.val = {
      careOf: top(function(t){ return t.careOf; }),
      party: top(function(t){ return t.kind === "in" ? t.party : ""; }),
      descIn: top(function(t){ return t.kind === "in" ? t.description : ""; }, 80),
      descOut: top(function(t){ return t.kind === "out" ? t.description : ""; }, 120),
      fund: top(function(t){ return t.kind === "out" ? t.fundType : ""; })
    };
    return listMemo.val;
  }
  function fundTypeList(){
    var list = state.settings.fundTypes.slice();
    suggestions().fund.forEach(function(f){ if (list.map(L.norm).indexOf(L.norm(f)) < 0) list.push(f); });
    return list;
  }
  // All money movements touching one account, oldest first: [{t, date, pid, inAmt, outAmt, desc}].
  function accountMoves(accountId){
    var moves = [];
    state.txns.forEach(function(t){
      var a = Number(t.amount) || 0;
      if (t.kind === "in" && t.accountId === accountId) moves.push({ t: t, pid: t.projectId, inAmt: a, outAmt: 0, desc: [t.party, t.description].filter(Boolean).join(" — ") });
      else if (t.kind === "out" && t.accountId === accountId) moves.push({ t: t, pid: t.projectId, inAmt: 0, outAmt: a, desc: [t.careOf, t.description].filter(Boolean).join(" — ") });
      else if (t.kind === "transfer"){
        var route = transferRoute(t);
        if (t.accountId === accountId) moves.push({ t: t, pid: t.projectId, inAmt: 0, outAmt: a, desc: (t.description || "Transfer") + " · " + route });
        if (t.toAccountId === accountId) moves.push({ t: t, pid: t.toProjectId, inAmt: a, outAmt: 0, desc: (t.description || "Transfer") + " · " + route });
      }
    });
    return moves.sort(function(x, y){ return txnSort(x.t, y.t); });
  }
  function transferRoute(t){
    if (t.projectId === t.toProjectId) return acctName(t.accountId) + " → " + acctName(t.toAccountId);
    return projName(t.projectId) + " → " + projName(t.toProjectId);
  }
  function accountBalanceOn(accountId, iso){
    return sum(accountMoves(accountId).filter(function(m){ return !iso || m.t.date <= iso; }), function(m){ return m.inAmt - m.outAmt; });
  }
  function monthlyFlow(pid){
    var m = {};
    state.txns.forEach(function(t){
      var k = L.monthKey(t.date);
      if (!k) return;
      var r = m[k] || (m[k] = { key: k, inAmt: 0, outAmt: 0, tin: 0, tout: 0 });
      if (t.kind === "in" && (!pid || t.projectId === pid)) r.inAmt += t.amount;
      else if (t.kind === "out" && (!pid || t.projectId === pid)) r.outAmt += t.amount;
      else if (t.kind === "transfer" && pid && t.projectId !== t.toProjectId){
        if (t.toProjectId === pid) r.tin += t.amount;
        if (t.projectId === pid) r.tout += t.amount;
      }
    });
    return Object.keys(m).sort().map(function(k){ return m[k]; }).filter(function(r){ return r.inAmt || r.outAmt || r.tin || r.tout; });
  }

  /* ============================= db ============================= */
  async function initDb(){
    state.mode = window.blkAuth ? "firebase" : window.BK_LOCAL ? "local" : (window.claude && window.claude.use) ? "claude" : "none";
    var db = null;
    try { if (window.claude && window.claude.use) db = await window.claude.use("db"); } catch (e){ db = null; }
    state.db = db;
    if (db && state.mode === "claude"){
      try {
        var user = await window.claude.use("user");
        if (user && user.can){ var w = await user.can("data.write"); if (w === false) state.readOnly = true; }
      } catch (e){ /* not told: keep inputs and let a refused write decide */ }
    }
    renderBanner();
    if (!db){ renderAll(); return; }
    watch(COL.accounts, "accounts");
    watch(COL.projects, "projects");
    watch(COL.txns, "txns");
    watch(COL.billings, "billings");
    watch(COL.budget, "budget");
    watch(COL.counts, "counts");
    watch(COL.imports, "imports");
    db.doc(COL.settings + "/app").onSnapshot(function(snap){
      state.settings = normalizeSettings(snap.exists ? snap.data() : {});
      state.loaded.settings = true;
      renderBrandTag();
      schedule();
    }, onDbError);
    renderAll();
  }
  function watch(col, key){
    state.db.collection(col).onSnapshot(function(snap){
      state[key] = snap.docs.map(function(d){ return Object.assign({ id: d.id }, d.data()); });
      state.loaded[key] = true;
      if (key === "projects" || key === "accounts" || key === "billings") reindex();
      schedule();
    }, onDbError);
  }
  function onDbError(e){
    if (e && e.code === "revoked") return;
    toast("Lost the connection to your books: " + errText(e), true);
  }
  function ready(){ return state.loaded.accounts && state.loaded.projects && state.loaded.txns; }
  function errText(e){ return (e && (e.message || e.code)) || String(e); }
  function put(col, id, data){ return state.db.collection(col).doc(id).set(data); }
  function patch(col, id, data){ return state.db.doc(col + "/" + id).update(data); }
  function remove(col, id){ return state.db.doc(col + "/" + id).delete(); }
  async function guarded(fn, okMsg){
    if (!state.db){ toast("Storage isn’t available, so nothing can be saved.", true); return false; }
    try { await fn(); if (okMsg) toast(okMsg); return true; }
    catch (e){
      if (e && e.code === "quota_exceeded") toast("Your books are full: " + errText(e) + " Remove an old import or export a backup and archive.", true);
      else toast("Couldn’t save: " + errText(e), true);
      return false;
    }
  }
  // Many writes, a few at a time, backing off when the store asks us to slow down.
  async function bulk(ops, onProgress){
    var next = 0, done = 0, failed = [];
    async function worker(){
      while (next < ops.length){
        var op = ops[next++];
        for (var attempt = 0; ; attempt++){
          try {
            if (op.type === "set") await put(op.col, op.id, op.data);
            else if (op.type === "update") await patch(op.col, op.id, op.data);
            else await remove(op.col, op.id);
            break;
          } catch (e){
            var code = e && e.code;
            if (/resource.exhausted|unavailable|aborted|deadline/.test(code || "") && attempt < 7){ await sleep(300 * Math.pow(2, attempt) + Math.random() * 250); continue; }
            failed.push({ op: op, error: e });
            break;
          }
        }
        done++;
        if (onProgress) onProgress(done, ops.length);
      }
    }
    var workers = [];
    for (var i = 0; i < 4; i++) workers.push(worker());
    await Promise.all(workers);
    return failed;
  }

  /* ============================= rendering ============================= */
  var renderQueued = false, shellKey = null;
  function schedule(){
    if (renderQueued) return;
    renderQueued = true;
    setTimeout(function(){
      renderQueued = false;
      if (shellKey !== currentShellKey() || !qs("#content")) renderView(); else renderContent();
    }, 30);
  }
  function currentShellKey(){ return state.view + (isEmptyBooks() ? ":empty" : ""); }
  function renderAll(){ renderTabs(); renderView(); }
  function renderTabs(){
    qs("#tabs").innerHTML = VIEWS.map(function(v){
      return '<button type="button" class="tab-btn' + (state.view === v[0] ? " active" : "") + '" data-view="' + v[0] + '"' + (state.view === v[0] ? ' aria-current="page"' : "") + ">" + v[1] + "</button>";
    }).join("");
  }
  function renderBanner(){
    var msg = "";
    if (state.mode === "none" || (!state.db && state.mode !== "none"))
      msg = '<div class="banner">Storage isn’t available in this view, so nothing can be saved or loaded. Open Blk Books from Claude, or set up Firebase (see the README).</div>';
    else if (state.mode === "local")
      msg = '<div class="banner info">Local test storage: entries are saved in this browser only. Use the Claude artifact or Firebase for your real books.</div>';
    if (state.readOnly) msg += '<div class="banner info">You have view-only access. Ask the owner for edit access to add entries.</div>';
    qs("#banner-root").innerHTML = msg;
  }
  function renderBrandTag(){
    var t = qs(".brand .tag");
    if (t) t.textContent = state.settings.businessName ? state.settings.businessName + " · project cash book" : "Project cash book & fund breakdown";
  }
  function renderView(){
    var root = qs("#view-root");
    document.body.classList.toggle("ro", state.readOnly);
    if (!state.db){
      shellKey = null;
      root.innerHTML = '<div class="panel"><div class="empty-state"><div class="big">No storage here</div><p>This copy of Blk Books can’t reach a database. Open it from Claude, or run it with Firebase or on localhost as described in the README.</p></div></div>';
      return;
    }
    if (!ready()){
      shellKey = null;
      root.innerHTML = '<div class="panel"><div class="empty-state"><div class="big">Opening your books</div><p>Loading projects, accounts and entries…</p></div></div>';
      return;
    }
    shellKey = currentShellKey();
    root.innerHTML = '<div id="shell">' + shellHtml() + '</div><div id="content" class="stack"></div>';
    renderContent();
  }
  // The shell holds controls that must keep focus while the list below re-renders (the search box).
  function shellHtml(){
    if (isEmptyBooks() && state.view !== "setup") return "";
    if (state.view === "incoming" || state.view === "outgoing"){
      var inc = state.view === "incoming";
      return '<div class="page-head"><div><h2>' + (inc ? "Incoming" : "Outgoing") + '</h2><div class="sub">' +
        (inc ? "Money received — client payments, loans, repayments — and which account it went into."
             : "Money paid out — payroll, operations, loans — and which account paid it.") + "</div></div>" +
        '<div class="btn-row"><input class="search" type="search" id="log-search" placeholder="Search name, description, ref, amount" aria-label="Search entries" value="' + esc(state.f.q) + '">' +
        '<button class="btn btn-primary w-only" type="button" data-act="' + (inc ? "add-in" : "add-out") + '">' + (inc ? "+ Incoming" : "+ Outgoing") + "</button></div></div>";
    }
    return "";
  }
  function renderContent(){
    var c = qs("#content");
    if (!c) return;
    var html;
    if (isEmptyBooks() && state.view !== "setup") html = welcomeHtml();
    else if (state.view === "overview") html = overviewHtml();
    else if (state.view === "incoming") html = logHtml("in");
    else if (state.view === "outgoing") html = logHtml("out");
    else if (state.view === "bank") html = bankHtml();
    else if (state.view === "billing") html = billingHtml();
    else if (state.view === "budget") html = budgetHtml();
    else if (state.view === "reports") html = reportsHtml();
    else html = setupHtml();
    c.innerHTML = html;
    if (state.view === "overview" && !isEmptyBooks()) drawChart();
  }
  function setView(v){
    if (state.view === v) return;
    state.view = v;
    state.showAll = false;
    savePrefs();
    renderTabs();
    renderView();
    window.scrollTo(0, 0);
  }

  /* ---------- shared pieces ---------- */
  function projectChips(selected, act, withAll){
    var html = withAll ? '<button type="button" class="chip' + (!selected ? " active" : "") + '" data-act="' + act + '" data-id="">All projects</button>' : "";
    sortedProjects().forEach(function(p){
      html += '<button type="button" class="chip' + (selected === p.id ? " active" : "") + '" data-act="' + act + '" data-id="' + esc(p.id) + '">' +
        esc(p.name) + (p.status === "completed" ? ' <span class="faint">· done</span>' : "") + "</button>";
    });
    return '<div class="chips">' + html + "</div>";
  }
  function focusProject(){
    var p = idx.project[state.focus.project];
    if (!p){ p = sortedProjects()[0] || null; state.focus.project = p ? p.id : ""; }
    return p;
  }
  function selectHtml(id, attr, options, value, label){
    return (label ? '<label class="filter-label" for="' + id + '">' + label + "</label>" : "") +
      '<select class="select" id="' + id + '" ' + attr + ">" + options.map(function(o){
        return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(value) ? " selected" : "") + ">" + esc(o[1]) + "</option>";
      }).join("") + "</select>";
  }
  function icon(name){
    var p = {
      plus: '<path d="M12 5v14M5 12h14"/>',
      download: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
      upload: '<path d="M12 20V9M7 14l5-5 5 5M5 4h14"/>',
      swap: '<path d="M7 7h11l-3-3M17 17H6l3 3"/>',
      edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/>'
    }[name] || "";
    return '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + "</svg>";
  }

  /* ============================= Welcome ============================= */
  function welcomeHtml(){
    return '<div class="page-head"><div><h2>Start your books</h2><div class="sub">Blk Books keeps your incoming and outgoing logs, splits every project’s money across bank and cash, and tracks progress billing and budgets. Bring in your spreadsheets, or start fresh.</div></div></div>' +
      '<div class="welcome">' +
        '<div class="panel"><h3>Import your workbooks</h3><p>Choose your <b>Finances – (project).xlsx</b> files and <b>Projects On Going Bank Accounts.xlsx</b> together. You’ll see a preview with the resulting bank and cash balances before anything is saved.</p>' +
          "<ul><li>Incoming &amp; Outgoing Logs → entries</li><li>Income Comprehensive → contracts &amp; progress billing</li><li>Expenses Comprehensive → budget lines and their rules</li><li>Bank deposits &amp; withdrawals → each entry tagged Bank or Cash</li></ul>" +
          '<label class="btn btn-primary w-only">' + icon("upload") + ' Choose workbooks…<input type="file" multiple accept=".xlsx,.xlsm,.xls" data-import-files hidden></label></div>' +
        '<div class="panel"><h3>Start from scratch</h3><p>Creates a <b>Cash on hand</b> account and a <b>Bank</b> account (rename them any time), then asks for your first project and its contract amount.</p>' +
          '<button type="button" class="btn w-only" data-act="quick-start">Set up accounts &amp; add a project</button></div>' +
      "</div>";
  }

  /* ============================= Overview ============================= */
  function overviewHtml(){
    var b = balances(), accts = sortedAccounts(), projs = sortedProjects();
    var active = projs.filter(function(p){ return p.status !== "completed"; });
    var hero = '<div class="panel hero"><div><div class="label">Total funds</div><div class="value">' + money(b.total) + "</div></div>" +
      '<div class="meta">Across ' + accts.length + " account" + (accts.length === 1 ? "" : "s") + " · " + active.length + " active project" + (active.length === 1 ? "" : "s") + "</div></div>";
    var cards = accts.map(function(a){
      var holding = projs.filter(function(p){ var v = (b.byProjectAccount[p.id] || {})[a.id]; return v && Math.abs(v) >= 0.005; }).length;
      return '<button type="button" class="panel acct-card" data-act="pick-account" data-id="' + esc(a.id) + '">' +
        '<div class="row"><span class="acct acct-' + esc(a.type) + '">' + esc(typeLabel(a.type)) + '</span><span class="meta">' + holding + " project" + (holding === 1 ? "" : "s") + "</span></div>" +
        '<div class="name">' + esc(a.name) + '</div><div class="bal ' + (L.round2(b.byAccount[a.id] || 0) < 0 ? "neg" : "") + '">' + money(b.byAccount[a.id] || 0) + "</div>" +
        (a.holder ? '<div class="meta">Held by ' + esc(a.holder) + "</div>" : "") + "</button>";
    }).join("");
    if (!accts.length) cards = '<div class="panel empty-state"><p>No accounts yet.</p><button type="button" class="btn w-only" data-act="add-account">+ Account</button></div>';

    // Where the money is: project × account.
    var anyTransfers = state.txns.some(function(t){ return t.kind === "transfer" && t.projectId !== t.toProjectId; });
    var head = "<tr><th>Project</th><th>Status</th><th class=\"num\">Received</th><th class=\"num\">Spent</th>" + (anyTransfers ? '<th class="num">Moved in/out</th>' : "") +
      accts.map(function(a){ return '<th class="num">' + esc(a.name) + "</th>"; }).join("") + '<th class="num">Balance</th></tr>';
    var rows = projs.map(function(p){
      var bp = b.byProject[p.id] || { received: 0, spent: 0, transferIn: 0, transferOut: 0, balance: 0 };
      var pa = b.byProjectAccount[p.id] || {};
      if (p.status === "completed" && Math.abs(bp.balance) < 0.005 && !bp.received && !bp.spent) return "";
      return '<tr class="click" data-act="go-project" data-id="' + esc(p.id) + '" tabindex="0"><td><b>' + esc(p.name) + "</b>" + (p.client ? '<div class="faint" style="font-size:12px">' + esc(p.client) + "</div>" : "") + "</td><td>" + statusPill(p.status) + "</td>" +
        '<td class="num">' + moneyHtml(bp.received) + '</td><td class="num">' + moneyHtml(bp.spent) + "</td>" +
        (anyTransfers ? '<td class="num">' + moneyHtml(bp.transferIn - bp.transferOut) + "</td>" : "") +
        accts.map(function(a){ return '<td class="num">' + moneyHtml(pa[a.id] || 0) + "</td>"; }).join("") +
        '<td class="num"><b>' + moneyHtml(bp.balance) + "</b></td></tr>";
    }).join("");
    var tot = { r: sum(projs, function(p){ return (b.byProject[p.id] || {}).received; }), s: sum(projs, function(p){ return (b.byProject[p.id] || {}).spent; }) };
    var foot = '<tr><td colspan="2">All projects</td><td class="num">' + moneyHtml(tot.r) + '</td><td class="num">' + moneyHtml(tot.s) + "</td>" + (anyTransfers ? '<td class="num">' + moneyHtml(0) + "</td>" : "") +
      accts.map(function(a){ return '<td class="num">' + moneyHtml(b.byAccount[a.id] || 0) + "</td>"; }).join("") + '<td class="num">' + moneyHtml(b.total) + "</td></tr>";
    var matrix = '<div class="panel"><div class="panel-head"><div><h3>Where the money is</h3><div class="sub">Each project’s balance, split by account. Balance = received − spent ± money moved between projects.</div></div>' +
      '<div class="btn-row w-only"><button type="button" class="btn btn-sm" data-act="transfer" data-preset="deposit">' + icon("swap") + " Deposit / withdraw</button>" +
      '<button type="button" class="btn btn-sm" data-act="transfer" data-preset="between">Move between projects</button></div></div>' +
      '<div class="table-wrap"><table><thead>' + head + "</thead><tbody>" + (rows || '<tr><td colspan="9" class="muted">No projects yet.</td></tr>') + "</tbody><tfoot>" + foot + "</tfoot></table></div></div>";

    var chart = '<div class="panel"><div class="panel-head"><div><h3>Monthly cash flow</h3><div class="sub">Money received vs. money spent, all projects</div></div></div>' +
      '<div class="legend"><span><i style="background:var(--series-in)"></i>Received</span><span><i style="background:var(--series-out)"></i>Spent</span></div>' +
      '<div class="chart-wrap chart" data-chart></div>' + chartTableHtml() + "</div>";

    var att = attentionItems();
    var attention = '<div class="panel"><div class="panel-head"><div><h3>Needs attention</h3><div class="sub">Negative balances, budgets running out, unpaid billings</div></div></div>' +
      (att.length ? '<ul class="attention">' + att.slice(0, 9).map(function(a){ return "<li>" + a + "</li>"; }).join("") + "</ul>" : '<div class="attention-empty">Nothing needs attention right now.</div>') + "</div>";

    var recent = state.txns.slice().sort(function(a, b2){ return cmp(b2.updatedAt, a.updatedAt) || -txnSort(a, b2); }).slice(0, 8);
    var recentHtml = '<div class="panel"><div class="panel-head"><div><h3>Latest entries</h3><div class="sub">Most recently added or changed</div></div>' +
      '<div class="btn-row w-only"><button type="button" class="btn btn-sm" data-act="add-in">+ Incoming</button><button type="button" class="btn btn-sm btn-primary" data-act="add-out">+ Outgoing</button></div></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Date</th><th>Project</th><th>Description</th><th>Account</th><th class="num">Amount</th></tr></thead><tbody>' +
      (recent.length ? recent.map(function(t){
        var sign = t.kind === "in" ? 1 : t.kind === "out" ? -1 : 0;
        var who = t.kind === "in" ? t.party : t.kind === "out" ? t.careOf : transferRoute(t);
        return '<tr class="click" data-act="edit-txn" data-id="' + esc(t.id) + '" tabindex="0"><td class="cell-nowrap">' + fmtDate(t.date) + "</td><td>" + esc(projName(t.projectId)) + "</td>" +
          '<td class="cell-desc">' + esc(t.description || "—") + (who ? '<div class="sub">' + esc(who) + "</div>" : "") + (t.kind === "transfer" ? '<span class="tag-transfer">Transfer</span>' : "") + "</td>" +
          "<td>" + acctChip(t.accountId) + (t.kind === "transfer" ? " → " + acctChip(t.toAccountId) : "") + "</td>" +
          '<td class="num">' + (sign > 0 ? moneyHtml(t.amount, "amt-in") : sign < 0 ? '<span class="num">−' + money(t.amount) + "</span>" : moneyHtml(t.amount)) + "</td></tr>";
      }).join("") : '<tr><td colspan="5" class="muted">No entries yet.</td></tr>') + "</tbody></table></div></div>";

    return '<div class="ov-top">' + hero + '<div class="acct-cards">' + cards + "</div></div>" + matrix +
      '<div class="grid-2">' + chart + attention + "</div>" + recentHtml;
  }
  function typeLabel(t){ var m = ACCOUNT_TYPES.filter(function(x){ return x[0] === t; })[0]; return m ? m[1] : "Account"; }
  function attentionItems(){
    var out = [], b = balances();
    sortedProjects().forEach(function(p){
      Object.keys(b.byProjectAccount[p.id] || {}).forEach(function(aid){
        var v = L.round2(b.byProjectAccount[p.id][aid]);
        if (v < 0) out.push('<span class="pill pill-bad">Negative</span><span><b>' + esc(p.name) + "</b> · " + esc(acctName(aid)) + " is at " + money(v) + ". An entry may be on the wrong account, or a deposit/withdrawal is missing.</span>");
      });
    });
    state.budget.forEach(function(l){
      var p = idx.project[l.projectId];
      if (!p || p.status === "completed") return;
      var spent = budgetSpent(l), allow = Number(l.allowance) || 0;
      if (!spent) return;
      if (spent > allow + 0.005) out.push('<span class="pill pill-bad">Over budget</span><span><b>' + esc(l.name) + "</b> (" + esc(p.name) + ") has spent " + money(spent) + " of " + money(allow) + ".</span>");
      else if (allow && spent / allow >= 0.9) out.push('<span class="pill pill-warn">90% used</span><span><b>' + esc(l.name) + "</b> (" + esc(p.name) + ") has " + money(allow - spent) + " left.</span>");
    });
    state.billings.forEach(function(bl){
      var p = idx.project[bl.projectId];
      if (!p) return;
      var net = L.billingCalc(bl).net, got = collectedFor(bl.id), age = daysSince(bl.date);
      if (net - got > 1 && age > 30) out.push('<span class="pill pill-warn">Unpaid</span><span>' + esc(p.name) + " · " + esc(bl.description || "Billing") + " of " + fmtDate(bl.date) + ": " + money(net - got) + " not yet linked to a payment (" + age + " days).</span>");
    });
    sortedAccounts().forEach(function(a){
      if (a.stmtDate == null || a.stmtBalance == null) return;
      var diff = L.round2(Number(a.stmtBalance) - accountBalanceOn(a.id, a.stmtDate));
      if (diff) out.push('<span class="pill pill-warn">Statement</span><span><b>' + esc(a.name) + "</b> differs from its " + fmtDate(a.stmtDate) + " statement by " + money(diff) + ".</span>");
    });
    return out;
  }

  /* ---------- chart: grouped columns, received vs spent ---------- */
  function chartMonths(){ return monthlyFlow("").slice(-6); }
  function chartTableHtml(){
    var ms = chartMonths();
    if (!ms.length) return "";
    return '<details class="table-view"><summary>Show as table</summary><div class="table-wrap"><table class="mini-table"><thead><tr><th>Month</th><th class="num">Received</th><th class="num">Spent</th><th class="num">Net</th></tr></thead><tbody>' +
      ms.map(function(m){ return "<tr><td>" + fmtMonth(m.key) + '</td><td class="num">' + money(m.inAmt) + '</td><td class="num">' + money(m.outAmt) + '</td><td class="num">' + moneyHtml(m.inAmt - m.outAmt) + "</td></tr>"; }).join("") +
      "</tbody></table></div></details>";
  }
  function niceStep(max, n){
    var raw = max / n, mag = Math.pow(10, Math.floor(Math.log10(raw || 1))), r = raw / mag;
    return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * mag;
  }
  function colPath(x, base, w, h){
    if (h <= 0.5) return "";
    var r = Math.min(4, h, w / 2), top = base - h;
    return "M" + x + "," + base + "V" + (top + r) + "Q" + x + "," + top + " " + (x + r) + "," + top + "H" + (x + w - r) + "Q" + (x + w) + "," + top + " " + (x + w) + "," + (top + r) + "V" + base + "Z";
  }
  function drawChart(){
    var host = qs("[data-chart]");
    if (!host) return;
    var ms = chartMonths();
    if (!ms.length){ host.innerHTML = '<p class="muted" style="margin:8px 0">Entries will show here month by month.</p>'; return; }
    var W = Math.max(280, host.clientWidth - 36), H = 230, padL = 58, padR = 8, padT = 22, padB = 30;
    var plotW = W - padL - padR, plotH = H - padT - padB;
    var maxV = Math.max.apply(null, ms.map(function(m){ return Math.max(m.inAmt, m.outAmt); })) || 1;
    var step = niceStep(maxV, 4), top = Math.ceil(maxV / step) * step;
    var band = plotW / ms.length, barW = Math.max(6, Math.min(24, (band - 18) / 2));
    function y(v){ return padT + plotH - (v / top) * plotH; }
    var svg = '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Monthly money received and spent">';
    for (var v = 0; v <= top + 1e-6; v += step){
      var yy = Math.round(y(v)) + 0.5;
      svg += '<line class="grid" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + yy + '" y2="' + yy + '"/>' +
        '<text class="axis-label" x="' + (padL - 8) + '" y="' + (yy + 4) + '" text-anchor="end">' + (v ? compact(v) : "0") + "</text>";
    }
    var base = padT + plotH;
    ms.forEach(function(m, i){
      var cx = padL + band * (i + 0.5);
      var hIn = (m.inAmt / top) * plotH, hOut = (m.outAmt / top) * plotH;
      svg += '<path class="bar-in" d="' + colPath(cx - 1 - barW, base, barW, hIn) + '"/>' +
        '<path class="bar-out" d="' + colPath(cx + 1, base, barW, hOut) + '"/>';
      var first = i === 0 || m.key.slice(5) === "01";
      svg += '<text class="x-label" x="' + cx + '" y="' + (H - 10) + '" text-anchor="middle">' + fmtMonthShort(m.key) + (first ? " ’" + m.key.slice(2, 4) : "") + "</text>";
      if (i === ms.length - 1 && band >= 96){
        if (hIn > 0) svg += '<text class="val-label" x="' + (cx - 1 - barW / 2) + '" y="' + (base - hIn - 6) + '" text-anchor="end">' + compact(m.inAmt) + "</text>";
        if (hOut > 0) svg += '<text class="val-label" x="' + (cx + 1 + barW / 2) + '" y="' + (base - hOut - 6) + '" text-anchor="start">' + compact(m.outAmt) + "</text>";
      }
      svg += '<rect class="hit" data-i="' + i + '" x="' + (padL + band * i) + '" y="' + padT + '" width="' + band + '" height="' + plotH + '" rx="4"/>';
    });
    svg += "</svg>";
    host.innerHTML = svg + '<div class="chart-tip" hidden></div>';
    var tip = qs(".chart-tip", host);
    function show(ev){
      var r = ev.target.closest(".hit");
      if (!r) return;
      var m = ms[+r.getAttribute("data-i")];
      qsa(".hit.on", host).forEach(function(h){ h.classList.remove("on"); });
      r.classList.add("on");
      tip.innerHTML = '<div class="t">' + fmtMonth(m.key) + "</div>" +
        '<div class="r"><span><i style="background:var(--series-in)"></i>Received</span><span class="num">' + money(m.inAmt) + "</span></div>" +
        '<div class="r"><span><i style="background:var(--series-out)"></i>Spent</span><span class="num">' + money(m.outAmt) + "</span></div>" +
        '<div class="r"><span>Net</span><span class="num">' + money(m.inAmt - m.outAmt) + "</span></div>";
      tip.hidden = false;
      var i = +r.getAttribute("data-i"), cx = 18 + padL + band * (i + 0.5);
      var left = cx + band / 2 + 8;
      if (left + 190 > host.clientWidth) left = Math.max(8, cx - band / 2 - 198);
      tip.style.left = left + "px";
      tip.style.top = (padT + 4) + "px";
    }
    host.addEventListener("mouseover", show);
    host.addEventListener("click", show);
    host.addEventListener("mouseleave", function(){ tip.hidden = true; qsa(".hit.on", host).forEach(function(h){ h.classList.remove("on"); }); });
  }

  /* ============================= Incoming / Outgoing ============================= */
  // Rows for a log: entries of that kind plus transfers between projects (shown as received by one project
  // and paid by the other). Transfers inside one project (cash ↔ bank) only appear under Bank & Cash.
  function logRows(kind){
    var f = state.f, q = L.norm(f.q), rows = [];
    state.txns.forEach(function(t){
      var row = null;
      if (t.kind === kind) row = { t: t, pid: t.projectId, aid: t.accountId, transfer: false };
      else if (t.kind === "transfer" && t.projectId !== t.toProjectId){
        row = kind === "in" ? { t: t, pid: t.toProjectId, aid: t.toAccountId, transfer: true, other: t.projectId }
                            : { t: t, pid: t.projectId, aid: t.accountId, transfer: true, other: t.toProjectId };
      }
      if (!row) return;
      if (f.project && row.pid !== f.project) return;
      if (f.account && row.aid !== f.account) return;
      if (f.month && L.monthKey(t.date) !== f.month) return;
      if (kind === "out" && f.fund){
        if (f.fund === "__transfer"){ if (!row.transfer) return; }
        else if (row.transfer || L.norm(t.fundType) !== L.norm(f.fund)) return;
      }
      if (q){
        var hay = L.norm([t.description, t.careOf, t.party, t.ref, t.fundType, projName(row.pid), row.other ? projName(row.other) : "", acctName(row.aid), String(t.amount), fmtPlain(t.amount)].join(" "));
        if (hay.indexOf(q) < 0) return;
      }
      rows.push(row);
    });
    rows.sort(function(a, b){ return txnSort(a.t, b.t); });
    rows.forEach(function(r, i){ r.no = i + 1; });
    if (f.sort !== "asc") rows.reverse();
    return rows;
  }
  function logHtml(kind){
    var inc = kind === "in", f = state.f;
    if (f.project && !idx.project[f.project]) f.project = "";
    if (f.account && !idx.account[f.account]) f.account = "";
    var rows = logRows(kind);
    var accts = sortedAccounts(true);
    var monthOpts = [["", "All months"]].concat(monthsInData().map(function(k){ return [k, fmtMonth(k)]; }));
    var filters = '<div class="toolbar">' + projectChips(f.project, "log-project", true) + "</div>" +
      '<div class="toolbar">' +
        selectHtml("f-account", 'data-filter="account"', [["", "All accounts"]].concat(accts.map(function(a){ return [a.id, a.name]; })), f.account, inc ? "Into" : "From") +
        selectHtml("f-month", 'data-filter="month"', monthOpts, f.month, "Month") +
        (inc ? "" : selectHtml("f-fund", 'data-filter="fund"', [["", "All fund types"]].concat(fundTypeList().map(function(x){ return [x, x]; }), [["__transfer", "Moved to other projects"]]), f.fund, "Fund")) +
        selectHtml("f-sort", 'data-filter="sort"', [["desc", "Newest first"], ["asc", "Oldest first"]], f.sort, "") +
        '<span class="spacer"></span><button type="button" class="btn btn-sm" data-act="export-csv" data-kind="' + kind + '">' + icon("download") + " CSV</button>" +
      "</div>";

    var total = sum(rows, function(r){ return r.t.amount; });
    var moved = sum(rows.filter(function(r){ return r.transfer; }), function(r){ return r.t.amount; });
    var perAcct = {};
    rows.forEach(function(r){ perAcct[r.aid] = (perAcct[r.aid] || 0) + r.t.amount; });
    var strip = '<div class="summary-strip"><span>' + rows.length + " entr" + (rows.length === 1 ? "y" : "ies") + "</span><span>Total <b>" + money(total) + "</b></span>" +
      Object.keys(perAcct).sort(function(a, b){ return perAcct[b] - perAcct[a]; }).map(function(aid){ return "<span>" + esc(acctName(aid)) + " <b>" + money(perAcct[aid]) + "</b></span>"; }).join("") +
      (moved ? "<span>of which moved " + (inc ? "from" : "to") + " other projects <b>" + money(moved) + "</b></span>" : "") + "</div>";

    var showProject = !f.project;
    var cols = inc ? ["No.", "Date"].concat(showProject ? ["Project"] : [], ["Received from", "Description", "Care of", "Into", "Ref.", "Amount"])
                   : ["No.", "Date"].concat(showProject ? ["Project"] : [], ["Care of", "Fund", "Description", "From", "Ref.", "Amount"]);
    var head = "<tr>" + cols.map(function(c){ return "<th" + (c === "Amount" ? ' class="num"' : "") + ">" + c + "</th>"; }).join("") + "</tr>";
    var monthTotals = {};
    rows.forEach(function(r){ var k = L.monthKey(r.t.date); var m = monthTotals[k] || (monthTotals[k] = { n: 0, amt: 0 }); m.n++; m.amt += r.t.amount; });
    var shown = state.showAll ? rows : rows.slice(0, ROW_LIMIT);
    var lastMonth = null, body = "";
    shown.forEach(function(r){
      var t = r.t, k = L.monthKey(t.date);
      if (k !== lastMonth){
        lastMonth = k;
        var mt = monthTotals[k];
        body += '<tr class="month-row"><td colspan="' + (cols.length - 1) + '">' + fmtMonth(k) + " · " + mt.n + " entr" + (mt.n === 1 ? "y" : "ies") + '</td><td class="num"><span class="num">' + money(mt.amt) + "</span></td></tr>";
      }
      var amount = '<td class="num">' + (inc ? moneyHtml(t.amount, "amt-in") : moneyHtml(t.amount, "amt-out")) + (t.amountExpr ? '<span class="tag-expr">' + esc(t.amountExpr) + "</span>" : "") + "</td>";
      var tag = r.transfer ? '<span class="tag-transfer">Transfer</span>' : "";
      var cells = '<td class="col-no">' + r.no + '</td><td class="cell-nowrap">' + fmtDay(t.date) + "</td>" + (showProject ? "<td>" + esc(projName(r.pid)) + "</td>" : "");
      if (inc){
        cells += "<td>" + esc(r.transfer ? projName(r.other) : (t.party || "—")) + tag + "</td>" +
          '<td class="cell-desc">' + esc(t.description || "—") + linkedBillingNote(t) + "</td><td>" + esc(t.careOf || "") + "</td>" +
          "<td>" + acctChip(r.aid) + "</td><td>" + esc(t.ref || "") + "</td>" + amount;
      } else {
        cells += "<td>" + esc(t.careOf || "—") + "</td><td>" + (r.transfer ? "To " + esc(projName(r.other)) + tag : esc(t.fundType || "—")) + "</td>" +
          '<td class="cell-desc">' + esc(t.description || "—") + "</td><td>" + acctChip(r.aid) + "</td><td>" + esc(t.ref || "") + "</td>" + amount;
      }
      body += '<tr class="click" data-act="edit-txn" data-id="' + esc(t.id) + '" tabindex="0">' + cells + "</tr>";
    });
    if (!rows.length){
      var any = state.txns.some(function(t){ return t.kind === kind; });
      body = '<tr><td colspan="' + cols.length + '"><div class="empty-state"><div class="big">' + (any ? "No matching entries" : "No " + (inc ? "incoming" : "outgoing") + " entries yet") + "</div><p>" +
        (any ? "Try another project, month or search." : (inc ? "Log a client payment, a loan or any money received." : "Log payroll, purchases and other payments.")) + "</p></div></td></tr>";
    }
    var more = rows.length > shown.length ? '<div class="show-more"><button type="button" class="btn btn-sm" data-act="show-all">Show all ' + rows.length + " entries</button></div>" : "";
    return '<div class="panel">' + filters + strip + '<div class="table-wrap"><table><thead>' + head + "</thead><tbody>" + body + "</tbody></table></div>" + more + "</div>";
  }
  function linkedBillingNote(t){
    if (!t.billingId) return "";
    var b = idx.billing[t.billingId];
    return b ? '<div class="sub">Pays: ' + esc(b.description || "billing") + " of " + fmtDate(b.date) + "</div>" : "";
  }

  /* ============================= Bank & Cash ============================= */
  function bankHtml(){
    var accts = sortedAccounts(), b = balances();
    if (!accts.length) return '<div class="panel"><div class="empty-state"><div class="big">No accounts yet</div><p>Add your bank account and cash on hand to see each project’s share.</p><button type="button" class="btn btn-primary w-only" data-act="add-account">+ Account</button></div></div>';
    var a = idx.account[state.focus.account];
    if (!a || a.archived){ a = accts[0]; state.focus.account = a.id; }
    var cards = accts.map(function(x){
      return '<button type="button" class="panel acct-card' + (x.id === a.id ? " active" : "") + '" data-act="pick-account" data-id="' + esc(x.id) + '" aria-pressed="' + (x.id === a.id) + '">' +
        '<div class="row"><span class="acct acct-' + esc(x.type) + '">' + esc(typeLabel(x.type)) + "</span></div>" +
        '<div class="name">' + esc(x.name) + '</div><div class="bal">' + money(b.byAccount[x.id] || 0) + "</div></button>";
    }).join("");

    var moves = accountMoves(a.id);
    var per = {};
    moves.forEach(function(m){ var r = per[m.pid] || (per[m.pid] = { inAmt: 0, outAmt: 0 }); r.inAmt += m.inAmt; r.outAmt += m.outAmt; });
    var pids = Object.keys(per).sort(function(x, y){
      var px = idx.project[x], py = idx.project[y];
      return (STATUS_ORDER[px && px.status] || 0) - (STATUS_ORDER[py && py.status] || 0) || cmp(projName(x), projName(y));
    });
    var balance = b.byAccount[a.id] || 0;
    var holding = pids.filter(function(p){ return Math.abs(per[p].inAmt - per[p].outAmt) >= 0.005; }).length;
    var isCash = a.type === "cash";
    var lastCount = state.counts.filter(function(c){ return c.accountId === a.id; }).sort(function(x, y){ return cmp(y.date, x.date) || cmp(y.createdAt, x.createdAt); })[0];
    var stmtDiff = a.stmtDate ? L.round2(Number(a.stmtBalance) - accountBalanceOn(a.id, a.stmtDate)) : null;

    var actions = '<div class="btn-row w-only">' +
      (a.type !== "cash" ? '<button type="button" class="btn btn-sm" data-act="transfer" data-preset="deposit" data-account="' + esc(a.id) + '">Deposit cash</button><button type="button" class="btn btn-sm" data-act="transfer" data-preset="withdraw" data-account="' + esc(a.id) + '">Withdraw cash</button>' : "") +
      '<button type="button" class="btn btn-sm" data-act="transfer" data-preset="between" data-account="' + esc(a.id) + '">Move between projects</button>' +
      (isCash ? '<button type="button" class="btn btn-sm btn-primary" data-act="cash-count" data-id="' + esc(a.id) + '">Count cash</button>'
              : '<button type="button" class="btn btn-sm btn-primary" data-act="statement" data-id="' + esc(a.id) + '">Check against statement</button>') +
      '<button type="button" class="btn btn-sm btn-ghost" data-act="edit-account" data-id="' + esc(a.id) + '">' + icon("edit") + " Edit</button></div>";
    var stats = '<div class="stats">' +
      '<div class="stat"><div class="l">Balance</div><div class="v ' + (L.round2(balance) < 0 ? "neg" : "") + '">' + money(balance) + "</div></div>" +
      '<div class="stat"><div class="l">Projects holding money</div><div class="v">' + holding + "</div></div>" +
      (isCash ? '<div class="stat"><div class="l">Last cash count</div><div class="v">' + (lastCount ? money(lastCount.total) : "—") + '</div><div class="s">' + (lastCount ? fmtDate(lastCount.date) + " · " + overShort(lastCount.total - lastCount.book) : "Count the cash to check it") + "</div></div>"
              : '<div class="stat"><div class="l">Statement check</div><div class="v ' + (stmtDiff ? "neg" : "") + '">' + (a.stmtDate ? (stmtDiff ? money(stmtDiff) + " off" : "Matches") : "—") + '</div><div class="s">' + (a.stmtDate ? "Statement of " + fmtDate(a.stmtDate) : "Compare with your passbook or online balance") + "</div></div>") +
      "</div>";
    var breakdown = '<div class="table-wrap"><table><thead><tr><th>Project</th><th>Status</th><th class="num">Money in</th><th class="num">Money out</th><th class="num">Balance</th></tr></thead><tbody>' +
      (pids.length ? pids.map(function(pid){
        var p = idx.project[pid], r = per[pid];
        return "<tr><td><b>" + esc(projName(pid)) + "</b></td><td>" + (p ? statusPill(p.status) : "") + '</td><td class="num">' + moneyHtml(r.inAmt) + '</td><td class="num">' + moneyHtml(r.outAmt) + '</td><td class="num"><b>' + moneyHtml(r.inAmt - r.outAmt) + "</b></td></tr>";
      }).join("") : '<tr><td colspan="5" class="muted">Nothing has gone through this account yet.</td></tr>') +
      '</tbody><tfoot><tr><td colspan="2">Total in ' + esc(a.name) + '</td><td class="num">' + moneyHtml(sum(pids, function(p){ return per[p].inAmt; })) + '</td><td class="num">' + moneyHtml(sum(pids, function(p){ return per[p].outAmt; })) + '</td><td class="num">' + moneyHtml(balance) + "</td></tr></tfoot></table></div>";

    var acctPanel = '<div class="panel"><div class="panel-head"><div><h3>' + esc(a.name) + '</h3><div class="sub">' + esc([typeLabel(a.type), a.reference, a.holder ? "held by " + a.holder : ""].filter(Boolean).join(" · ")) + "</div></div>" + actions + "</div>" +
      stats + '<div class="panel-head" style="border-top:0"><div><h3>Breakdown by project</h3><div class="sub">How much of this ' + (isCash ? "cash" : "account") + " belongs to each project</div></div></div>" + breakdown + "</div>";

    return '<div class="page-head"><div><h2>Bank &amp; Cash</h2><div class="sub">Each account’s balance split by project, its full statement, and checks against the real bank balance or a cash count.</div></div></div>' +
      '<div class="acct-cards">' + cards + "</div>" + acctPanel + statementHtml(a, moves) + (isCash ? countsHtml(a) : "");
  }
  function overShort(diff){
    var d = L.round2(diff);
    return d === 0 ? "balanced" : d > 0 ? "over by " + money(d) : "short by " + money(-d);
  }
  function statementHtml(a, moves){
    var s = state.stmt;
    var pidsHere = {};
    moves.forEach(function(m){ pidsHere[m.pid] = 1; });
    if (s.project && !pidsHere[s.project]) s.project = "";
    var scoped = s.project ? moves.filter(function(m){ return m.pid === s.project; }) : moves;
    var run = 0;
    var withBal = scoped.map(function(m){ run += m.inAmt - m.outAmt; return { m: m, bal: run }; });
    var monthsHere = {};
    withBal.forEach(function(x){ monthsHere[L.monthKey(x.m.t.date)] = 1; });
    var shown = s.month ? withBal.filter(function(x){ return L.monthKey(x.m.t.date) === s.month; }) : withBal;
    shown = shown.slice().reverse();
    var limited = state.showAll ? shown : shown.slice(0, ROW_LIMIT);
    var opts = [["", "All projects"]].concat(Object.keys(pidsHere).map(function(p){ return [p, projName(p)]; }));
    var mopts = [["", "All months"]].concat(Object.keys(monthsHere).sort().reverse().map(function(k){ return [k, fmtMonth(k)]; }));
    var rows = limited.map(function(x){
      var m = x.m;
      return '<tr class="click" data-act="edit-txn" data-id="' + esc(m.t.id) + '" tabindex="0"><td class="cell-nowrap">' + fmtDate(m.t.date) + "</td><td>" + esc(projName(m.pid)) + '</td><td class="cell-desc">' + esc(m.desc || "—") +
        (m.t.kind === "transfer" ? '<span class="tag-transfer">Transfer</span>' : "") + '</td><td class="num">' + (m.inAmt ? moneyHtml(m.inAmt, "amt-in") : "") + '</td><td class="num">' + (m.outAmt ? '<span class="num">' + money(m.outAmt) + "</span>" : "") + '</td><td class="num">' + moneyHtml(x.bal) + "</td></tr>";
    }).join("");
    return '<div class="panel"><div class="panel-head"><div><h3>Statement</h3><div class="sub">Every deposit and withdrawal, newest first, with the running balance' + (s.project ? " for " + esc(projName(s.project)) : "") + "</div></div></div>" +
      '<div class="toolbar">' + selectHtml("st-project", 'data-stmt="project"', opts, s.project, "Project") + selectHtml("st-month", 'data-stmt="month"', mopts, s.month, "Month") + "</div>" +
      '<div class="table-wrap"><table><thead><tr><th>Date</th><th>Project</th><th>Description</th><th class="num">Deposit</th><th class="num">Withdrawal</th><th class="num">Balance</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="6" class="muted">No movements.</td></tr>') + "</tbody></table></div>" +
      (shown.length > limited.length ? '<div class="show-more"><button type="button" class="btn btn-sm" data-act="show-all">Show all ' + shown.length + " movements</button></div>" : "") + "</div>";
  }
  function countsHtml(a){
    var list = state.counts.filter(function(c){ return c.accountId === a.id; }).sort(function(x, y){ return cmp(y.date, x.date) || cmp(y.createdAt, x.createdAt); });
    return '<div class="panel"><div class="panel-head"><div><h3>Cash counts</h3><div class="sub">Physical counts by denomination compared with what the books say</div></div></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Date</th><th class="num">Counted</th><th class="num">Books said</th><th>Result</th><th>Note</th></tr></thead><tbody>' +
      (list.length ? list.map(function(c){
        var d = L.round2(c.total - c.book);
        return '<tr class="click" data-act="edit-count" data-id="' + esc(c.id) + '" tabindex="0"><td>' + fmtDate(c.date) + '</td><td class="num">' + money(c.total) + '</td><td class="num">' + money(c.book) + "</td><td>" +
          '<span class="pill ' + (d === 0 ? "pill-good" : "pill-warn") + '">' + (d === 0 ? "Balanced" : d > 0 ? "Over " + money(d) : "Short " + money(-d)) + "</span></td><td>" + esc(c.note || "") + "</td></tr>";
      }).join("") : '<tr><td colspan="5" class="muted">No counts yet. Use “Count cash” to check the cash against the books.</td></tr>') + "</tbody></table></div></div>";
  }

  /* ============================= Billing ============================= */
  function billingHtml(){
    var p = focusProject();
    if (!p) return noProjectsHtml("Billing");
    var contracts = p.contracts || [];
    var bills = state.billings.filter(function(b){ return b.projectId === p.id; }).sort(function(x, y){ return cmp(x.date, y.date) || cmp(x.createdAt, y.createdAt); });
    var head = '<div class="page-head"><div><h2>Billing</h2><div class="sub">Progress billings per contract: gross, 10% retention, net due, and what has been collected.</div></div>' +
      '<div class="btn-row w-only"><button type="button" class="btn" data-act="edit-project" data-id="' + esc(p.id) + '">Edit contracts</button>' +
      (contracts.length ? '<button type="button" class="btn btn-primary" data-act="add-billing">+ Billing</button>' : "") + "</div></div>";
    var chips = '<div class="panel"><div class="toolbar" style="border-bottom:0">' + projectChips(p.id, "focus-project", false) + "</div></div>";
    if (!contracts.length){
      return head + chips + '<div class="panel"><div class="empty-state"><div class="big">No contract amount yet</div><p>Add ' + esc(p.name) + '’s contract (for example “Main Contract — ₱1,250,000.00”) to track progress billing against it.</p><button type="button" class="btn btn-primary w-only" data-act="edit-project" data-id="' + esc(p.id) + '">Add contract</button></div></div>';
    }
    var all = bills.map(function(b){ var c = L.billingCalc(b); c.collected = collectedFor(b.id); return c; });
    var cv = contractValue(p), gross = sum(all, function(c){ return c.gross; }), ret = sum(all, function(c){ return c.retention; }),
      net = sum(all, function(c){ return c.net; }), got = sum(all, function(c){ return c.collected; });
    var stats = '<div class="panel"><div class="stats">' +
      stat("Contract value", money(cv), contracts.length + " contract" + (contracts.length === 1 ? "" : "s")) +
      stat("Billed (gross)", money(gross), cv ? fmtPct(gross / cv * 100) + " of contract" : "") +
      stat("Retention held", money(ret), "Released at turnover") +
      stat("Net billed", money(net), "") +
      stat("Collected", money(got), "Linked payments") +
      stat("Outstanding", money(net - got), net - got > 1 ? "Billed, not yet linked to a payment" : "All billings paid") +
      "</div></div>";
    var panels = contracts.map(function(c){ return contractPanel(p, c, bills.filter(function(b){ return b.contractId === c.id; })); }).join("");
    var orphan = bills.filter(function(b){ return !contracts.some(function(c){ return c.id === b.contractId; }); });
    if (orphan.length) panels += contractPanel(p, { id: "", name: "Billings without a contract", amount: 0, retentionPct: state.settings.defaultRetentionPct }, orphan);
    return head + chips + stats + panels;
  }
  function stat(l, v, s){ return '<div class="stat"><div class="l">' + l + '</div><div class="v">' + v + "</div>" + (s ? '<div class="s">' + s + "</div>" : "") + "</div>"; }
  function contractPanel(p, c, bills){
    var cum = 0, rows = "";
    var tot = { gross: 0, ret: 0, ded: 0, net: 0, got: 0 };
    bills.forEach(function(b){
      var k = L.billingCalc(b), got = collectedFor(b.id);
      // % as stated on each billing (falls back to gross ÷ contract), summed the way the Income Comprehensive sheet does.
      var pctThis = b.type === "retention" ? null : (b.progressPct != null && b.progressPct !== "" ? Number(b.progressPct) : (c.amount ? k.gross / c.amount * 100 : 0));
      if (b.type !== "retention") cum += pctThis || 0;
      tot.gross += k.gross; tot.ret += k.retention; tot.ded += k.deductions; tot.net += k.net; tot.got += got;
      var left = k.net - got, age = daysSince(b.date);
      var status = left <= 1 ? '<span class="pill pill-good">Paid</span>' : got > 0 ? '<span class="pill pill-warn">Part paid</span>' : '<span class="pill ' + (age > 30 ? "pill-bad" : "pill-warn") + '">Unpaid' + (age > 30 ? " · " + age + "d" : "") + "</span>";
      rows += '<tr class="click" data-act="edit-billing" data-id="' + esc(b.id) + '" tabindex="0"><td class="cell-nowrap">' + fmtDate(b.date) + '</td><td class="cell-desc">' + esc(b.description || "") + (b.deductionsNote ? '<div class="sub">Less: ' + esc(b.deductionsNote) + "</div>" : "") + "</td>" +
        '<td class="num">' + (pctThis == null ? "—" : fmtPct(pctThis)) + '</td><td class="num">' + (b.type === "retention" ? "—" : fmtPct(cum)) + "</td>" +
        '<td class="num">' + moneyHtml(k.gross) + '</td><td class="num">' + moneyHtml(k.retention) + '</td><td class="num">' + moneyHtml(k.deductions) + '</td><td class="num"><b>' + moneyHtml(k.net) + "</b></td>" +
        '<td class="num">' + moneyHtml(got, "amt-in") + "</td><td>" + status + "</td></tr>";
    });
    var billedPct = cum;
    return '<div class="panel"><div class="panel-head"><div><h3>' + esc(c.name) + '</h3><div class="sub">' + (c.amount ? "Contract " + money(c.amount) + " · " : "") + "Retention " + fmtPct(c.retentionPct == null ? 10 : c.retentionPct) + "</div></div>" +
      (c.id ? '<div class="btn-row w-only"><button type="button" class="btn btn-sm" data-act="add-billing" data-contract="' + esc(c.id) + '">+ Progress billing</button><button type="button" class="btn btn-sm btn-ghost" data-act="add-billing" data-contract="' + esc(c.id) + '" data-type="retention">+ Retention release</button></div>' : "") + "</div>" +
      (c.amount ? '<div class="progress-line"><span>Billed ' + fmtPct(billedPct) + '</span><div class="meter"><span style="width:' + Math.min(100, billedPct) + '%"></span></div><span>Left to bill ' + money(c.amount - tot.gross) + "</span></div>" : "") +
      '<div class="table-wrap"><table><thead><tr><th>Date</th><th>Description</th><th class="num">% this</th><th class="num">% to date</th><th class="num">Gross</th><th class="num">Retention</th><th class="num">Deductions</th><th class="num">Net due</th><th class="num">Collected</th><th>Status</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="10" class="muted">No billings yet.</td></tr>') + "</tbody>" +
      (bills.length ? '<tfoot><tr><td colspan="2">Total</td><td></td><td class="num">' + fmtPct(billedPct) + '</td><td class="num">' + moneyHtml(tot.gross) + '</td><td class="num">' + moneyHtml(tot.ret) + '</td><td class="num">' + moneyHtml(tot.ded) + '</td><td class="num">' + moneyHtml(tot.net) + '</td><td class="num">' + moneyHtml(tot.got) + "</td><td></td></tr></tfoot>" : "") +
      "</table></div></div>";
  }
  function noProjectsHtml(what){
    return '<div class="panel"><div class="empty-state"><div class="big">No projects yet</div><p>' + what + " works per project. Add a project first.</p>" +
      '<button type="button" class="btn btn-primary w-only" data-act="add-project">+ Project</button></div></div>';
  }

  /* ============================= Budget ============================= */
  function budgetHtml(){
    var p = focusProject();
    if (!p) return noProjectsHtml("The budget");
    var lines = state.budget.filter(function(l){ return l.projectId === p.id; }).sort(function(a, b){ return (a.sortOrder || 0) - (b.sortOrder || 0) || cmp(a.name, b.name); });
    var outs = state.txns.filter(function(t){ return t.kind === "out" && t.projectId === p.id; });
    var bp = balances().byProject[p.id] || { received: 0, spent: 0, balance: 0 };
    var matchCount = {};
    var rows = lines.map(function(l){
      var hits = outs.filter(function(t){ return L.budgetMatches(l, t); });
      hits.forEach(function(t){ matchCount[t.id] = (matchCount[t.id] || 0) + 1; });
      var spent = sum(hits, function(t){ return t.amount; }), allow = Number(l.allowance) || 0, used = allow ? spent / allow * 100 : (spent ? 100 : 0);
      var cls = used > 100 ? "bad" : used >= 90 ? "warn" : "";
      return { l: l, spent: spent, allow: allow, used: used, html: '<tr class="click" data-act="edit-budget" data-id="' + esc(l.id) + '" tabindex="0"><td><b>' + esc(l.name) + "</b>" + (l.notes ? '<div class="faint" style="font-size:12px">' + esc(l.notes) + "</div>" : "") + "</td><td>" + ruleChips(l.match) + "</td>" +
        '<td class="num">' + money(allow) + (l.allowanceExpr ? '<span class="tag-expr">' + esc(l.allowanceExpr) + "</span>" : "") + '</td><td class="num"><button type="button" class="btn btn-sm btn-ghost num" data-act="budget-drill" data-id="' + esc(l.id) + '">' + money(spent) + "</button></td>" +
        '<td class="num">' + moneyHtml(allow - spent) + '</td><td class="num"><div class="meter-cell"><span class="num">' + fmtPct(used, 0) + '</span><div class="meter ' + cls + '"><span style="width:' + Math.min(100, used) + '%"></span></div></div></td></tr>' };
    });
    var unbudgeted = outs.filter(function(t){ return !matchCount[t.id]; });
    var doubled = outs.filter(function(t){ return matchCount[t.id] > 1; });
    var totAllow = sum(rows, function(r){ return r.allow; }), totSpentLines = sum(rows, function(r){ return r.spent; });
    var cv = contractValue(p);
    var head = '<div class="page-head"><div><h2>Budget</h2><div class="sub">Allowance per line vs. what’s been spent. A line counts outgoing entries by Care of and Fund type, the same rules as your Expenses Comprehensive sheet.</div></div>' +
      '<div class="btn-row w-only"><button type="button" class="btn btn-primary" data-act="add-budget">+ Budget line</button></div></div>';
    var chips = '<div class="panel"><div class="toolbar" style="border-bottom:0">' + projectChips(p.id, "focus-project", false) + "</div></div>";
    var stats = '<div class="panel"><div class="stats">' +
      stat("Contract value", money(cv), (p.contracts || []).length ? "" : "Add it under Billing") +
      stat("Total allowance", money(totAllow), lines.length + " line" + (lines.length === 1 ? "" : "s")) +
      stat("Projected profit", cv ? moneyHtml(cv - totAllow) : "—", cv ? "Contract value − allowance" : "Needs a contract value") +
      stat("Spent to date", money(bp.spent), "All outgoing entries") +
      stat("Collected to date", money(bp.received), "All incoming entries") +
      stat("Funds on hand", moneyHtml(bp.balance), "Across all accounts") +
      "</div></div>";
    var table = '<div class="panel"><div class="table-wrap"><table><thead><tr><th>Budget line</th><th>Counts entries where</th><th class="num">Allowance</th><th class="num">Spent</th><th class="num">Remaining</th><th class="num">Used</th></tr></thead><tbody>' +
      (rows.length ? rows.map(function(r){ return r.html; }).join("") : '<tr><td colspan="6"><div class="empty-state"><div class="big">No budget lines</div><p>Add lines like “Project Manager — Care of Juan, Fund Payroll” or “Tools &amp; Equipment — Fund Operation”.</p></div></td></tr>') +
      (unbudgeted.length ? '<tr><td><span class="muted">Not in any line</span></td><td><span class="faint">Outgoing entries no line counts</span></td><td></td><td class="num"><button type="button" class="btn btn-sm btn-ghost num" data-act="budget-drill" data-id="__none">' + money(sum(unbudgeted, function(t){ return t.amount; })) + "</button></td><td></td><td></td></tr>" : "") +
      "</tbody>" + (rows.length ? '<tfoot><tr><td colspan="2">Total</td><td class="num">' + money(totAllow) + '</td><td class="num">' + money(totSpentLines) + '</td><td class="num">' + moneyHtml(totAllow - totSpentLines) + '</td><td class="num">' + (totAllow ? fmtPct(totSpentLines / totAllow * 100, 0) : "—") + "</td></tr></tfoot>" : "") + "</table></div>" +
      (doubled.length ? '<div class="show-more muted" style="text-align:left">' + doubled.length + " entr" + (doubled.length === 1 ? "y counts" : "ies count") + " in more than one line (for example a crew lead’s Operation purchase also counted under Tools &amp; Equipment), so line totals can add up to more than spent to date.</div>" : "") + "</div>";
    return head + chips + stats + table;
  }
  function ruleChips(m){
    m = m || {};
    var html = (m.careOf || []).map(function(c){ return '<span class="rule-chip">' + esc(c) + "</span>"; }).join("") +
      (m.fundTypes || []).map(function(f){ return '<span class="rule-chip fund">' + esc(f) + "</span>"; }).join("");
    return html ? '<div class="rule-chips">' + html + "</div>" : '<span class="faint">No rule set</span>';
  }

  /* ============================= Reports ============================= */
  function reportsHtml(){
    var pid = state.focus.reportProject && idx.project[state.focus.reportProject] ? state.focus.reportProject : "";
    var flow = monthlyFlow(pid);
    var hasMoves = flow.some(function(r){ return r.tin || r.tout; });
    var run = 0;
    var monthRows = flow.map(function(r){
      var net = r.inAmt - r.outAmt + r.tin - r.tout;
      run += net;
      return "<tr><td>" + fmtMonth(r.key) + '</td><td class="num">' + moneyHtml(r.inAmt, "amt-in") + '</td><td class="num">' + moneyHtml(r.outAmt) + "</td>" +
        (hasMoves ? '<td class="num">' + moneyHtml(r.tin - r.tout) + "</td>" : "") + '<td class="num">' + moneyHtml(net) + '</td><td class="num"><b>' + moneyHtml(run) + "</b></td></tr>";
    }).join("");
    var tIn = sum(flow, function(r){ return r.inAmt; }), tOut = sum(flow, function(r){ return r.outAmt; }), tMv = sum(flow, function(r){ return r.tin - r.tout; });
    var monthly = '<div class="panel"><div class="panel-head"><div><h3>Month by month</h3><div class="sub">Received, spent and the running balance' + (pid ? " for " + esc(projName(pid)) : ", all projects") + "</div></div></div>" +
      '<div class="table-wrap"><table><thead><tr><th>Month</th><th class="num">Received</th><th class="num">Spent</th>' + (hasMoves ? '<th class="num">Moved in/out</th>' : "") + '<th class="num">Net</th><th class="num">Balance</th></tr></thead><tbody>' +
      (monthRows || '<tr><td colspan="6" class="muted">No entries yet.</td></tr>') + "</tbody>" +
      (flow.length ? '<tfoot><tr><td>Total</td><td class="num">' + moneyHtml(tIn) + '</td><td class="num">' + moneyHtml(tOut) + "</td>" + (hasMoves ? '<td class="num">' + moneyHtml(tMv) + "</td>" : "") + '<td class="num">' + moneyHtml(tIn - tOut + tMv) + '</td><td class="num">' + moneyHtml(run) + "</td></tr></tfoot>" : "") + "</table></div></div>";

    // Spending by person (Care of) × fund type.
    var outs = state.txns.filter(function(t){ return t.kind === "out" && (!pid || t.projectId === pid); });
    var funds = [], people = {};
    outs.forEach(function(t){
      var f = t.fundType || "Other", c = t.careOf || "(no name)";
      if (funds.indexOf(f) < 0) funds.push(f);
      var r = people[c] || (people[c] = { total: 0, by: {} });
      r.total += t.amount; r.by[f] = (r.by[f] || 0) + t.amount;
    });
    var order = state.settings.fundTypes.map(L.norm);
    funds.sort(function(a, b){ var ia = order.indexOf(L.norm(a)), ib = order.indexOf(L.norm(b)); return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || cmp(a, b); });
    var grand = sum(outs, function(t){ return t.amount; });
    var names = Object.keys(people).sort(function(a, b){ return people[b].total - people[a].total; });
    var pivot = '<div class="panel"><div class="panel-head"><div><h3>Spending by person</h3><div class="sub">Outgoing totals by Care of and fund type' + (pid ? "" : ", all projects") + "</div></div></div>" +
      '<div class="table-wrap"><table><thead><tr><th>Care of</th>' + funds.map(function(f){ return '<th class="num">' + esc(f) + "</th>"; }).join("") + '<th class="num">Total</th><th class="num">Share</th></tr></thead><tbody>' +
      (names.length ? names.map(function(n){
        return "<tr><td><b>" + esc(n) + "</b></td>" + funds.map(function(f){ return '<td class="num">' + moneyHtml(people[n].by[f] || 0) + "</td>"; }).join("") +
          '<td class="num"><b>' + money(people[n].total) + '</b></td><td class="num">' + fmtPct(grand ? people[n].total / grand * 100 : 0, 1) + "</td></tr>";
      }).join("") : '<tr><td colspan="3" class="muted">No outgoing entries.</td></tr>') + "</tbody>" +
      (names.length ? '<tfoot><tr><td>Total</td>' + funds.map(function(f){ return '<td class="num">' + money(sum(outs.filter(function(t){ return (t.fundType || "Other") === f; }), function(t){ return t.amount; })) + "</td>"; }).join("") + '<td class="num">' + money(grand) + '</td><td class="num">100%</td></tr></tfoot>' : "") + "</table></div></div>";

    var ins = state.txns.filter(function(t){ return t.kind === "in" && (!pid || t.projectId === pid); });
    var src = {};
    ins.forEach(function(t){ var k = t.party || "(not recorded)"; var r = src[k] || (src[k] = { n: 0, total: 0 }); r.n++; r.total += t.amount; });
    var gIn = sum(ins, function(t){ return t.amount; });
    var sources = '<div class="panel"><div class="panel-head"><div><h3>Income by source</h3><div class="sub">Incoming totals by Received from</div></div></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Received from</th><th class="num">Entries</th><th class="num">Total</th><th class="num">Share</th></tr></thead><tbody>' +
      (Object.keys(src).length ? Object.keys(src).sort(function(a, b){ return src[b].total - src[a].total; }).map(function(k){
        return "<tr><td><b>" + esc(k) + '</b></td><td class="num">' + src[k].n + '</td><td class="num">' + money(src[k].total) + '</td><td class="num">' + fmtPct(gIn ? src[k].total / gIn * 100 : 0, 1) + "</td></tr>";
      }).join("") : '<tr><td colspan="4" class="muted">No incoming entries.</td></tr>') + "</tbody></table></div></div>";

    var exportPanel = '<div class="panel"><div class="panel-head"><div><h3>Export</h3><div class="sub">Take your books to Excel, or keep a full backup</div></div></div><div class="panel-body btn-row">' +
      '<button type="button" class="btn btn-primary" data-act="export-xlsx">' + icon("download") + " Excel workbook (.xlsx)</button>" +
      '<button type="button" class="btn" data-act="backup">' + icon("download") + " Backup (.json)</button></div></div>";

    return '<div class="page-head"><div><h2>Reports</h2><div class="sub">Monthly totals, who the money went to, where it came from.</div></div></div>' +
      '<div class="panel"><div class="toolbar" style="border-bottom:0">' + projectChips(pid, "report-project", true) + "</div></div>" +
      monthly + pivot + sources + exportPanel;
  }

  /* ============================= Setup ============================= */
  function setupHtml(){
    var b = balances();
    var countBy = {};
    state.txns.forEach(function(t){ countBy[t.projectId] = (countBy[t.projectId] || 0) + 1; if (t.kind === "transfer" && t.toProjectId !== t.projectId) countBy[t.toProjectId] = (countBy[t.toProjectId] || 0) + 1; });
    var projects = '<div class="panel"><div class="panel-head"><div><h3>Projects</h3><div class="sub">Each project keeps its own money, contracts, billings and budget</div></div><button type="button" class="btn btn-sm btn-primary w-only" data-act="add-project">+ Project</button></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Project</th><th>Client</th><th>Status</th><th class="num">Contract value</th><th class="num">Entries</th><th class="num">Balance</th></tr></thead><tbody>' +
      (state.projects.length ? sortedProjects().map(function(p){
        return '<tr class="click" data-act="edit-project" data-id="' + esc(p.id) + '" tabindex="0"><td><b>' + esc(p.name) + "</b></td><td>" + esc(p.client || "") + "</td><td>" + statusPill(p.status) + '</td><td class="num">' + moneyHtml(contractValue(p)) + '</td><td class="num">' + (countBy[p.id] || 0) + '</td><td class="num">' + moneyHtml((b.byProject[p.id] || {}).balance || 0) + "</td></tr>";
      }).join("") : '<tr><td colspan="6" class="muted">No projects yet.</td></tr>') + "</tbody></table></div></div>";

    var accounts = '<div class="panel"><div class="panel-head"><div><h3>Accounts</h3><div class="sub">Where money is kept: bank accounts, cash on hand, e-wallets</div></div><button type="button" class="btn btn-sm btn-primary w-only" data-act="add-account">+ Account</button></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Account</th><th>Type</th><th>Held by</th><th>Reference</th><th class="num">Balance</th></tr></thead><tbody>' +
      (state.accounts.length ? sortedAccounts(true).map(function(a){
        return '<tr class="click" data-act="edit-account" data-id="' + esc(a.id) + '" tabindex="0"><td><b>' + esc(a.name) + "</b>" + (a.archived ? ' <span class="pill">Archived</span>' : "") + '</td><td><span class="acct acct-' + esc(a.type) + '">' + typeLabel(a.type) + "</span></td><td>" + esc(a.holder || "") + "</td><td>" + esc(a.reference || "") + '</td><td class="num">' + moneyHtml(b.byAccount[a.id] || 0) + "</td></tr>";
      }).join("") : '<tr><td colspan="5" class="muted">No accounts yet.</td></tr>') + "</tbody></table></div></div>";

    var funds = '<div class="panel"><div class="panel-head"><div><h3>Fund types</h3><div class="sub">Categories for outgoing entries. Removing one doesn’t change past entries.</div></div></div><div class="panel-body stack" style="gap:10px">' +
      '<div class="chips">' + state.settings.fundTypes.map(function(f){ return '<span class="chip" style="cursor:default">' + esc(f) + ' <button type="button" class="btn-ghost w-only" style="border:0;background:none;cursor:pointer;color:inherit;padding:0 0 0 2px" data-act="fund-remove" data-name="' + esc(f) + '" aria-label="Remove ' + esc(f) + '">×</button></span>'; }).join("") + "</div>" +
      '<div class="btn-row w-only"><input class="search" id="fund-new" placeholder="New fund type, e.g. Materials" style="width:240px"><button type="button" class="btn btn-sm" data-act="fund-add">Add</button></div></div></div>';

    var s = state.settings;
    var business = '<div class="panel"><div class="panel-head"><div><h3>Business details</h3><div class="sub">Shown in the header and on exports</div></div></div><div class="panel-body stack" style="gap:12px">' +
      '<div class="field-row three"><div class="field"><label for="set-name">Business name</label><input id="set-name" value="' + esc(s.businessName) + '" placeholder="e.g. Blk Construction"></div>' +
      '<div class="field"><label for="set-sym">Currency symbol</label><input id="set-sym" value="' + esc(s.currencySymbol) + '"></div>' +
      '<div class="field"><label for="set-ret">Default retention %</label><input id="set-ret" inputmode="decimal" value="' + esc(s.defaultRetentionPct) + '"></div></div>' +
      '<div class="w-only"><button type="button" class="btn btn-sm btn-primary" data-act="save-business">Save details</button></div></div></div>';

    var importPanel = '<div class="panel"><div class="panel-head"><div><h3>Import from Excel</h3><div class="sub">Your “Finances – (project).xlsx” workbooks, plus “Projects On Going Bank Accounts.xlsx” to tag each entry Bank or Cash</div></div>' +
      '<label class="btn btn-sm btn-primary w-only">' + icon("upload") + ' Choose workbooks…<input type="file" multiple accept=".xlsx,.xlsm,.xls" data-import-files hidden></label></div>' +
      '<div class="table-wrap"><table><thead><tr><th>Imported</th><th>Files</th><th class="num">Entries</th><th></th></tr></thead><tbody>' +
      (state.imports.length ? state.imports.slice().sort(function(x, y){ return cmp(y.date, x.date); }).map(function(im){
        return "<tr><td class=\"cell-nowrap\">" + fmtDate((im.date || "").slice(0, 10)) + '</td><td class="cell-desc">' + esc((im.files || []).join(", ")) + '</td><td class="num">' + ((im.counts && im.counts.txns) || 0) + '</td><td class="num"><button type="button" class="btn btn-sm btn-danger w-only" data-act="remove-import" data-id="' + esc(im.id) + '">Undo import</button></td></tr>';
      }).join("") : '<tr><td colspan="4" class="muted">Nothing imported yet.</td></tr>') + "</tbody></table></div></div>";

    var backup = '<div class="panel"><div class="panel-head"><div><h3>Backup &amp; restore</h3><div class="sub">A backup holds every project, account, entry, billing, budget line and cash count</div></div></div><div class="panel-body btn-row">' +
      '<button type="button" class="btn" data-act="backup">' + icon("download") + " Download backup (.json)</button>" +
      '<button type="button" class="btn" data-act="export-xlsx">' + icon("download") + " Excel workbook (.xlsx)</button>" +
      '<label class="btn w-only">' + icon("upload") + ' Restore from backup…<input type="file" accept=".json,application/json" data-restore-file hidden></label></div></div>';

    var where = state.mode === "claude" ? "Saved in this Claude artifact’s database. Everyone you share it with as an editor sees the same books."
      : state.mode === "firebase" ? "Saved in your Firebase project" + (window.blkAuth && window.blkAuth.email() ? ", signed in as " + esc(window.blkAuth.email()) : "") + "."
      : state.mode === "local" ? "Saved in this browser only (local test storage)." : "No storage available.";
    var storage = '<div class="panel"><div class="panel-head"><div><h3>Storage</h3><div class="sub">' + where + "</div></div>" +
      (state.mode === "firebase" ? '<button type="button" class="btn btn-sm" data-act="sign-out">Sign out</button>' : "") + "</div></div>";

    return '<div class="page-head"><div><h2>Setup</h2><div class="sub">Projects, accounts, categories, imports and backups.</div></div></div>' +
      projects + accounts + '<div class="grid-2">' + business + funds + "</div>" + importPanel + backup + storage;
  }

  /* ============================= modal framework ============================= */
  var modalBusy = false;
  function openModal(html, size, dismissable){
    var root = qs("#modal-root");
    root.innerHTML = '<div class="modal-overlay" data-overlay><form class="modal-box ' + (size || "") + '" role="dialog" aria-modal="true" novalidate>' + html + "</form></div>";
    var ov = qs("[data-overlay]", root), box = qs(".modal-box", root);
    if (dismissable) ov.addEventListener("mousedown", function(ev){ if (ev.target === ov && !modalBusy) closeModal(); });
    qsa("[data-close]", box).forEach(function(b){ b.addEventListener("click", function(){ if (!modalBusy) closeModal(); }); });
    setTimeout(function(){ var f = qs("[autofocus]", box) || qs("input:not([type=hidden]):not([type=checkbox]),select,textarea", box); if (f) f.focus(); }, 40);
    return box;
  }
  function closeModal(){ qs("#modal-root").innerHTML = ""; modalBusy = false; }
  function modalHead(title){ return '<div class="modal-head"><h3>' + esc(title) + '</h3><button type="button" class="icon-btn" data-close aria-label="Close">×</button></div>'; }
  function field(id, label, inner, hint){ return '<div class="field"><label for="' + id + '">' + label + "</label>" + inner + (hint ? '<div class="hint">' + hint + "</div>" : "") + "</div>"; }
  function input(id, value, attrs){ return '<input id="' + id + '" value="' + esc(value == null ? "" : value) + '" ' + (attrs || "") + ">"; }
  function options(list, value){ return list.map(function(o){ return '<option value="' + esc(o[0]) + '"' + (String(o[0]) === String(value) ? " selected" : "") + ">" + esc(o[1]) + "</option>"; }).join(""); }
  function datalist(id, values){ return '<datalist id="' + id + '">' + values.map(function(v){ return '<option value="' + esc(v) + '"></option>'; }).join("") + "</datalist>"; }
  function val(box, sel){ var el = qs(sel, box); return el ? String(el.value || "").trim() : ""; }
  function formError(box, msg){ var e = qs(".form-error", box); if (e){ e.textContent = msg; e.hidden = !msg; } }
  // Live "= ₱4,450.00" under an amount box that accepts arithmetic.
  function bindAmount(box, sel, outSel){
    var el = qs(sel, box), out = qs(outSel, box);
    function upd(){
      var raw = el.value.trim(), v = L.evalExpr(raw);
      if (!raw){ out.textContent = ""; out.classList.remove("err"); return; }
      if (isNaN(v)){ out.textContent = "Can’t read this amount. Use numbers and + − × ÷, e.g. 2100+1350+1000"; out.classList.add("err"); return; }
      out.classList.remove("err");
      out.textContent = L.isExpr(raw) ? "= " + money(v) : money(v);
    }
    el.addEventListener("input", upd);
    upd();
  }
  // Delete buttons ask twice instead of using confirm(), which artifacts can’t show.
  function armDelete(btn, fn){
    if (!btn) return;
    btn.addEventListener("click", function(){
      if (btn.classList.contains("armed")){ fn(); return; }
      btn.classList.add("armed");
      var label = btn.textContent;
      btn.textContent = "Click again to delete";
      setTimeout(function(){ btn.classList.remove("armed"); btn.textContent = label; }, 4000);
    });
  }
  function accountOptions(selected, includeArchivedId){
    return sortedAccounts(true).filter(function(a){ return !a.archived || a.id === includeArchivedId; }).map(function(a){ return [a.id, a.name + " (" + typeLabel(a.type) + ")"]; });
  }
  function projectOptions(){ return sortedProjects().map(function(p){ return [p.id, p.name + (p.status === "completed" ? " (completed)" : "")]; }); }
  function needsSetup(){
    if (!state.projects.length){ toast("Add a project first (Setup → + Project).", true); return true; }
    if (!state.accounts.length){ toast("Add an account first (Setup → + Account).", true); return true; }
    return false;
  }

  /* ---------- incoming / outgoing entry ---------- */
  function openTxnModal(kind, t){
    if (t && t.kind === "transfer") return openTransferModal(null, t);
    if (!t && needsSetup()) return;
    var inc = kind === "in", last = state.last[kind] || {};
    var d = t ? Object.assign({}, t) : {
      kind: kind, date: last.date && daysSince(last.date) < 7 ? last.date : todayIso(),
      projectId: (state.f.project && idx.project[state.f.project]) ? state.f.project : (idx.project[last.projectId] ? last.projectId : firstActiveProjectId()),
      accountId: (state.f.account && idx.account[state.f.account]) ? state.f.account : (idx.account[last.accountId] ? last.accountId : defaultAccountId()),
      careOf: last.careOf || "", fundType: last.fundType || "", party: "", description: "", ref: "", amount: "", amountExpr: "", billingId: ""
    };
    var sg = suggestions();
    var html = modalHead((t ? "Edit " : "New ") + (inc ? "incoming" : "outgoing") + " entry") + '<div class="modal-body">' +
      '<div class="field-row">' + field("tx-date", "Date", input("tx-date", d.date, 'type="date" required')) +
        field("tx-amount", "Amount", input("tx-amount", d.amountExpr || (d.amount === "" ? "" : d.amount), 'inputmode="decimal" autocomplete="off" placeholder="e.g. 2100+1350+1000" autofocus') + '<div class="calc" id="tx-amount-calc"></div>') + "</div>" +
      '<div class="field-row">' + field("tx-project", "Project", '<select id="tx-project">' + options(projectOptions(), d.projectId) + "</select>") +
        field("tx-account", inc ? "Received into" : "Paid from", '<select id="tx-account">' + options(accountOptions(d.accountId, d.accountId), d.accountId) + "</select>") + "</div>" +
      (inc
        ? '<div class="field-row">' + field("tx-party", "Received from", input("tx-party", d.party, 'list="dl-party" autocomplete="off" placeholder="e.g. ABC Hardware"')) +
            field("tx-careof", "Care of", input("tx-careof", d.careOf, 'list="dl-careof" autocomplete="off" placeholder="Who received it"')) + "</div>"
        : '<div class="field-row">' + field("tx-careof", "Care of", input("tx-careof", d.careOf, 'list="dl-careof" autocomplete="off" placeholder="Who it was paid to / handled by"')) +
            field("tx-fund", "Fund type", '<select id="tx-fund">' + options(fundTypeList().map(function(f){ return [f, f]; }), d.fundType || fundTypeList()[0]) + "</select>") + "</div>") +
      field("tx-desc", inc ? "Purpose / description" : "Purpose / description", input("tx-desc", d.description, 'list="' + (inc ? "dl-desc-in" : "dl-desc-out") + '" autocomplete="off" placeholder="' + (inc ? "e.g. Progress Invoice 25%" : "e.g. Weekly Payroll") + '"')) +
      '<div class="field-row">' + field("tx-ref", "Ref. (OR / check / receipt no.)", input("tx-ref", d.ref, 'autocomplete="off"')) +
        (inc ? field("tx-billing", "Pays this billing", '<select id="tx-billing"></select>') : "<div></div>") + "</div>" +
      (t && t.importSource ? '<div class="hint faint">Imported from ' + esc(t.importSource) + "</div>" : "") +
      '<div class="form-error" hidden></div>' +
      datalist("dl-careof", sg.careOf) + datalist("dl-party", sg.party) + datalist(inc ? "dl-desc-in" : "dl-desc-out", inc ? sg.descIn : sg.descOut) +
      "</div>" +
      '<div class="modal-foot">' + (t ? '<button type="button" class="btn btn-danger left w-only" data-del>Delete</button>' : "") +
      '<button type="button" class="btn" data-close>Cancel</button>' +
      (t ? "" : '<button type="button" class="btn w-only" data-again>Save &amp; add another</button>') +
      '<button type="submit" class="btn btn-primary w-only">Save</button></div>';
    var box = openModal(html, "wide");
    bindAmount(box, "#tx-amount", "#tx-amount-calc");
    function fillBillings(){
      var sel = qs("#tx-billing", box);
      if (!sel) return;
      var pid = val(box, "#tx-project"), cur = sel.value || d.billingId || "";
      var list = state.billings.filter(function(b){ return b.projectId === pid; }).sort(function(x, y){ return cmp(y.date, x.date); });
      sel.innerHTML = '<option value="">— Not a billing payment —</option>' + list.map(function(b){
        var k = L.billingCalc(b), left = k.net - collectedFor(b.id) + (b.id === d.billingId && t ? Number(t.amount) || 0 : 0);
        return '<option value="' + esc(b.id) + '"' + (b.id === cur ? " selected" : "") + ">" + esc(fmtDate(b.date) + " · " + (b.description || "Billing") + " · net " + money(k.net) + (left > 1 ? " · " + money(left) + " open" : " · paid")) + "</option>";
      }).join("");
    }
    fillBillings();
    qs("#tx-project", box).addEventListener("change", fillBillings);
    function collect(){
      var raw = val(box, "#tx-amount"), amt = L.evalExpr(raw);
      if (!val(box, "#tx-date")) return formError(box, "Pick a date.");
      if (!(amt > 0)) return formError(box, "Enter an amount above zero, e.g. 2500 or 2100+1350+1000.");
      if (!val(box, "#tx-project") || !val(box, "#tx-account")) return formError(box, "Choose a project and an account.");
      var doc = {
        kind: kind, date: val(box, "#tx-date"), projectId: val(box, "#tx-project"), accountId: val(box, "#tx-account"),
        careOf: val(box, "#tx-careof"), description: val(box, "#tx-desc"), ref: val(box, "#tx-ref"),
        amount: L.round2(amt), amountExpr: L.isExpr(raw) ? cleanExpr(raw) : "", updatedAt: nowIso()
      };
      if (inc){ doc.party = val(box, "#tx-party"); doc.billingId = val(box, "#tx-billing"); }
      else doc.fundType = val(box, "#tx-fund") || "Other";
      return t ? Object.assign(stripId(t), doc) : Object.assign(doc, { createdAt: nowIso(), seq: Date.now() });
    }
    async function save(again){
      formError(box, "");
      var doc = collect();
      if (!doc) return;
      var id = t ? t.id : uid();
      state.last[kind] = { date: doc.date, projectId: doc.projectId, accountId: doc.accountId, careOf: doc.careOf, fundType: doc.fundType };
      savePrefs();
      var ok = await guarded(function(){ return put(COL.txns, id, doc); });
      if (!ok) return;
      if (again){
        toast("Saved " + money(doc.amount) + ". Add the next one.");
        ["#tx-amount", "#tx-desc", "#tx-ref", "#tx-party"].forEach(function(s){ var el = qs(s, box); if (el) el.value = ""; });
        qs("#tx-amount", box).dispatchEvent(new Event("input"));
        qs("#tx-amount", box).focus();
      } else { closeModal(); toast(t ? "Entry updated" : "Entry saved"); }
    }
    box.addEventListener("submit", function(ev){ ev.preventDefault(); save(false); });
    var again = qs("[data-again]", box);
    if (again) again.addEventListener("click", function(){ save(true); });
    armDelete(qs("[data-del]", box), async function(){
      if (await guarded(function(){ return remove(COL.txns, t.id); }, "Entry deleted")) closeModal();
    });
  }

  /* ---------- transfers ---------- */
  function openTransferModal(preset, t, accountId){
    if (!t && needsSetup()) return;
    var accts = sortedAccounts(), cash = accts.filter(function(a){ return a.type === "cash"; })[0], bank = accts.filter(function(a){ return a.type !== "cash"; })[0];
    var focusAcct = idx.account[accountId];
    var pid = (state.f.project && idx.project[state.f.project]) ? state.f.project : firstActiveProjectId();
    var d = t ? Object.assign({}, t) : { date: todayIso(), amount: "", amountExpr: "", projectId: pid, toProjectId: pid, accountId: "", toAccountId: "", description: "", ref: "", careOf: "" };
    if (!t){
      if (preset === "deposit"){ d.accountId = (cash || accts[0]).id; d.toAccountId = focusAcct && focusAcct.type !== "cash" ? focusAcct.id : (bank || accts[0]).id; d.description = "Cash deposited to bank"; }
      else if (preset === "withdraw"){ d.accountId = focusAcct && focusAcct.type !== "cash" ? focusAcct.id : (bank || accts[0]).id; d.toAccountId = (cash || accts[0]).id; d.description = "Cash withdrawn from bank"; }
      else {
        d.accountId = d.toAccountId = (focusAcct || cash || accts[0]).id;
        var other = sortedProjects().filter(function(p){ return p.id !== pid && p.status !== "completed"; })[0];
        d.toProjectId = other ? other.id : pid;
        d.description = "Loan to another project";
      }
    }
    var kindNow = t ? (t.projectId === t.toProjectId ? "account" : "project") : (preset === "between" ? "project" : "account");
    var html = modalHead(t ? "Edit transfer" : "Move money") + '<div class="modal-body">' +
      '<div class="seg" role="tablist"><button type="button" data-seg="account" class="' + (kindNow === "account" ? "on" : "") + '">Between accounts (deposit / withdraw)</button><button type="button" data-seg="project" class="' + (kindNow === "project" ? "on" : "") + '">Between projects (loan / repayment)</button></div>' +
      '<div class="field-row">' + field("tr-date", "Date", input("tr-date", d.date, 'type="date"')) +
        field("tr-amount", "Amount", input("tr-amount", d.amountExpr || d.amount, 'inputmode="decimal" autocomplete="off" autofocus') + '<div class="calc" id="tr-amount-calc"></div>') + "</div>" +
      '<div class="field-row">' + field("tr-from-p", "From project", '<select id="tr-from-p">' + options(projectOptions(), d.projectId) + "</select>") +
        field("tr-from-a", "From account", '<select id="tr-from-a">' + options(accountOptions(d.accountId, d.accountId), d.accountId) + "</select>") + "</div>" +
      '<div class="field-row">' + field("tr-to-p", "To project", '<select id="tr-to-p">' + options(projectOptions(), d.toProjectId) + "</select>") +
        field("tr-to-a", "To account", '<select id="tr-to-a">' + options(accountOptions(d.toAccountId, d.toAccountId), d.toAccountId) + "</select>") + "</div>" +
      '<div class="field-row">' + field("tr-desc", "Description", input("tr-desc", d.description, 'autocomplete="off"')) + field("tr-ref", "Ref.", input("tr-ref", d.ref, 'autocomplete="off"')) + "</div>" +
      field("tr-careof", "Care of", input("tr-careof", d.careOf, 'list="dl-careof" autocomplete="off" placeholder="Who made the deposit / withdrawal"')) +
      '<div class="flow-note" id="tr-note"></div><div class="form-error" hidden></div>' + datalist("dl-careof", suggestions().careOf) + "</div>" +
      '<div class="modal-foot">' + (t ? '<button type="button" class="btn btn-danger left w-only" data-del>Delete</button>' : "") +
      '<button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn btn-primary w-only">Save transfer</button></div>';
    var box = openModal(html, "wide");
    bindAmount(box, "#tr-amount", "#tr-amount-calc");
    var mode = kindNow;
    function sync(){
      qsa("[data-seg]", box).forEach(function(b){ b.classList.toggle("on", b.getAttribute("data-seg") === mode); });
      var toP = qs("#tr-to-p", box);
      if (mode === "account"){ toP.value = val(box, "#tr-from-p"); toP.disabled = true; }
      else toP.disabled = false;
      var amt = L.evalExpr(val(box, "#tr-amount"));
      qs("#tr-note", box).textContent = "Moves " + (amt > 0 ? money(amt) : "the amount") + " from " + projName(val(box, "#tr-from-p")) + " · " + acctName(val(box, "#tr-from-a")) +
        " to " + projName(toP.value) + " · " + acctName(val(box, "#tr-to-a")) + "." + (mode === "project" ? " It shows as outgoing for the first project and incoming for the second." : " Project totals don’t change.");
    }
    qsa("[data-seg]", box).forEach(function(b){ b.addEventListener("click", function(){
      mode = b.getAttribute("data-seg");
      var desc = qs("#tr-desc", box);
      if (mode === "project" && /^Cash (deposited|withdrawn)/.test(desc.value)) desc.value = "Loan to another project";
      if (mode === "account" && /^Loan to another project$/.test(desc.value)) desc.value = "Cash deposited to bank";
      sync();
    }); });
    ["#tr-from-p", "#tr-from-a", "#tr-to-p", "#tr-to-a", "#tr-amount"].forEach(function(s){ qs(s, box).addEventListener(s === "#tr-amount" ? "input" : "change", sync); });
    sync();
    box.addEventListener("submit", async function(ev){
      ev.preventDefault();
      formError(box, "");
      var raw = val(box, "#tr-amount"), amt = L.evalExpr(raw);
      var doc = { kind: "transfer", date: val(box, "#tr-date"), projectId: val(box, "#tr-from-p"), accountId: val(box, "#tr-from-a"),
        toProjectId: mode === "account" ? val(box, "#tr-from-p") : val(box, "#tr-to-p"), toAccountId: val(box, "#tr-to-a"),
        description: val(box, "#tr-desc"), ref: val(box, "#tr-ref"), careOf: val(box, "#tr-careof"),
        amount: L.round2(amt), amountExpr: L.isExpr(raw) ? cleanExpr(raw) : "", updatedAt: nowIso() };
      if (!doc.date) return formError(box, "Pick a date.");
      if (!(amt > 0)) return formError(box, "Enter an amount above zero.");
      if (doc.projectId === doc.toProjectId && doc.accountId === doc.toAccountId) return formError(box, "From and To are the same. Pick a different account" + (mode === "project" ? " or project." : "."));
      var full = t ? Object.assign(stripId(t), doc) : Object.assign(doc, { createdAt: nowIso(), seq: Date.now() });
      if (await guarded(function(){ return put(COL.txns, t ? t.id : uid(), full); }, t ? "Transfer updated" : "Transfer saved")) closeModal();
    });
    armDelete(qs("[data-del]", box), async function(){ if (await guarded(function(){ return remove(COL.txns, t.id); }, "Transfer deleted")) closeModal(); });
  }

  /* ---------- project ---------- */
  function openProjectModal(p){
    var d = p ? clone(p) : { name: "", client: "", location: "", status: "ongoing", notes: "", contracts: [] };
    var contracts = (d.contracts || []).map(function(c){ return Object.assign({}, c); });
    if (!p && !contracts.length) contracts.push({ id: uid(), name: "Main Contract", amount: "", retentionPct: state.settings.defaultRetentionPct });
    var html = modalHead(p ? "Edit project" : "New project") + '<div class="modal-body">' +
      field("pj-name", "Project name", input("pj-name", d.name, 'autocomplete="off" placeholder="e.g. Warehouse Renovation" autofocus')) +
      '<div class="field-row">' + field("pj-client", "Client", input("pj-client", d.client, 'autocomplete="off" placeholder="e.g. ABC Hardware"')) +
        field("pj-status", "Status", '<select id="pj-status">' + options(STATUSES, d.status || "ongoing") + "</select>") + "</div>" +
      field("pj-loc", "Location", input("pj-loc", d.location, 'autocomplete="off"')) +
      '<div class="field"><label>Contracts</label><div class="stack" id="pj-contracts" style="gap:8px"></div><div style="margin-top:8px"><button type="button" class="btn btn-sm" data-add-contract>+ Contract</button></div>' +
      '<div class="hint">Main contract, additional works, variation orders — each with its amount and retention %. Amounts accept arithmetic.</div></div>' +
      field("pj-notes", "Notes", '<textarea id="pj-notes">' + esc(d.notes || "") + "</textarea>") +
      '<div class="form-error" hidden></div></div>' +
      '<div class="modal-foot">' + (p ? '<button type="button" class="btn btn-danger left w-only" data-del>Delete</button>' : "") +
      '<button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn btn-primary w-only">Save project</button></div>';
    var box = openModal(html, "wide");
    function drawContracts(){
      qs("#pj-contracts", box).innerHTML = contracts.length ? contracts.map(function(c, i){
        return '<div class="contract-row" data-i="' + i + '">' +
          '<div class="field"><label for="ct-name-' + i + '">Name</label>' + input("ct-name-" + i, c.name, 'data-k="name" autocomplete="off"') + "</div>" +
          '<div class="field"><label for="ct-amt-' + i + '">Amount</label>' + input("ct-amt-" + i, c.amountExpr || c.amount, 'data-k="amount" inputmode="decimal" autocomplete="off"') + "</div>" +
          '<div class="field"><label for="ct-ret-' + i + '">Retention %</label>' + input("ct-ret-" + i, c.retentionPct == null ? 10 : c.retentionPct, 'data-k="retentionPct" inputmode="decimal"') + "</div>" +
          '<button type="button" class="icon-btn" data-rm="' + i + '" aria-label="Remove contract">×</button></div>';
      }).join("") : '<div class="faint">No contracts. Add one to track billing.</div>';
    }
    function readContracts(){
      qsa(".contract-row", box).forEach(function(row){
        var c = contracts[+row.getAttribute("data-i")];
        qsa("[data-k]", row).forEach(function(inp){
          var k = inp.getAttribute("data-k"), v = inp.value.trim();
          if (k === "amount"){ c.amount = L.round2(L.evalExpr(v) || 0); c.amountExpr = L.isExpr(v) ? cleanExpr(v) : ""; }
          else if (k === "retentionPct") c.retentionPct = v === "" ? 0 : Number(L.evalExpr(v)) || 0;
          else c.name = v;
        });
      });
    }
    drawContracts();
    qs("[data-add-contract]", box).addEventListener("click", function(){ readContracts(); contracts.push({ id: uid(), name: contracts.length ? "Additional Works " + contracts.length : "Main Contract", amount: "", retentionPct: state.settings.defaultRetentionPct }); drawContracts(); });
    qs("#pj-contracts", box).addEventListener("click", function(ev){
      var rm = ev.target.closest("[data-rm]");
      if (!rm) return;
      readContracts();
      var c = contracts[+rm.getAttribute("data-rm")];
      if (state.billings.some(function(b){ return b.contractId === c.id; })){ formError(box, "“" + c.name + "” has billings. Delete those under Billing first."); return; }
      contracts.splice(+rm.getAttribute("data-rm"), 1);
      drawContracts();
    });
    box.addEventListener("submit", async function(ev){
      ev.preventDefault();
      readContracts();
      var name = val(box, "#pj-name");
      if (!name) return formError(box, "Give the project a name.");
      if (state.projects.some(function(x){ return (!p || x.id !== p.id) && L.norm(x.name) === L.norm(name); })) return formError(box, "There’s already a project called “" + name + "”.");
      var doc = Object.assign(p ? stripId(p) : { createdAt: nowIso(), sortOrder: state.projects.length }, {
        name: name, client: val(box, "#pj-client"), location: val(box, "#pj-loc"), status: val(box, "#pj-status"), notes: val(box, "#pj-notes"),
        contracts: contracts.filter(function(c){ return c.name || c.amount; }).map(function(c){ return { id: c.id || uid(), name: c.name || "Contract", amount: L.round2(c.amount), amountExpr: c.amountExpr || "", retentionPct: Number(c.retentionPct) || 0 }; }),
        updatedAt: nowIso()
      });
      var id = p ? p.id : uid();
      if (await guarded(function(){ return put(COL.projects, id, doc); }, p ? "Project updated" : "Project added")){
        closeModal();
        if (!p){ state.focus.project = id; savePrefs(); }
      }
    });
    armDelete(qs("[data-del]", box), async function(){
      var used = state.txns.filter(function(t){ return t.projectId === p.id || t.toProjectId === p.id; }).length +
        state.billings.filter(function(b){ return b.projectId === p.id; }).length + state.budget.filter(function(b){ return b.projectId === p.id; }).length;
      if (used){ formError(box, "This project has " + used + " entries, billings or budget lines. Mark it Completed instead, or delete those first."); return; }
      if (await guarded(function(){ return remove(COL.projects, p.id); }, "Project deleted")) closeModal();
    });
  }

  /* ---------- account ---------- */
  function openAccountModal(a){
    var d = a ? a : { name: "", type: "bank", holder: "", reference: "", notes: "", archived: false };
    var html = modalHead(a ? "Edit account" : "New account") + '<div class="modal-body">' +
      '<div class="field-row">' + field("ac-name", "Account name", input("ac-name", d.name, 'autocomplete="off" placeholder="e.g. BDO Savings — Projects" autofocus')) +
        field("ac-type", "Type", '<select id="ac-type">' + options(ACCOUNT_TYPES, d.type) + "</select>") + "</div>" +
      '<div class="field-row">' + field("ac-holder", "Held by", input("ac-holder", d.holder, 'autocomplete="off" placeholder="e.g. Juan"')) +
        field("ac-ref", "Reference", input("ac-ref", d.reference, 'autocomplete="off" placeholder="e.g. BDO ••1234"'), "Optional. Avoid full account numbers.") + "</div>" +
      field("ac-notes", "Notes", '<textarea id="ac-notes">' + esc(d.notes || "") + "</textarea>") +
      '<label class="check' + (d.archived ? " on" : "") + '"><input type="checkbox" id="ac-arch"' + (d.archived ? " checked" : "") + "> Archived (hide from new entries)</label>" +
      '<div class="form-error" hidden></div></div>' +
      '<div class="modal-foot">' + (a ? '<button type="button" class="btn btn-danger left w-only" data-del>Delete</button>' : "") +
      '<button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn btn-primary w-only">Save account</button></div>';
    var box = openModal(html);
    box.addEventListener("submit", async function(ev){
      ev.preventDefault();
      var name = val(box, "#ac-name");
      if (!name) return formError(box, "Give the account a name.");
      var doc = Object.assign(a ? stripId(a) : { createdAt: nowIso(), sortOrder: state.accounts.length }, {
        name: name, type: val(box, "#ac-type"), holder: val(box, "#ac-holder"), reference: val(box, "#ac-ref"), notes: val(box, "#ac-notes"),
        archived: qs("#ac-arch", box).checked, updatedAt: nowIso()
      });
      if (await guarded(function(){ return put(COL.accounts, a ? a.id : uid(), doc); }, a ? "Account updated" : "Account added")) closeModal();
    });
    armDelete(qs("[data-del]", box), async function(){
      var used = state.txns.filter(function(t){ return t.accountId === a.id || t.toAccountId === a.id; }).length;
      if (used){ formError(box, used + " entries use this account. Archive it instead, or move those entries first."); return; }
      if (await guarded(function(){ return remove(COL.accounts, a.id); }, "Account deleted")) closeModal();
    });
  }

  /* ---------- billing ---------- */
  function openBillingModal(b, contractId, type){
    var p = b ? idx.project[b.projectId] : focusProject();
    if (!p) return;
    var contracts = p.contracts || [];
    var d = b ? Object.assign({}, b) : { type: type || "progress", contractId: contractId || (contracts[0] && contracts[0].id) || "", date: todayIso(),
      description: type === "retention" ? "Retention release" : "Progress Invoice", progressPct: "", gross: "", retentionPct: "", deductions: "", deductionsNote: "", amount: "" };
    var billingId = b ? b.id : uid();
    function contract(){ return contracts.filter(function(c){ return c.id === val(box, "#bl-contract"); })[0] || { amount: 0, retentionPct: state.settings.defaultRetentionPct }; }
    if (d.retentionPct === "" || d.retentionPct == null){ var c0 = contracts.filter(function(c){ return c.id === d.contractId; })[0]; d.retentionPct = c0 ? c0.retentionPct : state.settings.defaultRetentionPct; }
    var html = modalHead((b ? "Edit " : "New ") + "billing — " + p.name) + '<div class="modal-body">' +
      '<div class="seg"><button type="button" data-type="progress" class="' + (d.type !== "retention" ? "on" : "") + '">Progress billing</button><button type="button" data-type="retention" class="' + (d.type === "retention" ? "on" : "") + '">Retention release</button></div>' +
      '<div class="field-row">' + field("bl-contract", "Contract", '<select id="bl-contract">' + options(contracts.map(function(c){ return [c.id, c.name + " · " + money(c.amount)]; }), d.contractId) + "</select>") +
        field("bl-date", "Date", input("bl-date", d.date, 'type="date"')) + "</div>" +
      field("bl-desc", "Description", input("bl-desc", d.description, 'autocomplete="off"')) +
      '<div data-progress><div class="field-row">' + field("bl-pct", "% progress (this billing)", input("bl-pct", d.progressPct, 'inputmode="decimal" autocomplete="off" placeholder="e.g. 10.07"')) +
        field("bl-gross", "Gross amount", input("bl-gross", d.gross, 'inputmode="decimal" autocomplete="off"')) + "</div>" +
        '<div class="field-row three" style="margin-top:12px">' + field("bl-ret", "Retention %", input("bl-ret", d.retentionPct, 'inputmode="decimal"')) +
        field("bl-ded", "Other deductions", input("bl-ded", d.deductions, 'inputmode="decimal" autocomplete="off"')) +
        field("bl-dednote", "Deduction note", input("bl-dednote", d.deductionsNote, 'autocomplete="off" placeholder="e.g. Payroll assistance"')) + "</div></div>" +
      '<div data-retention>' + field("bl-amount", "Amount released", input("bl-amount", d.amount, 'inputmode="decimal" autocomplete="off"')) + "</div>" +
      '<div class="flow-note" id="bl-calc"></div>' +
      '<div class="field"><label>Payments received for this billing</label><div id="bl-pay"></div><div class="hint">Tick the incoming entries that paid this billing. Collected and outstanding update from these.</div></div>' +
      '<div class="form-error" hidden></div></div>' +
      '<div class="modal-foot">' + (b ? '<button type="button" class="btn btn-danger left w-only" data-del>Delete</button>' : "") +
      '<button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn btn-primary w-only">Save billing</button></div>';
    var box = openModal(html, "wide");
    var mode = d.type === "retention" ? "retention" : "progress";
    var linked = {};
    state.txns.forEach(function(t){ if (t.kind === "in" && t.billingId === billingId) linked[t.id] = true; });
    function current(){
      return { type: mode, gross: L.evalExpr(val(box, "#bl-gross")) || 0, retentionPct: Number(L.evalExpr(val(box, "#bl-ret"))) || 0,
        deductions: L.evalExpr(val(box, "#bl-ded")) || 0, amount: L.evalExpr(val(box, "#bl-amount")) || 0 };
    }
    function upd(){
      qs("[data-progress]", box).hidden = mode !== "progress";
      qs("[data-retention]", box).hidden = mode !== "retention";
      qsa("[data-type]", box).forEach(function(x){ x.classList.toggle("on", x.getAttribute("data-type") === mode); });
      var k = L.billingCalc(current()), got = 0;
      Object.keys(linked).forEach(function(id){ var t = state.txns.filter(function(x){ return x.id === id; })[0]; if (t) got += t.amount; });
      qs("#bl-calc", box).innerHTML = mode === "progress"
        ? "Gross " + money(k.gross) + " − retention " + money(k.retention) + (k.deductions ? " − deductions " + money(k.deductions) : "") + " = <b>net due " + money(k.net) + "</b> · collected " + money(got)
        : "Adds <b>" + money(k.net) + "</b> to net due and reduces retention held · collected " + money(got);
    }
    function drawPayments(){
      var bt = Date.parse(val(box, "#bl-date")) || Date.now();
      var cands = state.txns.filter(function(t){
        return t.kind === "in" && t.projectId === p.id && (linked[t.id] || (!t.billingId && Math.abs(Date.parse(t.date) - bt) <= 120 * 86400000));
      }).sort(function(x, y){ return cmp(y.date, x.date); });
      qs("#bl-pay", box).innerHTML = cands.length ? '<div class="check-list">' + cands.map(function(t){
        return '<label class="check' + (linked[t.id] ? " on" : "") + '"><input type="checkbox" data-pay="' + esc(t.id) + '"' + (linked[t.id] ? " checked" : "") + "> " + esc(fmtDay(t.date) + " · " + (t.party || t.description || "Incoming") + " · " + money(t.amount)) + "</label>";
      }).join("") + "</div>" : '<div class="faint">No unlinked incoming entries for this project within 120 days of this date.</div>';
    }
    box.addEventListener("change", function(ev){
      var cb = ev.target.closest("[data-pay]");
      if (cb){ if (cb.checked) linked[cb.getAttribute("data-pay")] = true; else delete linked[cb.getAttribute("data-pay")]; cb.parentNode.classList.toggle("on", cb.checked); upd(); }
      if (ev.target.id === "bl-contract"){ qs("#bl-ret", box).value = contract().retentionPct == null ? 10 : contract().retentionPct; upd(); }
      if (ev.target.id === "bl-date") drawPayments();
    });
    box.addEventListener("input", function(ev){
      var c = contract();
      if (ev.target.id === "bl-pct" && c.amount){ var pc = L.evalExpr(ev.target.value); if (!isNaN(pc)) qs("#bl-gross", box).value = L.round2(c.amount * pc / 100); }
      if (ev.target.id === "bl-gross" && c.amount){ var g = L.evalExpr(ev.target.value); if (!isNaN(g)) qs("#bl-pct", box).value = Math.round(g / c.amount * 1000000) / 10000; }
      upd();
    });
    qsa("[data-type]", box).forEach(function(x){ x.addEventListener("click", function(){
      mode = x.getAttribute("data-type");
      var desc = qs("#bl-desc", box);
      if (mode === "retention" && /^Progress Invoice$/.test(desc.value)) desc.value = "Retention release";
      if (mode === "progress" && /^Retention release$/.test(desc.value)) desc.value = "Progress Invoice";
      upd();
    }); });
    drawPayments();
    upd();
    box.addEventListener("submit", async function(ev){
      ev.preventDefault();
      formError(box, "");
      var cur = current();
      if (!val(box, "#bl-date")) return formError(box, "Pick a date.");
      if (mode === "progress" && !(cur.gross > 0)) return formError(box, "Enter the gross amount or the % progress.");
      if (mode === "retention" && !(cur.amount > 0)) return formError(box, "Enter the amount released.");
      var pct = L.evalExpr(val(box, "#bl-pct"));
      var doc = Object.assign(b ? stripId(b) : { createdAt: nowIso() }, {
        projectId: p.id, contractId: val(box, "#bl-contract"), type: mode, date: val(box, "#bl-date"), description: val(box, "#bl-desc"),
        progressPct: mode === "progress" && !isNaN(pct) ? pct : null, gross: mode === "progress" ? L.round2(cur.gross) : 0,
        retentionPct: cur.retentionPct, deductions: mode === "progress" ? L.round2(cur.deductions) : 0, deductionsNote: mode === "progress" ? val(box, "#bl-dednote") : "",
        amount: mode === "retention" ? L.round2(cur.amount) : 0, updatedAt: nowIso()
      });
      modalBusy = true;
      var ok = await guarded(async function(){
        await put(COL.billings, billingId, doc);
        var changes = state.txns.filter(function(t){ return t.kind === "in" && ((t.billingId === billingId) !== !!linked[t.id]); });
        for (var i = 0; i < changes.length; i++) await patch(COL.txns, changes[i].id, { billingId: linked[changes[i].id] ? billingId : "", updatedAt: nowIso() });
      }, b ? "Billing updated" : "Billing added");
      modalBusy = false;
      if (ok) closeModal();
    });
    armDelete(qs("[data-del]", box), async function(){
      modalBusy = true;
      var ok = await guarded(async function(){
        var paid = state.txns.filter(function(t){ return t.billingId === b.id; });
        for (var i = 0; i < paid.length; i++) await patch(COL.txns, paid[i].id, { billingId: "" });
        await remove(COL.billings, b.id);
      }, "Billing deleted");
      modalBusy = false;
      if (ok) closeModal();
    });
  }

  /* ---------- budget line ---------- */
  function openBudgetModal(l){
    var p = l ? idx.project[l.projectId] : focusProject();
    if (!p) return;
    var d = l ? clone(l) : { name: "", allowance: "", allowanceExpr: "", match: { careOf: [], fundTypes: [] }, notes: "" };
    var careOf = (d.match && d.match.careOf || []).slice(), funds = (d.match && d.match.fundTypes || []).slice();
    var names = {};
    state.txns.forEach(function(t){ if (t.projectId === p.id && t.careOf) names[t.careOf] = 1; });
    var html = modalHead((l ? "Edit" : "New") + " budget line — " + p.name) + '<div class="modal-body">' +
      '<div class="field-row">' + field("bg-name", "Line name", input("bg-name", d.name, 'autocomplete="off" placeholder="e.g. Project Manager" autofocus')) +
        field("bg-allow", "Allowance", input("bg-allow", d.allowanceExpr || d.allowance, 'inputmode="decimal" autocomplete="off" placeholder="e.g. 30000+15000"') + '<div class="calc" id="bg-allow-calc"></div>') + "</div>" +
      '<div class="field"><label for="bg-care-in">Counts entries with Care of</label><div class="chips" id="bg-care" style="margin-bottom:6px"></div>' +
        '<div class="btn-row"><input class="search" id="bg-care-in" list="dl-bg-care" autocomplete="off" placeholder="Add a name, e.g. Juan Dela Cruz" style="flex:1;min-width:0"><button type="button" class="btn btn-sm" data-add-care>Add</button></div>' +
        datalist("dl-bg-care", Object.keys(names).sort()) + '<div class="hint">Leave empty to count anyone.</div></div>' +
      '<div class="field"><label>And fund type</label><div class="check-list" id="bg-funds"></div><div class="hint">Leave all unticked to count any fund type.</div></div>' +
      field("bg-notes", "Notes", input("bg-notes", d.notes, 'autocomplete="off"')) +
      '<div class="flow-note" id="bg-preview"></div><div class="form-error" hidden></div></div>' +
      '<div class="modal-foot">' + (l ? '<button type="button" class="btn btn-danger left w-only" data-del>Delete</button>' : "") +
      '<button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn btn-primary w-only">Save line</button></div>';
    var box = openModal(html, "wide");
    bindAmount(box, "#bg-allow", "#bg-allow-calc");
    function draw(){
      qs("#bg-care", box).innerHTML = careOf.length ? careOf.map(function(c, i){ return '<span class="chip active" style="cursor:default">' + esc(c) + ' <button type="button" data-rm-care="' + i + '" style="border:0;background:none;color:inherit;cursor:pointer;padding:0" aria-label="Remove ' + esc(c) + '">×</button></span>'; }).join("") : '<span class="faint">Anyone</span>';
      qs("#bg-funds", box).innerHTML = fundTypeList().map(function(f){ var on = funds.map(L.norm).indexOf(L.norm(f)) >= 0; return '<label class="check' + (on ? " on" : "") + '"><input type="checkbox" data-fund="' + esc(f) + '"' + (on ? " checked" : "") + "> " + esc(f) + "</label>"; }).join("");
      var probe = { projectId: p.id, match: { careOf: careOf, fundTypes: funds } };
      var hits = state.txns.filter(function(t){ return L.budgetMatches(probe, t); });
      qs("#bg-preview", box).textContent = careOf.length || funds.length
        ? "Counts " + hits.length + " entr" + (hits.length === 1 ? "y" : "ies") + " so far, " + money(sum(hits, function(t){ return t.amount; })) + " spent."
        : "No rule yet: pick a Care of name, a fund type, or both.";
    }
    function addCare(){
      var el = qs("#bg-care-in", box), v = el.value.trim();
      if (v && careOf.map(L.norm).indexOf(L.norm(v)) < 0) careOf.push(v);
      el.value = ""; draw(); el.focus();
    }
    qs("[data-add-care]", box).addEventListener("click", addCare);
    qs("#bg-care-in", box).addEventListener("keydown", function(ev){ if (ev.key === "Enter"){ ev.preventDefault(); addCare(); } });
    box.addEventListener("click", function(ev){ var rm = ev.target.closest("[data-rm-care]"); if (rm){ careOf.splice(+rm.getAttribute("data-rm-care"), 1); draw(); } });
    box.addEventListener("change", function(ev){
      var cb = ev.target.closest("[data-fund]");
      if (!cb) return;
      var f = cb.getAttribute("data-fund");
      funds = funds.filter(function(x){ return L.norm(x) !== L.norm(f); });
      if (cb.checked) funds.push(f);
      draw();
    });
    draw();
    box.addEventListener("submit", async function(ev){
      ev.preventDefault();
      if (qs("#bg-care-in", box).value.trim()) addCare();
      var name = val(box, "#bg-name"), raw = val(box, "#bg-allow"), allow = raw ? L.evalExpr(raw) : 0;
      if (!name) return formError(box, "Name the line.");
      if (isNaN(allow)) return formError(box, "The allowance isn’t a number.");
      var doc = Object.assign(l ? stripId(l) : { createdAt: nowIso(), projectId: p.id, sortOrder: state.budget.filter(function(x){ return x.projectId === p.id; }).length }, {
        name: name, allowance: L.round2(allow), allowanceExpr: L.isExpr(raw) ? cleanExpr(raw) : "", match: { careOf: careOf, fundTypes: funds }, notes: val(box, "#bg-notes"), updatedAt: nowIso()
      });
      if (await guarded(function(){ return put(COL.budget, l ? l.id : uid(), doc); }, l ? "Budget line updated" : "Budget line added")) closeModal();
    });
    armDelete(qs("[data-del]", box), async function(){ if (await guarded(function(){ return remove(COL.budget, l.id); }, "Budget line deleted")) closeModal(); });
  }
  function openDrilldown(lineId){
    var p = focusProject(), l = state.budget.filter(function(x){ return x.id === lineId; })[0];
    var outs = state.txns.filter(function(t){ return t.kind === "out" && t.projectId === p.id; });
    var lines = state.budget.filter(function(x){ return x.projectId === p.id; });
    var hits = l ? outs.filter(function(t){ return L.budgetMatches(l, t); }) : outs.filter(function(t){ return !lines.some(function(x){ return L.budgetMatches(x, t); }); });
    hits.sort(txnSort).reverse();
    var html = modalHead(l ? l.name : "Not in any budget line") + '<div class="modal-body"><div class="table-wrap"><table class="mini-table"><thead><tr><th>Date</th><th>Care of</th><th>Fund</th><th>Description</th><th class="num">Amount</th></tr></thead><tbody>' +
      (hits.length ? hits.map(function(t){ return '<tr class="click" data-edit="' + esc(t.id) + '"><td class="cell-nowrap">' + fmtDate(t.date) + "</td><td>" + esc(t.careOf) + "</td><td>" + esc(t.fundType) + "</td><td>" + esc(t.description) + '</td><td class="num">' + money(t.amount) + "</td></tr>"; }).join("") : '<tr><td colspan="5" class="muted">No entries.</td></tr>') +
      '</tbody><tfoot><tr><td colspan="4">' + hits.length + ' entries</td><td class="num">' + money(sum(hits, function(t){ return t.amount; })) + "</td></tr></tfoot></table></div></div>" +
      '<div class="modal-foot"><button type="button" class="btn" data-close>Close</button></div>';
    var box = openModal(html, "wide", true);
    box.addEventListener("click", function(ev){ var r = ev.target.closest("[data-edit]"); if (r){ var t = state.txns.filter(function(x){ return x.id === r.getAttribute("data-edit"); })[0]; if (t) openTxnModal(t.kind, t); } });
  }

  /* ---------- statement check (bank / e-wallet) ---------- */
  function openStatementModal(a){
    var html = modalHead("Check " + a.name + " against its statement") + '<div class="modal-body">' +
      '<p class="muted" style="margin:0">Enter the balance printed on your passbook, statement or online banking for a date. The difference shows anything not yet logged.</p>' +
      '<div class="field-row">' + field("sm-date", "Statement date", input("sm-date", a.stmtDate || todayIso(), 'type="date"')) +
        field("sm-bal", "Statement balance", input("sm-bal", a.stmtBalance == null ? "" : a.stmtBalance, 'inputmode="decimal" autocomplete="off" autofocus')) + "</div>" +
      '<div class="count-result"><div><div class="l">Books say</div><div class="v" id="sm-book"></div></div><div><div class="l">Statement</div><div class="v" id="sm-stmt"></div></div><div><div class="l">Difference</div><div class="v" id="sm-diff"></div></div></div>' +
      '<div class="form-error" hidden></div></div>' +
      '<div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn btn-primary w-only">Save check</button></div>';
    var box = openModal(html);
    function upd(){
      var book = accountBalanceOn(a.id, val(box, "#sm-date")), st = L.evalExpr(val(box, "#sm-bal"));
      qs("#sm-book", box).textContent = money(book);
      qs("#sm-stmt", box).textContent = isNaN(st) ? "—" : money(st);
      qs("#sm-diff", box).innerHTML = isNaN(st) ? "—" : (L.round2(st - book) === 0 ? '<span class="ok">Matches</span>' : moneyHtml(st - book));
    }
    box.addEventListener("input", upd); box.addEventListener("change", upd); upd();
    box.addEventListener("submit", async function(ev){
      ev.preventDefault();
      var st = L.evalExpr(val(box, "#sm-bal"));
      if (isNaN(st)) return formError(box, "Enter the statement balance.");
      if (await guarded(function(){ return patch(COL.accounts, a.id, { stmtDate: val(box, "#sm-date"), stmtBalance: L.round2(st), updatedAt: nowIso() }); }, "Statement check saved")) closeModal();
    });
  }

  /* ---------- cash count ---------- */
  function openCountModal(a, existing){
    var c = existing || { date: todayIso(), counts: {}, note: "" };
    var html = modalHead("Count cash — " + a.name) + '<div class="modal-body">' +
      '<div class="field-row">' + field("cc-date", "Date", input("cc-date", c.date, 'type="date"')) + field("cc-note", "Note", input("cc-note", c.note, 'autocomplete="off" placeholder="e.g. Before Saturday payroll"')) + "</div>" +
      '<div class="denoms">' + DENOMS.map(function(dn){
        return '<label class="denom"><span class="face">' + sym() + (dn.v < 1 ? "0.25" : dn.v) + "<small>" + dn.kind + "</small></span>" +
          '<input inputmode="numeric" data-denom="' + dn.key + '" value="' + esc(c.counts[dn.key] || "") + '" placeholder="0" aria-label="' + dn.kind + " " + dn.v + ' count"></label>';
      }).join("") + "</div>" +
      '<div class="count-result"><div><div class="l">Counted</div><div class="v" id="cc-total"></div></div><div><div class="l">Books say</div><div class="v" id="cc-book"></div></div><div><div class="l">Result</div><div class="v" id="cc-diff"></div></div></div>' +
      '<div class="form-error" hidden></div></div>' +
      '<div class="modal-foot">' + (existing ? '<button type="button" class="btn btn-danger left w-only" data-del>Delete</button>' : "") +
      '<button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn btn-primary w-only">Save count</button></div>';
    var box = openModal(html, "wide");
    function read(){
      var counts = {}, total = 0;
      qsa("[data-denom]", box).forEach(function(inp){
        var n = Math.max(0, Math.floor(Number(inp.value) || 0)), dn = DENOMS.filter(function(x){ return x.key === inp.getAttribute("data-denom"); })[0];
        if (n){ counts[dn.key] = n; total += n * dn.v; }
      });
      return { counts: counts, total: L.round2(total), book: L.round2(accountBalanceOn(a.id, val(box, "#cc-date"))) };
    }
    function upd(){
      var r = read(), dd = L.round2(r.total - r.book);
      qs("#cc-total", box).textContent = money(r.total);
      qs("#cc-book", box).textContent = money(r.book);
      qs("#cc-diff", box).innerHTML = dd === 0 ? '<span class="ok">Balanced</span>' : dd > 0 ? "Over " + money(dd) : '<span class="neg">Short ' + money(-dd) + "</span>";
    }
    box.addEventListener("input", upd); box.addEventListener("change", upd); upd();
    box.addEventListener("submit", async function(ev){
      ev.preventDefault();
      var r = read();
      var doc = Object.assign(existing ? stripId(existing) : { createdAt: nowIso(), accountId: a.id }, { date: val(box, "#cc-date"), note: val(box, "#cc-note"), counts: r.counts, total: r.total, book: r.book, updatedAt: nowIso() });
      if (await guarded(function(){ return put(COL.counts, existing ? existing.id : uid(), doc); }, "Cash count saved: " + overShort(r.total - r.book))) closeModal();
    });
    armDelete(qs("[data-del]", box), async function(){ if (await guarded(function(){ return remove(COL.counts, existing.id); }, "Count deleted")) closeModal(); });
  }

  /* ============================= import ============================= */
  var xlsxPromise = null;
  function loadXlsx(){
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (xlsxPromise) return xlsxPromise;
    xlsxPromise = new Promise(function(resolve, reject){
      var s = document.createElement("script");
      s.src = XLSX_SRC;
      s.onload = function(){ window.XLSX ? resolve(window.XLSX) : reject(new Error("Excel reader didn’t start")); };
      s.onerror = function(){ xlsxPromise = null; reject(new Error("Couldn’t load the Excel reader. Check your connection and try again.")); };
      document.head.appendChild(s);
    });
    return xlsxPromise;
  }
  async function startImport(fileList){
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var box = openModal(modalHead("Import from Excel") + '<div class="modal-body"><p class="muted">Reading ' + files.length + " workbook" + (files.length === 1 ? "" : "s") + "…</p></div>", "xwide");
    var X;
    try { X = await loadXlsx(); }
    catch (e){ qs(".modal-body", box).innerHTML = '<p class="form-error">' + esc(e.message) + '</p>'; return; }
    var parsed = [];
    for (var i = 0; i < files.length; i++){
      try {
        var buf = await files[i].arrayBuffer();
        parsed.push(L.parseWorkbook(X, X.read(buf, { type: "array", cellFormula: true }), files[i].name));
      } catch (e){ parsed.push({ kind: "unknown", fileName: files[i].name, warnings: ["Couldn’t read this file: " + errText(e)] }); }
    }
    var imp = { parsed: parsed, batchId: uid(), targets: {}, cashId: "", bankId: "" };
    imp.sources = L.importSources(parsed, state.projects);
    imp.sources.forEach(function(s){ imp.targets[s.key] = s.existingId || "new"; });
    var cashAcct = sortedAccounts().filter(function(a){ return a.type === "cash"; })[0], bankAcct = sortedAccounts().filter(function(a){ return a.type === "bank"; })[0];
    imp.cashId = cashAcct ? cashAcct.id : ""; imp.bankId = bankAcct ? bankAcct.id : "";
    renderImportPreview(box, imp);
  }
  function renderImportPreview(box, imp){
    var plan = L.buildImportPlan(imp.parsed, { existingProjects: state.projects, existingAccounts: state.accounts, cashAccountId: imp.cashId || null, bankAccountId: imp.bankId || null,
      targets: imp.targets, fundTypes: state.settings.fundTypes, uid: uid, now: nowIso(), batchId: imp.batchId });
    imp.plan = plan;
    var files = imp.parsed.map(function(p){
      var what = p.kind === "project" ? "Project workbook · " + p.incoming.length + " incoming, " + p.outgoing.length + " outgoing, " + p.contracts.length + " contract" + (p.contracts.length === 1 ? "" : "s") + ", " + p.budget.length + " budget lines"
        : p.kind === "bank" ? "Bank workbook · " + p.deposits.length + " deposits, " + p.withdrawals.length + " withdrawals across " + p.projects.length + " projects" : "Not recognised";
      var dup = state.imports.some(function(im){ return (im.files || []).indexOf(p.fileName) >= 0; });
      return '<div class="file-item"><div style="flex:1;min-width:0"><div class="name">' + esc(p.fileName) + '</div><div class="meta">' + esc(what) + "</div>" +
        (dup ? '<div class="form-error">Already imported once. Importing again adds duplicate entries; undo the earlier import under Setup first.</div>' : "") + "</div>" +
        '<span class="pill ' + (p.kind === "unknown" ? "pill-bad" : "pill-good") + '">' + (p.kind === "unknown" ? "Skipped" : "Read") + "</span></div>";
    }).join("");
    var targetOpts = function(s){
      return [["new", "New project “" + s.name + "”"]].concat(sortedProjects().map(function(p){ return [p.id, "Add to " + p.name]; }), [["skip", "Don’t import"]]);
    };
    var mapping = imp.sources.length ? '<table class="mini-table"><thead><tr><th>Found</th><th>From</th><th>Import as</th></tr></thead><tbody>' + imp.sources.map(function(s){
      return "<tr><td><b>" + esc(s.name) + "</b>" + (s.bankName && s.file && L.norm(s.bankName) !== L.norm(s.name) ? '<div class="faint">“' + esc(s.bankName) + "” in the bank workbook</div>" : "") + "</td><td>" + esc(s.file ? "Project workbook" + (s.bankName ? " + bank" : "") : "Bank workbook only") + "</td>" +
        '<td><select class="select" data-target="' + esc(s.key) + '">' + options(targetOpts(s), imp.targets[s.key]) + "</select></td></tr>";
    }).join("") + "</tbody></table>" : '<p class="muted">No projects found in these files.</p>';
    var cashOpts = [["", "Create “Cash on hand”"]].concat(sortedAccounts().filter(function(a){ return a.type === "cash"; }).map(function(a){ return [a.id, a.name]; }));
    var bankOpts = [["", "Create “Bank”"]].concat(sortedAccounts().filter(function(a){ return a.type !== "cash"; }).map(function(a){ return [a.id, a.name]; }));
    var hasBank = imp.parsed.some(function(p){ return p.kind === "bank"; });
    var summary = plan.summary.length ? '<div class="table-wrap"><table class="mini-table"><thead><tr><th>Project</th><th class="num">Incoming</th><th class="num">Outgoing</th><th class="num">Via bank</th><th class="num">Cash↔bank moves</th><th class="num">Billings</th><th class="num">Budget lines</th><th class="num">Cash</th><th class="num">Bank</th></tr></thead><tbody>' +
      plan.summary.map(function(s){
        var check = s.expectedBank == null ? "" : L.sameMoney(s.expectedBank, s.balances.bank) ? '<div class="ok" style="font-size:11.5px">✓ matches bank workbook</div>' : '<div class="neg" style="font-size:11.5px">bank workbook says ' + money(s.expectedBank) + "</div>";
        return "<tr><td><b>" + esc(s.name) + "</b><div class=\"faint\">" + (s.target === "new" ? "New project" : "Existing project") + "</div></td>" +
          '<td class="num">' + s.incoming.n + "<div class=\"faint\">" + money(s.incoming.total) + '</div></td><td class="num">' + s.outgoing.n + "<div class=\"faint\">" + money(s.outgoing.total) + "</div></td>" +
          '<td class="num">' + s.bankRows + '</td><td class="num">' + (s.cashToBank + s.bankToCash) + '</td><td class="num">' + s.billings + (s.billings ? '<div class="faint">' + s.linkedBillings + " linked</div>" : "") + '</td><td class="num">' + s.budgetLines + "</td>" +
          '<td class="num">' + moneyHtml(s.balances.cash) + '</td><td class="num">' + moneyHtml(s.balances.bank) + check + "</td></tr>";
      }).join("") + "</tbody></table></div>" : "";
    var total = plan.txns.length + plan.billings.length + plan.budget.length;
    var warn = plan.warnings.length ? '<details><summary class="muted">' + plan.warnings.length + " note" + (plan.warnings.length === 1 ? "" : "s") + " from the files</summary><ul>" + plan.warnings.slice(0, 40).map(function(w){ return "<li>" + esc(w) + "</li>"; }).join("") + "</ul></details>" : "";
    var body = '<div class="file-list">' + files + "</div>" +
      '<div class="field"><label>Projects</label>' + mapping + "</div>" +
      '<div class="field-row">' + field("im-cash", "Cash entries go to", '<select id="im-cash">' + options(cashOpts, imp.cashId) + "</select>") +
        field("im-bank", "Bank entries go to", '<select id="im-bank"' + (hasBank ? "" : " disabled") + ">" + options(bankOpts, imp.bankId) + "</select>", hasBank ? "" : "Add “Projects On Going Bank Accounts.xlsx” to tag entries that went through the bank.") + "</div>" +
      '<div class="field"><label>What gets saved</label>' + (summary || '<p class="muted">Nothing to import.</p>') +
      '<div class="hint">Via bank = entries matched to a bank deposit or withdrawal on the same date. Remaining bank lines become cash ↔ bank transfers, so each project’s bank balance equals the bank workbook. Amounts are rounded to the centavo.</div></div>' + warn +
      '<div data-progress hidden><div class="progress-bar"><span></span></div><div class="muted" style="font-size:12.5px;margin-top:6px" data-progress-text></div></div><div class="form-error" hidden></div>';
    box.innerHTML = modalHead("Import from Excel") + '<div class="modal-body">' + body + "</div>" +
      '<div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn btn-primary w-only"' + (total ? "" : " disabled") + ">Import " + total + " records</button></div>";
    qsa("[data-close]", box).forEach(function(b){ b.addEventListener("click", function(){ if (!modalBusy) closeModal(); }); });
    qsa("[data-target]", box).forEach(function(sel){ sel.addEventListener("change", function(){ imp.targets[sel.getAttribute("data-target")] = sel.value; renderImportPreview(box, imp); }); });
    qs("#im-cash", box).addEventListener("change", function(ev){ imp.cashId = ev.target.value; renderImportPreview(box, imp); });
    qs("#im-bank", box).addEventListener("change", function(ev){ imp.bankId = ev.target.value; renderImportPreview(box, imp); });
    box.onsubmit = function(ev){ ev.preventDefault(); runImport(box, imp); };
  }
  async function runImport(box, imp){
    var plan = imp.plan, now = nowIso();
    var ops = [];
    var newFunds = plan.fundTypes.length !== state.settings.fundTypes.length;
    if (newFunds || !state.loaded.settings) ops.push({ type: "set", col: COL.settings, id: "app", data: Object.assign({}, state.settings, { fundTypes: plan.fundTypes }) });
    plan.accounts.forEach(function(a){ ops.push({ type: "set", col: COL.accounts, id: a.id, data: stripId(a) }); });
    plan.projects.forEach(function(p){ ops.push({ type: "set", col: COL.projects, id: p.id, data: stripId(p) }); });
    plan.projectUpdates.forEach(function(u){ ops.push({ type: "update", col: COL.projects, id: u.id, data: u.patch }); });
    plan.billings.forEach(function(b){ ops.push({ type: "set", col: COL.billings, id: b.id, data: stripId(b) }); });
    plan.budget.forEach(function(b){ ops.push({ type: "set", col: COL.budget, id: b.id, data: stripId(b) }); });
    plan.txns.forEach(function(t){ ops.push({ type: "set", col: COL.txns, id: t.id, data: stripId(t) }); });
    ops.push({ type: "set", col: COL.imports, id: imp.batchId, data: {
      date: now, files: imp.parsed.filter(function(p){ return p.kind !== "unknown"; }).map(function(p){ return p.fileName; }),
      counts: { txns: plan.txns.length, billings: plan.billings.length, budget: plan.budget.length, projects: plan.projects.length, accounts: plan.accounts.length },
      createdProjectIds: plan.projects.map(function(p){ return p.id; }), createdAccountIds: plan.accounts.map(function(a){ return a.id; }),
      summary: plan.summary.map(function(s){ return { name: s.name, incoming: s.incoming, outgoing: s.outgoing, balances: s.balances, expectedBank: s.expectedBank }; })
    } });
    modalBusy = true;
    qsa("select,button", box).forEach(function(el){ el.disabled = true; });
    qs("[data-progress]", box).hidden = false;
    var bar = qs(".progress-bar span", box), txt = qs("[data-progress-text]", box);
    var failed = await bulk(ops, function(done, total){ bar.style.width = Math.round(done / total * 100) + "%"; txt.textContent = "Saved " + done + " of " + total + "…"; });
    modalBusy = false;
    if (failed.length){
      formError(box, failed.length + " of " + ops.length + " records didn’t save (" + errText(failed[0].error) + "). Undo this import under Setup and try again.");
      qsa("[data-close]", box).forEach(function(b){ b.disabled = false; });
      return;
    }
    closeModal();
    toast("Imported " + plan.txns.length + " entries, " + plan.billings.length + " billings and " + plan.budget.length + " budget lines");
    setView("overview");
  }
  function confirmBox(title, bodyHtml, yesLabel, danger, onYes){
    var box = openModal(modalHead(title) + '<div class="modal-body">' + bodyHtml + '<div data-progress hidden><div class="progress-bar"><span></span></div></div><div class="form-error" hidden></div></div>' +
      '<div class="modal-foot"><button type="button" class="btn" data-close>Cancel</button><button type="submit" class="btn ' + (danger ? "btn-danger armed" : "btn-primary") + '">' + esc(yesLabel) + "</button></div>", "", true);
    box.addEventListener("submit", function(ev){ ev.preventDefault(); onYes(box); });
    return box;
  }
  function removeImport(id){
    var im = state.imports.filter(function(x){ return x.id === id; })[0];
    if (!im) return;
    var txns = state.txns.filter(function(t){ return t.importBatch === id; }), bills = state.billings.filter(function(b){ return b.importBatch === id; }), lines = state.budget.filter(function(b){ return b.importBatch === id; });
    confirmBox("Undo import", '<p style="margin:0">This deletes the ' + txns.length + " entries, " + bills.length + " billings and " + lines.length + " budget lines added by the import of " + esc((im.files || []).join(", ")) +
      ". Projects and accounts it created are removed too if nothing else uses them. Entries you added yourself stay.</p>", "Delete imported records", true, async function(box){
      var ops = [];
      txns.forEach(function(t){ ops.push({ type: "delete", col: COL.txns, id: t.id }); });
      bills.forEach(function(b){ ops.push({ type: "delete", col: COL.billings, id: b.id }); });
      lines.forEach(function(b){ ops.push({ type: "delete", col: COL.budget, id: b.id }); });
      var keepTx = state.txns.filter(function(t){ return t.importBatch !== id; });
      (im.createdProjectIds || []).forEach(function(pid){
        var used = keepTx.some(function(t){ return t.projectId === pid || t.toProjectId === pid; }) || state.billings.some(function(b){ return b.projectId === pid && b.importBatch !== id; }) || state.budget.some(function(b){ return b.projectId === pid && b.importBatch !== id; });
        if (!used && idx.project[pid]) ops.push({ type: "delete", col: COL.projects, id: pid });
      });
      (im.createdAccountIds || []).forEach(function(aid){
        if (!keepTx.some(function(t){ return t.accountId === aid || t.toAccountId === aid; }) && idx.account[aid]) ops.push({ type: "delete", col: COL.accounts, id: aid });
      });
      ops.push({ type: "delete", col: COL.imports, id: id });
      modalBusy = true;
      qsa("button", box).forEach(function(b){ b.disabled = true; });
      qs("[data-progress]", box).hidden = false;
      var bar = qs(".progress-bar span", box);
      var failed = await bulk(ops, function(d, t){ bar.style.width = Math.round(d / t * 100) + "%"; });
      modalBusy = false;
      if (failed.length){ formError(box, failed.length + " records couldn’t be deleted. Try again."); qsa("button", box).forEach(function(b){ b.disabled = false; }); return; }
      closeModal();
      toast("Import undone");
    });
  }

  /* ============================= export & backup ============================= */
  async function offerFile(filename, data){
    if (state.mode === "claude"){
      var dl = null;
      try { dl = await window.claude.use("downloads"); } catch (e){ dl = null; }
      if (!dl){ toast("Downloads aren’t available in this view.", true); return; }
      try { await dl.save({ filename: filename, data: data }); toast("Saved " + filename); }
      catch (e){ if (e && e.code !== "declined") toast("Couldn’t save the file: " + errText(e), true); }
      return;
    }
    var blob = data instanceof Blob ? data : new Blob([data]);
    var url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function(){ URL.revokeObjectURL(url); a.remove(); }, 1500);
  }
  function stamp(){ return todayIso(); }
  function csvCell(v){ var s = v == null ? "" : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function exportCsv(kind){
    var rows = logRows(kind).slice().sort(function(a, b){ return a.no - b.no; });
    var inc = kind === "in";
    var head = inc ? ["No.", "Date", "Project", "Account", "Received From", "Care of", "Purpose/Description", "Ref.", "Amount", "Transfer"]
                   : ["No.", "Date", "Project", "Account", "Care of", "Fund Type", "Purpose/Description", "Ref.", "Amount", "Transfer"];
    var lines = [head.join(",")].concat(rows.map(function(r){
      var t = r.t;
      var cells = inc ? [r.no, t.date, projName(r.pid), acctName(r.aid), r.transfer ? projName(r.other) : t.party, t.careOf, t.description, t.ref, L.round2(t.amount).toFixed(2), r.transfer ? "yes" : ""]
                      : [r.no, t.date, projName(r.pid), acctName(r.aid), t.careOf, r.transfer ? "Transfer to " + projName(r.other) : t.fundType, t.description, t.ref, L.round2(t.amount).toFixed(2), r.transfer ? "yes" : ""];
      return cells.map(csvCell).join(",");
    }));
    var scope = state.f.project ? projName(state.f.project) : "All projects";
    offerFile((inc ? "Incoming" : "Outgoing") + " - " + scope + " - " + stamp() + ".csv", "﻿" + lines.join("\r\n"));
  }
  async function exportXlsx(){
    var X;
    try { X = await loadXlsx(); } catch (e){ toast(e.message, true); return; }
    var b = balances(), accts = sortedAccounts(true), projs = sortedProjects();
    var wb = X.utils.book_new();
    function sheet(name, aoa, widths){
      var ws = X.utils.aoa_to_sheet(aoa);
      ws["!cols"] = (widths || []).map(function(w){ return { wch: w }; });
      X.utils.book_append_sheet(wb, ws, name);
    }
    sheet("Funds by Project", [["Project", "Status", "Received", "Spent", "Moved in", "Moved out"].concat(accts.map(function(a){ return a.name; }), ["Balance"])].concat(projs.map(function(p){
      var bp = b.byProject[p.id] || {}, pa = b.byProjectAccount[p.id] || {};
      return [p.name, statusLabel(p.status), L.round2(bp.received || 0), L.round2(bp.spent || 0), L.round2(bp.transferIn || 0), L.round2(bp.transferOut || 0)].concat(accts.map(function(a){ return L.round2(pa[a.id] || 0); }), [L.round2(bp.balance || 0)]);
    }), [["Total", "", "", "", "", ""].concat(accts.map(function(a){ return L.round2(b.byAccount[a.id] || 0); }), [L.round2(b.total)])]), [26, 12, 14, 14, 12, 12].concat(accts.map(function(){ return 14; }), [14]));
    var sorted = state.txns.slice().sort(txnSort);
    sheet("Incoming", [["No.", "Date", "Project", "Account", "Received From", "Care of", "Purpose/Description", "Ref.", "Amount"]].concat(sorted.filter(function(t){ return t.kind === "in"; }).map(function(t, i){
      return [i + 1, t.date, projName(t.projectId), acctName(t.accountId), t.party || "", t.careOf || "", t.description || "", t.ref || "", L.round2(t.amount)];
    })), [6, 11, 24, 16, 20, 16, 40, 10, 14]);
    sheet("Outgoing", [["No.", "Date", "Project", "Account", "Care of", "Fund Type", "Purpose/Description", "Ref.", "Amount"]].concat(sorted.filter(function(t){ return t.kind === "out"; }).map(function(t, i){
      return [i + 1, t.date, projName(t.projectId), acctName(t.accountId), t.careOf || "", t.fundType || "", t.description || "", t.ref || "", L.round2(t.amount)];
    })), [6, 11, 24, 16, 22, 12, 40, 10, 14]);
    sheet("Transfers", [["Date", "From project", "From account", "To project", "To account", "Description", "Care of", "Ref.", "Amount"]].concat(sorted.filter(function(t){ return t.kind === "transfer"; }).map(function(t){
      return [t.date, projName(t.projectId), acctName(t.accountId), projName(t.toProjectId), acctName(t.toAccountId), t.description || "", t.careOf || "", t.ref || "", L.round2(t.amount)];
    })), [11, 24, 16, 24, 16, 30, 16, 10, 14]);
    sheet("Billing", [["Project", "Contract", "Date", "Type", "Description", "% Progress", "Gross", "Retention", "Deductions", "Net", "Collected"]].concat(state.billings.slice().sort(function(x, y){ return cmp(projName(x.projectId), projName(y.projectId)) || cmp(x.date, y.date); }).map(function(bl){
      var p = idx.project[bl.projectId], c = p && (p.contracts || []).filter(function(x){ return x.id === bl.contractId; })[0], k = L.billingCalc(bl);
      return [projName(bl.projectId), c ? c.name : "", bl.date, bl.type === "retention" ? "Retention release" : "Progress", bl.description || "", bl.progressPct == null ? "" : Number(bl.progressPct) / 100, k.gross, k.retention, k.deductions, k.net, L.round2(collectedFor(bl.id))];
    })), [24, 20, 11, 16, 28, 10, 14, 12, 12, 14, 14]);
    sheet("Budget", [["Project", "Line", "Care of", "Fund types", "Allowance", "Spent", "Remaining"]].concat(state.budget.slice().sort(function(x, y){ return cmp(projName(x.projectId), projName(y.projectId)) || (x.sortOrder || 0) - (y.sortOrder || 0); }).map(function(l){
      var sp = L.round2(budgetSpent(l));
      return [projName(l.projectId), l.name, (l.match && l.match.careOf || []).join(", "), (l.match && l.match.fundTypes || []).join(", "), L.round2(l.allowance), sp, L.round2((Number(l.allowance) || 0) - sp)];
    })), [24, 28, 30, 18, 14, 14, 14]);
    var out = X.write(wb, { bookType: "xlsx", type: "array" });
    offerFile((state.settings.businessName ? state.settings.businessName + " - " : "") + "Blk Books - " + stamp() + ".xlsx", new Blob([out], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  }
  function backupJson(){
    var data = { app: "blk-books", version: 1, exportedAt: nowIso(), settings: state.settings };
    ["accounts", "projects", "txns", "billings", "budget", "counts", "imports"].forEach(function(k){ data[k] = state[k]; });
    offerFile("Blk Books backup - " + stamp() + ".json", JSON.stringify(data, null, 1));
  }
  async function startRestore(file){
    if (!file) return;
    var data;
    try { data = JSON.parse(await file.text()); } catch (e){ toast("That file isn’t a Blk Books backup (couldn’t read it as JSON).", true); return; }
    if (!data || data.app !== "blk-books"){ toast("That file isn’t a Blk Books backup.", true); return; }
    var keys = { accounts: COL.accounts, projects: COL.projects, txns: COL.txns, billings: COL.billings, budget: COL.budget, counts: COL.counts, imports: COL.imports };
    var n = 0;
    Object.keys(keys).forEach(function(k){ n += (data[k] || []).length; });
    confirmBox("Restore backup", '<p style="margin:0">Restore ' + n + " records from the backup of " + fmtDate(String(data.exportedAt || "").slice(0, 10)) + "? Records with the same id are overwritten with the backup’s version; anything added since the backup is kept.</p>", "Restore " + n + " records", false, async function(box){
      var ops = [{ type: "set", col: COL.settings, id: "app", data: normalizeSettings(data.settings || {}) }];
      Object.keys(keys).forEach(function(k){ (data[k] || []).forEach(function(d){ if (d && d.id) ops.push({ type: "set", col: keys[k], id: d.id, data: stripId(d) }); }); });
      modalBusy = true;
      qsa("button", box).forEach(function(b){ b.disabled = true; });
      qs("[data-progress]", box).hidden = false;
      var bar = qs(".progress-bar span", box);
      var failed = await bulk(ops, function(d, t){ bar.style.width = Math.round(d / t * 100) + "%"; });
      modalBusy = false;
      if (failed.length){ formError(box, failed.length + " records didn’t restore (" + errText(failed[0].error) + ")."); qsa("button", box).forEach(function(b){ b.disabled = false; }); return; }
      closeModal();
      toast("Backup restored");
    });
  }

  /* ============================= quick start & settings ============================= */
  async function quickStart(){
    var ops = [{ type: "set", col: COL.settings, id: "app", data: Object.assign({}, state.settings) }];
    if (!state.accounts.some(function(a){ return a.type === "cash"; })) ops.push({ type: "set", col: COL.accounts, id: uid(), data: { name: "Cash on hand", type: "cash", holder: "", reference: "", notes: "", archived: false, sortOrder: 1, createdAt: nowIso() } });
    if (!state.accounts.some(function(a){ return a.type === "bank"; })) ops.push({ type: "set", col: COL.accounts, id: uid(), data: { name: "Bank", type: "bank", holder: "", reference: "", notes: "", archived: false, sortOrder: 0, createdAt: nowIso() } });
    var failed = await bulk(ops);
    if (failed.length){ toast("Couldn’t create the accounts: " + errText(failed[0].error), true); return; }
    openProjectModal(null);
  }
  function saveBusiness(){
    var ret = L.evalExpr(qs("#set-ret").value);
    var s = Object.assign({}, state.settings, { businessName: qs("#set-name").value.trim(), currencySymbol: qs("#set-sym").value.trim() || "₱", defaultRetentionPct: isNaN(ret) ? 10 : ret });
    guarded(function(){ return put(COL.settings, "app", s); }, "Details saved");
  }
  function changeFunds(list){
    guarded(function(){ return put(COL.settings, "app", Object.assign({}, state.settings, { fundTypes: list })); });
  }

  /* ============================= events ============================= */
  function onClick(ev){
    var tab = ev.target.closest("[data-view]");
    if (tab && tab.closest("#tabs")){ setView(tab.getAttribute("data-view")); return; }
    var el = ev.target.closest("[data-act]");
    if (!el || !el.closest("#view-root")) return;
    var act = el.getAttribute("data-act"), id = el.getAttribute("data-id");
    switch (act){
      case "add-in": openTxnModal("in"); break;
      case "add-out": openTxnModal("out"); break;
      case "edit-txn": { var t = state.txns.filter(function(x){ return x.id === id; })[0]; if (t) openTxnModal(t.kind, t); break; }
      case "transfer": openTransferModal(el.getAttribute("data-preset"), null, el.getAttribute("data-account")); break;
      case "log-project": state.f.project = id || ""; state.showAll = false; savePrefs(); renderContent(); break;
      case "focus-project": state.focus.project = id; savePrefs(); renderContent(); break;
      case "report-project": state.focus.reportProject = id || ""; savePrefs(); renderContent(); break;
      case "go-project": state.f.project = id; state.focus.project = id; state.focus.reportProject = id; savePrefs(); setView("outgoing"); break;
      case "pick-account": state.focus.account = id; state.stmt = { project: "", month: "" }; state.showAll = false; savePrefs(); if (state.view === "bank") renderContent(); else setView("bank"); break;
      case "show-all": state.showAll = true; renderContent(); break;
      case "export-csv": exportCsv(el.getAttribute("data-kind")); break;
      case "export-xlsx": exportXlsx(); break;
      case "backup": backupJson(); break;
      case "cash-count": { var a1 = idx.account[id]; if (a1) openCountModal(a1); break; }
      case "edit-count": { var c = state.counts.filter(function(x){ return x.id === id; })[0]; if (c && idx.account[c.accountId]) openCountModal(idx.account[c.accountId], c); break; }
      case "statement": { var a2 = idx.account[id]; if (a2) openStatementModal(a2); break; }
      case "add-billing": openBillingModal(null, el.getAttribute("data-contract"), el.getAttribute("data-type")); break;
      case "edit-billing": { var bl = idx.billing[id]; if (bl) openBillingModal(bl); break; }
      case "add-budget": openBudgetModal(null); break;
      case "edit-budget": { if (ev.target.closest("[data-act=budget-drill]")) break; var l = state.budget.filter(function(x){ return x.id === id; })[0]; if (l) openBudgetModal(l); break; }
      case "budget-drill": ev.stopPropagation(); openDrilldown(id); break;
      case "add-project": openProjectModal(null); break;
      case "edit-project": { var p = idx.project[id]; if (p) openProjectModal(p); break; }
      case "add-account": openAccountModal(null); break;
      case "edit-account": { var a3 = idx.account[id]; if (a3) openAccountModal(a3); break; }
      case "fund-remove": changeFunds(state.settings.fundTypes.filter(function(f){ return f !== el.getAttribute("data-name"); })); break;
      case "fund-add": {
        var v = (qs("#fund-new") || {}).value || "";
        v = v.trim();
        if (v && state.settings.fundTypes.map(L.norm).indexOf(L.norm(v)) < 0) changeFunds(state.settings.fundTypes.concat([v]));
        break;
      }
      case "save-business": saveBusiness(); break;
      case "remove-import": removeImport(id); break;
      case "quick-start": quickStart(); break;
      case "sign-out": if (window.blkAuth) window.blkAuth.signOut(); break;
    }
  }
  function onChange(ev){
    var t = ev.target;
    if (t.matches("[data-import-files]")){ startImport(t.files); t.value = ""; return; }
    if (t.matches("[data-restore-file]")){ startRestore(t.files && t.files[0]); t.value = ""; return; }
    if (!t.closest("#view-root")) return;
    if (t.matches("[data-filter]")){ state.f[t.getAttribute("data-filter")] = t.value; state.showAll = false; savePrefs(); renderContent(); return; }
    if (t.matches("[data-stmt]")){ state.stmt[t.getAttribute("data-stmt")] = t.value; state.showAll = false; renderContent(); }
  }
  var searchTimer = null;
  function onInput(ev){
    if (ev.target.id !== "log-search") return;
    clearTimeout(searchTimer);
    var v = ev.target.value;
    searchTimer = setTimeout(function(){ state.f.q = v; state.showAll = false; renderContent(); }, 140);
  }
  function onKey(ev){
    if (ev.key === "Escape" && qs("#modal-root").firstChild && !modalBusy){ closeModal(); return; }
    if (ev.key === "Enter" && ev.target.matches && ev.target.matches("tr[data-act]")){ ev.preventDefault(); ev.target.click(); }
    if (ev.key === "Enter" && ev.target.id === "fund-new"){ ev.preventDefault(); var b = qs("[data-act=fund-add]"); if (b) b.click(); }
  }

  /* ============================= theme ============================= */
  var ICON_SUN = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"></circle><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"></path></svg>';
  var ICON_MOON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path></svg>';
  var themeMq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;
  function currentTheme(){
    var t = document.documentElement.getAttribute("data-theme");
    if (t === "light" || t === "dark") return t;
    return themeMq && themeMq.matches ? "dark" : "light";
  }
  function renderThemeBtn(){
    var btn = qs("#theme-btn"), dark = currentTheme() === "dark";
    btn.innerHTML = dark ? ICON_SUN : ICON_MOON;
    btn.title = dark ? "Switch to light mode" : "Switch to dark mode";
    btn.setAttribute("aria-label", btn.title);
  }
  function initTheme(){
    qs("#theme-btn").addEventListener("click", function(){
      var t = currentTheme() === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", t);
      try { localStorage.setItem(THEME_KEY, t); } catch (e){ /* the choice still holds for this visit */ }
      renderThemeBtn();
      if (state.view === "overview") schedule();
    });
    if (themeMq){
      var fn = function(){ renderThemeBtn(); };
      if (themeMq.addEventListener) themeMq.addEventListener("change", fn); else if (themeMq.addListener) themeMq.addListener(fn);
    }
    renderThemeBtn();
  }

  /* ============================= boot ============================= */
  var resizeTimer = null;
  function boot(hot){
    loadPrefs();
    if (hot){
      if (hot.view) state.view = hot.view;
      if (hot.f) Object.assign(state.f, hot.f);
      if (hot.focus) Object.assign(state.focus, hot.focus);
    }
    if (window.claude && window.claude.hot && window.claude.hot.snapshot){
      window.claude.hot.snapshot(function(){ return { view: state.view, f: state.f, focus: state.focus }; });
    }
    document.addEventListener("click", onClick);
    document.addEventListener("change", onChange);
    document.addEventListener("input", onInput);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", function(){
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function(){ if (state.view === "overview") drawChart(); }, 150);
    });
    initTheme();
    renderTabs();
    initDb();
  }
  if (window.claude && window.claude.hot && window.claude.hot.ready) window.claude.hot.ready(boot);
  else boot(window.claude && window.claude.hot ? window.claude.hot.data : null);
})();
