/* Tally on the Invoices page: connection status, which invoices are in Tally, an XML file to import by hand,
   and the ledger names that must match Tally. The sending itself is done by tally-connector on the Tally computer. */

let tallyState = null;
const _einvCellT = einvCell;
einvCell = v => _einvCellT(v) + (v.status === 'Cancelled' ? '' : `<div class="tly" data-k="INV:${esc(v.id)}"></div>`);

const _invPageT = PAGES.invoices;
PAGES.invoices = () => {
  setTimeout(loadTally, 0);
  const m = today().slice(0, 7);
  const card = `<div class="card tally-card" style="margin-top:16px"><div class="row" style="gap:12px;flex-wrap:wrap"><span class="ai blue"><i data-lucide="book-open-check"></i></span>
    <div style="flex:1;min-width:220px"><b>Tally</b><div class="muted small" id="tlyMsg">Checking…</div></div>
    <label class="small muted">Month <input type="month" id="tlyMonth" value="${m}"></label>
    <button class="btn" onclick="tallyDownload()"><i data-lucide="download"></i> Download for Tally</button>
    ${isMain() || can('settings') ? `<button class="btn" onclick="tallySettings()"><i data-lucide="settings-2"></i> Tally settings</button>` : ''}</div></div>`;
  return _invPageT().replace('<div class="card" style="margin-top:16px"><div class="row" style="margin-bottom:12px">', card + '<div class="card" style="margin-top:16px"><div class="row" style="margin-bottom:12px">');
};
async function loadTally() {
  const r = await api('/api/tally/status').catch(() => null); if (!r || !$('#tlyMsg')) return;
  tallyState = r;
  const ago = r.lastSeen ? Math.round((Date.now() - r.lastSeen) / 60000) : null;
  $('#tlyMsg').innerHTML = !r.configured ? 'Not connected yet. Set TALLY_KEY on the server and run the connector on the Tally computer, or download the file and import it in Tally.'
    : ago === null ? 'Waiting for the connector on the Tally computer to check in.'
    : `${ago <= 3 ? '<span class="pill green">Connected</span>' : `<span class="pill amber">Last seen ${ago < 120 ? ago + ' min' : Math.round(ago / 60) + ' h'} ago</span>`} ${esc(r.host || '')} · ${r.pending} waiting for Tally`;
  document.querySelectorAll('.tly').forEach(el => {
    const s = r.sync[el.dataset.k];
    el.innerHTML = !s ? '<span class="muted small">Waiting for Tally</span>' : s.status === 'done' ? `<span class="pill green">In Tally</span>${s.error === 'Entered by hand' ? '<div class="muted small">Entered by hand</div>' : ''}` : `<span class="pill red" title="${esc(s.error)}">Tally error</span><div class="muted small">${esc(s.error).slice(0, 80)}</div>`;
  });
}
function tallyDownload() {
  const m = val('tlyMonth') || today().slice(0, 7), [y, mo] = m.split('-').map(Number), last = new Date(y, mo, 0).getDate();
  const a = document.createElement('a');
  a.href = `/api/tally/xml?from=${m}-01&to=${m}-${String(last).padStart(2, '0')}&div=${encodeURIComponent(S.division)}`; a.download = '';
  document.body.appendChild(a); a.click(); a.remove();
}
function tallySettings() {
  const t = ST().tally || {}, f = (k, l, d) => `<label>${l}<input id="tl_${k}" value="${esc(t[k] || '')}" placeholder="${esc(d)}"></label>`;
  modal('Tally settings', `<p class="muted small" style="margin-top:0">Names must match the ledgers and companies in Tally exactly. Leave blank to use the name shown in grey.</p>
    <div class="form">${f('sales', 'Sales ledger', 'Sales')}${f('exportSales', 'Export sales ledger', 'Export Sales')}${f('cgst', 'CGST ledger', 'CGST')}${f('sgst', 'SGST ledger', 'SGST')}${f('igst', 'IGST ledger', 'IGST')}
    ${f('round', 'Round off ledger', 'Round Off')}${f('bank', 'Bank ledger for receipts', 'Bank Account')}${f('debtors', 'Group for new parties', 'Sundry Debtors')}
    <div class="full acc-h"><b>Company name in Tally</b></div>
    ${S.divisions.map(d => `<label>${esc(d.name)}<input id="tlc_${d.id}" value="${esc((t.company || {})[d.id] || '')}" placeholder="${esc(coCfg(d.id).legal || d.name)}"></label>`).join('')}</div>
    <div class="alert info" style="margin-top:12px"><i data-lucide="info"></i> Going live with Tally? Mark the invoices and payments already entered in Tally by hand, so they are not sent again.<button class="btn sm" onclick="tallyMarkAll()">Mark all waiting as already in Tally</button></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="tallySave()">Save</button>`);
  if (window.lucide) lucide.createIcons();
}
function tallySave() {
  const t = {}; ['sales', 'exportSales', 'cgst', 'sgst', 'igst', 'round', 'bank', 'debtors'].forEach(k => { const v = val('tl_' + k).trim(); if (v) t[k] = v; });
  t.company = {}; S.divisions.forEach(d => { const v = val('tlc_' + d.id).trim(); if (v) t.company[d.id] = v; });
  ST().tally = t; save(); logA('Tally settings updated'); closeModal(); toast('Tally settings saved');
}
async function tallyMarkAll() {
  const keys = [...(S.invoices || []).filter(v => inDiv(v) && v.status !== 'Cancelled').map(v => 'INV:' + v.id), ...(S.payments || []).filter(p => inDiv(p) && p.status === 'Received').map(p => 'RCPT:' + p.id)]
    .filter(k => !(tallyState && tallyState.sync[k] && tallyState.sync[k].status === 'done'));
  const r = await api('/api/tally/mark', { keys }).catch(e => toast(e.message)); if (!r) return;
  logA(`Marked ${r.n} invoices and payments as already in Tally`); closeModal(); toast(`${r.n} marked as already in Tally`); loadTally();
}
