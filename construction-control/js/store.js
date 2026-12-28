/* store.js: saving, live updates, undo and redo.
   In Claude the records live in the page's own database. Opened as a plain file, they live in this browser. */
'use strict';
const Store = (() => {
  const LOCAL_KEY = 'blk_construction_control_v1';
  let db = null, mode = 'loading', onChange = () => {}, onNote = () => {};
  const OWNER_ONLY = ['recipes', 'recipeTemplates'];
  const pending = {};   // 'items/abc' -> how many writes are still on their way
  const confirmed = {}; // last value the database reported, used to roll back a refused write
  const chain = {};
  const undo = [], redo = [];
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const copy = x => x === undefined || x === null ? null : JSON.parse(JSON.stringify(x));

  function saveLocal() {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify(D)); }
    catch (e) { onNote('This browser could not save the last change. Download a backup in Settings.', true); }
  }
  function put(col, id, doc) {
    if (doc) D[col][id] = { ...copy(doc), id }; else delete D[col][id];
    if (mode === 'local') return;
    const key = col + '/' + id;
    pending[key] = (pending[key] || 0) + 1;
    /* one write at a time for each record, in order */
    chain[key] = (chain[key] || Promise.resolve()).then(async () => {
      const ref = db.doc(key), body = copy(doc);
      const go = () => body ? ref.set(body) : ref.delete();
      try {
        try { await go(); } catch (e) {
          if (e.code !== 'unavailable') throw e;
          await new Promise(r => setTimeout(r, 400 + Math.random() * 600));
          await go();
        }
        confirmed[key] = body && { ...body, id };
      } catch (e) {
        if (pending[key] === 1) { if (confirmed[key]) D[col][id] = confirmed[key]; else delete D[col][id]; }
        onNote(e.code === 'quota_exceeded' ? 'Not saved: the page database is full.' : e.code === 'invalid_argument'
          ? 'Not saved: you do not have permission to change this.' : 'Not saved: the database could not be reached. Try that change again.', true);
      } finally { pending[key]--; onChange(true); }
    });
  }
  /* ops: [collection, id, record or null]. One call is one undo step. */
  function apply(ops) {
    const inverse = ops.map(([c, id]) => [c, id, copy(D[c][id])]).reverse();
    ops.forEach(([c, id, doc]) => put(c, id, doc));
    if (mode === 'local') saveLocal();
    onChange(false);
    return inverse;
  }
  function tx(label, ops) {
    if (!ops.length || !ready()) return;
    undo.push({ label, ops: apply(ops) });
    if (undo.length > 40) undo.shift();
    redo.length = 0;
  }
  function step(from, to) {
    const s = from.pop();
    if (s) to.push({ label: s.label, ops: apply(s.ops) });
    return s && s.label;
  }
  const ready = () => mode === 'local' || mode === 'remote';

  function startLocal() {
    mode = 'local';
    try {
      const saved = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}');
      COLLECTIONS.forEach(c => Object.assign(D[c], saved[c] || {}));
    } catch (e) { onNote('Records saved in this browser could not be read.', true); }
    onChange(false);
  }
  function startRemote() {
    const waiting = new Set(COLLECTIONS);
    const slow = setTimeout(() => { mode = 'slow'; onChange(false); }, 10000);
    COLLECTIONS.forEach(col => db.collection(col).onSnapshot(snap => {
      const next = {};
      snap.docs.forEach(d => { next[d.id] = { ...copy(d.data()), id: d.id }; confirmed[col + '/' + d.id] = next[d.id]; });
      /* keep what this page has just written until the database has it */
      new Set([...Object.keys(D[col]), ...Object.keys(next)]).forEach(id => {
        if (!pending[col + '/' + id]) return;
        if (D[col][id]) next[id] = D[col][id]; else delete next[id];
      });
      D[col] = next;
      if (!snap.metadata.fromCache) waiting.delete(col);
      if (!waiting.size && mode !== 'remote') { clearTimeout(slow); mode = 'remote'; }
      onChange(true);
    }, () => {
      /* recipes hold your real costs, so the database refuses them to everyone but the owner and editors */
      if (OWNER_ONLY.includes(col)) { waiting.delete(col); if (!waiting.size) { clearTimeout(slow); mode = 'remote'; } } else { clearTimeout(slow); mode = 'lost'; }
      onChange(false);
    }));
  }
  async function start(opts) {
    onChange = opts.onChange; onNote = opts.onNote;
    if (!window.claude || !claude.use) return startLocal();
    db = await claude.use('db').catch(() => null);
    if (db) startRemote(); else startLocal();
  }
  return {
    start, tx, newId, ready, copy, mode: () => mode,
    undo: () => step(undo, redo), redo: () => step(redo, undo),
    canUndo: () => undo.length ? undo[undo.length - 1].label : '', canRedo: () => redo.length ? redo[redo.length - 1].label : '',
  };
})();
