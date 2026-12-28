/* sample.js: a made-up project for trying the app. Its totals match the figures the original app was tested against. */
'use strict';
function sampleProject() {
  const pid = Store.newId(), ops = [], ago = n => addDays(today(), -n);
  const add = (col, doc) => { const id = Store.newId(); ops.push([col, id, doc]); return id; };
  ops.push(['projects', pid, { name: 'Solar Warehouse', location: 'Panabo', number: '014', client: 'Sample Client Inc.', clientAddress: 'Panabo City',
    contingencyPct: 5, indirectMarkupPct: 10, taxOn: false, taxRate: 12, retentionPct: 10, markup: 10, netDays: 15, sample: true }]);
  const scope = {
    'Main contract': {
      Preliminaries: [['Mobilization and temporary facilities', 1, 'lot', 180000, 1], ['Permits and clearances', 1, 'lot', 74000, 1]],
      Earthworks: [['Excavation', 800, 'cu.m', 96000, 1], ['Backfill and compaction', 450, 'cu.m', 117000, 1]],
      'Concrete works': [['Reinforcing steel', 9400, 'kg', 620400, .85], ['Concrete footings', 140, 'cu.m', 910000, 1], ['Slab on grade', 160, 'cu.m', 1088000, .6]],
      'Structural steel': [['Steel fabrication', 28500, 'kg', 1767000, .55], ['Steel erection', 28500, 'kg', 399000, .29]],
      Roofing: [['Roof sheets and insulation', 1150, 'sq.m', 483000, 0]],
      Electrical: [['Electrical rough-in', 1, 'lot', 219600, .1]],
    },
    'Variation order 1': { Preliminaries: [], 'Loading canopy': [['Canopy footings', 15, 'cu.m', 67500, .6], ['Canopy steel', 1500, 'kg', 96500, 0], ['Canopy roofing', 80, 'sq.m', 37000, 0]] },
  };
  const ids = {}, cts = {};
  Object.entries(scope).forEach(([cname, cats], ci) => {
    const cid = cts[cname] = add('contracts', { projectId: pid, name: cname, taxMode: '', order: ci });
    Object.entries(cats).forEach(([kname, items], ki) => {
      const categoryId = add('categories', { projectId: pid, contractId: cid, name: kname, order: ki });
      items.forEach(([name, qty, unit, amount, done], order) => {
        const id = ids[name] = add('items', { contractId: cid, categoryId, name, qty, unit, amount, group: '', order });
        if (done) [[.5, 40], [.5, 6]].forEach(([part, days]) => add('logs', { projectId: pid, itemId: id, date: ago(days), qty: qty * done * part, note: '', by: '' }));
      });
    });
  });
  const main = cts['Main contract'];
  const req = (item, type, desc, qty, unit, unitCost, status, days, extra) => add('requests', { projectId: pid, contractId: main, itemId: ids[item] || '', type, desc, qty, unit, unitCost, status, needed: ago(days), created: ago(days + 7), billable: false, ...extra });
  req('Reinforcing steel', 'Material', 'Deformed bars 16 mm', 8800, 'kg', 68.5, 'Delivered', 32);
  req('Reinforcing steel', 'Material', 'Tie wire and bar chairs', 1, 'lot', 17000, 'Ordered', -5);
  req('Concrete footings', 'Material', 'Ready-mix concrete 28 MPa', 64, 'cu.m', 5500, 'Delivered', 28);
  req('Excavation', 'Equipment', 'Backhoe hire', 8, 'day', 9000, 'Released', 38);
  req('Permits and clearances', 'Labor', 'Permit processing', 1, 'lot', 13000, 'Released', 44, { billable: true });
  const inv = add('inventory', { projectId: pid, name: 'Portland cement', unit: 'bag', min: 50 });
  add('stockLog', { projectId: pid, invId: inv, date: ago(20), qty: 200, note: 'Delivered' });
  add('stockLog', { projectId: pid, invId: inv, date: ago(4), qty: -160, note: 'Slab pour' });
  [['Excavation', 10, [['Labor', 'Excavation crew', .02, 'day', 900], ['Equipment', 'Backhoe', .008, 'day', 9000]]],
    ['Concrete footings', 5, [['Material', 'Ready-mix concrete', 1, 'cu.m', 5200], ['Labor', 'Pouring crew', .5, 'day', 1200]]],
    ['Slab on grade', 5, [['Material', 'Ready-mix concrete', 1, 'cu.m', 5200], ['Labor', 'Finishing crew', .7, 'day', 1200]]]]
    .forEach(([n, wastePct, lines]) => ops.push(['recipes', ids[n], { wastePct, lines: lines.map(([kind, desc, qty, unit, cost]) => ({ kind, desc, qty, unit, cost })) }]));
  const name = id => ops.find(o => o[1] === id)[2].name;
  const line = (n, amount) => ({ itemId: ids[n], name: name(ids[n]), category: '', contractAmount: r2(amount * 1.155), pct: 100, previous: 0, amount: r2(amount * 1.155) });
  add('invoices', { projectId: pid, contractId: main, seq: 1, number: 'INV-SW-PAN-014-001', from: ago(60), to: ago(31), issued: ago(30), due: ago(15), status: 'paid', taxOn: false, taxRate: 12, retentionPct: 10,
    lines: [line('Mobilization and temporary facilities', 180000), line('Permits and clearances', 74000), line('Excavation', 96000)], extras: [], notes: '' });
  return { pid, main, ops };
}
