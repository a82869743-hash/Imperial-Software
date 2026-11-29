/* Sample requests going OUT to clients: Marketing requests → Chirag Sir approves and picks the formulation →
   Nirav Sir (production) prepares with the recipe → Marketing sends by courier → client feedback.
   Plus recipe protection on screen: name across the screen, no copy or print, every view logged. Loaded after owner.js. */

const SR_STEPS = ['Waiting approval', 'Approved', 'Prepared', 'Sent', 'Feedback'];
const srTone = s => ({ 'Waiting approval': 'amber', Approved: 'blue', Prepared: 'blue', Sent: 'green', Feedback: 'green', Rejected: 'red' }[s] || 'grey');
let srFilter = 'open';

// Notify everyone (except owners in simple view) who has a feature; Super Admins only when nobody else has it.
function notifyFeat(f, text, needs) {
  const who = S.users.filter(u => u.active !== false && u.role !== 'Super Admin' && featsOf(u).includes(f) && (!needs || pagesOf(u).includes(needs)));
  (who.length ? who : S.users.filter(u => u.role === 'Super Admin' && !u.simple)).forEach(u => notify(u.id, text));
}
const notifyName = (name, text) => S.users.filter(u => u.name.split(' ')[0] === String(name || '').split(' ')[0]).forEach(u => notify(u.id, text));
const srLog = (r, s, extra = {}) => { r.log = r.log || []; r.log.push({ s, by: me().name, at: today(), ...extra }); };

PAGES.sampling = () => {
  const all = S.sampleReqs.filter(inDiv), open = all.filter(r => !['Feedback', 'Rejected'].includes(r.status));
  const list = srFilter === 'open' ? open : all;
  const late = open.filter(r => r.needBy && r.needBy < today() && !['Sent'].includes(r.status));
  return `<div class="toolbar"><div class="seg"><button class="${srFilter === 'open' ? 'on' : ''}" onclick="srFilter='open';rerender()">Open (${open.length})</button><button class="${srFilter === 'all' ? 'on' : ''}" onclick="srFilter='all';rerender()">All (${all.length})</button></div><span class="sp"></span>
    <button class="btn p" onclick="srForm()"><i data-lucide="plus"></i> Request a sample</button></div>
  <div class="grid g4 kpis">${[['Waiting for Chirag Sir', open.filter(r => r.status === 'Waiting approval').length, 'stamp'], ['To prepare', open.filter(r => r.status === 'Approved').length, 'flask-conical'], ['Ready to send', open.filter(r => r.status === 'Prepared').length, 'package-check'], ['Late', late.length, 'alarm-clock']].map(([l, n, ic]) => `<div class="card kpi"><i class="ic" data-lucide="${ic}"></i><div class="v">${n}</div><div class="l">${l}</div></div>`).join('')}</div>
  ${list.map(srCard).join('') || emptyBox('test-tubes', 'No sample requests yet')}`;
};

function srCard(r) {
  const p = prod(r.productId), step = r.status === 'Rejected' ? -1 : SR_STEPS.indexOf(r.status), late = r.needBy && r.needBy < today() && step >= 0 && step < 3;
  const when = s => (r.log || []).filter(l => l.s === s).pop();
  return `<div class="card sr"><div class="sr-h"><div><b>${r.id} · ${esc(r.client)}</b><div class="muted small">${esc(p.name || '')}${p.alias ? ' (export: ' + esc(p.alias) + ')' : ''} · ${r.qty} ${esc(r.unit)} · ${esc(coShort(r.div))} · requested by ${esc(r.by)} on ${r.at}</div></div>
    <span class="pill ${srTone(r.status)}">${r.status}</span>${late ? '<span class="pill red">Late</span>' : ''}<span class="muted small">Needed by ${r.needBy || '—'}</span></div>
    ${r.status === 'Rejected' ? `<div class="alert err"><i data-lucide="x-circle"></i> Rejected by ${esc(r.rejectedBy || '')}: ${esc(r.reason || '')}</div>` :
    `<div class="sr-steps">${SR_STEPS.map((s, i) => { const l = when(s === 'Waiting approval' ? 'Requested' : s); return `<div class="sr-s ${i < step || (i === step && i === 4) ? 'done' : i === step ? 'cur' : ''}"><span>${i < step || (i === 4 && step === 4) ? '<i data-lucide="check"></i>' : i + 1}</span><b>${s === 'Waiting approval' ? 'Requested' : s}</b><small>${l ? esc(l.by) + ' · ' + l.at : ''}</small></div>`; }).join('')}</div>`}
    <div class="sr-d muted small">${r.purpose ? 'Purpose: ' + esc(r.purpose) + ' · ' : ''}${r.address ? 'Ship to: ' + esc(r.address) : ''}${r.batchNo ? ' · Batch ' + esc(r.batchNo) : ''}${r.courier ? ` · ${esc(r.courier)} ${esc(r.docket || '')}` : ''}${r.feedback ? ` · Client: <b>${esc(r.feedback)}</b> ${esc(r.feedbackNote || '')}` : ''}</div>
    ${r.photo ? `<a href="${r.photo}" target="_blank" rel="noopener"><img class="sr-photo" src="${r.photo}" alt="Packed sample ${r.id}"></a>` : ''}
    <div class="row">${srActions(r)}</div></div>`;
}

function srActions(r) {
  const b = [];
  if (r.status === 'Waiting approval' && (isMain() || hasFeat('approveSample'))) b.push(`<button class="btn sm p" onclick="srApprove('${r.id}')"><i data-lucide="check"></i> Approve</button><button class="btn sm" onclick="srReject('${r.id}')">Reject</button>`);
  if (r.status === 'Approved' && hasFeat('recipes')) b.push(`<button class="btn sm p" onclick="srPrepared('${r.id}')"><i data-lucide="flask-conical"></i> Mark prepared</button>${r.formula ? `<a class="btn sm" href="#lab" onclick="labQ='${esc(r.formula)}'">Open recipe ${esc(r.formula)}</a>` : ''}`);
  if (r.status === 'Prepared') b.push(`<button class="btn sm p" onclick="srSent('${r.id}')"><i data-lucide="truck"></i> Mark sent</button>`);
  if (r.status === 'Sent') b.push(`<button class="btn sm p" onclick="srFeedback('${r.id}')"><i data-lucide="message-square"></i> Record client feedback</button>`);
  if (r.status === 'Feedback' && r.feedback === 'Approved' && can('inquiries')) b.push(`<button class="btn sm" onclick="srToInquiry('${r.id}')"><i data-lucide="arrow-right"></i> Make an inquiry for the order</button>`);
  return b.join('');
}

function srForm() {
  const div = S.division === 'all' ? (myDivs()[0] || 'CHEM') : S.division;
  modal('Request a sample', `<div class="form">
    <label>Client<input id="src" list="srcl" placeholder="Company name"></label><datalist id="srcl">${[...new Set([...S.leads.map(l => l.company), ...S.orders.map(o => o.client), ...(S.clients || []).map(c => c.name)])].map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    <label>Company<select id="srd">${(myDivs().length ? S.divisions.filter(d => myDivs().includes(d.id)) : S.divisions).map(d => `<option value="${d.id}" ${d.id === div ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label>
    <label class="full">Product<select id="srp">${S.products.filter(p => p.make).map(p => `<option value="${p.id}">${esc(p.name)}${p.alias ? ' / ' + esc(p.alias) : ''}</option>`).join('')}</select></label>
    <label>Quantity<input id="srq" type="number" value="1" min="0" step="any"></label>
    <label>Unit<select id="sru"><option>kg</option><option>L</option><option>g</option><option>ml</option><option>pcs</option></select></label>
    <label>Needed by<input id="srn" type="date" value="${addDays(today(), 3)}"></label>
    <label>Client WhatsApp / phone<input id="srph" inputmode="tel"></label>
    <label class="full">Client email<input id="sre" type="email"></label>
    <label class="full">Ship to address<input id="sra"></label>
    <label class="full">Purpose<input id="srpu" placeholder="e.g. field trial, bottle test before order"></label></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="srSave()">Send to Chirag Sir</button>`);
  $('#src').onchange = () => { const c = (S.clients || []).find(x => x.name === val('src')) || S.leads.find(x => x.company === val('src')); if (c) { $('#srph').value = c.whatsapp || c.phone || ''; $('#sre').value = c.email || ''; $('#sra').value = c.address || ''; } };
}
async function srSave() {
  const f = { client: val('src').trim(), div: val('srd'), productId: val('srp'), qty: +val('srq'), unit: val('sru'), needBy: val('srn'), phone: val('srph').trim(), email: val('sre').trim(), address: val('sra').trim(), purpose: val('srpu').trim() };
  if (!f.client || !(f.qty > 0)) return toast('Enter the client and quantity');
  const r = await api('/api/reserve', { prefix: 'SR', count: 1 }).catch(() => null);
  const id = 'SR-' + (r ? r.from : Date.now() % 100000);
  const rec = { id, ...f, by: me().name, at: today(), status: 'Waiting approval', log: [] };
  srLog(rec, 'Requested'); S.sampleReqs.unshift(rec);
  notifyFeat('approveSample', `Sample request ${id} from ${me().name}: ${f.qty} ${f.unit} ${prod(f.productId).name} for ${f.client}, needed by ${f.needBy}. Please approve.`);
  logA(`Sample request ${id} raised for ${f.client}`); closeModal(); save(); rerender(); toast('Sent to Chirag Sir for approval');
}
function srApprove(id) {
  const r = S.sampleReqs.find(x => x.id === id), forms = S.formulations.filter(f => f.productId === r.productId);
  const def = (forms.find(f => f.approved) || forms[0] || {}).batch || '';
  modal('Approve ' + id, `<p class="muted small" style="margin-top:0">${esc(r.client)} · ${r.qty} ${esc(r.unit)} ${esc(prod(r.productId).name || '')}. Nirav Sir gets the task with this formulation.</p>
    <div class="form"><label class="full">Formulation to use<select id="srf">${forms.map(f => `<option value="${esc(f.batch)}" ${f.batch === def ? 'selected' : ''}>${esc(f.batch)} · ${esc(f.version)}${f.approved ? ' (client approved)' : ''}</option>`).join('') || '<option value="">No formulation yet: lab to make one</option>'}</select></label>
    <label class="full">Note for production (optional)<input id="srnote"></label></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="srApproveSave('${id}')">Approve and send to Nirav Sir</button>`);
}
function srApproveSave(id) {
  const r = S.sampleReqs.find(x => x.id === id);
  r.status = 'Approved'; r.formula = val('srf'); r.approvedBy = me().name; r.prodNote = val('srnote').trim(); srLog(r, 'Approved');
  notifyFeat('recipes', `Sample ${id} approved by ${me().name}: prepare ${r.qty} ${r.unit} ${prod(r.productId).name} for ${r.client} by ${r.needBy}. Formulation ${r.formula || 'to be made'} is in the CRM.`, 'workorders');
  notifyName(r.by, `Your sample request ${id} for ${r.client} was approved by ${me().name}.`);
  logA(`Sample ${id} approved`); closeModal(); save(); rerender(); toast('Approved. Nirav Sir has the task.');
}
function srReject(id) {
  modal('Reject ' + id, `<div class="form"><label class="full">Reason<input id="srwhy" placeholder="Tell marketing why"></label></div>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="srRejectSave('${id}')">Reject</button>`);
}
function srRejectSave(id) {
  const r = S.sampleReqs.find(x => x.id === id), why = val('srwhy').trim();
  if (!why) return toast('Give a reason');
  r.status = 'Rejected'; r.reason = why; r.rejectedBy = me().name; srLog(r, 'Rejected');
  notifyName(r.by, `Sample request ${id} for ${r.client} was rejected by ${me().name}: ${why}`);
  closeModal(); save(); rerender();
}
function srPrepared(id) {
  modal('Sample prepared: ' + id, `<div class="form"><label>Batch number<input id="srb"></label><label>QC result<input id="srqc" placeholder="e.g. pH 7.1, clear"></label>
    <label class="full">Photo of the packed sample<input id="srimg" type="file" accept="image/*" capture="environment"></label></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" id="srpb" onclick="srPreparedSave('${id}')">Save</button>`);
}
async function srPreparedSave(id) {
  const r = S.sampleReqs.find(x => x.id === id), file = $('#srimg').files[0];
  if (!val('srb').trim()) return toast('Enter the batch number');
  $('#srpb').disabled = true;
  if (file) { try { r.photo = await uploadFile(file); } catch (e) { $('#srpb').disabled = false; return toast('Photo upload failed'); } }
  r.status = 'Prepared'; r.batchNo = val('srb').trim(); r.qc = val('srqc').trim(); srLog(r, 'Prepared');
  notifyName(r.by, `Sample ${id} for ${r.client} is ready to send (batch ${r.batchNo}).`);
  closeModal(); save(); rerender(); toast('Marked prepared. Marketing can send it.');
}
function srSent(id) {
  modal('Sample sent: ' + id, `<div class="form"><label>Courier<input id="src2" placeholder="e.g. DTDC, Blue Dart"></label><label>Docket number<input id="srdk"></label></div>
    <p class="muted small">The client gets the docket number on WhatsApp and mail.</p>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="srSentSave('${id}')">Save</button>`);
}
function srSentSave(id) {
  const r = S.sampleReqs.find(x => x.id === id);
  if (!val('srdk').trim()) return toast('Enter the docket number');
  r.status = 'Sent'; r.courier = val('src2').trim(); r.docket = val('srdk').trim(); r.sentOn = today(); srLog(r, 'Sent');
  if (typeof clientMessage === 'function') clientMessage({ phone: r.phone, email: r.email, div: r.div, kind: 'sample_sent', vars: { client: r.client, product: prod(r.productId).alias || prod(r.productId).name, courier: r.courier, docket: r.docket, id: r.id } });
  closeModal(); save(); rerender(); toast('Marked sent');
}
function srFeedback(id) {
  modal('Client feedback: ' + id, `<div class="form"><label>Result<select id="srfb"><option>Approved</option><option>Needs change</option><option>Not approved</option></select></label><label class="full">Note<input id="srfn"></label></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="srFeedbackSave('${id}')">Save</button>`);
}
function srFeedbackSave(id) {
  const r = S.sampleReqs.find(x => x.id === id);
  r.status = 'Feedback'; r.feedback = val('srfb'); r.feedbackNote = val('srfn').trim(); srLog(r, 'Feedback');
  notifyFeat('approveSample', `Client feedback on sample ${id} (${r.client}): ${r.feedback}. ${r.feedbackNote}`);
  closeModal(); save(); rerender();
}
function srToInquiry(id) {
  const r = S.sampleReqs.find(x => x.id === id);
  location.hash = 'inquiries';
  setTimeout(() => { if (typeof inquiryForm === 'function') inquiryForm({ company: r.client, email: r.email, div: r.div, productId: r.productId }); }, 80);
}

/* Approvals inbox: Chirag Sir's approvals and production's samples to prepare. */
const _apSampling = approvalsFor;
approvalsFor = function () {
  const out = _apSampling(); if (!S.sampleReqs) return out;
  S.sampleReqs.filter(inDiv).forEach(r => {
    const p = prod(r.productId).name || '';
    if (r.status === 'Waiting approval') out.push({ type: 'Sample request', ic: 'test-tubes', tone: 'amber', div: r.div, title: `${r.id} · ${esc(r.client)}`, sub: `${r.qty} ${esc(r.unit)} ${esc(p)} · needed by ${r.needBy}`, by: esc(r.by), who: 'Chirag Sir', feat: 'approveSample', act: `srApprove('${r.id}')`, cta: 'Approve', href: '#sampling', mine: isMain() || hasFeat('approveSample') });
    if (r.status === 'Approved') out.push({ type: 'Sample to prepare', ic: 'flask-conical', tone: 'blue', div: r.div, title: `${r.id} · ${esc(r.client)}`, sub: `${r.qty} ${esc(r.unit)} ${esc(p)} · formulation ${esc(r.formula || '—')} · by ${r.needBy}`, by: esc(r.approvedBy || ''), who: 'Nirav Sir', feat: 'recipes', act: `srPrepared('${r.id}')`, cta: 'Mark prepared', href: '#sampling', mine: hasFeat('recipes') && can('workorders') });
  });
  return out;
};

// An approval list is a to-do list: it covers every company the login has, not only the one picked in the top bar.
// (The server already sends only the login's own companies.)
const _apEvery = approvalsFor;
approvalsFor = function () { const d = S.division; S.division = 'all'; try { return _apEvery(); } finally { S.division = d; } };

/* ---------- Recipe protection on screen ---------- */
const seenRecipes = new Set();
function protectRecipes() {
  document.querySelectorAll('#view .secret[data-recipe]').forEach(el => {
    const batch = el.dataset.recipe, f = S.formulations.find(x => x.batch === batch);
    if (f && f.secret) { el.innerHTML = `<div class="alert"><i data-lucide="lock"></i> Recipe hidden. This login cannot see formulation recipes.</div>`; el.classList.remove('secret'); return; }
    el.dataset.wm = `${me().name} · ${new Date().toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} · Confidential`;
    if (!seenRecipes.has(batch)) { seenRecipes.add(batch); api('/api/recipe-view', { what: batch }).catch(() => { }); }
  });
}
document.addEventListener('copy', e => { if (e.target.closest && e.target.closest('.secret')) { e.preventDefault(); toast('Recipes cannot be copied'); } }, true);
document.addEventListener('contextmenu', e => { if (e.target.closest && e.target.closest('.secret')) e.preventDefault(); }, true);
const _goSampling = go;
go = function () { _goSampling(); protectRecipes(); };

/* Admin page: who opened which recipe. */
const _adminSampling = PAGES.admin;
PAGES.admin = () => {
  setTimeout(async () => {
    const box = $('#rviews'); if (!box) return;
    const rows = await api('/api/recipe-views').catch(() => []);
    box.innerHTML = rows.length ? `<table class="tbl"><tr><th>When</th><th>Who</th><th>Formulation</th></tr>${rows.slice(0, 50).map(r => `<tr><td>${new Date(r.at).toLocaleString('en-IN')}</td><td>${esc(r.name)}</td><td>${esc(r.what)}</td></tr>`).join('')}</table>` : '<span class="muted">No recipe has been opened yet.</span>';
  }, 0);
  return _adminSampling().replace('<div class="card" style="margin-top:16px"><h3>Audit log</h3>', `<div class="card" style="margin-top:16px"><h3>Recipe views</h3><p class="muted small" style="margin:-4px 0 10px">Every time a formulation recipe is opened.</p><div class="tw" id="rviews"><span class="muted">Loading…</span></div></div><div class="card" style="margin-top:16px"><h3>Audit log</h3>`);
};

PAGE_INFO.sampling = 'Samples for clients: request, Chirag Sir approves, production prepares, marketing sends';
