/* QR stickers. The printed sticker holds only the QR code and the code, sized for the label printer. Scanning the QR
   opens the CRM (sign-in needed) on a page with everything about that raw material, product or batch.
   Printing happens in the same page (no pop-up window), so nothing comes out blank. Loaded after features.js. */

const LABELS = {
  '50x25': { name: '50 × 25 mm label', page: '50mm 25mm', w: '50mm', h: '25mm', qr: '21mm', font: '9pt', row: true },
  '75x50': { name: '75 × 50 mm label', page: '75mm 50mm', w: '75mm', h: '50mm', qr: '38mm', font: '11pt', row: true },
  '100x50': { name: '100 × 50 mm label', page: '100mm 50mm', w: '100mm', h: '50mm', qr: '40mm', font: '14pt', row: true },
  '100x100': { name: '100 × 100 mm label', page: '100mm 100mm', w: '100mm', h: '100mm', qr: '70mm', font: '14pt', row: false },
  a4: { name: 'A4 sheet, 24 labels (70 × 37 mm)', page: 'A4', w: '70mm', h: '37.1mm', qr: '28mm', font: '10pt', row: true, sheet: true },
  page: { name: 'A4 page', page: 'A4', w: 'auto', h: 'auto', qr: '40mm', font: '11pt' }
};
const scanURL = q => location.origin + '/#scan/' + q;

// Print any HTML in the page itself. size: a key of LABELS. copies: how many labels.
function printHTML(inner, size = 'page', copies = 1) {
  const L = LABELS[size] || LABELS.page, n = Math.max(1, Math.min(500, copies | 0));
  let sheet = $('#printSheet'); if (!sheet) { sheet = document.createElement('div'); sheet.id = 'printSheet'; document.body.appendChild(sheet); }
  let st = $('#printPage'); if (!st) { st = document.createElement('style'); st.id = 'printPage'; document.head.appendChild(st); }
  st.textContent = `@page{size:${L.page};margin:${size === 'page' ? '14mm' : '0'}}
    #printSheet .ps-l{width:${L.w};height:${L.h};font-size:${L.font}} #printSheet .ps-l svg{width:${L.qr}!important;height:${L.qr}!important}`;
  const one = `<div class="ps-l ${L.row ? 'row-l' : ''} ${size === 'page' ? 'free' : ''}">${inner}</div>`;
  sheet.className = L.sheet ? 'sheet' : '';
  sheet.innerHTML = L.sheet ? `<div class="ps-grid">${one.repeat(n)}</div>` : one.repeat(n);
  document.body.classList.add('printing');
  const done = () => { document.body.classList.remove('printing'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  // Print-only rules: the screen never changes, so print mode can stay until the browser says printing is over.
  setTimeout(() => window.print(), 200);
}
// The old print button (HAZ sticker, COA) uses the same page print.
printArea = function () { const a = $('#printArea'); if (a) printHTML(a.innerHTML, a.dataset.size || (a.querySelector('.sticker.haz') ? '100x100' : 'page')); };

const qrLabel = (q, code) => `${qrSVG(scanURL(q), 160)}<b class="ps-code">${esc(code)}</b>`;
function stickerDialog(title, q, code, sub) {
  modal(title, `<div class="stk-prev"><div class="stk-l">${qrLabel(q, code)}</div><div class="muted small">${sub}</div></div>
    <div class="form" style="margin-top:12px"><label>Label size<select id="stks">${Object.entries(LABELS).filter(([k]) => k !== 'page').map(([k, l]) => `<option value="${k}" ${k === (ST().labelSize || '50x25') ? 'selected' : ''}>${l.name}</option>`).join('')}</select></label>
    <label>Copies<input id="stkn" type="number" min="1" max="500" value="1"></label></div>
    <p class="muted small">The sticker shows only the QR code and the code. Scanning it opens these details in the CRM after signing in.</p>`,
    `<button class="btn" onclick="closeModal()">Close</button><button class="btn p" onclick="stickerPrint('${q}', '${esc(code).replace(/'/g, '&#39;')}')"><i data-lucide="printer"></i> Print</button>`);
}
function stickerPrint(q, code) {
  const size = val('stks'), n = +val('stkn');
  if (!(n >= 1 && n <= 500)) return toast('Copies: 1 to 500');
  if (ST().labelSize !== size && (isMain() || can('settings'))) { ST().labelSize = size; save(); }
  logA(`Printed ${n} sticker(s) for ${code}`); closeModal(); printHTML(qrLabel(q, code), size, n);
}
sticker = function (code) { const i = rm(code); stickerDialog('Raw material sticker', qrOf(i), i.code, `${esc(i.name)} · lot ${esc(i.serial || '—')}`); };
productSticker = function (id) { const p = prod(id); stickerDialog('Product sticker', qrOf(p), p.code || p.name, esc(p.name)); };
// Batch sticker for a work order: goes on the shipment before dispatch.
function batchSticker(woId) {
  const w = S.workorders.find(x => x.id === woId); if (!w.qr) { w.qr = rndToken().slice(0, 12); save(); }
  stickerDialog('Batch sticker', w.qr, w.batchNo || w.id, `${esc(w.id)} · ${esc(w.client)} · ${esc(prod(w.productId).name || '')}`);
}

/* ---------- What a scan shows ---------- */
const row2 = (k, v) => v === undefined || v === null || v === '' ? '' : `<tr><th>${k}</th><td>${v}</td></tr>`;
scanPage = function (q) {
  const i = S.inventory.find(x => x.qr === q), p = S.products.find(x => x.qr === q), w = S.workorders.find(x => x.qr === q);
  const card = (icon, title, sub, rows, extra = '') => `<div class="card scan"><div class="row" style="gap:12px"><span class="ai blue"><i data-lucide="${icon}"></i></span><div><h3 style="margin:0">${title}</h3><div class="muted small">${sub}</div></div></div>
    <div class="tw" style="margin-top:12px"><table class="tbl kv">${rows}</table></div>${extra}</div>`;
  if (i) {
    const used = S.workorders.filter(x => (x.lotsUsed || []).some(l => l.code === i.code)), v = (S.vendors || []).find(x => x.id === i.vendor) || {};
    return card('package', `${esc(i.code)} · ${esc(i.name)}`, 'Raw material · ' + esc(coName(i.div)),
      row2('Current lot', esc(i.serial)) + row2('In stock', `${i.qty} ${esc(i.unit)}${i.qty < i.min ? ' <span class="pill red">below minimum</span>' : ''}`) + row2('Minimum / maximum', `${i.min} / ${i.max} ${esc(i.unit)}`) + row2('Vendor', esc(v.name || ''))
      + row2('Lots received', (i.inward || []).map(l => `${esc(l.lot)} · ${l.qty} ${esc(i.unit)} · ${l.date} · QA ${esc(l.qa || '')}`).join('<br>')),
      `<h3 style="margin-top:14px">Used in</h3>${used.map(x => `<div><a href="#workorders/${x.id}">${x.id}</a> · ${esc(x.client)} · lot ${esc((x.lotsUsed.find(l => l.code === i.code) || {}).lot || '')}</div>`).join('') || '<span class="muted small">Not used in a work order yet</span>'}
      <div class="row" style="margin-top:12px"><a class="btn" href="#inventory">Inventory</a><button class="btn" onclick="sticker('${i.code}')"><i data-lucide="printer"></i> Reprint sticker</button></div>`);
  }
  if (w) {
    const pr = prod(w.productId), inv = (S.invoices || []).find(v => v.wo === w.id && v.status !== 'Cancelled');
    return card('factory', esc(w.batchNo || w.id), `Batch · ${esc(coName(w.div))}`,
      row2('Work order', `<a href="#workorders/${w.id}">${w.id}</a>`) + row2('Sales order', esc(w.order)) + row2('Client', esc(w.client)) + row2('Product', esc(pr.name || '') + (w.export && pr.alias ? ` (export: ${esc(pr.alias)})` : ''))
      + row2('Quantity', `${w.qty} ${esc(w.unit)}`) + row2('Stage', esc((flowOf(w)[w.stage] || {}).name || '')) + row2('Formulation', hasFeat('recipes') ? esc(w.formula || '') : (w.formula ? 'Set (recipe hidden)' : ''))
      + row2('Raw material lots', (w.lotsUsed || []).map(l => `${esc(l.code)} lot ${esc(l.lot)} · ${l.qty} kg`).join('<br>')) + row2('QC', (w.qc || []).map(esc).join('<br>'))
      + row2('Dispatched', w.dispatchedOn || '') + row2('Invoice', inv ? esc(inv.id) : ''),
      `<div class="row" style="margin-top:12px"><a class="btn" href="#workorders/${w.id}">Open work order</a><button class="btn" onclick="batchSticker('${w.id}')"><i data-lucide="printer"></i> Reprint sticker</button></div>`);
  }
  if (p) {
    const wos = S.workorders.filter(x => x.productId === p.id);
    return card('flask-conical', esc(p.name), 'Product · ' + esc(coName(p.div)),
      row2('Code', p.code ? esc(p.code) : '<span class="muted">Hidden</span>') + row2('Export name', esc(p.alias || '')) + row2('Unit / MOQ', `${esc(p.unit)} · MOQ ${p.moq}`) + row2('Hazardous', p.haz ? 'Yes' + (p.un ? ' · ' + esc(p.un) : '') : 'No')
      + row2('Work orders', wos.map(x => `<a href="#workorders/${x.id}">${x.id}</a> (${esc(x.client)})`).join(', ')),
      `<div class="row" style="margin-top:12px"><a class="btn" href="#products">Products</a></div>`);
  }
  return `<div class="alert err"><i data-lucide="search-x"></i> This QR code is not in the CRM, or it belongs to a company this login cannot see.</div>`;
};
PAGES.scan = () => scanPage((S.route.split('/')[1] || ''));
TITLES.scan = 'Scanned code';
