/* Phase 2 in the app: QC specs on products (the production agent holds a batch outside them), the QC hold banner
   and its clearing by Lab, the stock check for people who may see recipes, and the invoice the agent drafted for
   Accounts. Loaded after approvals2.js. */

FEATURES.push(['checkInvoice', 'Check invoices drafted by the dispatch agent', 'invoices']);
DEFAULT_FEATS.Accounts = [...new Set([...(DEFAULT_FEATS.Accounts || []), 'checkInvoice'])];
AP_IC.invoice = ['receipt', 'green']; AP_SERVER_ONLY.push('invoice');

/* ---------- QC specs ---------- */
const mayQC = () => isMain() || hasFeat('qaRelease') || hasFeat('recipes');
{
  const base = PAGES.products;
  PAGES.products = (...a) => (mayQC() ? `<div class="card" style="margin-bottom:14px"><div class="row" style="gap:8px;flex-wrap:wrap;align-items:center"><b><i data-lucide="flask-conical"></i> QC specs</b><span class="muted small">Min and max for each test. A QC reading outside them puts the batch on hold until Lab clears it.</span><span class="sp"></span>
    <select id="qcsP">${S.products.filter(inDiv).map(p => `<option value="${p.id}">${esc(p.name)}${(p.specs || []).length ? ' (' + p.specs.length + ')' : ''}</option>`).join('')}</select><button class="btn sm" onclick="qcSpecs(val('qcsP'))">Edit specs</button></div></div>` : '') + base(...a);
}
function qcSpecs(pid) {
  const p = prod(pid), rows = [...(p.specs || []), { param: '', min: '', max: '', unit: '' }];
  modal('QC specs · ' + esc(p.name), `<p class="muted small" style="margin-top:0">Write QC readings as "Parameter value", e.g. "Viscosity 42 cP". Leave min or max empty when there is no limit.</p>
    <div id="qcsRows">${rows.map((s, i) => qcRow(s, i)).join('')}</div><button class="btn sm" onclick="$('#qcsRows').insertAdjacentHTML('beforeend', qcRow({}, document.querySelectorAll('.qcs-r').length))">+ Test</button>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="qcSave('${pid}')">Save specs</button>`);
}
const qcRow = (s, i) => `<div class="row qcs-r" style="gap:6px;margin-bottom:6px"><input placeholder="Test (e.g. Viscosity)" value="${esc(s.param || '')}" style="flex:2"><input type="number" step="any" placeholder="Min" value="${s.min ?? ''}" style="width:90px"><input type="number" step="any" placeholder="Max" value="${s.max ?? ''}" style="width:90px"><input placeholder="Unit" value="${esc(s.unit || '')}" style="width:80px"></div>`;
function qcSave(pid) {
  const specs = [...document.querySelectorAll('.qcs-r')].map(r => { const [a, b, c, d] = r.querySelectorAll('input'); return { param: a.value.trim(), min: b.value === '' ? '' : +b.value, max: c.value === '' ? '' : +c.value, unit: d.value.trim() }; }).filter(s => s.param);
  if (specs.some(s => s.min !== '' && s.max !== '' && s.min > s.max)) return toast('Min is above max for a test');
  prod(pid).specs = specs; logA(`QC specs for ${prod(pid).name}: ${specs.length} test(s)`); closeModal(); save(); rerender(); toast('QC specs saved');
}

/* ---------- Work order: hold, stock check, invoice draft ---------- */
{
  const base = woDetail;
  woDetail = function (w) {
    if (!w) return base(w);
    let top = '';
    if (w.qcHold && !w.qcHold.cleared) top += `<div class="alert err" style="margin-bottom:12px"><i data-lucide="shield-alert"></i> <b>QC out of spec:</b> ${esc(w.qcHold.param)} ${esc(String(w.qcHold.value))}, spec ${esc(w.qcHold.range)}. The batch is on hold.${isMain() || hasFeat('qaRelease') ? ` <button class="btn sm" onclick="qcClear('${w.id}')">Clear the hold</button>` : ' Lab clears it.'}</div>`;
    if (w.qcHold && w.qcHold.cleared) top += `<div class="alert warn" style="margin-bottom:12px">QC hold cleared by ${esc(w.qcHold.cleared.by)}: ${esc(w.qcHold.cleared.reason)}</div>`;
    if (w.invDraft && !w.invoiced) top += `<div class="alert warn" style="margin-bottom:12px"><i data-lucide="receipt"></i> Invoice drafted by the agent: ${money(w.invDraft.total, w.invDraft.currency)}${w.invDraft.checks.length ? ' · check: ' + esc(w.invDraft.checks.join('; ')) : ''}. ${isMain() || hasFeat('checkInvoice') ? `<button class="btn sm p" onclick="apOpenRef('invoice','${w.id}')">Check and issue</button>` : 'Waiting for Accounts.'}</div>`;
    if (w.invDraftRejected && !w.invoiced) top += `<div class="alert warn" style="margin-bottom:12px">Agent's invoice draft was rejected by ${esc(w.invDraftRejected.by)}: ${esc(w.invDraftRejected.reason)}. Make the invoice from Dispatch.</div>`;
    if (w.approved && (isMain() || hasFeat('recipes'))) { top += `<div id="matBox"></div>`; setTimeout(() => matLoad(w.id), 0); }
    return top + base(w);
  };
}
async function matLoad(id) {
  const box = $('#matBox'); if (!box) return;
  const r = await api('/api/wo/' + encodeURIComponent(id) + '/material').catch(() => null); if (!r || !$('#matBox')) return;
  box.innerHTML = r.ok ? `<div class="alert ok" style="margin-bottom:12px"><i data-lucide="package-check"></i> Raw materials checked by the production agent: all available.</div>`
    : `<div class="alert warn" style="margin-bottom:12px"><i data-lucide="package-x"></i> Short of raw material: ${r.short.map(s => `${esc(s.name)} (need ${s.need} ${esc(s.unit)}, have ${s.have})`).join('; ')}. The procurement agent drafted the purchase order.</div>`;
  if (window.lucide) lucide.createIcons();
}
function qcClear(id) {
  modal('Clear QC hold', `<div class="form"><label class="full">Why is it OK to continue?<input id="qcw" placeholder="e.g. Retested: 41 cP, within spec"></label></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="(()=>{const w=S.workorders.find(x=>x.id==='${id}'),r=val('qcw').trim();if(!r)return toast('Write the reason');w.qcHold.cleared={by:me().name,reason:r,at:today()};logA('${id}: QC hold cleared: '+r);closeModal();save();rerender()})()">Clear hold</button>`);
}
{
  const ns = nextStage;
  nextStage = function (id, opts) {
    const w = S.workorders.find(x => x.id === id);
    if (w && w.qcHold && !w.qcHold.cleared && (flowOf(w)[w.stage] || {}).kind === 'qc') return toast('QC is out of spec. Lab has to clear the hold first.');
    return ns(id, opts);
  };
}

/* ---------- Leads: the lead agent's score ---------- */
{
  const base = PAGES.leads;
  PAGES.leads = (...a) => {
    let html = base(...a);
    const ls = S.leads.filter(inMkt), n = s => ls.filter(l => l.score === s).length;
    ls.filter(l => l.score).forEach(l => { html = html.replace(`<td>${l.id}</td>`, `<td>${l.id}<div><span class="pill ${l.score === 'hot' ? 'red' : l.score === 'warm' ? 'amber' : 'grey'}" title="${esc(l.scoreWhy || '')}">${l.score === 'hot' ? 'Hot' : l.score === 'warm' ? 'Warm' : 'Cold'}</span></div></td>`); });
    return `<div class="card" style="margin-bottom:14px"><div class="row small" style="gap:10px;flex-wrap:wrap;align-items:center"><b><i data-lucide="target"></i> Lead agent</b><span class="pill red">${n('hot')} hot</span><span class="pill amber">${n('warm')} warm</span><span class="pill grey">${n('cold')} cold</span><span class="muted">New leads are scored and given to a sales executive in turn; the first message goes out by itself in office hours.</span></div></div>` + html;
  };
}
