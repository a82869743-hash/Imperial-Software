/* Round 7 screens: Gate register, Safety, Targets & incentives, batch yield (on Production Plan), PDF uploads (client
   PO on Sales Orders, bill on Vendor Bills, CV on Hiring), customer portal links (Clients), and the owner phone screen
   (today's numbers and approvals with big buttons). Loaded after round6.js. */

NAV[2][1].push(['gate', 'door-open', 'Gate Register'], ['safety', 'hard-hat', 'Safety']);
NAV[1][1].push(['targets', 'trophy', 'Targets & Incentives']);
Object.assign(TITLES, { gate: 'Gate Register', safety: 'Safety', targets: 'Targets & Incentives' });
Object.assign(PAGE_INFO, { gate: 'Visitors and trucks in and out, with photos', safety: 'Daily safety round, equipment checks and incident reports', targets: 'Monthly sales target per person, live progress and incentives' });
Object.assign(AP_IC, { price_notice: ['tags', 'amber'], incentive: ['trophy', 'green'] });
AP_SERVER_ONLY.push('price_notice', 'incentive');
async function upFile(file) {
  if (!file) throw new Error('Choose a file');
  if (file.size > 10 * 1048576) throw new Error('The file is larger than 10 MB');
  const r = await fetch('/api/upload', { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file, credentials: 'same-origin' });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Upload failed'); return j.url;
}
async function readPdf(input, body, done) {
  const btn = document.activeElement; if (btn && btn.tagName === 'BUTTON') btn.disabled = true;
  try { const url = await upFile($(input).files[0]); const r = await api('/api/pdf/read', { url, ...body }); if (r.error) toast(r.error); else done(r); }
  catch (e) { toast(e.message); } finally { if (btn && btn.tagName === 'BUTTON') btn.disabled = false; }
}

/* ---------- PDF uploads on existing pages ---------- */
{
  const base = PAGES.orders;
  PAGES.orders = (...a) => {
    const html = base(...a); if (!can('orders')) return html;
    return `<details class="card pdf-up" style="margin-bottom:14px"><summary><i data-lucide="file-up"></i> <b>Read a client PO (PDF)</b> <span class="muted small">the order agent drafts the sales order for confirmation</span></summary>
      <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap"><select id="poC">${(S.clients || []).map(c => `<option>${esc(c.name)}</option>`).join('')}</select><input id="poF" type="file" accept="application/pdf"><button class="btn p" onclick="readPdf('#poF',{kind:'po',client:val('poC')},r=>{toast('Sales order '+r.id+' drafted: confirm it');setTimeout(()=>location.reload(),900)})">Read PO</button></div></details>` + html;
  };
}
{
  const base = blLoad;
  blLoad = async function () { await base(); const box = $('#blBox'); if (!box) return;
    box.insertAdjacentHTML('afterbegin', `<details class="card pdf-up" style="margin-bottom:14px"><summary><i data-lucide="file-up"></i> <b>Read a bill (PDF)</b></summary><div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap"><select id="bpV">${S.vendors.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('')}</select><input id="bpF" type="file" accept="application/pdf"><button class="btn p" onclick="readPdf('#bpF',{kind:'bill',vendor:val('bpV')},r=>{toast(r.dup?'Already entered':r.status==='Matched'?'Matches the PO':'Mismatch: '+(r.issues||[]).join('; '));blLoad()})">Read bill</button></div></details>`);
    if (window.lucide) lucide.createIcons(); };
}
{
  const base = hrLoad;
  hrLoad = async function () { await base(); const box = $('#hrBox'); if (!box || !HR6) return; const open = HR6.jobs.filter(j => j.status === 'Open'); if (!open.length) return;
    box.insertAdjacentHTML('afterbegin', `<details class="card pdf-up" style="margin-bottom:14px"><summary><i data-lucide="file-up"></i> <b>Add a CV (PDF)</b></summary><div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap"><select id="cvJ">${open.map(j => `<option value="${j.id}">${esc(j.title)}</option>`).join('')}</select><input id="cvN" placeholder="Name"><input id="cvE" placeholder="Email"><input id="cvF" type="file" accept="application/pdf"><button class="btn p" onclick="readPdf('#cvF',{kind:'cv',job:val('cvJ'),name:val('cvN'),email:val('cvE')},r=>{toast(r.ok?'Score '+r.score:'Already added');hrLoad()})">Score CV</button></div></details>`);
    if (window.lucide) lucide.createIcons(); };
}

/* ---------- Customer portal link on Clients ---------- */
{
  const base = PAGES.clients;
  PAGES.clients = (...a) => {
    const html = base(...a); if (!(isMain() || ['Marketing Head', 'Sales Executive', 'Accounts'].includes(me().role))) return html;
    return html + `<div class="card" style="margin-top:16px"><h3><i data-lucide="globe"></i> Customer portal</h3><p class="muted small" style="margin-top:0">Send a client their private page: orders, invoices, COAs, payments due, shipments and a reorder button. The link works for 6 months.</p>
      <div class="row" style="gap:8px;flex-wrap:wrap"><select id="ptC" style="flex:1">${(S.clients || []).filter(inDiv).map(c => `<option>${esc(c.name)}</option>`).join('')}</select><button class="btn" onclick="ptLink(false)">Copy link</button><button class="btn p" onclick="ptLink(true)">Send on WhatsApp and mail</button></div><div id="ptOut" class="small" style="margin-top:8px"></div></div>`;
  };
}
async function ptLink(send) {
  try { const r = await api('/api/portal/link', { client: val('ptC'), send }); $('#ptOut').innerHTML = `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a>`; try { await navigator.clipboard.writeText(r.url); } catch (e) { } toast(send ? 'Sent to the client' : 'Link copied'); } catch (e) { toast(e.message); }
}

/* ---------- Gate register ---------- */
PAGES.gate = asyncPage('gtBox', () => gtLoad());
let GT = null;
async function gtLoad() {
  try { GT = await api('/api/gate'); } catch (e) { return errBox('gtBox', e); }
  const inside = GT.rows.filter(r => !r.out_at && r.kind !== 'Truck out'), t = ts => new Date(ts).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
  fillBox('gtBox', `<div class="row gt-btns">${[['Visitor', 'user', 'Visitor in'], ['Truck in', 'truck', 'Truck in'], ['Truck out', 'truck', 'Truck out']].map(([k, ic, l]) => `<button class="btn p" onclick="gtForm('${k}')"><i data-lucide="${ic}"></i> ${l}</button>`).join('')}</div>
    <div class="card" style="margin-top:14px"><h3>Inside now (${inside.length})</h3>${inside.map(r => `<div class="row gt-row">${r.photo ? `<img src="${r.photo}" alt="" class="gt-ph">` : `<span class="ai blue"><i data-lucide="${r.kind === 'Visitor' ? 'user' : 'truck'}"></i></span>`}<div style="flex:1"><b>${esc(r.name || r.vehicle)}</b> <span class="muted small">${esc(r.kind)} · ${t(r.at)}${r.company ? ' · ' + esc(r.company) : ''}${r.vehicle && r.name ? ' · ' + esc(r.vehicle) : ''}${r.ref ? ' · ' + esc(r.ref) : ''}${r.purpose ? ' · ' + esc(r.purpose) : ''}</span></div><button class="btn sm" onclick="gtOut(${r.id})">Out</button></div>`).join('') || '<div class="muted small">Nobody inside.</div>'}</div>
    <div class="card" style="margin-top:14px"><h3>Today</h3><div class="tw"><table class="tbl"><tr><th>Time</th><th>Who / vehicle</th><th>Type</th><th>For</th><th>Out</th></tr>${GT.rows.filter(r => r.day === GT.day).map(r => `<tr><td>${t(r.at)}</td><td><b>${esc(r.name || '')}</b> ${esc(r.vehicle || '')}<div class="muted small">${esc(r.company || '')}</div></td><td>${esc(r.kind)}</td><td>${esc(r.ref || r.purpose || '')}</td><td>${r.out_at ? t(r.out_at) : '—'}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No entries today</td></tr>'}</table></div></div>`);
}
function gtForm(kind) {
  const truck = kind !== 'Visitor';
  modal(kind, `<div class="form">${truck ? `<label>Vehicle number<input id="gV" placeholder="GJ 17 AB 1234"></label><label>Driver<input id="gN"></label><label>Driver phone<input id="gP"></label>
    <label>${kind === 'Truck in' ? 'Goods for (PO)' : 'Dispatch of (work order)'}<select id="gR"><option value="">—</option>${(kind === 'Truck in' ? GT.pos.map(p => `<option value="${p.id}">${p.id} · ${esc(p.vendor)} · ${esc(p.what)}</option>`) : GT.wos.map(w => `<option value="${w.id}">${w.id} · ${esc(w.client)}</option>`)).join('')}</select></label>`
    : `<label>Name<input id="gN"></label><label>Company<input id="gC"></label><label>Phone<input id="gP"></label><label>To meet<select id="gM"><option value="">—</option>${GT.people.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label><label class="full">Purpose<input id="gU"></label>`}
    <label class="full">Photo<input id="gF" type="file" accept="image/*" capture="environment"></label></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" id="gGo" onclick="gtSave('${kind}')">Save</button>`);
}
async function gtSave(kind) {
  $('#gGo').disabled = true;
  try { const f = $('#gF').files[0], photo = f ? await upFile(f) : '';
    await api('/api/gate', { kind, name: val('gN'), company: $('#gC') ? val('gC') : '', phone: val('gP'), vehicle: $('#gV') ? val('gV') : '', purpose: $('#gU') ? val('gU') : '', meet: $('#gM') ? val('gM') : '', ref: $('#gR') ? val('gR') : '', photo });
    closeModal(); toast('Saved'); gtLoad(); } catch (e) { toast(e.message); $('#gGo').disabled = false; }
}
async function gtOut(id) { try { await api(`/api/gate/${id}/out`, {}); gtLoad(); } catch (e) { toast(e.message); } }

/* ---------- Safety ---------- */
PAGES.safety = asyncPage('sfBox', () => sfLoad());
let SF = null;
async function sfLoad() {
  try { SF = await api('/api/safety'); } catch (e) { return errBox('sfBox', e); }
  const tone = { 'Near miss': 'amber', Spill: 'red', Injury: 'red', Fire: 'red', Other: 'grey' };
  fillBox('sfBox', `<div class="row"><button class="btn p sf-report" onclick="sfReport()"><i data-lucide="siren"></i> Report an incident</button><span class="sp"></span></div>
    <div class="grid g2" style="margin-top:14px"><div class="card"><h3>Daily safety round</h3><p class="muted small" style="margin-top:0">On the Production Head's My Day every working day.</p>${SF.round.map(r => `<div class="small" style="padding:4px 0">• ${esc(r)}</div>`).join('')}
      ${isMain() || me().role === 'Production Head' ? `<details style="margin-top:8px"><summary class="small">Edit</summary><textarea id="sfR" rows="6" style="width:100%">${esc(SF.round.join('\n'))}</textarea><button class="btn sm p" onclick="sfRound()">Save</button></details>` : ''}</div>
    <div class="card"><h3>Equipment checks <span class="sp"></span><button class="btn sm" onclick="sfItem()">+ Add</button></h3>${SF.items.map(i => `<div class="row" style="padding:6px 0;border-bottom:1px solid var(--line)"><div style="flex:1"><b>${esc(i.name)}</b> <span class="muted small">${esc(i.kind || '')}${i.place ? ' · ' + esc(i.place) : ''} · every ${i.every} days</span><div class="small">Next check ${esc(i.due)} ${i.due < today() ? '<span class="pill red">overdue</span>' : i.due === today() ? '<span class="pill amber">today</span>' : ''}</div></div><button class="btn sm" onclick="sfChecked(${i.id})">Checked today</button></div>`).join('') || '<div class="muted small">Add fire extinguishers, eye-wash, showers, first-aid boxes…</div>'}</div></div>
    <div class="card" style="margin-top:14px"><h3>Incidents</h3>${SF.incidents.length ? `<div class="tw"><table class="tbl"><tr><th>When</th><th>What</th><th>Where</th><th>Status</th><th></th></tr>${SF.incidents.map(x => `<tr><td>${esc(x.day)}</td><td><span class="pill ${tone[x.kind]}">${esc(x.kind)}</span> ${esc(x.what)}${x.chemical ? `<div class="small muted">${esc(x.chemical)} ${esc(x.qty || '')}</div>` : ''}${x.hurt ? `<div class="small red-t">Hurt: ${esc(x.hurt)}</div>` : ''}</td><td>${esc(x.place || '')}</td>
      <td>${esc(x.status)}${x.closed_note ? `<div class="small muted">${esc(x.closed_note)}</div>` : ''}</td><td>${x.status === 'Open' && (isMain() || ['Production Head', 'HR'].includes(me().role)) ? `<button class="btn sm" onclick="sfClose(${x.id})">Close</button>` : ''}</td></tr>`).join('')}</table></div>` : '<div class="muted small">No incidents reported.</div>'}</div>`);
}
function sfReport() {
  modal('Report an incident', `<div class="form"><label>What happened<select id="iK">${['Near miss', 'Spill', 'Injury', 'Fire', 'Other'].map(k => `<option>${k}</option>`).join('')}</select></label><label>Where<input id="iP" placeholder="e.g. Reactor R-1"></label>
    <label class="full">Describe it<textarea id="iW" rows="3"></textarea></label><label>Chemical (if spilled)<input id="iC"></label><label>Quantity<input id="iQ" placeholder="e.g. 20 L"></label><label class="full">Anyone hurt? Who and how<input id="iH"></label>
    <label class="full">What was done<input id="iA"></label><label class="full">Photo<input id="iF" type="file" accept="image/*" capture="environment"></label><p class="muted small full">Spills, injuries and fires go to the Production Head, HR and the owners at once.</p></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" id="iGo" onclick="sfSend()">Report</button>`);
}
async function sfSend() {
  $('#iGo').disabled = true;
  try { const f = $('#iF').files[0], photo = f ? await upFile(f) : ''; await api('/api/safety/incidents', { kind: val('iK'), place: val('iP'), what: val('iW'), chemical: val('iC'), qty: val('iQ'), hurt: val('iH'), action: val('iA'), photo }); closeModal(); toast('Reported'); sfLoad(); } catch (e) { toast(e.message); $('#iGo').disabled = false; }
}
function sfItem() { modal('Safety equipment', `<div class="form"><label>Name<input id="eN" placeholder="Fire extinguisher FE-03"></label><label>Type<select id="eK">${['Fire extinguisher', 'Eye-wash', 'Safety shower', 'First-aid box', 'PPE stock', 'Spill kit', 'Other'].map(k => `<option>${k}</option>`).join('')}</select></label><label>Place<input id="eP"></label><label>Check every (days)<input id="eE" type="number" value="30"></label></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="(async()=>{try{await api('/api/safety/items',{name:val('eN'),kind:val('eK'),place:val('eP'),every:val('eE')});closeModal();sfLoad()}catch(e){toast(e.message)}})()">Save</button>`); }
async function sfChecked(id) { try { await api(`/api/safety/items/${id}/checked`, {}); sfLoad(); } catch (e) { toast(e.message); } }
async function sfRound() { try { await api('/api/safety/round', { items: val('sfR').split('\n') }, 'PUT'); toast('Saved'); sfLoad(); } catch (e) { toast(e.message); } }
function sfClose(id) { modal('Close incident', `<div class="form"><label class="full">What was fixed so it does not happen again<textarea id="iX" rows="3"></textarea></label></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="(async()=>{try{await api('/api/safety/incidents/${id}/close',{note:val('iX')});closeModal();sfLoad()}catch(e){toast(e.message)}})()">Close</button>`); }

/* ---------- Batch yield on Production Plan ---------- */
{
  const base = plLoad;
  plLoad = async function () {
    await base(); const box = $('#plBox'); if (!box) return;
    let y; try { y = await api('/api/yield'); } catch (e) { return; }
    box.insertAdjacentHTML('beforeend', `<div class="card" style="margin-top:16px"><h3><i data-lucide="scale"></i> Batch yield <span class="muted small">loss limit ${y.limit}% unless the product has its own</span></h3>
      ${y.todo.map(w => `<div class="row" style="gap:8px;padding:6px 0"><span style="flex:1"><b>${esc(w.id)}</b> ${esc(w.product)} · ${esc(w.client)} · planned ${w.qty} ${esc(w.unit)}</span><input id="yA${w.id}" type="number" step="0.01" placeholder="Actual ${esc(w.unit)}" style="width:140px"><button class="btn sm p" onclick="ylSave('${w.id}')">Save</button></div>`).join('') || '<div class="muted small">No finished batch waiting for its actual output.</div>'}
      ${y.done.length ? `<div class="tw" style="margin-top:10px"><table class="tbl"><tr><th>Work order</th><th>Product</th><th class="num">Planned</th><th class="num">Actual</th><th class="num">Loss</th><th>By</th></tr>${y.done.map(w => `<tr><td>${esc(w.id)}</td><td>${esc(w.product)}</td><td class="num">${w.qty} ${esc(w.unit)}</td><td class="num">${w.actual}</td><td class="num"><span class="pill ${w.loss > w.limit ? 'red' : 'green'}">${w.loss}%</span></td><td class="small">${esc(w.by || '')} ${esc(w.on || '')}</td></tr>`).join('')}</table></div>` : ''}</div>`);
    if (window.lucide) lucide.createIcons();
  };
}
async function ylSave(id) { try { const r = await api('/api/yield', { wo: id, actual: val('yA' + id) }); toast(r.over ? `Loss ${r.loss}%: above the limit, Production Head and owners told` : `Loss ${r.loss}%`); plLoad(); } catch (e) { toast(e.message); } }

/* ---------- Targets & incentives ---------- */
let tgMonth = '';
PAGES.targets = asyncPage('tgBox', () => tgLoad());
async function tgLoad() {
  let d; try { d = await api('/api/targets' + (tgMonth ? '?month=' + tgMonth : '')); } catch (e) { return errBox('tgBox', e); }
  tgMonth = d.month; const fin = Object.fromEntries(d.final.map(f => [f.user, f]));
  fillBox('tgBox', `<div class="toolbar"><input type="month" value="${d.month}" onchange="tgMonth=this.value;tgLoad()"><span class="muted small">Incentive: ${d.slabs.map(s => `${s.pct}% of sales at ${s.from}% of target`).join(', ')}</span><span class="sp"></span>${d.canSet ? `<button class="btn" onclick="tgClose()">Work out incentives</button><button class="btn p" onclick="tgSave()">Save targets</button>` : ''}</div>
    <div class="grid g3" style="margin-top:12px">${d.rows.map(r => `<div class="card tg-card"><div class="row"><b style="flex:1">${esc(r.name)}</b><span class="pill ${r.pct >= 100 ? 'green' : r.pct >= 70 ? 'amber' : 'grey'}">${r.pct}%</span></div>
      <div class="kpi" style="margin-top:8px"><div class="v">${inr6(r.sales)}</div><div class="l">of ${d.canSet ? `<input id="tg${r.user}" type="number" value="${r.target || ''}" placeholder="Target ₹" style="width:130px">` : inr6(r.target)} · ${r.orders} order${r.orders === 1 ? '' : 's'}</div></div>
      <div class="bar" style="margin:8px 0"><i style="width:${Math.min(100, r.pct)}%"></i></div><div class="small">${fin[r.user] ? `Incentive approved: <b>${inr6(fin[r.user].amount)}</b>` : r.incentive ? `Incentive so far: <b>${inr6(r.incentive)}</b> (${r.incPct}%)` : 'Reach 100% for an incentive'}</div></div>`).join('') || emptyBox('trophy', 'No sales team')}</div>
    <p class="muted small">Sales count for the person who owns the client's lead. Incentives are worked out on the 1st, approved by the owners and added to the salary sheet.</p>`);
}
async function tgSave() { const rows = [...document.querySelectorAll('[id^=tg]')].filter(e => e.tagName === 'INPUT' && e.type === 'number').map(e => ({ user: e.id.slice(2), amount: e.value })); try { await api('/api/targets', { month: tgMonth, rows }); toast('Targets saved'); tgLoad(); } catch (e) { toast(e.message); } }
async function tgClose() { try { const r = await api('/api/targets/close', { month: tgMonth }); toast(r.error || 'Sent to the owners for approval'); } catch (e) { toast(e.message); } }

/* ---------- Owner phone screen: today + approvals with big buttons ---------- */
{
  const base = ownerDash;
  ownerDash = function () {
    const html = base(), t = today(), sum = (l, f) => l.reduce((a, x) => a + f(x), 0);
    const ord = S.orders.filter(inDiv).filter(o => o.date === t), got = S.payments.filter(inDiv).filter(p => p.status === 'Received' && p.paidOn === t), sent = S.workorders.filter(inDiv).filter(w => w.dispatchedOn === t);
    setTimeout(owApprovals, 0);
    const today6 = `<div class="own-today"><div><span>Orders today</span><b>${ord.length}</b><small>${inrShort(sum(ord, o => toINR(orderTotal(o), o.currency)))}</small></div><div><span>Money in today</span><b>${inrShort(sum(got, p => toINR(p.amount, p.currency)))}</b><small>${got.length} payment${got.length === 1 ? '' : 's'}</small></div><div><span>Dispatched today</span><b>${sent.length}</b><small>${sent.map(w => esc(w.client)).slice(0, 2).join(', ')}</small></div></div><div id="owAp"></div>`;
    return html.replace('<div class="own-g">', today6 + '<div class="own-g">');
  };
}
async function owApprovals() {
  try { await apPoll(); } catch (e) { return; }
  const box = $('#owAp'); if (!box) return;
  const l = (apList || []).slice(0, 6);
  box.innerHTML = l.length ? `<div class="own-aps"><h3>Waiting for your OK (${apList.length})</h3>${l.map(a => `<div class="own-apc"><div><b>${esc(a.title)}</b><span>${esc(a.label)} · ${esc(String(a.sub || '').slice(0, 140))}</span></div>
    <div class="own-apb"><button class="btn p" onclick="owDo(${a.id},'approve')"><i data-lucide="check"></i> Approve</button><button class="btn" onclick="apRejectBox(${a.id})"><i data-lucide="x"></i> Reject</button></div></div>`).join('')}${apList.length > 6 ? '<a class="btn own-full" href="#approvals">See all</a>' : ''}</div>` : '';
  if (window.lucide) lucide.createIcons();
}
async function owDo(id, act) { try { await apDo(id, act); } catch (e) { } setTimeout(owApprovals, 600); }
