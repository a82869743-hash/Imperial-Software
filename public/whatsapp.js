/* AI Automation → WhatsApp tab: link the company phone by QR, the reply bot switch and "never reply to" list, and the
   inbox of every WhatsApp chat (what the bot replied and why, chats that need a person, reply from here).
   Loaded after agent.js. */

let WA = { st: null, bot: null, conv: [], open: null, thread: null }, waTimer = null;
const WA_CAT = { customer: ['Client', 'green'], lead: ['Lead', ''], new_lead: ['New lead', 'amber'], unknown: ['Not for the bot', 'grey'] };
const WA_ACT = { human_chatting: 'Team is chatting, bot stayed quiet', blocked_number: 'On the never-reply list', bot_off: 'Bot is off', not_for_bot: 'Personal chat, no reply', no_reply_needed: 'No reply needed',
  new_inquiry: 'Rate / order: sales alerted', sample_request: 'Sample: team alerted', payment_update: 'Payment: accounts alerted', document_request: 'Documents: team alerted', handoff: 'Handed to the team', generic: 'Holding reply sent', opted_out: 'Asked to stop: added to do-not-message', none: 'Answered' };

function waShell() {
  return `<div class="grid g2" style="gap:14px;margin-top:6px"><div class="ag-card" id="waLink">${emptyBox('smartphone', 'Checking WhatsApp…')}</div><div class="ag-card" id="waBot"></div></div>
    <div class="wa-inbox"><div class="wa-list" id="waList"></div><div class="wa-thread" id="waThread">${emptyBox('message-circle', 'Choose a chat')}</div></div>`;
}
async function waLoad() {
  try {
    const [st, bot, conv] = await Promise.all([api('/api/wa/status'), api('/api/wa/bot-settings'), api('/api/wa/inbox')]);
    Object.assign(WA, { st, bot, conv });
  } catch (e) { const b = $('#waLink'); if (b) b.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  waDrawLink(); waDrawBot(); waDrawList();
  if (WA.open) waOpen(WA.open, true);
  clearInterval(waTimer);
  waTimer = setInterval(async () => {
    if (location.hash !== '#agent' || agTab !== 'wa') return clearInterval(waTimer);
    try { WA.st = await api('/api/wa/status'); waDrawLink(); WA.conv = await api('/api/wa/inbox'); waDrawList(); } catch (e) { /* next time */ }
  }, WA.st && WA.st.state === 'qr' ? 3000 : 10000);
}
function waDrawLink() {
  const box = $('#waLink'), s = WA.st; if (!box || !s) return;
  const pill = { linked: ['green', 'Linked'], qr: ['amber', 'Scan the QR'], connecting: ['amber', 'Connecting…'], stopped: ['grey', 'Not linked'], logged_out: ['red', 'Unlinked'] }[s.state] || ['grey', s.state];
  let body = '';
  if (s.mode === 'meta') body = '<div class="muted small">WhatsApp Business API is set on the server (WA_TOKEN), so the QR link is not used.</div>';
  else if (s.state === 'linked') body = `<div class="small">Sending and receiving from <b>+${esc((s.me || {}).id || '')}</b>${s.me && s.me.name ? ' (' + esc(s.me.name) + ')' : ''}${s.mode === 'simulate' ? ' · simulated for testing' : ''}.</div>
    <div class="muted small" style="margin-top:4px">Waiting to send: ${s.queued.reply} replies, ${s.queued.high} alerts and follow-ups, ${s.queued.bulk} campaign messages.</div>
    ${waHealth(s)}
    ${s.canLink ? `<button class="btn sm" style="margin-top:8px" onclick="waUnlinkPhone()">Unlink this phone</button>` : ''}`;
  else if (s.state === 'qr' && s.qr) body = `<div class="wa-qr">${waQR(s.qr)}</div><ol class="small" style="margin:6px 0 0 18px;padding:0"><li>Open WhatsApp on the company phone</li><li>Tap ⋮ (Android) or Settings (iPhone) → <b>Linked devices</b> → <b>Link a device</b></li><li>Point the phone at this QR</li></ol><div class="muted small">The QR changes every few seconds; this page keeps it fresh.</div>`;
  else if (s.canLink) body = `<div class="small">${s.error ? esc(s.error) + '<br>' : ''}Link the company WhatsApp number once. The phone stays the main device; the CRM works like WhatsApp Web.</div><button class="btn p" style="margin-top:8px" onclick="waLinkPhone()"><i data-lucide="qr-code"></i> Link WhatsApp</button>`;
  else body = `<div class="muted small">${s.error ? esc(s.error) + ' · ' : ''}Ask the main login or the Marketing Head to link the company WhatsApp.</div>`;
  box.innerHTML = `<h3 style="margin:0 0 8px"><i data-lucide="smartphone"></i> WhatsApp <span class="pill ${pill[0]}">${pill[1]}</span></h3>${body}`;
  if (window.lucide) lucide.createIcons();
}
function waQR(text) {
  if (typeof qrcode !== 'function') return `<div class="alert err">QR library did not load. Reload the page.</div>`;
  const q = qrcode(0, 'L'); q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 5, margin: 3, scalable: true });
}
async function waLinkPhone() { try { WA.st = await api('/api/wa/link', {}); waDrawLink(); waLoad(); } catch (e) { toast(e.message); } }
async function waUnlinkPhone() { if (!confirm('Unlink the company phone? The bot, alerts and campaigns stop sending on WhatsApp until it is linked again.')) return; try { WA.st = await api('/api/wa/unlink', {}); waDrawLink(); } catch (e) { toast(e.message); } }

function waDrawBot() {
  const box = $('#waBot'), b = WA.bot; if (!box || !b) return;
  box.innerHTML = `<h3 style="margin:0 0 8px"><i data-lucide="bot"></i> Auto-reply bot <span class="pill ${b.enabled ? 'green' : 'red'}">${b.enabled ? 'On' : 'Off'}</span>
      ${b.canSettings ? `<span class="sp"></span><button class="btn sm" onclick="waBotSave({enabled:${!b.enabled}})">${b.enabled ? 'Switch off' : 'Switch on'}</button>` : ''}</h3>
    <div class="muted small">Answers clients and real leads from CRM data (orders, payments, quotations, samples, prices). Stays silent for friends and family, and steps back for the rest of the day when someone from the team types in a chat. Waits 20 s for clients and 75 s for others so a person can answer first.</div>
    <div class="small" style="margin-top:10px"><b>Never reply to</b> (${b.blocklist.length})</div>
    ${b.canSettings ? `<div class="row" style="gap:6px;margin:6px 0"><input id="waBl" placeholder="10-digit number" style="max-width:200px"><button class="btn sm" onclick="waBlock()">Add</button></div>` : ''}
    <div class="row" style="gap:6px;flex-wrap:wrap">${b.blocklist.map(n => `<span class="pill grey">${esc(n)}${b.canSettings ? ` <a href="javascript:void 0" onclick="waUnblock('${esc(n)}')" title="Remove">✕</a>` : ''}</span>`).join('') || '<span class="muted small">Nobody yet. Add family and friends who message this number.</span>'}</div>`;
  if (window.lucide) lucide.createIcons();
}
async function waBotSave(ch) { try { const r = await api('/api/wa/bot-settings', { ...WA.bot, ...ch }, 'PUT'); WA.bot = { ...WA.bot, ...r }; waDrawBot(); toast('Saved'); } catch (e) { toast(e.message); } }
function waBlock() { const n = val('waBl').replace(/\D/g, '').slice(-10); if (n.length !== 10) return toast('Enter a 10-digit number'); waBotSave({ blocklist: [...WA.bot.blocklist, n] }); }
function waUnblock(n) { waBotSave({ blocklist: WA.bot.blocklist.filter(x => x !== n) }); }

function waDrawList() {
  const box = $('#waList'); if (!box) return;
  box.innerHTML = `<div class="wa-lh small"><b>Chats</b> <span class="muted">${WA.conv.filter(c => c.open).length} need a person</span></div>` + (WA.conv.map(c => {
    const cat = WA_CAT[c.category] || ['', 'grey'];
    return `<div class="wa-c ${WA.open === c.phone ? 'on' : ''}" onclick="waOpen('${esc(c.phone)}')"><div class="row" style="gap:6px;align-items:center"><b>${esc(c.client || c.name || '+' + c.phone)}</b>${c.open ? `<span class="cnt">${c.open}</span>` : ''}<span class="sp"></span><span class="muted small">${agTime(c.at)}</span></div>
      <div class="row small" style="gap:6px"><span class="pill ${cat[1]}">${cat[0]}</span>${c.human ? '<span class="pill">Team chatting</span>' : ''}</div><div class="muted small wa-last">${c.lastDir === 'out' ? '↪ ' : ''}${esc(c.last || '')}</div></div>`;
  }).join('') || emptyBox('message-circle', WA.st && WA.st.state === 'linked' ? 'No WhatsApp messages yet.' : 'Chats show here once WhatsApp is linked.'));
}
async function waOpen(p, quiet) {
  WA.open = p; if (!quiet) waDrawList();
  const box = $('#waThread'); if (!box) return;
  let t; try { t = await api('/api/wa/inbox/' + encodeURIComponent(p)); } catch (e) { box.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  WA.thread = t; const r0 = t.rows[t.rows.length - 1] || {};
  box.innerHTML = `<div class="row" style="gap:8px;align-items:center;flex-wrap:wrap"><b>${esc(r0.client || r0.name || '+' + p)}</b><span class="muted small">+${esc(p)}</span><span class="sp"></span>
      ${t.human ? `<button class="btn sm" onclick="waAct('resume')" title="The bot is quiet while the team chats">Let the bot answer again</button>` : ''}
      ${t.rows.some(r => r.status === 'needs_attention') ? `<button class="btn sm" onclick="waAct('done')">Mark handled</button>` : ''}
      ${WA.bot && WA.bot.canSettings && !t.blocked ? `<button class="btn sm" onclick="waBotSave({blocklist:[...WA.bot.blocklist,'${esc(p.slice(-10))}']}).then(()=>waOpen('${esc(p)}'))">Never reply to this number</button>` : ''}</div>
    <div class="wa-msgs">${t.rows.map(r => r.dir === 'out'
      ? `<div class="wa-b out"><div>${esc(r.text)}</div><div class="wa-meta">${esc(r.by === 'phone' ? 'Typed on the phone' : r.by || '')} · ${agTime(r.at)}</div></div>`
      : `<div class="wa-b in"><div>${esc(r.text)}</div><div class="wa-meta">${agTime(r.at)}${r.status === 'needs_attention' ? ' · <b class="red-t">needs a person</b>' : ''}</div></div>
         ${r.reply ? `<div class="wa-b out bot"><div>${esc(r.reply)}</div><div class="wa-meta">Bot · ${esc(WA_ACT[r.action] || r.action || '')}</div></div>` : r.action ? `<div class="wa-note">${esc(WA_ACT[r.action] || r.action)}</div>` : ''}`).join('')}</div>
    <div class="row" style="gap:6px;margin-top:8px"><textarea id="waR" rows="2" placeholder="Reply as the team (the bot stays quiet in this chat for the rest of the day)" style="flex:1"></textarea><button class="btn p" onclick="waReply()"><i data-lucide="send"></i></button></div>`;
  const m = box.querySelector('.wa-msgs'); if (m) m.scrollTop = m.scrollHeight;
  if (window.lucide) lucide.createIcons();
}
async function waReply() {
  const text = val('waR').trim(); if (!text) return toast('Write the reply');
  try { await api('/api/wa/inbox/' + encodeURIComponent(WA.open) + '/reply', { text }); toast('Sent'); WA.conv = await api('/api/wa/inbox'); waDrawList(); waOpen(WA.open, true); } catch (e) { toast(e.message); }
}
async function waAct(a) { try { await api('/api/wa/inbox/' + encodeURIComponent(WA.open) + '/' + a, {}); WA.conv = await api('/api/wa/inbox'); waDrawList(); waOpen(WA.open, true); } catch (e) { toast(e.message); } }

/* Anti-ban health of the linked number (baileys-antiban + connection health), as in the GK / O3 / GOC gateways. */
function waHealth(s) {
  const a = s.antiban, c = s.connection || {}; if (!a && !c.level) return '';
  const tone = r => r === 'low' ? 'green' : r === 'medium' ? 'amber' : 'red', w = a && a.warmup;
  return `<div class="wa-health"><div class="row" style="gap:6px;flex-wrap:wrap;margin-top:8px">
    ${a && a.risk ? `<span class="pill ${tone(a.risk)}">Ban risk: ${esc(a.risk)}</span>` : ''}${c.level ? `<span class="pill ${tone(c.level)}">Connection: ${esc(c.level)}</span>` : ''}
    ${w && w.phase === 'warming' ? `<span class="pill blue">New number warm-up: day ${w.day} of ${w.totalDays}, ${w.todaySent}/${w.todayLimit} today</span>` : ''}${a && a.timelocked ? '<span class="pill red">WhatsApp limit on new chats</span>' : ''}${s.quietNow ? '<span class="pill grey">Campaigns wait till 9 am</span>' : ''}</div>
    ${a && a.risk && a.risk !== 'low' ? `<div class="small red-t" style="margin-top:4px">${esc(a.recommendation || '')}</div>` : c.level && c.level !== 'low' ? `<div class="small red-t" style="margin-top:4px">${esc(c.recommendation || '')}</div>` : ''}</div>`;
}
