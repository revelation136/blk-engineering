/* pdf.js: the printable invoice. Uses jsPDF, loaded in index.html. */
'use strict';
function invoicePdf(inv) {
  const doc = new jspdf.jsPDF({ unit: 'mm', format: 'a4' }), p = D.projects[inv.projectId], biz = D.settings.app || {}, t = invoiceTotals(inv);
  const L = 18, R = 192, BLUE = [28, 74, 196]; let y = 20;
  /* the built-in PDF fonts have no peso sign */
  const sign = !p.currency || p.currency === '₱' ? 'PHP ' : p.currency + ' ';
  const clean = s => String(s ?? '').replace(/₱/g, 'PHP ').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014\u2212]/g, '-').replace(/[^\x20-\x7e\xa0-\xff\n]/g, '?');
  const text = (s, x, o = {}) => { doc.setFont('helvetica', o.bold ? 'bold' : 'normal'); doc.setFontSize(o.size || 9.5); doc.setTextColor(...(o.color || [25, 28, 36])); doc.text(clean(s), x, o.y ?? y, { align: o.right ? 'right' : 'left' }); };
  const wrap = (s, w, size = 9.5) => { doc.setFont('helvetica', 'normal'); doc.setFontSize(size); return doc.splitTextToSize(clean(s), w); };
  const room = h => { if (y + h > 280) { doc.addPage(); y = 20; return true; } };
  doc.setFillColor(...BLUE); doc.rect(0, 0, 210, 6, 'F');
  text(biz.company || 'BlkLabs Engineering', L, { bold: 1, size: 15 }); text('Progress invoice', R, { right: 1, bold: 1, size: 15, color: BLUE }); y += 6;
  text(inv.number, R, { right: 1, bold: 1 });
  [...wrap(biz.address || '', 90), ...(biz.tin ? ['TIN ' + biz.tin] : [])].filter(Boolean).forEach(s => { text(s, L); y += 4.6; });
  y = Math.max(y, 30) + 8;
  const top = y;
  [['Bill to', 1], [p.client || '', 2], ...wrap(p.clientAddress || '', 90).map(s => [s, 0]), ['', 0], ['Project', 1], [p.name, 2], [(D.contracts[inv.contractId] || {}).name || '', 0]].forEach(([s, k]) => { text(s, L, { bold: k === 2, size: k === 1 ? 8 : 9.5 }); y += 4.8; });
  let y2 = top; [['Period', `${niceDate(inv.from)} to ${niceDate(inv.to)}`], ['Issued', niceDate(inv.issued)], ['Due', niceDate(inv.due)], ...(inv.status === 'void' ? [['Status', 'VOID']] : inv.status === 'draft' ? [['Status', 'DRAFT']] : [])].forEach(([k, v]) => { text(k, 122, { y: y2 }); text(v, R, { y: y2, right: 1, bold: 1 }); y2 += 5.4; });
  y = Math.max(y, y2) + 6;
  const X = [L, 112, 131, 161, R];
  const heading = () => { doc.setFillColor(...BLUE); doc.rect(L - 3, y - 4.8, R - L + 6, 7.4, 'F'); ['Work done', 'Contract', 'Done', 'Billed before', 'This invoice'].forEach((h, i) => text(h, X[i] + (i === 1 ? 6 : i === 2 ? 4 : 0), { bold: 1, size: 8.5, right: i > 0, color: [255, 255, 255] })); y += 8; };
  heading();
  [...(inv.lines || []).map(l => [l.name, fmt(l.contractAmount), pc(l.pct), fmt(l.previous), fmt(l.amount)]), ...(inv.extras || []).map(l => [l.name + ' (extra)', '', '', '', fmt(l.amount)])].forEach(r => {
    const name = wrap(r[0], 70); if (room(name.length * 4.6 + 4)) heading();
    r.slice(1).forEach((v, i) => text(v, X[i + 1] + (i === 0 ? 6 : i === 1 ? 4 : 0), { right: 1 })); name.forEach(s => { text(s, L); y += 4.6; });
    doc.setDrawColor(215, 219, 228); doc.line(L - 3, y - 1.6, R + 3, y - 1.6); y += 3.2;
  });
  room(36); y += 3;
  [['Subtotal', t.subtotal], ...(inv.taxOn ? [[`Tax ${inv.taxRate}%`, t.tax]] : []), ...(t.retention ? [[`Less retention ${inv.retentionPct}%`, -t.retention]] : [])].forEach(([k, v]) => { text(k, 122); text((v < 0 ? '-' : '') + sign + fmt(Math.abs(v)), R, { right: 1 }); y += 5.6; });
  doc.setDrawColor(...BLUE); doc.setLineWidth(.6); doc.line(119, y - 2, R + 3, y - 2); y += 4;
  text('Amount due', 122, { bold: 1, size: 12 }); text(sign + fmt(t.due), R, { bold: 1, size: 12, right: 1 }); y += 12;
  [['Payment details', biz.payment], ['Notes', inv.notes]].filter(x => x[1]).forEach(([k, v]) => { const l = wrap(v, 170); room(l.length * 4.6 + 8); text(k, L, { bold: 1 }); y += 5; l.forEach(s => { room(5); text(s, L); y += 4.6; }); y += 4; });
  for (let i = 1, n = doc.getNumberOfPages(); i <= n; i++) { doc.setPage(i); text(`${inv.number}   Page ${i} of ${n}`, R, { y: 290, right: 1, size: 8, color: [110, 116, 130] }); }
  return doc.output('blob');
}
