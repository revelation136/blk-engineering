/* Local test storage for Blk Books — localhost only.
 *
 * Implements the same small db interface the app uses everywhere else (collection/doc, where/orderBy/limit,
 * get/set/update/delete, onSnapshot) on top of localStorage, so the app can be developed and tested with
 * `python -m http.server` and no Firebase project. Data lives only in this browser.
 *
 * Does nothing when Claude Artifacts or Firebase already provide storage, or when the page isn't on a local host.
 */
(function(){
  "use strict";
  if (window.claude && window.claude.use) return;
  var host = location.hostname;
  if (!(host === "localhost" || host === "127.0.0.1" || host === "[::1]" || /\.(localhost|test)$/.test(host))) return;

  var KEY = "blk-books-local-db";
  var store = load();
  var listeners = [];
  var notifyQueued = false, saveQueued = false;

  function load(){ try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch (e){ return {}; } }
  function save(){
    if (saveQueued) return;
    saveQueued = true;
    setTimeout(function(){ saveQueued = false; try { localStorage.setItem(KEY, JSON.stringify(store)); } catch (e){ console.warn("Local storage is full or blocked", e); } }, 60);
  }
  function notify(){
    if (notifyQueued) return;
    notifyQueued = true;
    setTimeout(function(){ notifyQueued = false; listeners.slice().forEach(function(l){ l(); }); }, 0);
  }
  window.addEventListener("storage", function(e){ if (e.key === KEY){ store = load(); notify(); } });

  function clone(v){ return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function isObj(v){ return v && typeof v === "object" && !Array.isArray(v); }
  function merge(dst, src){
    Object.keys(src).forEach(function(k){
      if (isObj(src[k]) && isObj(dst[k])) merge(dst[k], src[k]); else dst[k] = src[k];
    });
  }
  function newId(){ return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(16).slice(2); }
  function parentOf(path){ return path.split("/").slice(0, -1).join("/"); }
  var META = { fromCache: false, hasPendingWrites: false };
  function snapDoc(path){
    var d = store[path];
    return { id: path.split("/").pop(), exists: !!d, metadata: META, data: function(){ return d ? clone(d) : undefined; } };
  }
  function subscribe(fire){
    listeners.push(fire);
    setTimeout(fire, 0);
    return function(){ var i = listeners.indexOf(fire); if (i >= 0) listeners.splice(i, 1); };
  }
  var OPS = {
    "==": function(a, b){ return a === b; }, "!=": function(a, b){ return a !== b; },
    "<": function(a, b){ return a < b; }, "<=": function(a, b){ return a <= b; },
    ">": function(a, b){ return a > b; }, ">=": function(a, b){ return a >= b; },
    "in": function(a, b){ return b.indexOf(a) >= 0; }, "not-in": function(a, b){ return b.indexOf(a) < 0; },
    "array-contains": function(a, b){ return Array.isArray(a) && a.indexOf(b) >= 0; }
  };

  function query(col, filters, order, lim){
    function run(){
      var docs = Object.keys(store).filter(function(p){ return parentOf(p) === col; }).sort().map(snapDoc);
      filters.forEach(function(f){ docs = docs.filter(function(d){ return OPS[f[1]](d.data()[f[0]], f[2]); }); });
      if (order){
        var k = order[0], dir = order[1] === "desc" ? -1 : 1;
        docs.sort(function(a, b){
          var x = a.data()[k], y = b.data()[k];
          if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
          return x < y ? -dir : x > y ? dir : 0;
        });
      }
      if (lim) docs = docs.slice(0, lim);
      return { docs: docs, size: docs.length, empty: !docs.length, metadata: META, docChanges: function(){ return []; } };
    }
    return {
      where: function(f, op, v){ return query(col, filters.concat([[f, op, v]]), order, lim); },
      orderBy: function(f, dir){ return query(col, filters, [f, dir || "asc"], lim); },
      limit: function(n){ return query(col, filters, order, n); },
      get: function(){ return Promise.resolve(run()); },
      onSnapshot: function(next){ return subscribe(function(){ next(run()); }); }
    };
  }
  function collection(path){
    var q = query(path, [], null, 0);
    q.path = path;
    q.doc = function(id){ return docRef(path + "/" + (id || newId())); };
    q.add = function(data){ var r = q.doc(); return r.set(data).then(function(){ return r; }); };
    return q;
  }
  function docRef(path){
    return {
      id: path.split("/").pop(), path: path,
      get: function(){ return Promise.resolve(snapDoc(path)); },
      set: function(data){ store[path] = clone(data); save(); notify(); return Promise.resolve(); },
      update: function(patch){
        if (!store[path]) return Promise.reject({ code: "invalid_argument", message: "No document at " + path + " to update" });
        merge(store[path], clone(patch)); save(); notify(); return Promise.resolve();
      },
      delete: function(){ delete store[path]; save(); notify(); return Promise.resolve(); },
      onSnapshot: function(next){ return subscribe(function(){ next(snapDoc(path)); }); },
      collection: function(sub){ return collection(path + "/" + sub); }
    };
  }

  var db = { doc: docRef, collection: collection };
  window.BK_LOCAL = true;
  window.claude = { use: function(name){ return Promise.resolve(name === "db" ? db : null); } };
})();
