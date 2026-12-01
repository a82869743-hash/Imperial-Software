/* Follow-up Agent: the WhatsApp and mail follow-ups the agent (Groq) has written or will write. Owners approve drafts
   ("Ask first"), edit them, have them rewritten, skip them or stop a client's follow-ups. The main login and the
   Marketing Head set office hours, cadence, tone and channels. Mail gets a "Draft reply" button. Loaded after learn.js. */

FEATURES.push(['agent', 'Follow-up agent settings (hours, cadence, auto-send)', 'agent']);
DEFAULT_FEATS['Marketing Head'] = [...new Set([...(DEFAULT_FEATS['Marketing Head'] || []), 'agent'])];
NAV[1][1].push(['agent', 'bot', 'AI Automation']);
TITLES.agent = 'AI Automation';
PAGE_INFO.agent = 'WhatsApp linked by QR, the reply bot and its inbox, and follow-ups for leads, quotations, payments, samples and dispatches';
ALERT_TYPES.push(['agent', 'Follow-ups to approve']);

const AG_KIND = { lead: ['New lead', 'target'], quote: ['Quotation', 'file-text'], payment: ['Payment', 'wallet'], sample: ['Sample', 'test-tubes'], dispatch: ['Dispatch', 'truck'], reply: ['Client reply', 'message-circle'] };
const AG_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
let agTab = 'wa', AG = null;
const agTime = t => t ? new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';

PAGES.agent = () => { setTimeout(agLoad, 0); return `<div id="agBox">${emptyBox('bot', 'Loading follow-ups…')}</div>`; };
async function agLoad() {
  try { AG = await api('/api/agent'); } catch (e) { const b = $('#agBox'); if (b) b.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  agDraw();
}
function agDraw() {
  const box = $('#agBox'); if (!box || !AG) return;
  const c = AG.cfg, ts = AG.tasks, by = s => ts.filter(t => s.includes(t.status));
  const week = Date.now() - 7 * 864e5;
  const lists = { todo: by(['draft']), next: by(['planned', 'approved']), sent: by(['sent']), stopped: by(['stopped', 'skipped']) };
  const status = !c.on ? '<span class="pill red">Off</span>' : `<span class="pill green">On</span> <span class="pill">${c.mode === 'auto' ? 'Sends by itself' : 'Asks before sending'}</span>`;
  const tabs = [['cc', 'Control Center'], ['wa', 'WhatsApp'], ['todo', `Follow-ups to approve (${lists.todo.length})`], ['next', `Scheduled (${lists.next.length})`], ['sent', 'Sent'], ['stopped', 'Stopped'], ['optout', 'Do not message']];
  box.innerHTML = `
  <div class="card"><h3>${status}<span class="sp"></span>
    <button class="btn sm" onclick="agRun()"><i data-lucide="refresh-cw"></i> Check now</button>
    ${AG.canSettings ? `<button class="btn sm" onclick="agTest()"><i data-lucide="sparkles"></i> Try a sample</button><button class="btn sm p" onclick="agSettings()"><i data-lucide="sliders-horizontal"></i> Settings</button>` : ''}</h3>
    <div class="muted small">Office hours ${c.from}:00 to ${c.to}:00 IST, ${c.days.map(d => AG_DAYS[d]).join(', ')}, not on holidays · one message a day per client, ${c.gap} days apart for the same item ·
      Writing: ${AG.groq ? `<b>Groq</b> (${esc(AG.model)}), ${AG.usage.calls} messages today` : '<b>standard texts</b> (Groq key not set)'} · WhatsApp: ${AG.waLive ? 'live' : AG.waSim ? 'simulated phone (testing)' : 'not linked: test mode (kept in the outbox)'}
      ${AG.inHours ? '' : ' · <b>outside office hours now</b>: messages wait for the next working morning'}</div></div>
  <div class="grid g4" style="margin-top:16px">${kpi('inbox', lists.todo.length, 'Waiting for your OK')}${kpi('clock', lists.next.length, 'Scheduled')}${kpi('send', lists.sent.filter(t => t.sent > week).length, 'Sent this week')}${kpi('message-circle', ts.filter(t => t.status === 'stopped' && /replied/.test(t.note || '')).length, 'Clients replied')}</div>
  <div class="card" style="margin-top:16px"><div class="tabs">${tabs.map(([k, t]) => `<button class="${agTab === k ? 'on' : ''}" onclick="agTab='${k}';agDraw()">${t}</button>`).join('')}</div>
    <div id="agList">${agTab === 'cc' ? '<div id="ccBox">' + emptyBox('bot', 'Loading agents…') + '</div>' : agTab === 'wa' ? waShell() : agTab === 'optout' ? agOptout() : agRows(lists[agTab], agTab)}</div></div>`;
  if (window.lucide) lucide.createIcons();
  if (agTab === 'wa') waLoad();
  if (agTab === 'cc') ccLoad();
}
function agHead(t) {
  const [k, ic] = AG_KIND[t.kind] || [t.kind, 'bot'];
  return `<div class="row" style="gap:8px;flex-wrap:wrap;align-items:center"><i data-lucide="${ic}"></i><b>${esc(t.client)}</b><span class="pill">${k}${t.ref && !/^wa:/.test(t.ref) ? ' · ' + esc(t.ref) : ''}</span>
    ${t.div ? `<span class="pill grey">${esc(coShort ? coShort(t.div) : t.div)}</span>` : ''}<span class="muted small">${t.phone ? '<i data-lucide="message-circle"></i> +' + esc(t.phone) : ''} ${t.email ? '<i data-lucide="mail"></i> ' + esc(t.email) : ''}</span></div>
    <div class="muted small" style="margin-top:4px">Why: ${esc(t.why || '')}</div>`;
}
function agRows(list, tab) {
  if (!list.length) return emptyBox('bot', { todo: 'Nothing to approve. New drafts appear here during office hours.', next: 'Nothing scheduled right now.', sent: 'No follow-ups sent yet.', stopped: 'Nothing stopped.' }[tab]);
  return list.map(t => {
    if (tab === 'todo') return `<div class="ag-card" id="ag${t.id}">${agHead(t)}
      <div class="row small" style="gap:6px;margin:8px 0"><span class="pill ${t.ai ? 'green' : 'amber'}">${t.ai ? 'Written by Groq, checked' : 'Standard text'}</span>${t.note ? `<span class="muted">${esc(t.note)}</span>` : ''}</div>
      <div class="form">${t.phone ? `<label class="full">WhatsApp<textarea id="agw${t.id}" rows="4">${esc(t.wa || '')}</textarea></label>` : ''}
      ${t.email ? `<label class="full">Mail subject<input id="ags${t.id}" value="${esc(t.subject || '')}"></label><label class="full">Mail<textarea id="agm${t.id}" rows="6">${esc(t.mail || '')}</textarea></label>` : ''}</div>
      <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn p" onclick="agAct(${t.id},'approve')"><i data-lucide="send"></i> Approve and send</button>
        <button class="btn" onclick="agAct(${t.id},'rewrite')"><i data-lucide="sparkles"></i> Write again</button><button class="btn" onclick="agAct(${t.id},'skip')">Skip this one</button>
        ${t.kind !== 'reply' ? `<button class="btn" onclick="agAct(${t.id},'stop')">Stop follow-ups for this</button>` : ''}</div></div>`;
    const when = tab === 'sent' ? `Sent ${agTime(t.sent)}${t.by && t.by !== 'agent' ? ' · approved by ' + esc(t.by) : ' · by the agent'}` : tab === 'next' ? (t.status === 'approved' ? `Approved by ${esc(t.by)}, goes ${agTime(t.due)}` : `Writes and ${AG.cfg.mode === 'auto' ? 'sends' : 'asks you'} around ${agTime(t.due)}`) : esc(t.note || t.status);
    return `<div class="ag-card">${agHead(t)}<div class="small" style="margin-top:6px"><b>${when}</b></div>
      ${t.wa ? `<div class="ag-msg">${esc(t.wa)}</div>` : ''}${tab === 'sent' && t.email && t.subject ? `<div class="muted small">Mail: ${esc(t.subject)}</div>` : ''}
      ${tab === 'next' ? `<div class="row" style="gap:8px;margin-top:6px"><button class="btn sm" onclick="agAct(${t.id},'rewrite')">Write it now</button><button class="btn sm" onclick="agAct(${t.id},'skip')">Skip</button><button class="btn sm" onclick="agAct(${t.id},'stop')">Stop follow-ups</button></div>` : ''}</div>`;
  }).join('');
}
function agInbox() {
  const l = AG.inbox || [];
  return l.length ? l.map(m => `<div class="ag-card"><b>${esc(m.name || '+' + m.phone)}</b> <span class="muted small">+${esc(m.phone)} · ${agTime(m.at)}</span><div class="ag-msg in">${esc(m.text)}</div></div>`).join('')
    : emptyBox('message-circle', AG.waLive ? 'No WhatsApp replies yet.' : 'Client WhatsApp replies show here once WhatsApp is live (webhook connected).');
}
function agOptout() {
  return `<div class="muted small">The agent never messages these numbers or emails. A client who replies STOP is added by itself.</div>
    <div class="row" style="gap:8px;margin:10px 0"><input id="agOo" placeholder="WhatsApp number or email" style="max-width:280px"><button class="btn" onclick="agOpt(true)">Add</button></div>
    ${(AG.optout || []).map(o => `<div class="row small" style="gap:8px;align-items:center;padding:4px 0">${/@/.test(o.who) ? esc(o.who) : '+' + esc(o.who)} <span class="muted">${o.by === 'client' ? 'client asked' : 'added by ' + esc(o.by)} · ${agTime(o.at)}</span><button class="btn sm" onclick="agOpt(false,'${esc(o.who)}')">Remove</button></div>`).join('') || ''}`;
}
async function agOpt(on, who) {
  try { await api('/api/agent/optout', { who: who || val('agOo'), off: on ? undefined : false }); toast(on ? 'Added. No more follow-ups to this client.' : 'Removed'); agLoad(); } catch (e) { toast(e.message); }
}
async function agAct(id, action) {
  const body = { action };
  if (action === 'approve') { const w = $('#agw' + id), m = $('#agm' + id), s = $('#ags' + id); if (w) body.wa = w.value; if (m) body.mail = m.value; if (s) body.subject = s.value; }
  if (action === 'stop' && !confirm('Stop all follow-ups for this item? The agent will not message the client about it again.')) return;
  const b = document.querySelector(`#ag${id} .btn.p`); if (b) b.disabled = true;
  try {
    const r = await api('/api/agent/task/' + id, body);
    toast(action === 'approve' ? (r.sentNow ? 'Sent' : 'Approved. Goes out ' + agTime(r.due) + ' (office hours, one message a day per client)') : action === 'rewrite' ? (r.ai ? 'Written again' : 'Standard text used (Groq not available)') : action === 'skip' ? 'Skipped' : 'Follow-ups stopped');
    if (action === 'rewrite') agTab = 'todo';
    agLoad();
  } catch (e) { toast(e.message); if (b) b.disabled = false; }
}
async function agRun() {
  try { const r = await api('/api/agent/run', { now: true }); toast(r.planned ? `${r.planned} new follow-up${r.planned > 1 ? 's' : ''} planned` : 'Checked. Nothing new.'); agLoad(); } catch (e) { toast(e.message); }
}
async function agTest() {
  modal('Sample follow-up', emptyBox('sparkles', 'Writing a sample with Groq…'));
  const r = await api('/api/agent/test', {}).catch(e => ({ ok: false, error: e.message }));
  const x = r.ok ? r : r.standard || {};
  $('#modal .mb').innerHTML = `${r.ok ? `<div class="alert ok">Groq answered in ${(r.ms / 1000).toFixed(1)} s (${esc(r.model)}). This is how a quotation follow-up reads:</div>` : `<div class="alert err">Groq did not answer: ${esc(r.error || '')}. The standard text would be used:</div>`}
    <div class="muted small" style="margin-top:8px">WhatsApp</div><div class="ag-msg">${esc(x.wa || '')}</div>
    <div class="muted small">Mail: <b>${esc(x.subject || '')}</b></div><div class="ag-msg">${esc(x.mail || '')}</div>`;
}
function agSettings() {
  const c = AG.cfg, k = c.kinds, L = { lead: 'New leads (days after the lead)', quote: 'Quotations (days after sending)', payment: 'Payments (days from due date, minus = before)', sample: 'Samples (days after sending)', dispatch: 'Dispatch message (same day)', };
  modal('Follow-up agent settings', `<div class="form">
    <label class="chk full"><input type="checkbox" id="ag_on" ${c.on ? 'checked' : ''}> Agent is on</label>
    <label>How it sends<select id="ag_mode"><option value="ask" ${c.mode === 'ask' ? 'selected' : ''}>Ask first: the owner approves each message</option><option value="auto" ${c.mode === 'auto' ? 'selected' : ''}>Auto: sends by itself (replies to clients always wait for approval)</option></select></label>
    <label>Tone<select id="ag_tone"><option value="warm" ${c.tone === 'warm' ? 'selected' : ''}>Warm and friendly</option><option value="formal" ${c.tone === 'formal' ? 'selected' : ''}>Formal</option></select></label>
    <label>Office hours from<input type="number" id="ag_from" min="6" max="21" value="${c.from}"></label><label>to<input type="number" id="ag_to" min="7" max="23" value="${c.to}"></label>
    <label class="full">Working days<div class="row" style="gap:10px;flex-wrap:wrap">${AG_DAYS.map((d, i) => `<label class="chk" style="margin:0"><input type="checkbox" class="ag_day" value="${i}" ${c.days.includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div></label>
    <label>Days between two follow-ups on the same item<input type="number" id="ag_gap" min="1" max="14" value="${c.gap}"></label>
    <label>Send on<div class="row" style="gap:10px"><label class="chk" style="margin:0"><input type="checkbox" id="ag_wa" ${c.wa ? 'checked' : ''}> WhatsApp</label><label class="chk" style="margin:0"><input type="checkbox" id="ag_mail" ${c.mail ? 'checked' : ''}> Mail</label></div></label>
    <label class="full">Extra line under the mail signature<input id="ag_sign" value="${esc(c.sign || '')}" placeholder="e.g. www.imperialgroup.in"></label>
    ${Object.keys(L).map(x => `<label class="chk"><input type="checkbox" id="agk_${x}" ${k[x].on ? 'checked' : ''}> ${L[x]}</label>${['dispatch', 'reply'].includes(x) ? '<span></span>' : `<label>Days<input id="agd_${x}" value="${k[x].days.join(', ')}"></label>`}`).join('')}
  </div><div class="muted small">Every message uses only CRM facts (names, products as the client knows them, quantities, amounts, dates). Recipes, raw materials and internal codes never go to Groq. A text with a number not in the CRM is replaced by the standard text.</div>`,
  `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="agSave()">Save</button>`);
}
async function agSave() {
  const kinds = {};
  Object.keys(AG.cfg.kinds).forEach(x => { if (!$('#agk_' + x)) return; kinds[x] = { on: val('agk_' + x) }; if ($('#agd_' + x)) kinds[x].days = val('agd_' + x).split(/[,\s]+/).filter(Boolean).map(Number).filter(Number.isFinite); });
  const b = { on: val('ag_on'), mode: val('ag_mode'), tone: val('ag_tone'), from: +val('ag_from'), to: +val('ag_to'), gap: +val('ag_gap'), wa: val('ag_wa'), mail: val('ag_mail'), sign: val('ag_sign'),
    days: [...document.querySelectorAll('.ag_day:checked')].map(e => +e.value), kinds };
  try { await api('/api/agent/config', b); closeModal(); toast('Agent settings saved'); agLoad(); } catch (e) { toast(e.message); }
}

/* Mail: draft a reply with Groq, then edit and send as usual. */
{
  const base = replyMail;
  replyMail = function (id) {
    base(id);
    const row = $('#mreply .row'); if (!row) return;
    row.insertAdjacentHTML('beforeend', `<button class="btn" id="mai" onclick="agDraftMail('${esc(id)}')"><i data-lucide="sparkles"></i> Draft reply with AI</button>`);
    if (window.lucide) lucide.createIcons();
  };
}
async function agDraftMail(id) {
  const b = $('#mai'); if (b) { b.disabled = true; b.textContent = 'Writing…'; }
  try { const r = await api('/api/agent/draft-mail', { id }); $('#mrb').value = r.reply; if (r.warn) toast(r.warn); else toast('Draft ready. Read it, change anything, then Send.'); }
  catch (e) { toast(e.message); }
  if (b) { b.disabled = false; b.innerHTML = '<i data-lucide="sparkles"></i> Draft reply with AI'; if (window.lucide) lucide.createIcons(); }
}
