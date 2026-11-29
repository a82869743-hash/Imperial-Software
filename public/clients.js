/* Clients: one list of every client with contact, GST and address. Existing client data comes in from Excel
   through a check screen (nothing is dropped silently), and any list can go out to Excel. Loaded after sampling.js. */

let clQ = '';
const XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
function needXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((ok, bad) => { const s = document.createElement('script'); s.src = XLSX_URL; s.onload = () => ok(window.XLSX); s.onerror = () => bad(new Error('Could not load the Excel library. Check the internet connection.')); document.head.appendChild(s); });
}

const CL_FIELDS = [
  ['name', 'Client / company name', /^(client|company|party|firm|customer|buyer)?\s*(name)?$|company|party|firm|customer|client|buyer/i],
  ['person', 'Contact person', /person|contact name|attention|owner|proprietor|^contact$/i],
  ['phone', 'Phone', /phone|mobile|mob|cell|contact\s*no|tel/i],
  ['whatsapp', 'WhatsApp', /whats\s*app|wa\s*no/i],
  ['email', 'Email', /e-?mail|mail id/i],
  ['gstin', 'GSTIN', /gst/i],
  ['address', 'Address', /address|addr/i],
  ['city', 'City', /city|town|district/i],
  ['state', 'State', /state|province/i],
  ['country', 'Country', /country|nation/i],
  ['products', 'Products bought', /product|item|material|grade/i],
  ['notes', 'Notes', /note|remark|comment/i]
];
const clField = k => (CL_FIELDS.find(f => f[0] === k) || [])[1] || k;
const digits = s => String(s || '').replace(/\D/g, '');
const clKey = s => String(s || '').toLowerCase().replace(/\b(pvt|private|ltd|limited|llp|co|company|inc|the)\b|[^a-z0-9]/g, '');

PAGES.clients = () => {
  const q = clQ.toLowerCase(), list = S.clients.filter(inDiv).filter(c => !q || [c.name, c.person, c.phone, c.email, c.gstin, c.city, c.country].join(' ').toLowerCase().includes(q));
  return `<div class="toolbar"><input type="search" placeholder="Search name, phone, GST, city…" value="${esc(clQ)}" oninput="clQ=this.value;clearTimeout(window._clt);window._clt=setTimeout(rerender,250)">
    <span class="sp"></span><button class="btn" onclick="importForm()"><i data-lucide="file-up"></i> Import from Excel</button>
    <button class="btn p" onclick="clientForm()"><i data-lucide="plus"></i> Add client</button></div>
  <div class="card"><div class="tw"><table class="tbl"><tr><th>Client</th><th>Contact</th><th>GSTIN</th><th>Place</th><th>Company</th><th></th></tr>
  ${list.slice(0, 500).map(c => `<tr><td><b>${esc(c.name)}</b>${c.products ? `<div class="muted small">${esc(c.products)}</div>` : ''}</td>
    <td>${esc(c.person || '')}<div class="muted small">${esc([c.phone, c.whatsapp && c.whatsapp !== c.phone ? 'WA ' + c.whatsapp : '', c.email].filter(Boolean).join(' · '))}</div></td>
    <td class="mono small">${esc(c.gstin || '')}</td><td>${esc([c.city, c.state, c.country].filter(Boolean).join(', '))}</td><td>${esc(coShort(c.div))}</td>
    <td><button class="btn sm" onclick="clientForm('${c.id}')">Edit</button></td></tr>`).join('') || `<tr><td colspan="6">${emptyBox('users-round', 'No clients yet. Add one or import your Excel list.')}</td></tr>`}</table></div>
  ${list.length > 500 ? `<p class="muted small">Showing 500 of ${list.length}. Search to narrow down.</p>` : ''}</div>`;
};

function clientForm(id) {
  const c = id ? S.clients.find(x => x.id === id) : { div: S.division === 'all' ? (myDivs()[0] || 'CHEM') : S.division, country: 'India' };
  modal(id ? 'Edit client' : 'Add client', `<div class="form">${CL_FIELDS.map(([k, l]) => `<label class="${['name', 'address', 'notes', 'products'].includes(k) ? 'full' : ''}">${l}<input id="cl_${k}" value="${esc(c[k] || '')}"></label>`).join('')}
    <label>Company<select id="cl_div">${divOpts(c.div)}</select></label>
    ${c.extra && Object.keys(c.extra).length ? `<div class="full muted small"><b>Other details from Excel:</b> ${Object.entries(c.extra).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join(' · ')}</div>` : ''}</div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="saveClient('${id || ''}')">Save</button>`);
}
async function saveClient(id) {
  const f = Object.fromEntries(CL_FIELDS.map(([k]) => [k, val('cl_' + k).trim()])); f.div = val('cl_div'); f.gstin = f.gstin.toUpperCase();
  if (!f.name) return toast('Enter the client name');
  if (f.gstin && !GSTIN_RE.test(f.gstin)) return toast('GSTIN looks wrong (15 characters)');
  if (id) Object.assign(S.clients.find(x => x.id === id), f);
  else { const r = await api('/api/reserve', { prefix: 'CL', count: 1 }); S.clients.unshift({ id: 'CL-' + r.from, ...f, added: today() }); }
  closeModal(); save(); rerender(); toast('Client saved');
}

/* ---------- Import ---------- */
let IMP = null; // { rows: [[...]], head: [...], map: [...], div }
function importForm() {
  modal('Import clients from Excel', `<div class="form">
    <label class="full">Excel or CSV file<input id="impf" type="file" accept=".xlsx,.xls,.csv"></label>
    <label>Add to company<select id="impd">${divOpts(S.division === 'all' ? (myDivs()[0] || 'CHEM') : S.division)}</select></label>
    <p class="muted small full">Next you match each column to a field and check every row before anything is saved.</p></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="importRead()">Next</button>`);
}
async function importRead() {
  const file = $('#impf').files[0]; if (!file) return toast('Choose a file');
  const div = val('impd');
  try { await needXLSX(); importParse(await file.arrayBuffer(), div, file.name); } catch (e) { toast(e.message || 'Could not read that file'); }
}
function importParse(buf, div, name = 'file') {
  const wb = XLSX.read(buf, { cellDates: true }), sheet = wb.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheet], { header: 1, defval: '', raw: false, dateNF: 'yyyy-mm-dd' })
    .map(r => r.map(v => String(v ?? '').trim()));
  const hi = rows.findIndex(r => r.filter(Boolean).length >= 2);
  if (hi < 0) return toast('No table found in ' + name);
  const head = rows[hi].map((h, i) => h || 'Column ' + (i + 1)), body = rows.slice(hi + 1).filter(r => r.some(Boolean));
  const used = new Set();
  const map = head.map(h => { const f = CL_FIELDS.find(([k, , re]) => !used.has(k) && re.test(h)); if (f) { used.add(f[0]); return f[0]; } return 'extra'; });
  IMP = { head, rows: body, map, div, name, sheet };
  importMapView();
}
function importMapView() {
  modal(`Match columns · ${esc(IMP.name)}`, `<p class="muted small" style="margin-top:0">${IMP.rows.length} rows found in sheet “${esc(IMP.sheet)}”. Columns you don't match are kept with the client as other details.</p>
    <div class="tw"><table class="tbl"><tr><th>Column in your file</th><th>Example</th><th>Goes to</th></tr>
    ${IMP.head.map((h, i) => `<tr><td><b>${esc(h)}</b></td><td class="muted small">${esc((IMP.rows.find(r => r[i]) || [])[i] || '')}</td>
      <td><select onchange="IMP.map[${i}]=this.value"><option value="extra" ${IMP.map[i] === 'extra' ? 'selected' : ''}>Keep as other detail</option><option value="skip" ${IMP.map[i] === 'skip' ? 'selected' : ''}>Leave out</option>${CL_FIELDS.map(([k, l]) => `<option value="${k}" ${IMP.map[i] === k ? 'selected' : ''}>${l}</option>`).join('')}</select></td></tr>`).join('')}</table></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="importCheck()">Check rows</button>`);
}
function importRows() {
  return IMP.rows.map((r, n) => {
    const c = { extra: {} };
    IMP.head.forEach((h, i) => { const k = IMP.map[i], v = r[i]; if (!v || k === 'skip') return; if (k === 'extra') c.extra[h] = v; else c[k] = c[k] ? c[k] + ', ' + v : v; });
    if (c.gstin) c.gstin = c.gstin.toUpperCase().replace(/\s/g, '');
    return { n: n + 1, c };
  });
}
function importCheck() {
  if (!IMP.map.includes('name')) return toast('Match one column to “Client / company name”');
  const rows = importRows(), seenName = new Map(), seenPhone = new Map();
  const existing = S.clients.filter(c => grpOf(c.div) === grpOf(IMP.div));
  rows.forEach(r => {
    const c = r.c, issues = [];
    if (!c.name) { r.state = 'error'; r.issues = ['No client name']; return; }
    if (c.phone && (digits(c.phone).length < 10 || digits(c.phone).length > 13)) issues.push('Phone looks wrong');
    if (c.whatsapp && digits(c.whatsapp).length < 10) issues.push('WhatsApp looks wrong');
    if (c.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email)) issues.push('Email looks wrong');
    if (c.gstin && !GSTIN_RE.test(c.gstin)) issues.push('GSTIN looks wrong');
    const k = clKey(c.name), ph = digits(c.phone).slice(-10);
    const inFile = seenName.get(k) || (ph && seenPhone.get(ph));
    const match = existing.find(e => clKey(e.name) === k || (ph && digits(e.phone).slice(-10) === ph));
    if (inFile) issues.push(`Same as row ${inFile} in this file`);
    if (match) { r.match = match.id; issues.push(`Already in the CRM as ${match.name}`); }
    seenName.set(k, r.n); if (ph) seenPhone.set(ph, r.n);
    r.issues = issues; r.state = match || inFile ? 'dup' : issues.length ? 'check' : 'ok';
    r.take = r.state === 'ok' || r.state === 'check';
  });
  IMP.checked = rows;
  const count = s => rows.filter(r => r.state === s).length;
  modal('Check before importing', `<div class="row" style="gap:8px;margin-bottom:10px"><span class="pill green">${count('ok')} ready</span><span class="pill amber">${count('check')} to check</span><span class="pill grey">${count('dup')} duplicate${count('dup') === 1 ? '' : 's'}</span><span class="pill red">${count('error')} cannot import</span></div>
    <p class="muted small" style="margin-top:0">Ticked rows are imported. A ticked duplicate updates the client already in the CRM.</p>
    <div class="tw imp"><table class="tbl"><tr><th></th><th>Row</th><th>Client</th><th>Phone / email</th><th>GSTIN</th><th>Check</th></tr>
    ${rows.map((r, i) => `<tr class="imp-${r.state}"><td><input type="checkbox" ${r.take ? 'checked' : ''} ${r.state === 'error' ? 'disabled' : ''} onchange="IMP.checked[${i}].take=this.checked" aria-label="Import row ${r.n}"></td><td>${r.n}</td>
      <td><b>${esc(r.c.name || '—')}</b>${r.c.person ? `<div class="muted small">${esc(r.c.person)}</div>` : ''}</td><td class="small">${esc([r.c.phone, r.c.email].filter(Boolean).join(' · '))}</td><td class="mono small">${esc(r.c.gstin || '')}</td>
      <td class="small">${r.issues.length ? r.issues.map(esc).join('<br>') : '<span class="pill green">OK</span>'}</td></tr>`).join('')}</table></div>`,
    `<button class="btn" onclick="importMapView()">Back</button><button class="btn p" id="impgo" onclick="importSave()">Import ticked rows</button>`);
}
async function importSave() {
  const take = IMP.checked.filter(r => r.take && r.state !== 'error'), fresh = take.filter(r => !r.match), upd = take.filter(r => r.match);
  $('#impgo').disabled = true;
  let n = 0;
  for (let i = 0; i < fresh.length; i += 50) {
    const part = fresh.slice(i, i + 50), r = await api('/api/reserve', { prefix: 'CL', count: part.length });
    part.forEach((x, j) => S.clients.push({ id: 'CL-' + (r.from + j), div: IMP.div, country: 'India', ...x.c, added: today(), source: 'Excel: ' + IMP.name }));
    n += part.length;
  }
  upd.forEach(x => { const e = S.clients.find(c => c.id === x.match); Object.entries(x.c).forEach(([k, v]) => { if (k === 'extra') e.extra = { ...(e.extra || {}), ...v }; else if (v) e[k] = v; }); });
  const skipped = IMP.checked.length - take.length;
  logA(`Imported clients from ${IMP.name}: ${n} new, ${upd.length} updated, ${skipped} left out`);
  closeModal(); save(); rerender(); toast(`${n} clients added, ${upd.length} updated, ${skipped} left out`);
  IMP = null;
}

/* ---------- Export ---------- */
const ymd = /^\d{4}-\d{2}-\d{2}$/;
const cell = v => typeof v === 'string' && ymd.test(v) ? new Date(v + 'T00:00:00') : v;
const EXPORTS = {
  clients: () => [S.clients, c => ({ ID: c.id, Client: c.name, 'Contact person': c.person, Phone: c.phone, WhatsApp: c.whatsapp, Email: c.email, GSTIN: c.gstin, Address: c.address, City: c.city, State: c.state, Country: c.country, Products: c.products, Notes: c.notes, Added: c.added, ...(c.extra || {}) })],
  leads: () => [S.leads, l => ({ ID: l.id, Date: l.date, Company: l.company, Person: l.person, Phone: l.phone, Email: l.email, Country: l.country, Source: l.source, Need: l.need, Status: l.status, Owner: uname(l.owner) })],
  orders: () => [S.orders, o => ({ Order: o.id, Date: o.date, Client: o.client, Country: o.country, Product: prod(o.productId).name, Quantity: o.qty, Unit: o.unit, Rate: o.rate, Currency: o.currency, Value: orderTotal(o), 'Client PO': o.poNo, Status: o.status, Export: o.export ? 'Yes' : 'No' })],
  payments: () => [S.payments, p => ({ Order: p.order, Client: p.client, Instalment: p.label, Amount: p.amount, Currency: p.currency, Due: p.due, Status: p.status, 'Received on': p.paidOn, Reminders: p.reminders })],
  invoices: () => [S.invoices, v => ({ Invoice: v.id, Date: v.date, Buyer: v.client, GSTIN: v.gstin, State: v.state, HSN: v.hsn, Description: v.desc, Quantity: v.qty, Unit: v.unit, Rate: v.rate, Currency: v.currency, Taxable: v.taxable, GST: (v.cgst || 0) + (v.sgst || 0) + (v.igst || 0), Total: v.total, IRN: (v.einv || {}).irn || v.irn, 'E-invoice sent': ((v.einv || {}).sent || {}).at ? ((v.einv || {}).sent.at).slice(0, 10) : '', Status: v.status })],
  inventory: () => [S.inventory, i => ({ Code: i.code, Material: i.name, 'Lot / serial': i.serial, Quantity: i.qty, Unit: i.unit, Minimum: i.min, Maximum: i.max })]
};
async function exportXlsx(page) {
  if (!hasFeat('export')) return toast('This login cannot export');
  const XL = await needXLSX().catch(e => toast(e.message)); if (!XL) return;
  const [list, fn] = EXPORTS[page](), wb = XL.utils.book_new();
  const cos = S.division === 'all' ? S.divisions.filter(d => !myDivs().length || myDivs().includes(d.id)) : S.divisions.filter(d => d.id === S.division);
  const keyOk = page === 'leads' ? inMkt : inDiv;
  cos.forEach(d => {
    const rows = list.filter(r => keyOk(r) && (!r.div || (page === 'leads' ? r.div === d.id : grpOf(r.div) === grpOf(d.id) && (d.id === grpOf(d.id) || !cos.some(x => x.id === grpOf(d.id)))))).map(fn)
      .map(o => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, cell(v)])));
    if (!rows.length) return;
    const ws = XL.utils.json_to_sheet(rows, { cellDates: true, dateNF: 'dd-mm-yyyy' });
    ws['!cols'] = Object.keys(rows.reduce((a, r) => Object.assign(a, r), {})).map(k => ({ wch: Math.min(40, Math.max(k.length, ...rows.map(r => String(r[k] ?? '').length)) + 2) }));
    XL.utils.book_append_sheet(wb, ws, (d.short || d.id).replace(/[\\/?*[\]:]/g, '').slice(0, 31));
  });
  if (!wb.SheetNames.length) return toast('Nothing to export');
  XL.writeFile(wb, `Imperial_${TITLES[page].replace(/\W+/g, '_')}_${today()}.xlsx`);
  logA(`Exported ${TITLES[page]} to Excel`);
}
// "Export to Excel" in the page header of every list that has an export.
const _goClients = go;
go = function () {
  _goClients();
  const page = S.route.split('/')[0], acts = document.querySelector('#view .phead .pha');
  if (EXPORTS[page] && acts && hasFeat('export') && !acts.querySelector('.xl')) acts.insertAdjacentHTML('beforeend', `<button class="btn xl" onclick="exportXlsx('${page}')"><i data-lucide="file-spreadsheet"></i> Export to Excel</button>`);
  if (window.lucide) lucide.createIcons();
};

NAV[1][1].splice(1, 0, ['clients', 'users-round', 'Clients']);
TITLES.clients = 'Clients';
PAGE_INFO.clients = 'Every client with contact, GST and address. Import your Excel list or export any list';
