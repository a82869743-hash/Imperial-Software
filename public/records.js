/* Records: every client PO (sales order), purchase order, work order, invoice and sample request, kept and searchable
   by any detail (client, product, code, PO number, batch, lot, vendor, invoice, IRN, docket, date). Opening a record
   shows the whole chain: inquiry → sales order → payments → work order (batch, raw material lots, QC, stages) →
   invoice → dispatch, or purchase order → material → lots → work orders it went into. Loaded after attendance2.js. */

let recQ = '', recType = 'all', recFrom = '', recTo = '';
const REC_TYPES = [
  ['so', 'Client POs', 'file-text', () => can('orders') || can('payments') || can('invoices')],
  ['po', 'Purchase orders', 'shopping-cart', () => can('procurement') || can('inventory')],
  ['wo', 'Work orders', 'factory', () => can('workorders') || can('dispatch')],
  ['inv', 'Invoices', 'receipt', () => can('invoices') || can('dispatch')],
  ['sr', 'Sample requests', 'test-tubes', () => can('sampling')]
];
const recAllowed = () => REC_TYPES.filter(t => t[3]());
const vName = id => ((S.vendors || []).find(v => v.id === id) || {}).name || id || '';
const pTxt = id => { const p = prod(id); return [p.name, p.alias, hasFeat('codes') ? p.code : ''].filter(Boolean).join(' '); };
// One searchable line per record.
function recIndex() {
  const out = [], ok = Object.fromEntries(recAllowed().map(t => [t[0], 1]));
  if (ok.so) S.orders.filter(inDiv).forEach(o => out.push({ t: 'so', id: o.id, date: o.date, title: `${o.id} · ${o.client}`, sub: `${prod(o.productId).name || ''} · ${o.qty} ${o.unit} · ${o.status}${o.poNo ? ' · client PO ' + o.poNo : ''}`, status: o.status, div: o.div,
    text: [o.id, o.client, o.poNo, o.country, pTxt(o.productId), o.status, o.date, o.approvedBy].join(' ') }));
  if (ok.po) (S.pos || []).filter(inDiv).forEach(p => out.push({ t: 'po', id: p.id, date: p.date, title: `${p.id} · ${vName(p.vendor)}`, sub: `${rm(p.code).name || p.code} (${p.code}) · ${p.qty} ${p.unit} @ ₹${p.rate} · ${p.status}`, status: p.status, div: p.div,
    text: [p.id, vName(p.vendor), p.code, rm(p.code).name, p.status, p.date, p.by, p.approvedBy, p.receivedOn, rm(p.code).serial, (rm(p.code).inward || []).map(l => l.lot).join(' ')].join(' ') }));
  if (ok.wo) S.workorders.filter(inDiv).forEach(w => out.push({ t: 'wo', id: w.id, date: w.date || (w.stageLog[0] || {}).at || '', title: `${w.id} · ${w.client}`, sub: `${prod(w.productId).name || ''} · ${w.qty} ${w.unit} · ${(flowOf(w)[w.stage] || {}).name || ''}${w.batchNo ? ' · batch ' + w.batchNo : ''}`, status: (flowOf(w)[w.stage] || {}).name, div: w.div,
    text: [w.id, w.order, w.client, pTxt(w.productId), w.batchNo, hasFeat('recipes') ? w.formula : '', (w.lotsUsed || []).map(l => l.code + ' ' + l.lot).join(' '), w.transport, w.cha, w.dispatchedOn, w.invoiceNo, (w.qc || []).join(' ')].join(' ') }));
  if (ok.inv) (S.invoices || []).filter(inDiv).forEach(v => out.push({ t: 'inv', id: v.id, date: v.date, title: `${v.id} · ${v.client}`, sub: `${money(v.total, v.currency)} · ${v.status}${(v.einv || {}).irn ? ' · e-invoice' : ''}`, status: v.status, div: v.div,
    text: [v.id, v.client, v.gstin, v.order, v.wo, v.desc, v.hsn, v.irn, (v.einv || {}).irn, (v.einv || {}).ack, v.eway, v.vehicle, v.date, v.status].join(' ') }));
  if (ok.sr) (S.sampleReqs || []).filter(inDiv).forEach(r => out.push({ t: 'sr', id: r.id, date: r.at, title: `${r.id} · ${r.client}`, sub: `${prod(r.productId).name || ''} · ${r.qty} ${r.unit} · ${r.status}`, status: r.status, div: r.div,
    text: [r.id, r.client, pTxt(r.productId), r.status, r.batchNo, r.courier, r.docket, r.by, r.approvedBy, r.feedback, r.at].join(' ') }));
  return out;
}
function recFind() {
  const words = recQ.toLowerCase().split(/\s+/).filter(Boolean);
  return recIndex().filter(r => (recType === 'all' || r.t === recType) && (!recFrom || (r.date || '') >= recFrom) && (!recTo || (r.date || '') <= recTo)
    && words.every(w => r.text.toLowerCase().includes(w))).sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

PAGES.records = () => {
  const types = recAllowed(), list = recFind(), count = t => recIndex().filter(r => r.t === t).length;
  return `<div class="card"><div class="rec-bar"><div class="rec-search"><i data-lucide="search"></i><input id="recq" type="search" placeholder="Client, product, code, PO no., batch, lot, vendor, invoice, IRN, docket…" value="${esc(recQ)}" oninput="recQ=this.value;clearTimeout(window._rqt);window._rqt=setTimeout(recRefresh,200)"></div>
    <label class="small muted">From <input type="date" value="${recFrom}" onchange="recFrom=this.value;recRefresh()"></label><label class="small muted">To <input type="date" value="${recTo}" onchange="recTo=this.value;recRefresh()"></label></div>
    <div class="seg rec-tabs"><button class="${recType === 'all' ? 'on' : ''}" onclick="recType='all';recRefresh()">All</button>${types.map(([k, l, ic]) => `<button class="${recType === k ? 'on' : ''}" onclick="recType='${k}';recRefresh()"><i data-lucide="${ic}"></i> ${l} <span class="cnt-i">${count(k)}</span></button>`).join('')}</div>
    <div id="recList">${recRows(list)}</div></div>`;
};
function recRows(list) {
  const ic = Object.fromEntries(REC_TYPES.map(t => [t[0], t[2]])), name = Object.fromEntries(REC_TYPES.map(t => [t[0], t[1]]));
  return list.length ? `<div class="muted small" style="margin:10px 0">${list.length} record${list.length === 1 ? '' : 's'}${recQ ? ` for “${esc(recQ)}”` : ''}</div>` + list.slice(0, 300).map(r => `<button class="rec-row" onclick="recOpen('${r.t}','${esc(r.id).replace(/'/g, '&#39;')}')"><span class="ai blue"><i data-lucide="${ic[r.t]}"></i></span>
      <span class="rr"><b>${esc(r.title)}</b><span class="muted small">${esc(r.sub)}</span></span><span class="rd"><span class="pill grey">${name[r.t]}</span><span class="muted small">${r.date || ''}</span></span></button>`).join('')
    : emptyBox('search-x', recQ ? 'Nothing found. Try a shorter word, or another company in the top bar.' : 'No records yet');
}
function recRefresh() { const el = $('#recList'); if (!el) return; el.innerHTML = recRows(recFind()); document.querySelectorAll('.rec-tabs button').forEach(b => b.classList.toggle('on', b.getAttribute('onclick').includes(`'${recType}'`))); if (window.lucide) lucide.createIcons(); }

/* ---------- One record and its whole chain ---------- */
const kv2 = rows => `<table class="tbl kv">${rows.filter(r => r[1] !== undefined && r[1] !== null && r[1] !== '').map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join('')}</table>`;
const link = (t, id, label) => `<a href="javascript:void 0" onclick="recOpen('${t}','${esc(id).replace(/'/g, '&#39;')}')">${esc(label || id)}</a>`;
function recOpen(t, id) {
  let title = id, body = '';
  if (t === 'so') {
    const o = S.orders.find(x => x.id === id); if (!o) return toast('Record not found');
    const pays = S.payments.filter(p => p.order === id), wos = S.workorders.filter(w => w.order === id), invs = (S.invoices || []).filter(v => v.order === id), inq = S.inquiries.find(q => q.order === id || (q.status === 'Approved' && q.company === o.client && q.productId === o.productId));
    title = `Client PO ${o.id}`;
    body = kv2([['Client', esc(o.client)], ['Company', esc(coName(o.div))], ['Product', esc(prod(o.productId).name || '')], ['Quantity', `${o.qty} ${esc(o.unit)} @ ${o.rate} ${o.currency}`], ['Value', money(orderTotal(o), o.currency)], ['Client PO no.', esc(o.poNo || '—')], ['Approved without PO by', esc(o.approvedBy || '')], ['Date', o.date], ['Status', esc(o.status)], ['From inquiry', inq ? esc(inq.id) : '']])
      + `<h3>Payments</h3>${pays.map(p => `<div>${esc(p.label)} · ${money(p.amount, p.currency)} · due ${p.due} · <b>${esc(p.status)}</b>${p.paidOn ? ' on ' + p.paidOn : ''}</div>`).join('') || '<span class="muted small">None</span>'}
      <h3>Work orders</h3>${wos.map(w => `<div>${link('wo', w.id)} · ${esc((flowOf(w)[w.stage] || {}).name || '')}${w.batchNo ? ' · batch ' + esc(w.batchNo) : ''}</div>`).join('') || '<span class="muted small">None yet</span>'}
      <h3>Invoices</h3>${invs.map(v => `<div>${link('inv', v.id)} · ${money(v.total, v.currency)} · ${esc(v.status)}</div>`).join('') || '<span class="muted small">None yet</span>'}`;
  }
  if (t === 'wo') {
    const w = S.workorders.find(x => x.id === id); if (!w) return toast('Record not found');
    const inv = (S.invoices || []).filter(v => v.wo === id);
    title = `Work order ${w.id}`;
    body = kv2([['Client', esc(w.client)], ['Sales order', link('so', w.order)], ['Product', esc(prod(w.productId).name || '')], ['Quantity', `${w.qty} ${esc(w.unit)}`], ['Batch', esc(w.batchNo || '')], ['Formulation', hasFeat('recipes') ? esc(w.formula || '') : (w.formula ? 'Set (recipe hidden)' : '')],
      ['Approved by', esc(w.approvedBy || '')], ['Stage', esc((flowOf(w)[w.stage] || {}).name || '')], ['Transport', esc(w.transport || '')], ['CHA', esc(w.cha || '')], ['Dispatched', w.dispatchedOn || ''], ['Delivery', w.delivery ? (w.delivery.ok ? 'Delivered' : 'Rejected: ' + esc(w.delivery.reason || '')) : '']])
      + `<h3>Raw material lots used</h3>${(w.lotsUsed || []).map(l => `<div>${esc(l.code)} ${esc(rm(l.code).name || '')} · lot <b>${esc(l.lot)}</b> · ${l.qty} kg${(S.pos || []).filter(p => p.code === l.code && p.status === 'Received').slice(0, 1).map(p => ' · from ' + link('po', p.id)).join('')}</div>`).join('') || '<span class="muted small">No lots recorded</span>'}
      <h3>Stages</h3>${w.stageLog.map(l => `<div class="small">${esc((flowOf(w)[l.s] || {}).name || '')}: ${l.back ? 'moved back' : 'done'} by ${esc(l.by)} on ${l.at}${l.back ? ' (' + esc(l.back) + ')' : ''}</div>`).join('') || '<span class="muted small">Not started</span>'}
      ${(w.overrides || []).length ? `<h3>Completed without every tick</h3>${w.overrides.map(o => `<div class="small">${esc(o.name)} · ${esc(o.by)} · ${o.at}: ${esc(o.reason)}</div>`).join('')}` : ''}
      <h3>QC</h3>${(w.qc || []).map(q => `<div class="small">${esc(q)}</div>`).join('') || '<span class="muted small">No readings</span>'}
      <h3>Invoices</h3>${inv.map(v => `<div>${link('inv', v.id)} · ${esc(v.status)}</div>`).join('') || '<span class="muted small">None yet</span>'}
      <div class="row" style="margin-top:12px"><a class="btn" href="#workorders/${w.id}" onclick="closeModal()">Open work order</a></div>`;
  }
  if (t === 'po') {
    const p = (S.pos || []).find(x => x.id === id); if (!p) return toast('Record not found');
    const i = rm(p.code), used = S.workorders.filter(w => (w.lotsUsed || []).some(l => l.code === p.code));
    title = `Purchase order ${p.id}`;
    body = kv2([['Vendor', esc(vName(p.vendor))], ['Material', `${esc(p.code)} · ${esc(i.name || '')}`], ['Quantity', `${p.qty} ${esc(p.unit)} @ ₹${p.rate}`], ['Value', inr(p.qty * p.rate)], ['Company', esc(coName(p.div))], ['Date', p.date], ['Raised by', esc(p.by || '')], ['Approved by', esc(p.approvedBy || '')], ['Promised by', p.promised || ''], ['Received', p.receivedOn || ''], ['Status', esc(p.status)]])
      + `<h3>Lots of this material</h3>${(i.inward || []).map(l => `<div class="small">${esc(l.lot)} · ${l.qty} ${esc(i.unit)} · ${l.date} · QA ${esc(l.qa || '')}</div>`).join('') || '<span class="muted small">None recorded</span>'}
      <h3>Went into work orders</h3>${used.map(w => `<div>${link('wo', w.id)} · ${esc(w.client)} · lot ${esc((w.lotsUsed.find(l => l.code === p.code) || {}).lot || '')}</div>`).join('') || '<span class="muted small">Not used yet</span>'}`;
  }
  if (t === 'inv') {
    const v = (S.invoices || []).find(x => x.id === id); if (!v) return toast('Record not found');
    title = `Invoice ${v.id}`;
    body = kv2([['Buyer', esc(v.client)], ['GSTIN', esc(v.gstin || '')], ['Date', v.date], ['Sales order', v.order ? link('so', v.order) : ''], ['Work order', v.wo ? link('wo', v.wo) : ''], ['Item', `${esc(v.desc || '')} · HSN ${esc(v.hsn || '')}`], ['Quantity', `${v.qty} ${esc(v.unit)} @ ${v.rate} ${v.currency}`],
      ['Total', money(v.total, v.currency)], ['E-way bill', esc(v.eway || '')], ['IRN', esc((v.einv || {}).irn || v.irn || '')], ['E-invoice sent', ((v.einv || {}).sent || {}).at ? v.einv.sent.at.slice(0, 10) : ''], ['Status', esc(v.status)]])
      + `<div class="row" style="margin-top:12px"><button class="btn" onclick="closeModal();viewInvoice('${esc(v.id).replace(/'/g, '&#39;')}')">Open invoice</button></div>`;
  }
  if (t === 'sr') {
    const r = (S.sampleReqs || []).find(x => x.id === id); if (!r) return toast('Record not found');
    title = `Sample request ${r.id}`;
    body = kv2([['Client', esc(r.client)], ['Product', esc(prod(r.productId).name || '')], ['Quantity', `${r.qty} ${esc(r.unit)}`], ['Needed by', r.needBy], ['Status', esc(r.status)], ['Approved by', esc(r.approvedBy || '')], ['Batch', esc(r.batchNo || '')], ['Courier', esc([r.courier, r.docket].filter(Boolean).join(' · '))], ['Client feedback', esc([r.feedback, r.feedbackNote].filter(Boolean).join(': '))]])
      + `<h3>Steps</h3>${(r.log || []).map(l => `<div class="small">${esc(l.s)} · ${esc(l.by)} · ${l.at}</div>`).join('')}`;
  }
  modal(esc(title), `<div class="rec-detail">${body}</div>`);
}

NAV[2][1].unshift(['records', 'archive', 'Records']);
TITLES.records = 'Records';
PAGE_INFO.records = 'Every client PO, purchase order, work order, invoice and sample, searchable by any detail, with the full chain';
