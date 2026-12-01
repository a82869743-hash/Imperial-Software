/* Complaints and Renewals pages, and the new approval types from the agents (AI test, certificate, price change,
   reorder reminder, closing message, collections step, complaint reply). Loaded after intern.js. */

SHARED.push('complaints', 'renewals');
FEATURES.push(['reorderMsg', 'Approve reorder reminders to clients', 'orders']);
['Marketing Head', 'Sales Executive'].forEach(r => { DEFAULT_FEATS[r] = [...new Set([...(DEFAULT_FEATS[r] || []), 'reorderMsg'])]; });
NAV[1][1].push(['complaints', 'message-square-warning', 'Complaints']);
NAV[2][1].push(['renewals', 'calendar-clock', 'Renewals']);
Object.assign(TITLES, { complaints: 'Complaints', renewals: 'Renewals' });
Object.assign(PAGE_INFO, { complaints: 'Client complaints: linked to the batch, Lab writes the finding, AI drafts the reply, Marketing Head approves', renewals: 'Licences, MSDS, insurance and other documents that expire, with reminders before they do' });
Object.assign(AP_IC, { test_draft: ['clipboard-check', 'violet'], intern_cert: ['award', 'green'], intern_role: ['user-check', 'green'], price: ['trending-up', 'amber'], reorder: ['repeat', 'blue'], closer: ['handshake', 'blue'], collect: ['banknote', 'red'], complaint_reply: ['message-square-warning', 'amber'] });
AP_SERVER_ONLY.push('test_draft', 'intern_cert', 'intern_role', 'price', 'reorder', 'closer', 'collect', 'complaint_reply');

/* ---------- Complaints ---------- */
const CMP_TONE = { 'Lab check': 'amber', 'Finding ready': 'blue', 'Reply waiting approval': 'violet', Replied: 'green', Closed: 'grey' };
const labMe = () => isMain() || ['Lab / R&D', 'Production Head'].includes(me().role);
let cmpFilter = 'open';
PAGES.complaints = () => {
  const all = (S.complaints || []).filter(c => inDiv(c)), list = all.filter(c => cmpFilter === 'all' || (cmpFilter === 'open' ? !['Replied', 'Closed'].includes(c.status) : ['Replied', 'Closed'].includes(c.status)));
  return `<div class="toolbar"><div class="seg">${[['open', 'Open'], ['done', 'Answered'], ['all', 'All']].map(([k, l]) => `<button class="${cmpFilter === k ? 'on' : ''}" onclick="cmpFilter='${k}';rerender()">${l}</button>`).join('')}</div><span class="sp"></span>
    <button class="btn p" onclick="cmpNew()"><i data-lucide="plus"></i> Complaint</button></div>
    ${list.length ? list.map(c => `<div class="card cmp" style="margin-bottom:12px"><div class="row"><b style="font-size:15px">${esc(c.id)} · ${esc(c.client)}</b><span class="pill ${CMP_TONE[c.status] || 'grey'}">${esc(c.status)}</span><span class="sp"></span><span class="muted small">${esc(c.at)} · ${esc(c.source || '')}</span></div>
      <div style="margin:8px 0" class="notranslate">“${esc(c.text)}”</div>
      <div class="muted small">${c.wo ? `Linked to <a href="#workorders/${esc(c.wo)}">${esc(c.wo)}</a>` : 'No dispatched batch found for this client'}${c.batch ? ' · batch ' + esc(c.batch) : ''}</div>
      ${c.finding ? `<div class="small" style="margin-top:8px"><b>Lab finding:</b> <span class="notranslate">${esc(c.finding)}</span>${c.action ? `<br><b>What we will do:</b> <span class="notranslate">${esc(c.action)}</span>` : ''}</div>` : ''}
      ${c.replyDraft || c.reply ? `<div class="small" style="margin-top:8px"><b>${c.reply ? 'Reply sent' : 'Reply draft'}:</b><div class="ag-msg notranslate">${esc(c.reply || c.replyDraft)}</div></div>` : ''}
      ${c.draftRejected ? `<div class="small red-t">Draft rejected: ${esc(c.draftRejected)}. Update the finding to get a new draft.</div>` : ''}
      <div class="row" style="gap:6px;margin-top:10px">${labMe() && ['Lab check', 'Finding ready'].includes(c.status) ? `<button class="btn sm p" onclick="cmpFinding('${c.id}')"><i data-lucide="microscope"></i> ${c.finding ? 'Edit finding' : 'Write finding'}</button>` : ''}
        ${c.status === 'Reply waiting approval' ? '<a class="btn sm" href="#approvals">Approve the reply</a>' : ''}${c.status === 'Replied' ? `<button class="btn sm" onclick="cmpClose('${c.id}')">Close</button>` : ''}</div></div>`).join('') : emptyBox('smile', 'No complaints here')}`;
};
function cmpNew() {
  modal('New complaint', `<div class="form"><label class="full">Client<input id="cmc" list="cmcl"><datalist id="cmcl">${(S.clients || []).map(c => `<option value="${esc(c.name)}">`).join('')}</datalist></label>
    <label class="full">Complaint<textarea id="cmt" rows="4" placeholder="What the client said"></textarea></label></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="cmpAdd()">Save</button>`);
}
async function cmpAdd() {
  try { const r = await api('/api/complaints', { client: val('cmc'), text: val('cmt'), div: S.division === 'all' ? '' : S.division }); if (r.error) return toast(r.error); closeModal(); toast('Complaint logged. Lab is told.'); setTimeout(() => location.reload(), 600); } catch (e) { toast(e.message); }
}
function cmpFinding(id) {
  const c = S.complaints.find(x => x.id === id);
  modal('Lab finding: ' + id, `<div class="form"><label class="full">What the lab found<textarea id="cmf" rows="4" placeholder="e.g. Retained sample of batch F-DM-210-07 tested OK; water separation 95% at 60°C. Likely dosing too low at site.">${esc(c.finding || '')}</textarea></label>
    <label class="full">What we will do (optional)<textarea id="cma" rows="2" placeholder="e.g. Our engineer will visit on Monday; replacement of 2 drums">${esc(c.action || '')}</textarea></label>
    <p class="muted small full">Do not write the recipe or raw materials here: this goes into the reply to the client.</p></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="cmpFindingSave('${id}')">Save · AI drafts the reply</button>`);
}
function cmpFindingSave(id) {
  const c = S.complaints.find(x => x.id === id), f = val('cmf').trim(); if (!f) return toast('Write the finding');
  c.finding = f; c.action = val('cma').trim(); c.status = 'Finding ready'; c.replyDraft = ''; c.draftRejected = ''; (c.log = c.log || []).push({ s: 'Finding written', at: today(), by: me().name });
  save(); closeModal(); rerender(); toast('Saved. The reply draft goes to the Marketing Head.');
}
function cmpClose(id) { const c = S.complaints.find(x => x.id === id); c.status = 'Closed'; (c.log = c.log || []).push({ s: 'Closed', at: today(), by: me().name }); save(); rerender(); }

/* ---------- Renewals ---------- */
const REN_TYPES = ['Licence', 'MSDS', 'Insurance', 'Factory licence', 'Pollution board consent', 'Explosives / PESO', 'Trade mark', 'ISO certificate', 'Contract', 'Other'];
const daysLeft = d => Math.round((Date.parse(d) - Date.parse(today())) / 864e5);
PAGES.renewals = () => {
  const list = (S.renewals || []).filter(r => inDiv(r)).sort((a, b) => (a.renewed ? 1 : 0) - (b.renewed ? 1 : 0) || String(a.expires).localeCompare(String(b.expires)));
  return `<div class="toolbar"><span class="muted small">Reminders go 30, 15, 7 and 1 day before expiry to the person in charge and the main login; after expiry the owners are told. Accounts also gets the GSTR-1 and GSTR-3B dates.</span><span class="sp"></span><button class="btn p" onclick="renForm()"><i data-lucide="plus"></i> Add</button></div>
    ${list.length ? `<div class="tw"><table class="tbl"><tr><th>Document</th><th>Type</th><th>Company</th><th>Expires</th><th>In charge</th><th></th></tr>
    ${list.map(r => { const n = daysLeft(r.expires); return `<tr><td><b>${esc(r.name)}</b>${r.note ? `<div class="muted small">${esc(r.note)}</div>` : ''}</td><td>${esc(r.type || '')}</td><td>${esc(coShort(r.div) || '')}</td>
      <td>${esc(r.expires)} ${r.renewed ? '<span class="pill green">renewed</span>' : `<span class="pill ${n < 0 ? 'red' : n <= 15 ? 'amber' : 'green'}">${n < 0 ? 'expired ' + -n + ' d ago' : n + ' days left'}</span>`}</td><td>${esc(uname(r.owner) || '')}</td>
      <td class="row" style="gap:4px"><button class="btn sm" onclick="renForm('${r.id}')">Edit</button>${r.renewed ? '' : `<button class="btn sm p" onclick="renDone('${r.id}')">Renewed</button>`}</td></tr>`; }).join('')}</table></div>` : emptyBox('calendar-clock', 'Add licences, MSDS, insurance and other documents that expire')}`;
};
function renForm(id) {
  const r = id ? S.renewals.find(x => x.id === id) : { type: 'Licence', div: S.division === 'all' ? (S.divisions[0] || {}).id : S.division, owner: S.user, expires: addDays(today(), 90) };
  modal(id ? 'Edit renewal' : 'New renewal', `<div class="form"><label class="full">Document<input id="rnn" value="${esc(r.name || '')}" placeholder="e.g. Factory licence Halol"></label>
    <label>Type<select id="rnt">${REN_TYPES.map(t => `<option ${t === r.type ? 'selected' : ''}>${t}</option>`).join('')}</select></label><label>Company<select id="rnd">${divOpts(r.div)}</select></label>
    <label>Expires on<input id="rne" type="date" value="${esc(r.expires || '')}"></label><label>Person in charge<select id="rno">${S.users.filter(u => u.role !== 'Company Login').map(u => `<option value="${u.id}" ${u.id === r.owner ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select></label>
    <label class="full">Note<input id="rnx" value="${esc(r.note || '')}" placeholder="Licence number, where the file is…"></label></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="renSave('${id || ''}')">Save</button>`);
}
function renSave(id) {
  const b = { name: val('rnn').trim(), type: val('rnt'), div: val('rnd'), expires: val('rne'), owner: val('rno'), note: val('rnx').trim() };
  if (!b.name || !b.expires) return toast('Give the document and the expiry date');
  S.renewals = S.renewals || [];
  if (id) Object.assign(S.renewals.find(x => x.id === id), b, { renewed: false }); else S.renewals.push({ id: uid('REN'), ...b });
  save(); closeModal(); rerender();
}
function renDone(id) {
  const r = S.renewals.find(x => x.id === id);
  modal('Renewed: ' + r.name, `<div class="form"><label class="full">New expiry date<input id="rnz" type="date" value="${addDays(r.expires, 365)}"></label></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="(()=>{const r=S.renewals.find(x=>x.id==='${id}');r.history=[...(r.history||[]),{expired:r.expires,renewedOn:today(),by:me().name}];r.expires=val('rnz');r.renewed=false;save();closeModal();rerender();toast('Saved')})()">Save</button>`);
}
