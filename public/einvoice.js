/* E-invoice: the e-invoice is made on the GST portal, uploaded here against the invoice, and sent to the client
   on WhatsApp and mail straight away. Invoices still waiting for their e-invoice are listed first. Loaded after alerts.js. */

let einvOnly = false;
const needsEinv = v => v.status !== 'Cancelled' && (!!v.gstin || !!v.export);
const einvState = v => v.status === 'Cancelled' ? 'none' : v.einv && v.einv.sent ? 'sent' : v.einv && v.einv.file ? 'uploaded' : needsEinv(v) ? 'pending' : 'none';
const clientOf = v => (S.clients || []).find(c => (v.gstin && c.gstin === v.gstin) || clKey(c.name) === clKey(v.client));

const _invPage = PAGES.invoices;
PAGES.invoices = () => {
  const all = (S.invoices || []).filter(inDiv), pend = all.filter(v => einvState(v) === 'pending');
  let html = _invPage();
  // Add an E-invoice column to the invoice table and a "pending" filter.
  html = html.replace('<th>Status</th></tr>', '<th>Status</th><th>E-invoice</th></tr>');
  html = html.replace(/(<tr class="click" onclick="viewInvoice\('([^']+)'\)">[\s\S]*?)(<\/tr>)/g, (m, row, no, end) => {
    const v = all.find(x => x.id === no.replace(/&amp;/g, '&')); if (!v) return m;
    if (einvOnly && einvState(v) !== 'pending') return '';
    return row + `<td onclick="event.stopPropagation()">${einvCell(v)}</td>` + end;
  });
  html = html.replace('<h3 style="margin:0;flex:1">All invoices</h3>', `<h3 style="margin:0;flex:1">All invoices</h3><div class="seg"><button class="${einvOnly ? '' : 'on'}" onclick="einvOnly=false;rerender()">All</button><button class="${einvOnly ? 'on' : ''}" onclick="einvOnly=true;rerender()">E-invoice pending (${pend.length})</button></div>`);
  const banner = pend.length ? `<div class="alert warn" style="margin-top:16px"><i data-lucide="file-warning"></i> ${pend.length} invoice${pend.length === 1 ? ' is' : 's are'} waiting for the e-invoice from the GST portal. Upload it and it goes to the client on WhatsApp and mail.<button class="btn sm" onclick="einvOnly=true;rerender()">Show them</button></div>` : '';
  return html.replace('<div class="card" style="margin-top:16px"><div class="row" style="margin-bottom:12px">', banner + '<div class="card" style="margin-top:16px"><div class="row" style="margin-bottom:12px">');
};
function einvCell(v) {
  const s = einvState(v), id = esc(v.id).replace(/'/g, '&#39;');
  if (s === 'sent') return `<span class="pill green">Sent ${v.einv.sent.at.slice(0, 10)}</span><div class="muted small">${esc([v.einv.sent.phone && 'WhatsApp', v.einv.sent.email && 'mail'].filter(Boolean).join(' + '))}</div>`;
  if (s === 'uploaded') return `<button class="btn sm p" onclick="einvForm('${id}')">Send to client</button>`;
  if (s === 'pending') return `<button class="btn sm" onclick="einvForm('${id}')"><i data-lucide="upload"></i> Upload</button>`;
  return v.status === 'Cancelled' ? '' : `<span class="muted small">Not needed</span>`;
}
function einvForm(no) {
  const v = S.invoices.find(x => x.id === no), c = clientOf(v) || {}, e = v.einv || {};
  modal('E-invoice for ' + esc(no), `<p class="muted small" style="margin-top:0">${esc(v.client)} · ${money(v.total, v.currency)} · ${v.date}. Make the e-invoice on the GST portal, then upload the PDF here.</p>
    <div class="form">
    <label class="full">E-invoice PDF${e.file ? ` <a href="${esc(e.file)}" target="_blank" rel="noopener">(uploaded, replace?)</a>` : ''}<input id="evf" type="file" accept="application/pdf,image/*"></label>
    <label class="full">IRN<input id="evirn" class="mono" value="${esc(e.irn || v.irn || '')}" placeholder="64 characters from the portal"></label>
    <label>Ack number<input id="evack" value="${esc(e.ack || '')}"></label><label>Ack date<input id="evad" type="date" value="${esc(e.ackDate || today())}"></label>
    <label>Client WhatsApp<input id="evph" inputmode="tel" value="${esc(c.whatsapp || c.phone || '')}"></label><label>Client email<input id="evem" type="email" value="${esc(c.email || '')}"></label>
    <label class="chk full"><input type="checkbox" id="evsave" checked> Save the number and email to the client for next time</label></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" id="evgo" onclick="einvSave('${esc(no).replace(/'/g, '&#39;')}')">Upload and send to client</button>`);
}
async function einvSave(no) {
  const v = S.invoices.find(x => x.id === no), file = $('#evf').files[0], irn = val('evirn').trim();
  const phone = val('evph').trim(), email = val('evem').trim();
  if (!file && !(v.einv && v.einv.file)) return toast('Choose the e-invoice PDF');
  if (irn && !/^[0-9a-f]{64}$/i.test(irn)) return toast('The IRN should be 64 letters and digits');
  if (!phone && !email) return toast('Enter the client WhatsApp number or email');
  $('#evgo').disabled = true;
  try {
    const url = file ? await uploadFile(file) : v.einv.file;
    v.einv = { ...(v.einv || {}), file: url, irn, ack: val('evack').trim(), ackDate: val('evad'), by: me().name, at: new Date().toISOString() };
    v.irn = irn || v.irn;
    if ($('#evsave').checked) {
      const c = clientOf(v);
      if (c) { if (phone) c.whatsapp = phone; if (email) c.email = email; if (v.gstin && !c.gstin) c.gstin = v.gstin; }
      else if (can('clients')) { const r = await api('/api/reserve', { prefix: 'CL', count: 1 }); S.clients.unshift({ id: 'CL-' + r.from, div: v.div, name: v.client, whatsapp: phone, phone, email, gstin: v.gstin, address: v.addr, country: 'India', added: today(), source: 'E-invoice' }); }
    }
    save(); await flush();
    const r = await api('/api/einvoice/send', { no, phone, email });
    v.einv.sent = r.sent;
    logA(`E-invoice for ${no} uploaded and sent to ${v.client}`);
    closeModal(); await poll(); rerender(); toast('E-invoice sent to the client');
  } catch (e) { $('#evgo').disabled = false; toast(e.message || 'Could not send'); }
}
