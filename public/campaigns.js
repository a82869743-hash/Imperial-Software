/* Marketing Campaigns: one WhatsApp message to many clients and leads at once. Pick people (filters, select all,
   or paste numbers), write the message with {name} and {company}, preview it, and send. It goes out slowly through the
   bulk queue (45–120 s apart, breaks, 1 a day per number) in office hours. Progress per person. Loaded after whatsapp.js. */

NAV[1][1].push(['campaigns', 'megaphone', 'Marketing Campaigns']);
TITLES.campaigns = 'Marketing Campaigns';
PAGE_INFO.campaigns = 'Send one WhatsApp message to many clients and leads, slowly and safely, with progress for each person';

let CP = { list: null, contacts: null, sel: new Set(), q: '', type: '', div: '', open: null };
PAGES.campaigns = arg => { setTimeout(() => arg ? cpOpen(+arg) : cpLoad(), 0); return `<div id="cpBox">${emptyBox('megaphone', 'Loading campaigns…')}</div>`; };
async function cpLoad() {
  try { CP.list = await api('/api/campaigns'); } catch (e) { const b = $('#cpBox'); if (b) b.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  const d = CP.list, box = $('#cpBox'); if (!box) return;
  const st = { sending: ['amber', 'Sending'], paused: ['grey', 'Paused'], done: ['green', 'Done'], cancelled: ['red', 'Cancelled'] };
  box.innerHTML = `<div class="toolbar"><button class="btn p" onclick="cpNew()"><i data-lucide="plus"></i> New campaign</button><div class="sp"></div>
      <span class="small muted">${d.test ? 'WhatsApp not linked: messages stay in the test outbox. Link it in AI Automation.' : d.linked ? 'Sending from the linked WhatsApp' : '<b>WhatsApp is offline</b>: campaigns wait until it is linked again'}${d.inHours ? '' : ' · outside office hours: sending resumes next working morning'}</span></div>
    <div class="card"><div class="tw"><table class="tbl"><tr><th>Campaign</th><th>Created</th><th>People</th><th>Sent</th><th>Waiting</th><th>Skipped / failed</th><th>Status</th></tr>
    ${d.list.map(c => { const n = c.counts, all = Object.values(n).reduce((a, b) => a + b, 0); return `<tr style="cursor:pointer" onclick="location.hash='campaigns/${c.id}'"><td><b>${esc(c.name)}</b><div class="muted small">${esc(c.text.slice(0, 70))}${c.text.length > 70 ? '…' : ''}</div></td>
      <td class="small">${agTime(c.created)}<div class="muted">${esc(c.by || '')}</div></td><td>${all}</td><td>${n.sent || 0}</td><td>${(n.queued || 0) + (n.waiting || 0) + (n.sending || 0)}</td><td>${(n.skipped || 0) + (n.failed || 0)}</td>
      <td><span class="pill ${(st[c.status] || [])[0] || ''}">${(st[c.status] || [])[1] || c.status}</span></td></tr>`; }).join('') || `<tr><td colspan="7">${emptyBox('megaphone', 'No campaigns yet. Start one to reach many clients at once.')}</td></tr>`}</table></div></div>`;
  if (window.lucide) lucide.createIcons();
}

async function cpNew() {
  if (!CP.contacts) { try { CP.contacts = await api('/api/campaigns/contacts'); } catch (e) { return toast(e.message); } }
  CP.sel = new Set(); CP.q = ''; CP.type = ''; CP.div = S.division !== 'all' ? S.division : '';
  modal('New WhatsApp campaign', `<div class="form">
    <label class="full">Campaign name<input id="cpN" placeholder="e.g. Diwali offer – agro dealers"></label>
    <label class="full">Message<textarea id="cpT" rows="5" placeholder="Namaste {name} ji, ... You can use {name} and {company}." oninput="cpCount()"></textarea><span class="muted small" id="cpTc"></span></label>
    <label class="chk"><input type="checkbox" id="cpV" ${CP.list && CP.list.groq ? 'checked' : 'disabled'}> Word each message a little differently (AI)${CP.list && CP.list.groq ? '' : ' – needs the Groq key'}</label>
    <label class="chk"><input type="checkbox" id="cpS" checked> Add "Reply STOP if you do not want these messages"</label>
    <div class="full"><div class="row" style="gap:6px;flex-wrap:wrap;align-items:center"><b class="small">Send to</b><span class="pill" id="cpCnt">0 chosen</span><span class="sp"></span>
      <input id="cpQ" placeholder="Search name, company, number" oninput="CP.q=this.value;cpDrawPick()" style="max-width:220px">
      <select onchange="CP.type=this.value;cpDrawPick()"><option value="">Clients and leads</option><option>Client</option><option>Lead</option></select>
      <select onchange="CP.div=this.value;cpDrawPick()"><option value="">All companies</option>${divOpts(CP.div)}</select>
      <button class="btn sm" onclick="cpAll(true)">Select all shown</button><button class="btn sm" onclick="cpAll(false)">Clear</button></div>
      <div class="cp-pick" id="cpPick"></div>
      <label class="full small" style="margin-top:8px">Or paste numbers, one per line (name, number)<textarea id="cpP" rows="3" placeholder="Ramesh Patel, 98250 11223" oninput="cpCount()"></textarea></label></div>
  </div><div id="cpPrev"></div>`,
  `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn" onclick="cpPreview()"><i data-lucide="eye"></i> Preview</button><button class="btn p" onclick="cpSend()"><i data-lucide="send"></i> Send campaign</button>`);
  cpDrawPick(); if (window.lucide) lucide.createIcons();
}
const cpShown = () => CP.contacts.filter(c => (!CP.type || c.type === CP.type) && (!CP.div || c.div === CP.div || grpOf(c.div) === grpOf(CP.div)) && (!CP.q || [c.name, c.company, c.phone, c.country].join(' ').toLowerCase().includes(CP.q.toLowerCase())));
function cpDrawPick() {
  const l = cpShown(), box = $('#cpPick'); if (!box) return;
  box.innerHTML = l.map(c => `<label class="cp-row ${c.blocked ? 'off' : ''}"><input type="checkbox" ${CP.sel.has(c.phone) ? 'checked' : ''} ${c.blocked ? 'disabled' : ''} onchange="cpTick('${c.phone}',this.checked)">
      <span><b>${esc(c.company || c.name)}</b>${c.name && c.company ? ' · ' + esc(c.name) : ''}<span class="muted small"> +${esc(c.phone)} · ${c.type}${c.div ? ' · ' + esc(coShort(c.div)) : ''}${c.blocked ? ' · do not message' : ''}</span></span></label>`).join('') || emptyBox('users-round', 'Nobody matches. Clients and leads need a phone or WhatsApp number.');
  cpCount();
}
function cpTick(p, on) { on ? CP.sel.add(p) : CP.sel.delete(p); cpCount(); }
function cpAll(on) { cpShown().filter(c => !c.blocked).forEach(c => on ? CP.sel.add(c.phone) : CP.sel.delete(c.phone)); cpDrawPick(); }
function cpPasted() {
  return val('cpP').split('\n').map(l => l.trim()).filter(Boolean).map(l => { const m = l.match(/^(.*?)[,\t;]?\s*(\+?[\d][\d\s-]{8,})\s*$/); return m ? { name: m[1].replace(/[,;]\s*$/, '').trim(), phone: m[2].replace(/\D/g, '') } : null; }).filter(Boolean);
}
function cpRecipients() {
  const map = new Map();
  CP.contacts.filter(c => CP.sel.has(c.phone)).forEach(c => map.set(c.phone, { phone: c.phone, name: c.name, company: c.company }));
  cpPasted().forEach(r => { const p = r.phone.length === 10 ? '91' + r.phone : r.phone; if (!map.has(p)) map.set(p, { phone: p, name: r.name, company: '' }); });
  return [...map.values()];
}
function cpCount() {
  const n = cpRecipients().length, c = $('#cpCnt'); if (c) c.textContent = n + ' chosen';
  const t = $('#cpTc'); if (t) { const m = Math.round(n * 1.6); t.textContent = `${val('cpT').length}/1000 · about ${m < 60 ? Math.max(m, n ? 1 : 0) + ' minutes' : (m / 60).toFixed(1) + ' hours'} to send ${n} message${n === 1 ? '' : 's'} safely`; }
}
async function cpPreview() {
  const r = cpRecipients()[0] || { name: 'Rakesh Shah', company: 'Demo Industries' };
  $('#cpPrev').innerHTML = emptyBox('sparkles', 'Preparing preview…');
  try { const p = await api('/api/campaigns/preview', { text: val('cpT'), vary: val('cpV'), stop_line: val('cpS'), sample: r });
    $('#cpPrev').innerHTML = `<div class="muted small" style="margin-top:10px">How ${esc(r.company || r.name || 'the first person')} will see it:</div><div class="ag-msg">${esc(p.text)}</div>`; }
  catch (e) { $('#cpPrev').innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
}
async function cpSend() {
  const rc = cpRecipients();
  if (!val('cpT').trim()) return toast('Write the message');
  if (!rc.length) return toast('Choose at least one person');
  if (!confirm(`Send this message to ${rc.length} ${rc.length === 1 ? 'person' : 'people'}? It goes out slowly over about ${Math.max(1, Math.round(rc.length * 1.6))} minutes in office hours.`)) return;
  try { const r = await api('/api/campaigns', { name: val('cpN'), text: val('cpT'), vary: val('cpV'), stop_line: val('cpS'), recipients: rc, div: CP.div });
    closeModal(); toast(`Campaign started: ${r.total - r.skipped} to send${r.skipped ? `, ${r.skipped} skipped (do not message)` : ''}`); location.hash = 'campaigns/' + r.id; }
  catch (e) { toast(e.message); }
}
let cpTimer = null;
async function cpOpen(id) {
  let c; try { c = await api('/api/campaigns/' + id); } catch (e) { const b = $('#cpBox'); if (b) b.innerHTML = `<div class="alert err">Campaign not found</div>`; return; }
  const box = $('#cpBox'); if (!box) return;
  const n = c.counts, st = { queued: ['', 'Waiting'], sending: ['amber', 'Sending'], sent: ['green', 'Sent'], waiting: ['amber', 'Tomorrow'], skipped: ['grey', 'Skipped'], failed: ['red', 'Failed'], cancelled: ['grey', 'Cancelled'] };
  box.innerHTML = `<div class="toolbar"><button class="btn" onclick="location.hash='campaigns'"><i data-lucide="arrow-left"></i> All campaigns</button><div class="sp"></div>
      ${c.status === 'sending' ? `<button class="btn" onclick="cpDo(${c.id},'pause')">Pause</button>` : ''}${c.status === 'paused' ? `<button class="btn p" onclick="cpDo(${c.id},'resume')">Resume</button>` : ''}
      ${['sending', 'paused'].includes(c.status) ? `<button class="btn" onclick="cpDo(${c.id},'cancel')">Cancel the rest</button>` : ''}</div>
    <div class="card"><h3>${esc(c.name)} <span class="pill">${esc(c.status)}</span></h3><div class="muted small">By ${esc(c.by || '')} · ${agTime(c.created)}${c.vary ? ' · each message worded differently' : ''}</div><div class="ag-msg">${esc(c.text)}</div></div>
    <div class="grid g4" style="margin-top:16px">${kpi('send', n.sent || 0, 'Sent')}${kpi('clock', (n.queued || 0) + (n.sending || 0), 'Waiting')}${kpi('calendar', n.waiting || 0, 'Tomorrow (daily limit)')}${kpi('ban', (n.skipped || 0) + (n.failed || 0), 'Skipped or failed')}</div>
    <div class="card" style="margin-top:16px"><div class="tw"><table class="tbl"><tr><th>Person</th><th>Number</th><th>Status</th><th>When</th><th>Message sent</th></tr>
    ${c.rcpt.map(r => `<tr><td><b>${esc(r.company || r.name || '')}</b>${r.name && r.company ? '<div class="muted small">' + esc(r.name) + '</div>' : ''}</td><td class="small">+${esc(r.phone)}</td><td><span class="pill ${(st[r.status] || [])[0] || ''}">${(st[r.status] || [])[1] || r.status}</span>${r.note ? `<div class="muted small">${esc(r.note)}</div>` : ''}</td><td class="small">${agTime(r.at)}</td><td class="small" style="max-width:340px;white-space:pre-wrap">${esc(r.text || '')}</td></tr>`).join('')}</table></div></div>`;
  if (window.lucide) lucide.createIcons();
  clearTimeout(cpTimer); if (c.status === 'sending') cpTimer = setTimeout(() => { if (location.hash === '#campaigns/' + id) cpOpen(id); }, 8000);
}
async function cpDo(id, a) { if (a === 'cancel' && !confirm('Cancel the messages not sent yet?')) return; try { await api(`/api/campaigns/${id}/${a}`, {}); cpOpen(id); } catch (e) { toast(e.message); } }
