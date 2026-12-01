/* My Day: each person's to-do list for the day. The to-do agent fills it from the system (approvals, leads,
   quotations, samples, payments, work orders, stock, machines, complaints, renewals, planner tasks) and from the
   team's daily checklist; people add their own, heads give items to their team. Ticking marks it done; work done
   in the app ticks itself. Heads see their team's progress and set the team checklist. Loaded after factory2.js. */

NAV[0][1].push(['todo', 'list-checks', 'My Day']);
TITLES.todo = 'My Day';
PAGE_INFO.todo = 'Your to-do list for today: from the system, your team checklist and your own. Tick when done.';
let TD = null, tdTab = 'day', tdWho = '';
const tdSrc = { auto: ['sparkles', 'From the system'], check: ['clipboard-check', 'Daily checklist'], own: ['user', 'My own'], head: ['user-check', 'Given to you'] };

PAGES.todo = () => { setTimeout(tdLoad, 0); return `<div id="tdBox">${emptyBox('list-checks', 'Loading your day…')}</div>`; };
async function tdLoad() {
  try { TD = await api('/api/todos' + (tdWho ? '?user=' + encodeURIComponent(tdWho) : '')); } catch (e) { const b = $('#tdBox'); if (b) b.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  tdDraw();
}
function tdItem(t, small) {
  return `<div class="td-item ${t.done ? 'done' : ''} ${t.prio > 1 ? 'urgent' : ''}"><label class="chk"><input type="checkbox" ${t.done ? 'checked' : ''} onchange="tdTick(${t.id}, this.checked)"><span>${esc(t.title)}</span></label>
    ${small ? '' : `<span class="muted small">${t.carried ? 'from ' + t.carried + ' · ' : ''}${t.done && t.by ? (t.by === 'system' ? 'done in the app' : 'ticked by ' + esc(t.by)) : t.added_by && t.src === 'head' ? 'from ' + esc(t.added_by) : ''}</span>`}
    ${t.link ? `<a class="btn sm" href="${t.link}">Open</a>` : ''}${!small && ['own', 'head'].includes(t.src) ? `<button class="btn sm ghost" title="Remove" onclick="tdDel(${t.id})"><i data-lucide="x"></i></button>` : ''}</div>`;
}
function tdDraw() {
  const box = $('#tdBox'); if (!box || !TD) return;
  const it = TD.items, done = it.filter(t => t.done).length, pct = it.length ? Math.round(done / it.length * 100) : 0;
  const tabs = [['day', TD.user.id === S.user ? 'My day' : TD.user.name], ...(TD.team.length ? [['team', 'Team']] : []), ...(TD.checklists.length ? [['checks', 'Checklists']] : [])];
  let body = '';
  if (tdTab === 'day') {
    const groups = ['auto', 'check', 'head', 'own'].map(s => [s, it.filter(t => t.src === s)]).filter(g => g[1].length);
    body = `<div class="card"><div class="row" style="gap:16px;align-items:center"><div style="flex:1"><div class="kpi"><div class="v">${done}<span class="muted small"> / ${it.length}</span></div><div class="l">Done today · ${TD.date}</div></div>
        <div class="bar" style="margin-top:8px"><i style="width:${pct}%"></i></div></div>
        ${TD.user.id !== S.user ? `<button class="btn sm" onclick="tdWho='';tdLoad()"><i data-lucide="arrow-left"></i> Back to my day</button>` : ''}</div>
      <div class="row" style="margin-top:14px;gap:8px"><input id="tdNew" style="flex:1" placeholder="${TD.user.id === S.user ? 'Add a to-do for today…' : 'Give ' + esc(TD.user.name.split(' ')[0]) + ' a to-do…'}" onkeydown="if(event.key==='Enter')tdAdd()"><button class="btn p" onclick="tdAdd()"><i data-lucide="plus"></i> Add</button></div></div>
      ${groups.length ? groups.map(([s, l]) => `<div class="card" style="margin-top:14px"><h3><i data-lucide="${tdSrc[s][0]}"></i> ${tdSrc[s][1]} <span class="pill grey">${l.filter(t => t.done).length}/${l.length}</span></h3>${l.map(t => tdItem(t)).join('')}</div>`).join('')
        : `<div style="margin-top:14px">${emptyBox('party-popper', 'Nothing on the list. Add a to-do above.')}</div>`}
      ${TD.on ? '' : '<div class="alert warn" style="margin-top:14px">The to-do agent is switched off in the Control Center, so items from the system are not updated.</div>'}`;
  }
  if (tdTab === 'team') body = `<div class="card"><h3>Your team today</h3><table class="tbl"><tr><th>Person</th><th>Team</th><th>Done</th><th></th></tr>
    ${TD.team.map(x => `<tr><td><b>${esc(x.name)}</b></td><td class="muted small">${esc(x.role)}</td><td style="min-width:160px">${x.done}/${x.total}<div class="bar"><i style="width:${x.total ? x.done / x.total * 100 : 0}%"></i></div></td>
      <td><button class="btn sm" onclick="tdWho='${x.id}';tdTab='day';tdLoad()">Open list</button></td></tr>`).join('')}</table></div>`;
  if (tdTab === 'checks') body = `<p class="muted small">Every working day each person in the team gets these items. One per line.</p><div class="grid g2">${TD.checklists.map((c, i) => `<div class="card"><h3>${esc(c.role)}</h3>
    <textarea id="tdc${i}" rows="6" style="width:100%">${esc(c.items.join('\n'))}</textarea><div class="row" style="margin-top:8px"><span class="sp"></span><button class="btn sm p" onclick="tdSaveCheck(${i})">Save checklist</button></div></div>`).join('')}</div>`;
  box.innerHTML = `<div class="seg lc-tabs">${tabs.map(([k, l]) => `<button class="${tdTab === k ? 'on' : ''}" onclick="tdTab='${k}';tdDraw()">${esc(l)}</button>`).join('')}</div><div style="margin-top:16px">${body}</div>`;
  if (window.lucide) lucide.createIcons();
}
async function tdTick(id, done) {
  try { await api('/api/todos/' + id, { done }); } catch (e) { return toast(e.message); }
  if ($('#tdBox')) tdLoad(); else tdStripLoad();
}
async function tdAdd() {
  const t = val('tdNew').trim(); if (!t) return;
  try { await api('/api/todos', { title: t, user: TD.user.id }); } catch (e) { return toast(e.message); }
  tdLoad();
}
async function tdDel(id) { try { await api('/api/todos/' + id, null, 'DELETE'); } catch (e) { return toast(e.message); } tdLoad(); }
async function tdSaveCheck(i) {
  const c = TD.checklists[i];
  try { await api('/api/todos/checklists', { role: c.role, items: val('tdc' + i).split('\n') }, 'PUT'); } catch (e) { return toast(e.message); }
  toast('Checklist saved'); tdLoad();
}

/* A strip on every dashboard: today's progress and the first open items. */
{
  const base = PAGES.dashboard;
  PAGES.dashboard = (...a) => {
    const html = base(...a);
    if (me().simple || me().role === 'Company Login') return html;
    setTimeout(tdStripLoad, 0);
    return `<div id="tdStrip"></div>` + html;
  };
}
async function tdStripLoad() {
  let d; try { d = await api('/api/todos'); } catch (e) { return; }
  const box = $('#tdStrip'); if (!box) return;
  const open = d.items.filter(t => !t.done), done = d.items.length - open.length;
  if (!d.items.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="card td-strip" style="margin-bottom:16px"><div class="row"><h3 style="margin:0"><i data-lucide="list-checks"></i> My day</h3><span class="pill ${open.length ? 'amber' : 'green'}">${done}/${d.items.length} done</span><span class="sp"></span><a class="btn sm" href="#todo">Open My Day</a></div>
    <div class="bar" style="margin:10px 0"><i style="width:${Math.round(done / d.items.length * 100)}%"></i></div>${open.slice(0, 5).map(t => tdItem(t, true)).join('') || '<div class="muted small">All done for today.</div>'}</div>`;
  if (window.lucide) lucide.createIcons();
}
