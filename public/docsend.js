/* Sending documents to clients and vendors with their attachments: one "Send" window used everywhere (quotation,
   intro mail, purchase order, order confirmation, COA, invoice, payment reminder, order update). The PDF is made on
   the server; product documents (TDS, MSDS) can be added. Products get a document library. Loaded after records.js. */

const DOC_LABEL = { quotation: 'Quotation', intro: 'Introduction mail', po: 'Purchase order', wo: 'Order confirmation', coa: 'Certificate of analysis', invoice: 'Invoice', payment: 'Payment reminder', update: 'Order update' };
const findClient = (name, email, gstin) => (S.clients || []).find(c => (gstin && c.gstin === gstin) || (email && c.email && c.email.toLowerCase() === String(email).toLowerCase()) || clKey(c.name) === clKey(name || ''));
function docTarget(kind, id) {
  const get = (k, f = 'id') => (S[k] || []).find(x => x[f] === id) || {};
  if (kind === 'quotation' || kind === 'intro') { const q = get('inquiries'), c = findClient(q.company, q.email) || {}, l = S.leads.find(x => x.company === q.company) || {};
    return { rec: q, who: q.company, phone: c.whatsapp || c.phone || l.phone || '', email: q.email || c.email || '', product: q.productId, save: 'client' }; }
  if (kind === 'po') { const p = get('pos'), v = (S.vendors || []).find(x => x.id === p.vendor) || {}; return { rec: p, who: v.name, phone: v.phone || '', email: v.email || '', save: 'vendor', vendor: v }; }
  if (kind === 'invoice') { const v = get('invoices'), c = findClient(v.client, '', v.gstin) || {}; return { rec: v, who: v.client, phone: c.whatsapp || c.phone || '', email: c.email || '', save: 'client' }; }
  if (kind === 'payment') { const p = get('payments'), c = findClient(p.client) || {}; return { rec: p, who: p.client, phone: c.whatsapp || c.phone || '', email: c.email || '', save: 'client' }; }
  const w = get('workorders'), c = findClient(w.client) || {}; return { rec: w, who: w.client, phone: c.whatsapp || c.phone || '', email: c.email || '', product: w.productId, save: 'client' };
}
// opts: { message, subject, defaultsExtra: true }
function sendDoc(kind, id, opts = {}) {
  const t = docTarget(kind, id); if (!t.rec || !t.rec.id && !t.rec.order) return toast('Record not found');
  const docs = t.product ? (prod(t.product).docs || []) : [], auto = n => kind === 'quotation' && (/tds/i.test(n) || (/msds|sds/i.test(n) && prod(t.product).haz));
  const own = !['intro', 'update'].includes(kind);
  modal(`Send ${DOC_LABEL[kind].toLowerCase()} · ${esc(t.who || '')}`, `<div class="form">
    <label>WhatsApp number<input id="sdph" inputmode="tel" value="${esc(t.phone)}" placeholder="+91 98xxx xxxxx"></label>
    <label>Email<input id="sdem" type="email" value="${esc(t.email)}"></label>
    ${opts.subject !== undefined ? `<label class="full">Subject<input id="sdsu" value="${esc(opts.subject)}"></label>` : ''}
    <div class="full"><span class="small muted" style="font-weight:650">Attachments</span>
      ${own ? `<div class="attach-row"><i data-lucide="file-text"></i> ${DOC_LABEL[kind]} PDF${kind === 'payment' ? ' (with the invoice, if made)' : ''} <a href="/api/doc/${kind === 'payment' ? 'invoice' : kind}/${encodeURIComponent(kind === 'payment' ? '' : id)}" target="_blank" rel="noopener" ${kind === 'payment' ? 'hidden' : ''}>Preview</a></div>` : ''}
      ${docs.map((d, i) => `<label class="chk"><input type="checkbox" class="sdx" data-i="${i}" ${auto(d.name) ? 'checked' : ''}> ${esc(d.name)}</label>`).join('')}
      ${!own && !docs.length ? '<span class="muted small">None</span>' : ''}
      ${t.product && !docs.length && kind === 'quotation' ? '<div class="muted small">No TDS / MSDS uploaded for this product yet (Products → Documents).</div>' : ''}</div>
    <label class="full">Message<textarea id="sdmsg" rows="${opts.message && opts.message.length > 300 ? 8 : 3}" placeholder="Leave empty for the standard message">${esc(opts.message || '')}</textarea></label>
    <label class="chk full"><input type="checkbox" id="sdsave" checked> Save the number and email on the ${t.save} for next time</label></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" id="sdgo" onclick="sendDocGo('${kind}','${esc(id).replace(/'/g, '&#39;')}')"><i data-lucide="send"></i> Send</button>`);
  if (window.lucide) lucide.createIcons();
}
async function sendDocGo(kind, id) {
  const t = docTarget(kind, id), phone = val('sdph').trim(), email = val('sdem').trim();
  if (!phone && !email) return toast('Enter a WhatsApp number or an email');
  const docs = t.product ? (prod(t.product).docs || []) : [], extra = [...document.querySelectorAll('#modal .sdx:checked')].map(c => docs[+c.dataset.i]);
  $('#sdgo').disabled = true;
  try {
    if ($('#sdsave').checked) {
      if (t.save === 'vendor' && t.vendor) { if (phone) t.vendor.phone = phone; if (email) t.vendor.email = email; }
      else { const c = findClient(t.who, email); if (c) { if (phone) c.whatsapp = phone; if (email) c.email = email; } else if (can('clients') && t.who) { const r = await api('/api/reserve', { prefix: 'CL', count: 1 }); S.clients.unshift({ id: 'CL-' + r.from, div: t.rec.div, name: t.who, whatsapp: phone, phone, email, country: t.rec.country || 'India', added: today(), source: DOC_LABEL[kind] }); } }
      save(); await flush();
    }
    await api('/api/send-doc', { kind, id, phone, email, extra, message: val('sdmsg'), subject: $('#sdsu') ? val('sdsu') : '' });
    if (kind === 'quotation' || kind === 'intro') { const q = S.inquiries.find(x => x.id === id); if (q && !['Approved'].includes(q.status)) q.status = kind === 'quotation' ? 'Quoted' : 'Intro sent'; }
    if (kind === 'payment') { const p = S.payments.find(x => x.id === id); if (p) p.reminders = (p.reminders || 0) + 1; }
    logA(`${DOC_LABEL[kind]} sent to ${t.who} (${[phone && 'WhatsApp', email && 'mail'].filter(Boolean).join(' + ')})`);
    closeModal(); await poll(); rerender(); toast(`${DOC_LABEL[kind]} sent to ${t.who}`);
  } catch (e) { toast(e.message); const b = $('#sdgo'); if (b) b.disabled = false; }
}

/* ---------- Wire the real sends in place of the old "simulated" ones ---------- */
showMail = (function (orig) {
  return function (id) {
    orig(id);
    const q = S.inquiries.find(x => x.id === id), m = mailFor(q), f = document.querySelector('#modal .mf');
    if (f) f.innerHTML = `<button class="btn" onclick="closeModal()">Close</button><button class="btn p" onclick="closeModal();sendDoc('${q.productId ? 'quotation' : 'intro'}','${id}',{ message: ${esc(JSON.stringify(m.body))}, subject: ${esc(JSON.stringify(m.subject))} })"><i data-lucide="send"></i> Send with attachments</button>`;
    if (window.lucide) lucide.createIcons();
  };
})(showMail);
remind = id => sendDoc('payment', id);
remindAll = function () {
  const od = S.payments.filter(p => inDiv(p) && p.status === 'Pending' && p.due < today());
  if (!od.length) return toast('No overdue payments');
  modal('Overdue payment reminders', `<p class="muted small" style="margin-top:0">Send each reminder (with the order's invoice, if made):</p>${od.map(p => `<div class="attn"><div style="flex:1"><b>${esc(p.client)}</b><div class="muted small">${esc(p.order)} · ${esc(p.label)} · ${money(p.amount, p.currency)} · due ${p.due}${p.reminders ? ' · ' + p.reminders + ' sent before' : ''}</div></div><button class="btn sm p" onclick="sendDoc('payment','${p.id}')">Send</button></div>`).join('')}`);
};
custMsg = function (id) {
  const w = S.workorders.find(x => x.id === id), d = val('cd'), r = val('cr'); w.expected = d; w.customerNote = r; save();
  const txt = `Dear ${w.client},\n\nYour order ${w.order} (${prod(w.productId).alias && w.export ? prod(w.productId).alias : prod(w.productId).name}, ${w.qty} ${w.unit}) is at the "${stageName(w)}" stage. Expected dispatch: ${new Date(d).toDateString()}.${r ? '\nNote: ' + r : ''}\n\nTrack your order live: ${trackUrl(w)}`;
  sendDoc('update', id, { message: txt, subject: `Update on your order ${w.order}` });
};
woConfirmMail = id => { trackUrl(S.workorders.find(x => x.id === id)); sendDoc('wo', id); };
const _coaD = coa;
coa = function (woId) {
  _coaD(woId);
  const f = document.querySelector('#modal .mf');
  if (f) f.insertAdjacentHTML('afterbegin', `<button class="btn" onclick="closeModal();sendDoc('coa','${woId}')"><i data-lucide="send"></i> Send to client</button>`);
  if (window.lucide) lucide.createIcons();
};
const _viewInvD = viewInvoice;
viewInvoice = function (no) {
  _viewInvD(no);
  const v = (S.invoices || []).find(x => x.id === no), f = document.querySelector('#modal .mf');
  if (f && v && v.status !== 'Cancelled') f.insertAdjacentHTML('afterbegin', `<button class="btn" onclick="closeModal();sendDoc('invoice','${esc(no).replace(/'/g, '&#39;')}')"><i data-lucide="send"></i> Send to client</button><a class="btn" href="/api/doc/invoice/${encodeURIComponent(no)}" target="_blank" rel="noopener"><i data-lucide="file-down"></i> PDF</a>`);
  if (window.lucide) lucide.createIcons();
};

/* ---------- Product documents (TDS, MSDS, spec sheets) ---------- */
function productDocs(id) {
  const p = prod(id), docs = p.docs || [];
  modal('Documents · ' + esc(p.name), `${docs.map((d, i) => `<div class="attn"><span class="ai blue"><i data-lucide="file-text"></i></span><div style="flex:1"><b>${esc(d.name)}</b><div class="muted small">${d.at || ''}</div></div><a class="btn sm" href="${esc(d.url)}" target="_blank" rel="noopener">Open</a>${canEdit('products') ? `<button class="btn sm" onclick="productDocDel('${id}',${i})">Remove</button>` : ''}</div>`).join('') || '<p class="muted">No documents yet.</p>'}
    ${can('products') && canEdit('products') ? `<div class="form" style="margin-top:12px"><label>Type<select id="pdt"><option>TDS</option><option>MSDS</option><option>Spec sheet</option><option>Brochure</option><option>Other</option></select></label><label>PDF<input id="pdf" type="file" accept="application/pdf"></label></div>
    <p class="muted small">TDS goes with every quotation; MSDS too when the product is hazardous.</p>` : ''}`,
    `<button class="btn" onclick="closeModal()">Close</button>${can('products') && canEdit('products') ? `<button class="btn p" id="pdgo" onclick="productDocAdd('${id}')"><i data-lucide="upload"></i> Upload</button>` : ''}`);
  if (window.lucide) lucide.createIcons();
}
async function productDocAdd(id) {
  const f = $('#pdf').files[0]; if (!f) return toast('Choose a PDF');
  if (f.type !== 'application/pdf') return toast('Only PDF files');
  $('#pdgo').disabled = true;
  try { const url = await uploadFile(f), p = prod(id); p.docs = [...(p.docs || []), { name: `${val('pdt')} - ${p.name}`, url, at: today() }]; save(); logA(`${val('pdt')} uploaded for ${p.name}`); productDocs(id); }
  catch (e) { toast('Upload failed'); $('#pdgo').disabled = false; }
}
function productDocDel(id, i) { const p = prod(id); p.docs = (p.docs || []).filter((x, j) => j !== i); save(); productDocs(id); }
const _prodPageD = PAGES.products;
PAGES.products = () => _prodPageD().replace(/onclick="productSticker\('([^']+)'\)">/g, (m, id) => `onclick="productSticker('${id}')">`).replace(/(<button class="btn sm icon" aria-label="Print label" onclick="productSticker\('([^']+)'\)">[\s\S]*?<\/button>)/g, (m, b, id) => `${b}<button class="btn sm" onclick="productDocs('${id}')"><i data-lucide="paperclip"></i> ${(prod(id).docs || []).length || ''} Docs</button>`);

/* ---------- Records: send buttons ---------- */
const _recOpenD = recOpen;
recOpen = function (t, id) {
  _recOpenD(t, id);
  const kind = { po: 'po', inv: 'invoice', wo: 'wo' }[t], f = document.querySelector('#modal .mb');
  const rec = t === 'po' ? (S.pos || []).find(x => x.id === id) : t === 'inv' ? (S.invoices || []).find(x => x.id === id) : t === 'wo' ? S.workorders.find(x => x.id === id) : null;
  if (!f || !kind || !rec) return;
  const sent = (rec.sentDocs || []).map(s => `<div class="small">${esc(DOC_LABEL[s.kind] || s.kind)} → ${esc(s.to)} · ${esc(s.by)} · ${String(s.at).slice(0, 10)}${s.file ? ` · <a href="${esc(s.file)}" target="_blank" rel="noopener">PDF</a>` : ''}</div>`).join('');
  f.insertAdjacentHTML('beforeend', `<h3>Sent documents</h3>${sent || '<span class="muted small">Nothing sent yet</span>'}
    <div class="row" style="margin-top:10px"><button class="btn sm p" onclick="closeModal();sendDoc('${kind}','${esc(id).replace(/'/g, '&#39;')}')"><i data-lucide="send"></i> Send ${DOC_LABEL[kind].toLowerCase()}</button>${t === 'wo' && rec.qc && rec.qc.length ? `<button class="btn sm" onclick="closeModal();sendDoc('coa','${id}')"><i data-lucide="send"></i> Send COA</button>` : ''}</div>`);
  if (window.lucide) lucide.createIcons();
};
