/* Mail: work mail from the company's Outlook mailboxes, without spam. Replies go from the mailbox the mail came
   in on; a new mail goes from the selected company's mailbox. Loaded after einvoice.js. */

let mailCat = 'work', mailBox = '', mailOpen = null, mailData = null;
const mailboxes = () => ((S.settings || {}).mailboxes || []);

PAGES.mail = () => {
  setTimeout(loadMail, 0);
  return `<div class="toolbar"><div class="seg" id="mcat"><button class="${mailCat === 'work' ? 'on' : ''}" onclick="mailCat='work';mailOpen=null;loadMail()">Work <span class="cnt-i" id="mcw"></span></button><button class="${mailCat === 'other' ? 'on' : ''}" onclick="mailCat='other';mailOpen=null;loadMail()">Other <span class="cnt-i" id="mco"></span></button></div>
    <select id="mbox" onchange="mailBox=this.value;mailOpen=null;loadMail()" aria-label="Mailbox"><option value="">All my mailboxes</option></select><span class="sp"></span>
    ${isMain() ? `<button class="btn" onclick="mailboxForm()"><i data-lucide="settings-2"></i> Mailboxes</button>` : ''}
    <button class="btn p" onclick="composeMail()"><i data-lucide="pen-line"></i> New mail</button></div>
  <div id="mailNote"></div>
  <div class="mailwrap"><div class="card mlist" id="mlist"><div class="muted">Loading…</div></div><div class="card mread" id="mread">${emptyBox('mail-open', 'Choose a mail to read it')}</div></div>`;
};

async function loadMail() {
  const q = new URLSearchParams({ cat: mailCat, box: mailBox, div: S.division });
  const d = await api('/api/mail?' + q).catch(e => ({ error: e.message })); if (!$('#mlist')) return;
  if (d.error) { $('#mlist').innerHTML = `<div class="alert err">${esc(d.error)}</div>`; return; }
  mailData = d;
  document.querySelectorAll('#mcat button').forEach((b, i) => b.classList.toggle('on', (i === 0) === (mailCat === 'work')));
  $('#mcw').textContent = d.counts.work || ''; $('#mco').textContent = d.counts.other || '';
  $('#mbox').innerHTML = `<option value="">All my mailboxes</option>` + d.boxes.map(b => `<option value="${esc(b.address)}" ${b.address === mailBox ? 'selected' : ''}>${esc(b.address)}${b.div ? ' · ' + esc(coShort(b.div)) : ''}</option>`).join('');
  $('#mailNote').innerHTML = !d.boxes.length ? `<div class="alert info"><i data-lucide="info"></i> No mailbox is set up for you yet.${isMain() ? ' Add the company mailboxes under Mailboxes.' : ' Ask the admin to give you a mailbox.'}</div>`
    : !d.live ? `<div class="alert info"><i data-lucide="flask-conical"></i> Test mode: Outlook is not connected yet, so sent mail waits in the outbox.${isMain() ? ' <button class="btn sm" onclick="mailDemo()">Load sample mails</button>' : ''}</div>` : '';
  $('#mlist').innerHTML = d.mails.map(m => `<button class="mrow ${m.read ? '' : 'unread'} ${mailOpen === m.id ? 'on' : ''}" onclick="openMail('${esc(m.id)}')"><span class="mf">${esc(m.name || m.from)}</span><span class="md">${fmtWhen(m.received)}</span>
    <span class="ms">${esc(m.subject)}</span><span class="mp">${esc(m.preview).slice(0, 110)}</span></button>`).join('') || emptyBox(mailCat === 'work' ? 'inbox' : 'shield-check', mailCat === 'work' ? 'No work mail' : 'Nothing filtered out');
  if (window.lucide) lucide.createIcons();
}
const fmtWhen = s => { const d = new Date(s); return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }); };
// Mail bodies are shown as plain text: no scripts, images or tracking from outside.
const asText = h => /<[a-z][\s\S]*>/i.test(h) ? (new DOMParser().parseFromString(h, 'text/html').body.textContent || '') : h;

async function openMail(id) {
  mailOpen = id;
  document.querySelectorAll('.mrow').forEach(r => r.classList.toggle('on', r.getAttribute('onclick').includes(id)));
  const m = await api('/api/mail/' + encodeURIComponent(id)).catch(e => toast(e.message)); if (!m) return;
  const other = m.cat === 'other', dom = (m.from.split('@')[1] || '');
  $('#mread').innerHTML = `<div class="mh2"><h3>${esc(m.subject)}</h3><div class="muted small"><b>${esc(m.name || '')}</b> &lt;${esc(m.from)}&gt; · ${new Date(m.received).toLocaleString('en-IN')}</div>
    <div class="row" style="gap:6px;margin-top:6px"><span class="pill">${esc(m.to || m.mailbox)}</span><span class="pill ${other ? 'grey' : 'green'}">${esc(m.reason)}</span></div></div>
    <div class="mbody">${esc(asText(m.body || m.preview)).replace(/\n/g, '<br>')}</div>
    <div class="row" style="gap:8px;flex-wrap:wrap">
      <button class="btn p" onclick="replyMail('${esc(m.id)}')"><i data-lucide="reply"></i> Reply from ${esc(m.mailbox)}</button>
      ${other ? `<button class="btn" onclick="moveMail('${esc(m.id)}','work')"><i data-lucide="briefcase"></i> This is work mail</button>` : `<button class="btn" onclick="moveMail('${esc(m.id)}','other')"><i data-lucide="archive"></i> Move to Other</button>`}
      ${/^(gmail|yahoo|outlook|hotmail|rediffmail|icloud)\./i.test(dom) ? '<input type="hidden" id="mdom">' : `<label class="chk small" style="margin:0"><input type="checkbox" id="mdom"> Every sender at @${esc(dom)}</label>`}
      ${can('inquiries') && !other ? `<button class="btn" onclick="mailToInquiry()"><i data-lucide="arrow-right"></i> Make an inquiry</button>` : ''}</div>
    <div id="mreply"></div>`;
  window._mailCur = m; if (window.lucide) lucide.createIcons();
}
async function moveMail(id, cat) {
  const r = await api(`/api/mail/${encodeURIComponent(id)}/move`, { cat, domain: $('#mdom').checked }).catch(e => toast(e.message)); if (!r) return;
  toast(cat === 'work' ? `Mail from ${r.who} now goes to Work` : `Mail from ${r.who} now goes to Other`); mailOpen = null; $('#mread').innerHTML = emptyBox('mail-open', 'Choose a mail to read it'); loadMail();
}
function replyMail(id) {
  $('#mreply').innerHTML = `<div class="form" style="margin-top:12px"><label class="full">Reply<textarea id="mrb" rows="6"></textarea></label></div><div class="row"><button class="btn p" id="mrs" onclick="sendReply('${esc(id)}')"><i data-lucide="send"></i> Send</button></div>`;
  if (window.lucide) lucide.createIcons(); $('#mrb').focus();
}
async function sendReply(id) {
  if (!val('mrb').trim()) return toast('Write the reply');
  $('#mrs').disabled = true;
  try { const r = await api('/api/mail/send', { replyTo: id, body: val('mrb') }); toast(r.status === 'sent' ? 'Reply sent from ' + r.from : 'Test mode: reply saved in the outbox'); $('#mreply').innerHTML = ''; }
  catch (e) { $('#mrs').disabled = false; toast(e.message); }
}
function mailToInquiry() {
  const m = window._mailCur; location.hash = 'inquiries';
  setTimeout(() => inquiryForm({ company: m.name || m.from, email: m.from, text: m.subject + '. ' + m.preview, div: (mailboxes().find(b => b.address === m.mailbox) || {}).div }), 80);
}
// New mail: From is the mailbox of the company picked in the top bar; only mailboxes this login may use are offered.
function composeMail(pre = {}) {
  const mine = (mailData && mailData.boxes) || [];
  if (!mine.length) return toast('No mailbox is set up for you yet');
  const def = (mine.find(b => b.div === S.division && b.default) || mine.find(b => b.div === S.division) || mine[0]).address;
  modal('New mail', `<div class="form"><label class="full">From<select id="mfr">${mine.map(b => `<option ${b.address === (pre.from || def) ? 'selected' : ''} value="${esc(b.address)}">${esc(b.address)}${b.div ? ' · ' + esc(coShort(b.div)) : ''}</option>`).join('')}</select></label>
    <label class="full">To<input id="mto" type="email" multiple value="${esc(pre.to || '')}"></label><label class="full">Subject<input id="msu" value="${esc(pre.subject || '')}"></label>
    <label class="full">Message<textarea id="mbd" rows="9">${esc(pre.body || '')}</textarea></label></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" id="msd" onclick="sendNew()"><i data-lucide="send"></i> Send</button>`);
  if (window.lucide) lucide.createIcons();
}
async function sendNew() {
  $('#msd').disabled = true;
  try { const r = await api('/api/mail/send', { from: val('mfr'), to: val('mto'), subject: val('msu'), body: val('mbd') }); closeModal(); toast(r.status === 'sent' ? 'Sent from ' + r.from : 'Test mode: mail saved in the outbox'); }
  catch (e) { $('#msd').disabled = false; toast(e.message); }
}
async function mailDemo() { await api('/api/mail/demo', {}).then(() => { toast('Sample mails loaded'); loadMail(); }).catch(e => toast(e.message)); }

/* Mailboxes (main login): address, company, default for the company, and which logins may use it. */
function mailboxForm() {
  const list = mailboxes(), staff = S.users.filter(u => u.active !== false && u.role !== 'Super Admin');
  const row = (b, i) => `<div class="card flat mbx"><div class="form">
    <label class="full">Mailbox address<input id="mba${i}" type="email" value="${esc(b.address || '')}" placeholder="sales@imperialoilfield.com"></label>
    <label>Company<select id="mbd${i}"><option value="">All companies</option>${S.divisions.map(d => `<option value="${d.id}" ${d.id === b.div ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label>
    <label class="chk"><input type="checkbox" id="mbf${i}" ${b.default ? 'checked' : ''}> Default mailbox for this company</label>
    <div class="full"><span class="small muted">Who may use it (none ticked = everyone with Mail in that company)</span><div class="acc-grid">${staff.map(u => `<label class="chk acc-c"><input type="checkbox" class="mbu${i}" value="${u.id}" ${(b.users || []).includes(u.id) ? 'checked' : ''}><span>${esc(u.name)}<small>${esc(u.role)}</small></span></label>`).join('')}</div></div>
    <button class="btn sm" onclick="mailboxSave(${i}, true)">Remove</button></div></div>`;
  modal('Mailboxes', `<p class="muted small" style="margin-top:0">Each person can have several mailboxes. Mail is sent from the mailbox it came in on, or from the company's default mailbox. Personal Outlook work mailboxes can be added too, ticked for that one person.</p>
    ${list.map(row).join('')}${row({}, list.length)}`, `<button class="btn" onclick="closeModal()">Close</button><button class="btn p" onclick="mailboxSave()">Save</button>`);
}
function mailboxSave(remove, drop) {
  const n = mailboxes().length + 1, out = [];
  for (let i = 0; i < n; i++) {
    const a = ($('#mba' + i) || {}).value; if (!a || (drop && i === remove)) continue;
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.trim())) return toast('Mailbox address looks wrong: ' + a);
    out.push({ address: a.trim().toLowerCase(), div: val('mbd' + i), default: $('#mbf' + i).checked, users: [...document.querySelectorAll('.mbu' + i + ':checked')].map(c => c.value) });
  }
  ST().mailboxes = out; save(); logA('Mailboxes updated'); toast('Mailboxes saved');
  setTimeout(() => { flush().then(() => { mailboxForm(); loadMail(); }); }, 50);
}

NAV[1][1].splice(NAV[1][1].findIndex(x => x[0] === 'inquiries') + 1, 0, ['mail', 'inbox', 'Mail']);
TITLES.mail = 'Mail';
PAGE_INFO.mail = 'Work mail from the company Outlook mailboxes, without spam. Replies go from the mailbox the mail came to';
