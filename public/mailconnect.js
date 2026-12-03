/* Connect a mailbox with just its email address and password. The server finds the mail server settings, tests the
   login and keeps the password encrypted. The main login connects company mailboxes; anyone with Mail can connect
   their own work mailbox (it is then theirs only). Loaded after round7.js. */

let MC = { accounts: [] };
async function mcLoad() { try { MC.accounts = await api('/api/mail/accounts'); } catch (e) { MC.accounts = []; } }
function mcForm(mine) {
  return `<div class="card flat mc-box"><h3 style="margin:0 0 4px"><i data-lucide="plug"></i> Connect a mailbox</h3>
    <p class="muted small" style="margin:0 0 10px">Type the email address and its password. The mail server is found by itself (Gmail, Google Workspace, Outlook, Microsoft 365, Zoho, GoDaddy, Hostinger, Titan, Yahoo, Rediff and company mail servers) and the login is tested first. The password is stored encrypted.</p>
    <div class="form"><label>Email address<input id="mcA" type="email" autocomplete="off" placeholder="sales@yourcompany.com"></label>
      <label>Password or App Password<input id="mcP" type="password" autocomplete="new-password"></label>
      ${mine ? '' : `<label>Company<select id="mcD"><option value="">All companies</option>${S.divisions.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></label>`}
      <details class="full"><summary class="small">Advanced (only if it cannot connect by itself)</summary><div class="form" style="margin-top:8px">
        <label>Username (if not the email)<input id="mcU" autocomplete="off"></label><span></span>
        <label>Incoming server (IMAP)<input id="mcIH" placeholder="imap.yourcompany.com"></label><label>IMAP port<input id="mcIP" type="number" placeholder="993"></label>
        <label>Outgoing server (SMTP)<input id="mcSH" placeholder="smtp.yourcompany.com"></label><label>SMTP port<input id="mcSP" type="number" placeholder="465"></label></div></details></div>
    <div id="mcOut" class="small" style="margin:8px 0"></div><div class="row"><span class="sp"></span><button class="btn p" id="mcGo" onclick="mcConnect(${mine ? 'true' : 'false'})"><i data-lucide="plug"></i> Connect</button></div>
    ${MC.accounts.length ? `<h3 style="margin:14px 0 6px">Connected</h3>${MC.accounts.map(a => `<div class="row mc-acc"><span class="pill ${a.status === 'connected' ? 'green' : 'red'}">${a.status === 'connected' ? 'connected' : 'problem'}</span><div style="flex:1"><b>${esc(a.address)}</b> <span class="muted small">${esc(a.provider || '')}${a.last_sync ? ' · checked ' + agTime(a.last_sync) : ''}</span>${a.error ? `<div class="small red-t">${esc(a.error)}</div>` : ''}</div>
      <button class="btn sm" onclick="mcSync('${esc(a.address)}')">Check now</button><button class="btn sm" onclick="mcRemove('${esc(a.address)}')">Disconnect</button></div>`).join('')}` : ''}</div>`;
}
async function mcConnect(mine) {
  const b = $('#mcGo'), out = $('#mcOut'); b.disabled = true; out.innerHTML = '<span class="muted">Finding the mail server and testing the login… (up to a minute)</span>';
  try {
    const r = await api('/api/mail/connect', { address: val('mcA'), password: val('mcP'), div: $('#mcD') ? val('mcD') : '', username: val('mcU'), imap_host: val('mcIH'), imap_port: val('mcIP'), smtp_host: val('mcSH'), smtp_port: val('mcSP') });
    out.innerHTML = `<span class="pill green">Connected</span> ${esc(r.provider)} · mail comes in every 3 minutes`; toast('Mailbox connected');
    await mcLoad(); setTimeout(() => { if (typeof loadMail === 'function') loadMail(); mine ? mcMine() : mailboxForm(); }, 800);
  } catch (e) { out.innerHTML = `<div class="alert err">${esc((e.body && e.body.error) || e.message)}</div>`; b.disabled = false; }
}
async function mcSync(a) { try { const r = await api('/api/mail/accounts/sync', { address: a }); toast(r.ok ? `${r.new} new mail(s)` : r.error); await mcLoad(); mailboxForm(); if (typeof loadMail === 'function') loadMail(); } catch (e) { toast(e.message); } }
async function mcRemove(a) { if (!confirm('Disconnect ' + a + '? Mail already in the CRM stays.')) return; try { await api('/api/mail/accounts/remove', { address: a }); await mcLoad(); mailboxForm(); } catch (e) { toast(e.message); } }

// Mailboxes (main login): the connect form on top
{
  const base = mailboxForm;
  mailboxForm = async function () {
    await mcLoad(); base();
    const body = document.querySelector('#modal .mb');
    const first = body && (body.querySelector('p') || body.firstElementChild);
    if (first) first.insertAdjacentHTML('beforebegin', mcForm(false) + '<h3 style="margin:16px 0 6px">Mailboxes and who may use them</h3>');
    if (window.lucide) lucide.createIcons();
  };
}
// Staff: connect their own work mailbox from the Mail page
async function mcMine() { await mcLoad(); modal('Connect my mailbox', mcForm(true), `<button class="btn" onclick="closeModal()">Close</button>`); }
{
  const base = loadMail;
  loadMail = async function (...a) {
    const r = await base(...a); const note = $('#mailNote');
    if (note && !note.querySelector('.mc-btn')) note.insertAdjacentHTML('beforeend', `<div class="row mc-btn" style="margin:8px 0"><button class="btn sm" onclick="${isMain() ? 'mailboxForm()' : 'mcMine()'}"><i data-lucide="plug"></i> ${isMain() ? 'Connect a mailbox' : 'Connect my mailbox'}</button></div>`);
    if (window.lucide) lucide.createIcons();
    return r;
  };
}
