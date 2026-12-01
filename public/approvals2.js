/* Phase 1 agents in the app:
   - Approval popup: anything waiting for this person's OK pops up on the dashboard (and every page) with Approve,
     Reject (with a reason) and Open. The same approvals also reach them on WhatsApp (reply A12 / R12 reason).
   - Quotations go to the Marketing Head before they are sent; orders from client POs wait for confirmation.
   - Overdue warning: creating an order or dispatching for a client with overdue payments shows a warning first.
   - Payments → Money received: payments the agent found (WhatsApp, bank mail, SMS, statement) for Accounts to confirm.
   - AI Automation → Control Center: agents on/off, emergency stop, owner brief, activity log. Loaded after campaigns.js. */

FEATURES.push(['approveQuote', 'Approve quotations before they are sent', 'inquiries'], ['approveOrder', 'Confirm new sales orders (from client POs)', 'orders'], ['confirmReceipt', 'Confirm payments received', 'payments']);
DEFAULT_FEATS['Marketing Head'] = [...new Set([...(DEFAULT_FEATS['Marketing Head'] || []), 'approveQuote', 'approveOrder'])];
DEFAULT_FEATS.Accounts = [...new Set([...(DEFAULT_FEATS.Accounts || []), 'confirmReceipt'])];

/* ---------- Approvals from the server: popup + list ---------- */
const AP_IC = { quote: ['file-text', 'blue'], order: ['shopping-bag', 'blue'], receipt: ['banknote', 'green'], campaign: ['megaphone', 'violet'], wo: ['factory', 'blue'], po: ['shopping-cart', 'blue'], vendor: ['building-2', 'violet'], leave: ['calendar-off', 'grey'], lot: ['shield-alert', 'amber'], sample: ['test-tubes', 'amber'], pay_hold: ['pause-circle', 'amber'] };
const AP_SERVER_ONLY = ['quote', 'order', 'receipt', 'campaign']; // the others are already worked out in the app
let apSeen = new Set(), apQueue = [], apFirst = true, apTimer = null;
let apList = [];
async function apPoll() {
  if (!S || !S.user || document.hidden) return;
  let r; try { r = await api('/api/approvals'); } catch (e) { return; }
  const before = JSON.stringify(apList.map(a => a.id)); apList = r.mine || [];
  // Main logins (owners) get a popup only for what has waited too long or has nobody else to approve it.
  const fresh = apList.filter(a => !apSeen.has(a.id) && (!isMain() || a.escalated || !a.hasApprover));
  apList.forEach(a => apSeen.add(a.id));
  if (fresh.length) { apQueue.push(...fresh.filter(a => !apQueue.some(q => q.id === a.id))); apShow(); }
  if (before !== JSON.stringify(apList.map(a => a.id)) && ['approvals', 'dashboard', ''].includes((location.hash.slice(1) || '').split('/')[0])) rerender();
  apFirst = false;
}
// A floating card in the corner: it stays until handled or put off, and never blocks the page.
function apShow() {
  if (!apQueue.length) return;
  let box = document.getElementById('apFloat');
  if (!box) { box = document.createElement('div'); box.id = 'apFloat'; box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', 'Approvals waiting for you'); document.body.appendChild(box); }
  const shown = [...box.querySelectorAll('.ap-card')].map(c => +c.id.slice(3));
  const list = [...shown.map(id => apList.find(a => a.id === id)).filter(Boolean), ...apQueue.splice(0)].filter((a, i, l) => l.findIndex(x => x.id === a.id) === i).slice(0, 5);
  if (!list.length) { box.remove(); return; }
  box.innerHTML = `<div class="apf-h"><i data-lucide="stamp"></i> <b>${list.length === 1 ? 'Needs your OK' : list.length + ' approvals need your OK'}</b><span class="sp"></span><button class="btn sm" onclick="apHide()" aria-label="Later">Later</button></div>
    <div class="ap-pop">${list.map(apCard).join('')}</div><div class="muted small apf-f">Also on your WhatsApp: reply A and the number to approve, R and the number with a reason to reject. <a href="#approvals">All approvals</a></div>`;
  if (window.lucide) lucide.createIcons();
}
function apHide() { const b = document.getElementById('apFloat'); if (b) b.remove(); setTimeout(() => { const pend = apList.filter(a => !isMain() || a.escalated || !a.hasApprover); if (pend.length) { apQueue.push(...pend); apShow(); } }, 15 * 60e3); }
const apCard = a => { const [ic, tone] = AP_IC[a.kind] || ['stamp', 'grey']; return `<div class="ap-card" id="apc${a.id}"><div class="row" style="gap:8px;align-items:flex-start"><span class="ai ${tone}"><i data-lucide="${ic}"></i></span>
  <div style="flex:1;min-width:0"><div class="row" style="gap:6px;flex-wrap:wrap"><b>${esc(a.title)}</b><span class="pill grey">${esc(a.label)}</span><span class="pill">#${a.id}</span></div><div class="muted small" style="margin-top:2px">${esc(a.sub)}</div></div></div>
  <div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap"><button class="btn sm p" onclick="apDo(${a.id},'approve')">Approve</button><button class="btn sm" onclick="apRejectBox(${a.id})">Reject</button><a class="btn sm" href="#${esc(a.link)}" onclick="if(document.querySelector('#modal .ap-pop'))closeModal()">Open</a></div><div id="apr${a.id}"></div></div>`; };
function apRejectBox(id) { $('#apr' + id).innerHTML = `<div class="row" style="gap:6px;margin-top:6px"><input id="aprw${id}" placeholder="Reason (the person who raised it will see it)" style="flex:1"><button class="btn sm" onclick="apDo(${id},'reject')">Reject</button></div>`; $('#aprw' + id).focus(); }
async function apDo(id, act) {
  const body = act === 'reject' ? { reason: val('aprw' + id) } : {};
  if (act === 'reject' && !String(body.reason || '').trim()) return toast('Write the reason');
  try {
    await api(`/api/approvals/${id}/${act}`, body);
    toast(act === 'approve' ? 'Approved' : 'Rejected');
    const c = $('#apc' + id); if (c) c.remove();
    apList = apList.filter(a => a.id !== id);
    if ($('#modal .ap-pop') && !$('#modal .ap-card')) closeModal();
    const fl = document.getElementById('apFloat'); if (fl && !fl.querySelector('.ap-card')) fl.remove(); else if (fl) apShow();
    if (typeof poll === 'function') await poll();
    rerender();
  } catch (e) { toast(e.message); }
}
function apOpen(id) { const a = apList.find(x => x.id === id); if (!a) return toast('Not waiting for you any more'); modal(`<i data-lucide="stamp"></i> ${esc(a.label)}`, `<div class="ap-pop">${apCard(a)}</div>`); if (window.lucide) lucide.createIcons(); }
async function apOpenRef(kind, ref) { if (!apList.some(a => a.kind === kind && a.ref === ref)) await apPoll(); const a = apList.find(x => x.kind === kind && x.ref === ref); a ? apOpen(a.id) : toast('Only the approver can confirm this'); }
// The approvals page and dashboard card also list the agents' approvals (quotations, orders, money received, campaigns).
{
  const base = approvalsFor;
  approvalsFor = function () {
    const out = base();
    apList.filter(a => AP_SERVER_ONLY.includes(a.kind)).forEach(a => { const [ic, tone] = AP_IC[a.kind] || ['stamp', 'grey'];
      out.push({ type: a.label, ic, tone, div: a.div, title: esc(a.title), sub: esc(a.sub), by: a.kind === 'quote' ? 'Sales' : 'Agent', who: { quote: 'Marketing Head', order: 'Marketing Head', receipt: 'Accounts', campaign: 'Marketing Head' }[a.kind], feat: '', act: `apOpen(${a.id})`, cta: 'Review', href: '#' + a.link, mine: true }); });
    return out;
  };
}
// Opening the approvals page asks the server at once.
{ const base = PAGES.approvals; PAGES.approvals = (...a) => { if (!apStart.busy) { apStart.busy = 1; setTimeout(() => apPoll().finally(() => { apStart.busy = 0; }), 0); } return base(...a); }; }
function apStart() { clearInterval(apTimer); apTimer = setInterval(apPoll, 20000); setTimeout(apPoll, 1500); }
document.addEventListener('visibilitychange', () => { if (!document.hidden) apPoll(); });
setInterval(() => { if (S && S.user && !apTimer) apStart(); }, 3000);

/* ---------- Quotations: Marketing Head approves first, then it really goes (with the PDF) ---------- */
sendSim = function (id, ch) {
  const q = S.inquiries.find(x => x.id === id), m = mailFor(q);
  const lead = S.leads.find(l => l.company === q.company) || {}, cl = S.clients.find(c => c.name === q.company) || {}, phone = cl.whatsapp || cl.phone || lead.phone || '';
  if (ch === 'WhatsApp' && !phone) return toast('No WhatsApp number for ' + q.company + '. Add it on the client or lead.');
  if (ch === 'Mail' && !q.email) return toast('No email on this inquiry');
  const wa = `Dear ${q.company}, thank you for your inquiry. ${q.productId ? `Please find our quotation ${q.id} for ${prod(q.productId).name} attached.` : 'Please find our introduction attached.'} - ${me().name}, ${coName(q.div)}`;
  q.quoteDraft = { ch, subject: m.subject, body: m.body, wa, email: ch === 'Mail' ? q.email : '', phone: ch === 'WhatsApp' ? phone : '', by: me().name, byId: me().id, at: today() };
  q.status = 'Quote awaiting approval';
  logA(`${q.id}: quotation ready, ${hasFeat('approveQuote') || isMain() ? 'sending' : 'sent to the Marketing Head for approval'}`);
  closeModal(); save(); rerender();
  toast(hasFeat('approveQuote') || isMain() ? `Sending on ${ch} with the quotation PDF` : 'Sent to the Marketing Head for approval. It goes to the client once approved.');
  setTimeout(apPoll, 1500);
};

/* ---------- Overdue warning before an order or a dispatch ---------- */
const odOf = client => S.payments.filter(p => p.client === client && p.status === 'Pending' && p.due && p.due < today());
const odText = l => `${l.length} overdue payment${l.length > 1 ? 's' : ''}, ${money(l.reduce((a, p) => a + p.amount, 0), l[0].currency)} in total, oldest due ${[...l].sort((a, b) => a.due.localeCompare(b.due))[0].due}`;
{
  const base = saveOrder; let okFor = '';
  saveOrder = function (inqId) {
    const c = val('oc').trim(), l = odOf(c);
    if (l.length && okFor !== c) {
      okFor = c; const mb = $('#modal .mb');
      if (mb && !$('#odWarn')) mb.insertAdjacentHTML('afterbegin', `<div class="alert err od-pop" id="odWarn"><i data-lucide="alert-triangle"></i> <b>${esc(c)}</b> has ${odText(l)}. Check with Accounts. Click Create again to go ahead.</div>`);
      if (window.lucide) lucide.createIcons(); toast('⚠ ' + c + ' has overdue payments'); return;
    }
    okFor = ''; return base(inqId);
  };
  const ns = nextStage;
  nextStage = function (id, opts) {
    const w = S.workorders.find(x => x.id === id);
    if (w && w.approved && w.stage === lastStage(w) - 1 && !(opts && opts.odOk)) {
      const l = odOf(w.client);
      if (l.length) return modal('<i data-lucide="alert-triangle"></i> Overdue payments', `<div class="alert err od-pop"><b>${esc(w.client)}</b> has ${odText(l)}.</div><p class="small">Dispatch ${esc(w.id)} anyway? Accounts and the owners can see who dispatched it.</p>`,
        `<button class="btn" onclick="closeModal()">Wait</button><button class="btn p" onclick="closeModal();logA('${esc(w.id)}: dispatched although ${esc(w.client)} has overdue payments');nextStage('${esc(id)}',${esc(JSON.stringify({ ...(opts || {}), odOk: true }))})">Dispatch anyway</button>`);
    }
    return ns(id, opts);
  };
}

/* ---------- Payments → Money received ---------- */
{
  const base = PAGES.payments;
  PAGES.payments = (...a) => { setTimeout(payInLoad, 0); return `<div id="payIn"></div>` + base(...a); };
}
let PAYIN = [];
async function payInLoad() {
  const box = $('#payIn'); if (!box || !(isMain() || hasFeat('confirmReceipt') || can('payments'))) return;
  try { PAYIN = await api('/api/pay/matches'); await apPoll(); } catch (e) { return; }
  if (!$('#payIn')) return;
  const pend = PAYIN.filter(m => m.status === 'pending'), ap = id => apList.find(a => a.kind === 'receipt' && a.ref === String(id));
  const opts = c => S.payments.filter(p => p.status === 'Pending' && (!c || p.client === c)).map(p => `<option value="${p.id}">${esc(p.client)} · ${p.order} ${esc(p.label)} ${money(p.amount, p.currency)} (due ${p.due})</option>`).join('');
  box.innerHTML = `<div class="card" style="margin-bottom:16px"><h3><i data-lucide="banknote"></i> Money received <span class="pill ${pend.length ? 'amber' : 'green'}">${pend.length} to confirm</span><span class="sp"></span>
      <label class="btn sm" style="margin:0"><i data-lucide="upload"></i> Upload bank statement<input type="file" accept=".xlsx,.xls,.csv" hidden onchange="payStatement(this)"></label></h3>
    <p class="muted small" style="margin-top:0">Found by the payments agent in client WhatsApp messages and screenshots, bank alert mails, bank SMS and bank statements. Confirm each one: the payment is then marked received, Tally gets it and the client gets a thank-you.</p>
    ${pend.map(m => `<div class="ap-card"><div class="row" style="gap:8px;flex-wrap:wrap;align-items:center"><b>${esc(m.client || m.from_name || 'Unknown payer')}</b><span class="pill green">${m.amount ? money(m.amount) : 'amount not read'}</span><span class="pill grey">${esc(m.source)}</span>${m.utr ? `<span class="muted small">UTR ${esc(m.utr)}</span>` : ''}${m.file ? `<a class="btn sm" href="${esc(m.file)}" target="_blank"><i data-lucide="image"></i> Screenshot</a>` : ''}</div>
      ${m.text ? `<div class="muted small" style="margin-top:4px">${esc(m.text.slice(0, 200))}</div>` : ''}
      <div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap;align-items:center">${m.payment_id ? `<span class="small">→ ${esc(m.match_text)}</span>` : `<select id="pm${m.id}" style="max-width:420px"><option value="">Choose the instalment…</option>${opts(m.client) || opts('')}</select><button class="btn sm" onclick="payAssign(${m.id})">Use this</button>`}
        <span class="sp"></span>${m.payment_id && ap(m.id) && (isMain() || hasFeat('confirmReceipt')) ? `<button class="btn sm p" onclick="apDo(${ap(m.id).id},'approve').then(payInLoad)">Confirm received</button><button class="btn sm" onclick="apOpen(${ap(m.id).id})">Not ours</button>` : m.payment_id ? '<span class="muted small">Waiting for Accounts</span>' : ''}</div></div>`).join('') || emptyBox('banknote', 'Nothing to confirm. Payments told on WhatsApp, bank alerts and uploaded statements show up here.')}</div>`;
  if (window.lucide) lucide.createIcons();
}
async function payAssign(id) { const v = val('pm' + id); if (!v) return toast('Choose the instalment'); try { await api(`/api/pay/matches/${id}/assign`, { payment_id: v }); await apPoll(); payInLoad(); } catch (e) { toast(e.message); } }
async function payStatement(inp) {
  const f = inp.files[0]; if (!f) return;
  try {
    const X = await needXLSX(), wb = X.read(await f.arrayBuffer(), { type: 'array', cellDates: true }), rows = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false });
    const hi = rows.findIndex(r => r.some(c => /narration|description|particulars|remarks/i.test(c || '')) && r.some(c => /credit|deposit|\bcr\b/i.test(c || '')));
    if (hi < 0) return toast('Could not find the Narration and Credit columns in this file');
    const h = rows[hi].map(c => String(c || '').toLowerCase()), col = re => h.findIndex(c => re.test(c));
    const ci = { date: col(/date/), narration: col(/narration|description|particulars|remarks/), credit: col(/credit|deposit|\bcr\b/), ref: col(/ref|chq|cheque|utr/) };
    const data = rows.slice(hi + 1).map(r => ({ date: r[ci.date] || '', narration: r[ci.narration] || '', credit: r[ci.credit] || '', ref: ci.ref > -1 ? r[ci.ref] || '' : '' })).filter(r => +String(r.credit).replace(/[^\d.]/g, '') > 0);
    const r = await api('/api/pay/statement', { rows: data });
    toast(`${data.length} credits read: ${r.found} new, ${r.matched} matched to an instalment`); await apPoll(); payInLoad();
  } catch (e) { toast(e.message); }
  inp.value = '';
}

/* ---------- AI Automation → Control Center ---------- */
async function ccLoad() {
  const box = $('#ccBox'); if (!box) return;
  let d, lg = []; try { d = await api('/api/agents'); if (d.canAdmin) lg = await api('/api/agents/log'); } catch (e) { box.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  const c = d.cfg, A = d.canAdmin, sw = (k, onv) => A && (['order', 'payment', 'brief', 'production', 'procurement', 'dispatch', 'leads', 'people', 'machines'].includes(k) || (d.extra || []).includes(k)) ? `<button class="btn sm" onclick="ccSet({${k}:${!onv}})">${onv ? 'Switch off' : 'Switch on'}</button>` : '';
  box.innerHTML = `${c.stopAll ? `<div class="alert err" style="margin:6px 0 12px"><b>Emergency stop is on.</b> No agent sends or replies. Approvals still reach people.${A ? ' <button class="btn sm p" onclick="ccSet({stopAll:false})">Start the agents again</button>' : ''}</div>` : ''}
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:center;margin:6px 0 10px"><span class="small">WhatsApp: <b>${esc(d.whatsapp)}</b> · Groq: <b>${d.groq ? 'connected' : 'not set'}</b> · approvals waiting: <b>${d.pendingApprovals}</b></span><span class="sp"></span>
      ${A && !c.stopAll ? `<button class="btn sm cc-stop" onclick="ccStop()"><i data-lucide="octagon-x"></i> Emergency stop</button>` : ''}</div>
    <div class="tw"><table class="tbl"><tr><th>Agent</th><th>What it does</th><th>Who decides</th><th>Last 24 h</th><th>Status</th><th></th></tr>
    ${d.list.map(x => `<tr><td><b>${esc(x.name)}</b></td><td class="small">${esc(x.what)}</td><td class="small">${esc(x.mode)}</td><td class="num">${x.today}</td><td>${c.stopAll ? '<span class="pill red">Stopped</span>' : x.on ? '<span class="pill green">On</span>' : '<span class="pill grey">Off</span>'}</td>
      <td>${sw(x.id, x.on) || (x.id === 'followups' ? `<button class="btn sm" onclick="agTab='todo';agDraw()">Open</button>` : x.id === 'bot' ? `<button class="btn sm" onclick="agTab='wa';agDraw()">Open</button>` : x.id === 'campaigns' ? '<a class="btn sm" href="#campaigns">Open</a>' : x.id === 'approvals' ? '<a class="btn sm" href="#approvals">Open</a>' : '')}</td></tr>`).join('')}</table></div>
    ${A ? `<div class="grid g2" style="gap:14px;margin-top:14px"><div class="ag-card"><h3 style="margin:0 0 8px"><i data-lucide="sunrise"></i> Owner brief</h3>
      <div class="small">Goes to: ${d.owners.map(o => `${esc(o.name)} ${o.phone ? '✅' : '<span class="red-t">(no WhatsApp number: add it in Admin → Users)</span>'}`).join(', ') || '<span class="red-t">no owner login</span>'}</div>
      <div class="form" style="margin-top:8px"><label>Time (IST)<input id="ccT" value="${esc(c.briefTime)}" placeholder="08:30"></label><label>Also send to (numbers, comma)<input id="ccX" value="${esc((c.briefExtra || []).join(', '))}"></label>
      <label>Big order note above (₹)<input id="ccO" type="number" value="${c.bigOrder}"></label><label>Big payment note above (₹)<input id="ccP" type="number" value="${c.bigPay}"></label></div>
      <div class="row" style="gap:6px;margin-top:8px"><button class="btn sm p" onclick="ccSaveBrief()">Save</button><button class="btn sm" onclick="ccPreview()">Preview</button><button class="btn sm" onclick="ccSendBrief()">Send now</button></div><div id="ccPv"></div></div>
      <div class="ag-card"><h3 style="margin:0 0 8px"><i data-lucide="scroll-text"></i> What the agents did</h3><div class="cc-log">${lg.slice(0, 60).map(l => `<div class="small"><span class="muted">${agTime(l.at)}</span> · <b>${esc(l.agent)}</b> ${esc(l.action)} <span class="muted">${esc(l.ref)}</span><div class="muted">${esc(l.detail)}</div></div>`).join('') || emptyBox('scroll-text', 'Nothing yet')}</div></div></div>` : ''}`;
  if (window.lucide) lucide.createIcons();
}
async function ccSet(ch) { try { await api('/api/agents/config', ch); toast('Saved'); ccLoad(); } catch (e) { toast(e.message); } }
function ccStop() { modal('Emergency stop', '<p>Stop every agent now? No follow-ups, bot replies, campaigns, order or payment agent work until someone starts them again. Approvals and people\'s own messages still work.</p>', `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="closeModal();ccSet({stopAll:true})">Stop all agents</button>`); }
function ccSaveBrief() { ccSet({ briefTime: val('ccT').trim(), briefExtra: val('ccX').split(',').map(s => s.trim()).filter(Boolean), bigOrder: +val('ccO'), bigPay: +val('ccP') }); }
async function ccPreview() { try { const r = await api('/api/agents/brief-preview'); $('#ccPv').innerHTML = `<div class="ag-msg">${esc(r.gu)}</div>`; } catch (e) { toast(e.message); } }
async function ccSendBrief() { try { const r = await api('/api/agents/brief-now', {}); toast(r.sent ? `Brief sent to ${r.sent}` : 'No owner has a WhatsApp number yet: add it in Admin → Users'); $('#ccPv').innerHTML = `<div class="ag-msg">${esc(r.text || '')}</div>`; } catch (e) { toast(e.message); } }
