/* Round 6 screens: Reports (owners), Production plan, Dispatch & shipments, Vendor bills, Payroll, Hiring; client
   health on Clients, cash flow on Payments, automatic lead messages on Campaigns, quarter review in My Day.
   Loaded after more.js. */

NAV[2][1].push(['planning', 'calendar-range', 'Production Plan'], ['shipping', 'ship', 'Dispatch & Shipments'], ['bills', 'receipt', 'Vendor Bills']);
NAV[3][1].push(['payroll', 'indian-rupee', 'Payroll'], ['hiring', 'user-plus', 'Hiring']);
NAV[4][1].unshift(['reports', 'chart-column', 'Owner Reports']);
Object.assign(TITLES, { planning: 'Production Plan', shipping: 'Dispatch & Shipments', bills: 'Vendor Bills', payroll: 'Payroll', hiring: 'Hiring', reports: 'Owner Reports' });
Object.assign(PAGE_INFO, { planning: 'This week\'s batches per reactor from approved work orders, with materials and oldest lots first', shipping: 'Book transport and tell the client; export documents and shipment stages',
  bills: 'Vendor invoices matched to purchase orders; mismatches go to Accounts', payroll: 'Salary sheet from attendance, leave, late marks and overtime', hiring: 'Job posts, CVs scored by AI, shortlist and interview slots',
  reports: 'Profit by client and product, cash flow for the next 5 weeks, client health' });
Object.assign(AP_IC, { dormant: ['heart-handshake', 'blue'], nurture_series: ['messages-square', 'violet'], tally_check: ['book-check', 'amber'], vendor_bill: ['receipt', 'red'], prod_plan: ['calendar-range', 'blue'], dispatch_msg: ['truck', 'blue'], export_pack: ['ship', 'violet'], payroll: ['indian-rupee', 'green'], payroll_owner: ['indian-rupee', 'green'], shortlist: ['user-plus', 'violet'] });
AP_SERVER_ONLY.push('dormant', 'nurture_series', 'tally_check', 'vendor_bill', 'prod_plan', 'dispatch_msg', 'export_pack', 'payroll', 'payroll_owner', 'shortlist');
const inr6 = n => '₹' + Math.round(+n || 0).toLocaleString('en-IN');
const lakh6 = n => '₹' + (Math.round((+n || 0) / 1e3) / 100).toLocaleString('en-IN') + ' L';
const asyncPage = (id, load) => () => { setTimeout(load, 0); return `<div id="${id}">${emptyBox('loader', 'Loading…')}</div>`; };
const fillBox = (id, html) => { const b = $('#' + id); if (b) { b.innerHTML = html; if (window.lucide) lucide.createIcons(); } };
const errBox = (id, e) => fillBox(id, `<div class="alert err">${esc(e.message)}</div>`);

/* ---------- Owner Reports ---------- */
let rpMonth = '';
PAGES.reports = asyncPage('rpBox', () => rpLoad());
async function rpLoad() {
  if (!rpMonth) rpMonth = today().slice(0, 7);
  let p, c, h; try { [p, c, h] = await Promise.all([api('/api/reports/profit?month=' + rpMonth), api('/api/reports/cashflow'), api('/api/clients/health')]); } catch (e) { return errBox('rpBox', e); }
  const tbl = (rows, k) => `<table class="tbl"><tr><th>${k}</th><th class="num">Sales</th><th class="num">Raw material</th><th class="num">Profit</th><th class="num">Margin</th></tr>${rows.map(r => `<tr><td>${esc(r.name)}</td><td class="num">${lakh6(r.rev)}</td><td class="num">${lakh6(r.cost)}</td><td class="num"><b>${lakh6(r.profit)}</b></td><td class="num">${r.rev ? Math.round(r.profit / r.rev * 100) : 0}%</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No orders this month</td></tr>'}</table>`;
  fillBox('rpBox', `<div class="card"><div class="row"><h3 style="margin:0">Profit · ${esc(p.month)}</h3><span class="sp"></span><input type="month" value="${rpMonth}" onchange="rpMonth=this.value;rpLoad()"></div>
    <div class="grid g3" style="margin:14px 0">${[['Sales', p.total.rev], ['Raw material', p.total.cost], ['Profit', p.total.profit]].map(([l, v]) => `<div class="kpi"><div class="v">${lakh6(v)}</div><div class="l">${l}</div></div>`).join('')}</div>
    <div class="grid g2"><div class="tw">${tbl(p.byClient, 'Client')}</div><div class="tw">${tbl(p.byProduct, 'Product')}</div></div><p class="muted small">${esc(p.note)}</p></div>
    <div class="card" style="margin-top:16px"><h3>Cash flow · next 5 weeks</h3><div class="tw"><table class="tbl"><tr><th>Week from</th><th class="num">Money in</th><th class="num">Money out</th><th class="num">Net</th><th>Main items</th></tr>
    ${c.weeks.map(w => `<tr><td>${w.from}</td><td class="num">${lakh6(w.in)}</td><td class="num">${lakh6(w.out)}</td><td class="num"><span class="pill ${w.net < 0 ? 'red' : 'green'}">${lakh6(w.net)}</span></td><td class="small muted">${esc(w.items.slice(0, 4).join(' · '))}${w.items.length > 4 ? ' …' : ''}</td></tr>`).join('')}</table></div><p class="muted small">${esc(c.note)}</p></div>
    <div class="card" style="margin-top:16px"><h3>Client health</h3>${healthTable(h)}</div>`);
}
const healthTable = h => `<div class="tw"><table class="tbl"><tr><th>Client</th><th>Score</th><th>Why</th><th class="num">Orders</th><th>Last order</th></tr>${h.map(x => `<tr><td><b>${esc(x.client)}</b></td><td><span class="pill ${x.tone}">${x.score}</span></td><td class="small">${esc(x.why)}</td><td class="num">${x.orders}</td><td>${x.last || '—'}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No clients</td></tr>'}</table></div>`;

/* ---------- Client health on Clients, cash flow on Payments ---------- */
{
  const base = PAGES.clients;
  if (base) PAGES.clients = (...a) => { setTimeout(async () => { let h; try { h = await api('/api/clients/health'); } catch (e) { return; } const n = { red: h.filter(x => x.tone === 'red').length, amber: h.filter(x => x.tone === 'amber').length };
    fillBox('chBox', `<details class="card" style="margin-bottom:16px"><summary><b>Client health</b> <span class="pill red">${n.red} red</span> <span class="pill amber">${n.amber} amber</span> <span class="muted small">from paying on time, ordering and complaints</span></summary><div style="margin-top:10px">${healthTable(h)}</div></details>`); }, 0);
    return `<div id="chBox"></div>` + base(...a); };
}
{
  const base = PAGES.payments;
  PAGES.payments = (...a) => {
    const html = base(...a); if (!(isMain() || me().role === 'Accounts')) return html;
    setTimeout(async () => { let c; try { c = await api('/api/reports/cashflow'); } catch (e) { return; }
      fillBox('cfBox', `<div class="card" style="margin-top:16px"><h3><i data-lucide="waves"></i> Cash flow · next 5 weeks</h3><div class="row" style="gap:10px;flex-wrap:wrap">${c.weeks.map(w => `<div class="cf-week ${w.net < 0 ? 'neg' : ''}"><div class="muted small">${w.from.slice(5)}</div><div class="small">in ${lakh6(w.in)} · out ${lakh6(w.out)}</div><b>${lakh6(w.net)}</b></div>`).join('')}</div></div>`); }, 0);
    return html + '<div id="cfBox"></div>';
  };
}

/* ---------- Automatic lead messages on Campaigns ---------- */
{
  const base = PAGES.campaigns;
  if (base) PAGES.campaigns = (...a) => {
    const html = base(...a); if (!(isMain() || hasFeat('agent') || hasFeat('approveQuote') || me().role === 'Marketing Head')) return html;
    setTimeout(amLoad, 0); return html + '<div id="amBox"></div>';
  };
}
async function amLoad() {
  let m; try { m = await api('/api/auto-msgs'); } catch (e) { return; }
  fillBox('amBox', `<details class="card" style="margin-top:16px"><summary><b>Automatic lead messages</b> <span class="pill ${m.approved ? 'green' : 'amber'}">${m.approved ? 'approved' : 'waiting for approval'}</span> <span class="muted small">first reply outside office hours, and 3 messages to cold leads</span></summary>
    <div class="form" style="margin-top:12px"><label class="full">First reply (outside office hours)<textarea id="amI" rows="2">${esc(m.instant)}</textarea></label>
    ${m.nurture.map((s, i) => `<label>Day<input id="amD${i}" type="number" min="1" max="60" value="${s.day}"></label><label class="full" style="grid-column:span 1">Message ${i + 1}<textarea id="amT${i}" rows="3">${esc(s.text)}</textarea></label>`).join('')}
    <p class="muted small full">Use {name}, {need} and {company}. A client who replies STOP gets nothing more.</p></div>
    <div class="row"><span class="sp"></span><button class="btn p" onclick="amSave(${m.nurture.length})">Save</button></div></details>`);
}
async function amSave(n) {
  const body = { instant: val('amI'), nurture: [...Array(n).keys()].map(i => ({ day: +val('amD' + i), text: val('amT' + i) })) };
  try { const r = await api('/api/auto-msgs', body, 'PUT'); toast(r.approved ? 'Saved' : 'Sent to the Marketing Head for approval'); amLoad(); } catch (e) { toast(e.message); }
}

/* ---------- Production plan ---------- */
PAGES.planning = asyncPage('plBox', () => plLoad());
async function plLoad() {
  let d; try { d = await api('/api/planning'); } catch (e) { return errBox('plBox', e); }
  const rows = (d.current || {}).rows || [], show = (list, title) => `<div class="card" style="margin-top:16px"><h3>${title}</h3>${list.length ? `<div class="tw"><table class="tbl"><tr><th>Day</th><th>Reactor</th><th>Work order</th><th>Product</th><th class="num">Quantity</th><th>Materials</th><th>Use lots first</th></tr>
    ${list.map(r => `<tr><td>${r.day}${r.late ? ' <span class="pill red">after due</span>' : ''}</td><td>${esc(r.machine)}</td><td><a href="#workorders/${esc(r.wo)}">${esc(r.wo)}</a> <span class="muted small">${esc(r.client)}${r.batch ? ' · batch ' + r.batch : ''}</span></td><td>${esc(r.product || '')}</td><td class="num">${r.qty} ${esc(r.unit || '')}</td>
      <td>${r.short && r.short.length ? `<span class="pill red">short: ${esc(r.short.join(', '))}</span>` : '<span class="pill green">OK</span>'}</td><td class="small notranslate">${(r.lots || []).map(x => esc(x.m) + ': ' + esc(x.lots.join(', '))).join('<br>') || '—'}</td></tr>`).join('')}</table></div>` : emptyBox('calendar-range', 'No batches')}</div>`;
  fillBox('plBox', `<div class="toolbar"><span class="muted small">${d.current ? `Plan approved by ${esc(d.current.by)} on ${esc(d.current.at)}.` : 'No approved plan yet.'} A new plan is drafted every Monday at 8 am.${d.pending ? ' One plan is waiting for approval.' : ''}</span><span class="sp"></span>
    <button class="btn p" onclick="plMake()"><i data-lucide="sparkles"></i> Make plan now</button></div>${show(rows, 'Approved plan')}${show(d.preview, 'If planned now')}`);
}
async function plMake() { try { const r = await api('/api/planning', {}); toast(r.id ? 'Plan sent for approval' : 'Nothing to plan'); plLoad(); } catch (e) { toast(e.message); } }

/* ---------- Dispatch & shipments ---------- */
PAGES.shipping = asyncPage('shBox', () => shLoad());
let SH = null;
async function shLoad() {
  try { SH = await api('/api/shipping'); } catch (e) { return errBox('shBox', e); }
  fillBox('shBox', `<div class="card"><h3><i data-lucide="truck"></i> Ready to dispatch</h3>${SH.ready.length ? SH.ready.map(w => `<div class="row sh-row"><div style="flex:1"><b>${esc(w.id)} · ${esc(w.client)}</b><div class="muted small">${esc(w.product)} · ${w.qty} ${esc(w.unit)} · expected ${esc(w.expected || '')}</div>
      ${w.book ? `<div class="small">Truck <b>${esc(w.book.truck)}</b>${w.book.transporter ? ' · ' + esc(w.book.transporter) : ''} · driver ${esc(w.book.driver || '-')} ${esc(w.book.phone || '')} · arrives ${esc(w.book.eta)} <span class="pill ${w.book.status === 'Client told' ? 'green' : 'amber'}">${esc(w.book.status)}</span></div>` : ''}</div>
      <button class="btn sm ${w.book ? '' : 'p'}" onclick="shBook('${w.id}')">${w.book ? 'Change' : 'Book transport'}</button></div>`).join('') : emptyBox('truck', 'Nothing waiting for dispatch')}</div>
    <div class="card" style="margin-top:16px"><h3><i data-lucide="ship"></i> Export orders</h3>${SH.exports.length ? `<div class="tw"><table class="tbl"><tr><th>Order</th><th>Documents</th><th>Shipment</th><th></th></tr>${SH.exports.map(o => `<tr><td><b>${esc(o.id)}</b> ${esc(o.client)}<div class="muted small">${esc(o.country || '')} · ${esc(o.product)} ${o.qty} ${esc(o.unit)}</div></td>
      <td>${o.pack ? `<span class="pill green">sent ${esc(o.pack.at)}</span> ${o.pack.files.map(f => `<a class="small" href="${f.url}" target="_blank" rel="noopener">${esc(f.name.replace(/_.*/, '').replace(/([a-z])([A-Z])/g, '$1 $2'))}</a>`).join(' · ')}` : '<span class="pill amber">being drafted</span>'}</td>
      <td>${o.ship ? `<span class="pill ${o.ship.stage === 'Delivered' ? 'green' : 'blue'}">${esc(o.ship.stage)}</span> <span class="small">${esc(o.ship.number || '')}${o.ship.eta ? ' · ETA ' + esc(o.ship.eta) : ''}</span>` : '<span class="muted small">not booked</span>'}</td>
      <td><button class="btn sm" onclick="shTrack('${o.id}')">Update stage</button></td></tr>`).join('')}</table></div>` : emptyBox('ship', 'No export orders')}<p class="muted small">Each stage update goes to the client on WhatsApp and mail. Set the CHA and chamber of commerce mails in Admin → Settings (chaEmail, chamberEmail) to send them the papers too.</p></div>`);
}
function shBook(id) {
  const w = SH.ready.find(x => x.id === id), b = w.book || {};
  modal('Book transport: ' + id, `<div class="form"><label>Transporter<input id="sbT" value="${esc(b.transporter || '')}"></label><label>Truck number<input id="sbN" value="${esc(b.truck || '')}" placeholder="GJ 17 AB 1234"></label>
    <label>Driver<input id="sbD" value="${esc(b.driver || '')}"></label><label>Driver phone<input id="sbP" value="${esc(b.phone || '')}"></label><label>Expected arrival<input id="sbE" type="date" value="${esc(b.eta || addDays(today(), 2))}"></label>
    <p class="muted small full">The message to ${esc(w.client)} goes after the Marketing Head approves it.</p></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="shBookSave('${id}')">Save</button>`);
}
async function shBookSave(id) { try { await api('/api/shipping/book', { wo: id, transporter: val('sbT'), truck: val('sbN'), driver: val('sbD'), phone: val('sbP'), eta: val('sbE') }); closeModal(); toast('Saved. Message waits for the Marketing Head.'); shLoad(); } catch (e) { toast(e.message); } }
function shTrack(id) {
  const o = SH.exports.find(x => x.id === id), s = o.ship || {};
  modal('Shipment: ' + id, `<div class="form"><label>Stage<select id="stS">${SH.stages.map(x => `<option ${x === s.stage ? 'selected' : ''}>${x}</option>`).join('')}</select></label><label>Mode<select id="stM">${['Sea', 'Air', 'Road'].map(x => `<option ${x === s.mode ? 'selected' : ''}>${x}</option>`).join('')}</select></label>
    <label>Carrier / line<input id="stC" value="${esc(s.carrier || '')}"></label><label>Container, BL or AWB number<input id="stN" value="${esc(s.number || '')}"></label><label>ETA<input id="stE" type="date" value="${esc(s.eta || '')}"></label><label class="full">Note to the client (optional)<input id="stX"></label>
    ${(s.history || []).length ? `<div class="full small muted">${s.history.map(h => `${esc(h.at)} ${esc(h.stage)} (${esc(h.by)})`).join(' → ')}</div>` : ''}</div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="shTrackSave('${id}')">Save and tell the client</button>`);
}
async function shTrackSave(id) { try { await api('/api/shipping/track', { order: id, stage: val('stS'), mode: val('stM'), carrier: val('stC'), number: val('stN'), eta: val('stE'), note: val('stX') }); closeModal(); toast('Updated. The client is told.'); shLoad(); } catch (e) { toast(e.message); } }

/* ---------- Vendor bills ---------- */
PAGES.bills = asyncPage('blBox', () => blLoad());
async function blLoad() {
  let l; try { l = await api('/api/bills'); } catch (e) { return errBox('blBox', e); }
  const tone = { Matched: 'green', Accepted: 'green', Paid: 'grey', Mismatch: 'red', Disputed: 'amber' };
  fillBox('blBox', `<div class="toolbar"><span class="muted small">Vendor invoice mails are read by themselves and matched to the PO. Bills with a PDF only: enter them here.</span><span class="sp"></span><button class="btn p" onclick="blNew()"><i data-lucide="plus"></i> Bill</button></div>
    ${l.length ? `<div class="tw"><table class="tbl"><tr><th>Vendor</th><th>Invoice</th><th>PO</th><th class="num">Qty</th><th class="num">Rate</th><th class="num">Total</th><th>Status</th><th></th></tr>${l.map(b => `<tr><td>${esc(b.vendorName)}</td><td>${esc(b.inv_no)}<div class="muted small">${esc(b.source)}</div></td><td>${esc(b.po || '—')}</td><td class="num">${b.qty || ''}</td><td class="num">${b.rate ? inr6(b.rate) : ''}</td><td class="num">${b.total ? inr6(b.total) : ''}</td>
      <td><span class="pill ${tone[b.status] || 'grey'}">${esc(b.status)}</span>${b.notes ? `<div class="small muted">${esc(b.notes)}</div>` : ''}</td><td>${['Matched', 'Accepted'].includes(b.status) && !b.paid && (isMain() || me().role === 'Accounts') ? `<button class="btn sm" onclick="blPaid(${b.id})">Paid</button>` : b.status === 'Mismatch' ? '<a class="btn sm" href="#approvals">Decide</a>' : ''}</td></tr>`).join('')}</table></div>` : emptyBox('receipt', 'No vendor bills yet')}`);
}
function blNew() {
  modal('Vendor bill', `<div class="form"><label>Vendor<select id="bvV">${S.vendors.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('')}</select></label><label>Invoice number<input id="bvI"></label><label>PO (optional)<input id="bvP" placeholder="PO-7051"></label>
    <label>Quantity<input id="bvQ" type="number"></label><label>Rate<input id="bvR" type="number" step="0.01"></label><label>Total<input id="bvT" type="number" step="0.01"></label></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="blSave()">Check against PO</button>`);
}
async function blSave() { try { const r = await api('/api/bills', { vendor: val('bvV'), inv_no: val('bvI'), po: val('bvP'), qty: val('bvQ'), rate: val('bvR'), total: val('bvT') }); closeModal(); toast(r.dup ? 'Already entered' : r.status === 'Matched' ? 'Matches the PO' : 'Mismatch: ' + r.issues.join('; ')); blLoad(); } catch (e) { toast(e.message); } }
async function blPaid(id) { try { await api(`/api/bills/${id}/paid`, {}); blLoad(); } catch (e) { toast(e.message); } }

/* ---------- Payroll ---------- */
let pyMonth = '';
PAGES.payroll = asyncPage('pyBox', () => pyLoad());
async function pyLoad() {
  let d; try { d = await api('/api/payroll' + (pyMonth ? '?month=' + pyMonth : '')); } catch (e) { return errBox('pyBox', e); }
  pyMonth = d.month; const sh = d.sheet, rows = sh ? sh.rows : d.preview;
  fillBox('pyBox', `<div class="toolbar"><input type="month" value="${d.month}" onchange="pyMonth=this.value;pyLoad()"><span class="pill ${sh ? (sh.status === 'Final' ? 'green' : 'amber') : 'grey'}">${sh ? esc(sh.status) : 'not drafted'}</span>${sh && sh.hr_by ? `<span class="muted small">HR: ${esc(sh.hr_by)}</span>` : ''}${sh && sh.owner_by ? `<span class="muted small">Owners: ${esc(sh.owner_by)}</span>` : ''}<span class="sp"></span>
    ${sh ? `<a class="btn" href="/api/payroll/${d.month}.csv"><i data-lucide="download"></i> Excel (CSV)</a>` : ''}${!sh || sh.status !== 'Final' ? `<button class="btn p" onclick="pyMake()">${sh ? 'Make again' : 'Make draft'}</button>` : ''}</div>
    <div class="tw" style="margin-top:12px"><table class="tbl"><tr><th>Name</th><th class="num">Salary</th><th class="num">Present / days</th><th class="num">Leave</th><th class="num">Absent</th><th class="num">Late</th><th class="num">OT hrs</th><th class="num">Cut</th><th class="num">OT pay</th><th class="num">Incentive</th><th class="num">Net</th></tr>
    ${rows.map(r => `<tr><td><b>${esc(r.name)}</b><div class="muted small">${esc(r.role)}</div></td><td class="num">${inr6(r.salary)}</td><td class="num">${r.present}/${r.workdays}</td><td class="num">${r.leave}</td><td class="num">${r.absent}</td><td class="num">${r.late}${r.lateDays ? ` (−${r.lateDays} d)` : ''}</td><td class="num">${r.otHours}</td><td class="num">${r.cut ? '−' + inr6(r.cut) : ''}</td><td class="num">${r.ot ? '+' + inr6(r.ot) : ''}</td><td class="num">${r.incentive ? '+' + inr6(r.incentive) : ''}</td><td class="num"><b>${inr6(r.net)}</b></td></tr>`).join('')}
    <tr><td><b>Total</b></td><td class="num">${inr6(rows.reduce((a, r) => a + r.salary, 0))}</td><td colspan="8"></td><td class="num"><b>${inr6(rows.reduce((a, r) => a + r.net, 0))}</b></td></tr></table></div>
    <p class="muted small">Rules: salary ÷ working days per day; every 3 late marks (15+ minutes) = half a day; approved leave is paid; overtime after the first 30 minutes at 1.5 times. HR approves, then the owners.</p>`);
}
async function pyMake() { try { await api('/api/payroll', { month: pyMonth }); toast('Draft made. HR approves it in Approvals.'); pyLoad(); } catch (e) { toast(e.message); } }

/* ---------- Hiring ---------- */
PAGES.hiring = asyncPage('hrBox', () => hrLoad());
let HR6 = null;
async function hrLoad() {
  try { HR6 = await api('/api/hiring'); } catch (e) { return errBox('hrBox', e); }
  const tone = { New: 'blue', 'Interview booked': 'violet', Hired: 'green', Rejected: 'grey', 'Not shortlisted': 'grey', 'Interview done': 'amber' };
  fillBox('hrBox', `<div class="toolbar"><span class="muted small">CVs sent to the company mailboxes are scored by themselves against the open jobs.</span><span class="sp"></span><button class="btn" onclick="hrCand()">+ CV</button><button class="btn p" onclick="hrJob()"><i data-lucide="plus"></i> Job</button></div>
    ${HR6.jobs.length ? HR6.jobs.map(j => { const cs = HR6.candidates.filter(c => c.job === j.id); return `<div class="card" style="margin-top:14px"><div class="row"><h3 style="margin:0;flex:1">${esc(j.title)} <span class="pill ${j.status === 'Open' ? 'green' : 'grey'}">${esc(j.status)}</span></h3>
      ${j.status === 'Open' ? `<button class="btn sm p" onclick="hrShort(${j.id})">Shortlist for interview</button><button class="btn sm" onclick="hrClose(${j.id})">Close</button>` : ''}</div>
      <details style="margin:8px 0"><summary class="small">Job post to share (WhatsApp, LinkedIn, Naukri)</summary><div class="ag-msg notranslate" style="white-space:pre-wrap">${esc(j.post)}</div></details>
      ${cs.length ? `<table class="tbl"><tr><th>Candidate</th><th>Score</th><th>Why</th><th>Status</th><th></th></tr>${cs.map(c => `<tr><td><b>${esc(c.name)}</b><div class="muted small">${esc(c.email)} ${esc(c.phone || '')}</div></td><td><span class="pill ${c.score >= 60 ? 'green' : c.score >= 40 ? 'amber' : 'grey'}">${c.score}</span></td><td class="small">${esc(c.why || '')}</td>
        <td><span class="pill ${tone[c.status] || 'grey'}">${esc(c.status)}</span>${c.slot ? `<div class="small">${esc(c.slot)}</div>` : ''}</td><td class="row" style="gap:4px">${['Interview booked', 'Interview done'].includes(c.status) ? `<button class="btn sm" onclick="hrSet(${c.id},'Hired')">Hired</button><button class="btn sm" onclick="hrSet(${c.id},'Rejected')">Not selected</button>` : ''}</td></tr>`).join('')}</table>` : '<div class="muted small">No CVs yet</div>'}</div>`; }).join('') : emptyBox('user-plus', 'Add a job to start')}`);
}
function hrJob() { modal('New job', `<div class="form"><label class="full">Job title<input id="hjT" placeholder="e.g. Sales Executive (Agro)"></label><label class="full">What we need<textarea id="hjD" rows="4" placeholder="Experience, skills, area"></textarea></label><p class="muted small full">AI writes the job post for you to share.</p></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" id="hjGo" onclick="hrJobSave()">Save</button>`); }
async function hrJobSave() { $('#hjGo').disabled = true; try { await api('/api/hiring/jobs', { title: val('hjT'), descr: val('hjD') }); closeModal(); hrLoad(); } catch (e) { toast(e.message); $('#hjGo').disabled = false; } }
function hrCand() { modal('Add a CV', `<div class="form"><label>Job<select id="hcJ">${HR6.jobs.filter(j => j.status === 'Open').map(j => `<option value="${j.id}">${esc(j.title)}</option>`).join('')}</select></label><label>Name<input id="hcN"></label><label>Email<input id="hcE"></label><label>Phone<input id="hcP"></label><label class="full">CV text<textarea id="hcC" rows="7" placeholder="Paste the CV text"></textarea></label></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" id="hcGo" onclick="hrCandSave()">Score it</button>`); }
async function hrCandSave() { $('#hcGo').disabled = true; try { const r = await api('/api/hiring/candidates', { job: val('hcJ'), name: val('hcN'), email: val('hcE'), phone: val('hcP'), cv: val('hcC') }); closeModal(); toast(r.ok ? 'Score ' + r.score : 'Already added'); hrLoad(); } catch (e) { toast(e.message); $('#hcGo').disabled = false; } }
async function hrShort(id) { try { const r = await api(`/api/hiring/jobs/${id}/shortlist`, {}); toast(r.error || 'Shortlist sent to HR for approval'); hrLoad(); } catch (e) { toast(e.message); } }
async function hrClose(id) { try { await api(`/api/hiring/jobs/${id}/close`, {}); hrLoad(); } catch (e) { toast(e.message); } }
async function hrSet(id, st) { try { await api(`/api/hiring/candidates/${id}/status`, { status: st }); hrLoad(); } catch (e) { toast(e.message); } }

/* ---------- Quarter review in My Day → Team ---------- */
{
  const base = tdDraw;
  tdDraw = function () {
    base();
    if (tdTab !== 'team' || !TD) return;
    document.querySelectorAll('#tdBox .tbl tr').forEach((tr, i) => { if (!i) return; const x = TD.team[i - 1], td = tr.lastElementChild; if (x && td) td.insertAdjacentHTML('beforeend', ` <button class="btn sm" onclick="rvOpen('${x.id}','${esc(x.name)}')">Quarter review</button>`); });
  };
}
async function rvOpen(id, name) {
  let r; try { r = await api('/api/reviews?user=' + encodeURIComponent(id)); } catch (e) { return toast(e.message); }
  modal('Review: ' + name, `<h3>${esc(r.current.quarter)}</h3><div class="ag-msg notranslate" style="white-space:pre-wrap">${esc(r.current.text)}</div>${r.past.map(p => `<h3 style="margin-top:14px">${esc(p.quarter)}</h3><div class="ag-msg notranslate" style="white-space:pre-wrap">${esc(p.text)}</div>`).join('')}`, `<button class="btn" onclick="closeModal()">Close</button>`);
}
