/* Phone notifications, alert settings, WhatsApp sign-in code and the message outbox. Loaded after clients.js.
   The alerts themselves are decided and sent by the server (messaging.js). */

const ALERT_TYPES = [['approval', 'Approvals waiting for me'], ['order', 'New orders'], ['payment', 'Payments'], ['dispatch', 'Dispatches'], ['stock', 'Low stock'],
  ['sample', 'Sample requests'], ['machine', 'Machine service'], ['einvoice', 'E-invoices to upload']];

/* ---------- Installable app + phone notifications ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { });
const b64ToBytes = s => { const p = '='.repeat((4 - s.length % 4) % 4), b = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(b, c => c.charCodeAt(0)); };
async function pushOn() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return toast('This browser cannot show notifications. On iPhone, first add Imperial to the home screen (Share → Add to Home Screen).');
  if (await Notification.requestPermission() !== 'granted') return toast('Notifications are blocked. Allow them in the browser settings.');
  const reg = await navigator.serviceWorker.ready, { key } = await api('/api/push/key');
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
  await api('/api/push/subscribe', { sub: sub.toJSON() });
  toast('Phone notifications are on'); accountMenu();
}
async function pushOff() {
  const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
  if (sub) { await api('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => { }); await sub.unsubscribe(); }
  toast('Phone notifications are off on this device'); accountMenu();
}

/* ---------- My account: language and alerts ---------- */
const _accountMenu = accountMenu;
accountMenu = async function () {
  _accountMenu();
  const box = $('#modal .mb'); if (!box) return;
  const p = await api('/api/prefs').catch(() => ({})), wa = p.wa || {};
  const here = 'serviceWorker' in navigator && (await navigator.serviceWorker.ready.then(r => r.pushManager && r.pushManager.getSubscription()).catch(() => null));
  box.insertAdjacentHTML('beforeend', `<div class="acc-h"><i data-lucide="languages"></i><b>Language</b></div>
    <div class="seg lang-seg">${LANGS.map(([k, l]) => `<button class="${(me().lang || 'en') === k ? 'on' : ''}" onclick="setMyLang('${k}')">${l}</button>`).join('')}</div>
    <div class="acc-h"><i data-lucide="bell-ring"></i><b>Notifications</b><span>Urgent ones (approvals, stock out, overdue payments, late samples) always come.</span></div>
    <div class="row" style="gap:10px;margin:4px 0 8px">${here ? `<span class="pill green">Phone notifications on</span><button class="btn sm" onclick="pushOff()">Turn off on this device</button>` : `<button class="btn sm p" onclick="pushOn()"><i data-lucide="smartphone"></i> Turn on phone notifications</button>`}</div>
    <div class="muted small" style="margin-bottom:6px">On WhatsApp${me().phone ? ` (${esc(me().phone)})` : ': add your mobile number in Admin → Users first'}${p.waLive === false ? ' · test mode: messages wait in the outbox until WhatsApp is connected' : ''}</div>
    <div class="acc-grid">${ALERT_TYPES.map(([k, l]) => `<label class="chk acc-c"><input type="checkbox" class="pwa" value="${k}" ${wa[k] !== false ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
    <label class="chk"><input type="checkbox" id="pdig" ${p.digest ? 'checked' : ''}> One morning summary instead of single messages (not for urgent ones)</label>
    <div class="row"><button class="btn sm" onclick="savePrefs()">Save notification settings</button></div>`);
  if (window.lucide) lucide.createIcons();
};
async function savePrefs() {
  const wa = Object.fromEntries([...document.querySelectorAll('#modal .pwa')].map(c => [c.value, c.checked]));
  await api('/api/prefs', { wa, digest: $('#pdig').checked }).then(() => toast('Saved')).catch(e => toast(e.message));
}

/* ---------- Sign in with a WhatsApp code ---------- */
const _showLoginA = showLogin;
showLogin = function () {
  _showLoginA();
  const f = document.querySelector('.login form'); if (!f) return;
  f.querySelector('button[type=submit]').insertAdjacentHTML('afterend', `<button type="button" class="btn otp-btn" onclick="otpStart()"><i data-lucide="message-circle"></i> <span data-t>Get a code on WhatsApp instead</span></button>
    <div id="otpBox" hidden><label>Code from WhatsApp<input id="lotp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6 digits"></label>
    <button type="button" class="btn p" onclick="otpVerify()">Sign in with code</button><p class="muted small" id="otpTo"></p></div>`);
  if (window.lucide) lucide.createIcons();
};
async function otpStart() {
  $('#lerr').textContent = '';
  if (!val('lg').trim()) { $('#lerr').textContent = 'Enter your username or mobile number first'; return; }
  try {
    const r = await api('/api/otp/request', { login: val('lg') });
    $('#otpBox').hidden = false; $('#otpTo').textContent = `Code sent on WhatsApp to ${r.to}. It works for 5 minutes.` + (r.test ? ' (Test mode: the admin can see it in the outbox.)' : '');
    $('#lotp').focus();
  } catch (e) { $('#lerr').textContent = e.message; }
}
async function otpVerify() {
  try { await api('/api/otp/verify', { login: val('lg'), code: val('lotp') }); location.reload(); }
  catch (e) { $('#lerr').textContent = e.message; }
}

/* ---------- Admin: message outbox ---------- */
const _adminAlerts = PAGES.admin;
PAGES.admin = () => {
  setTimeout(async () => {
    const box = $('#outbox'); if (!box) return;
    const r = await api('/api/outbox').catch(() => null); if (!r) return;
    const st = s => `<span class="pill ${{ sent: 'green', test: 'grey', failed: 'red', held: 'amber', digest: 'amber' }[s] || 'grey'}">${esc(s === 'test' ? 'test mode' : s === 'held' ? 'night: sends 8 am' : s)}</span>`;
    box.innerHTML = `<p class="muted small" style="margin:-4px 0 10px">${r.live ? 'WhatsApp is connected and sending.' : 'Test mode: nothing leaves the server. Set WA_TOKEN and WA_PHONE_ID to send for real.'}</p>
      <div class="tw"><table class="tbl"><tr><th>When</th><th>To</th><th>Type</th><th>Message</th><th>Status</th></tr>${r.wa.slice(0, 40).map(m => `<tr><td class="small">${new Date(m.at).toLocaleString('en-IN')}</td><td>${esc(m.to_name || '')}<div class="muted small">+${esc(m.to_phone)}</div></td><td class="small">${esc(m.kind)}</td><td class="small">${m.kind === 'otp' ? 'Sign-in code: <b>' + esc(m.text) + '</b>' : esc(m.text)}${m.doc ? `<div><a href="${esc(m.doc)}" target="_blank" rel="noopener">Attachment</a></div>` : ''}</td><td>${st(m.status)}${m.error ? `<div class="muted small">${esc(m.error)}</div>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No messages yet</td></tr>'}</table></div>
      ${r.mail.length ? `<h3 style="margin-top:16px">Mail</h3><div class="tw"><table class="tbl"><tr><th>When</th><th>From</th><th>To</th><th>Subject</th><th>Status</th></tr>${r.mail.slice(0, 20).map(m => `<tr><td class="small">${new Date(m.at).toLocaleString('en-IN')}</td><td class="small">${esc(m.mailbox || 'default')}</td><td class="small">${esc(m.to_addr)}</td><td class="small">${esc(m.subject)}</td><td>${st(m.status)}</td></tr>`).join('')}</table></div>` : ''}`;
  }, 0);
  return _adminAlerts().replace('<div class="card" style="margin-top:16px"><h3>Audit log</h3>', `<div class="card" style="margin-top:16px"><h3>WhatsApp and mail outbox</h3><div id="outbox"><span class="muted">Loading…</span></div></div><div class="card" style="margin-top:16px"><h3>Audit log</h3>`);
};

// Language list (used by My account and the login form).
const LANGS = [['en', 'English'], ['hi', 'हिन्दी'], ['gu', 'ગુજરાતી']];
async function setMyLang(l) { await api('/api/me/lang', { lang: l }).catch(e => toast(e.message)); me().lang = l; if (typeof applyLang === 'function') applyLang(); closeModal(); rerender(); }
