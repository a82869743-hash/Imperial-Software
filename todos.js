/* To-do agent: every person's list for the day, kept up to date by itself.
   - From the system: approvals waiting for them, their new leads, quotations to follow up, samples to prepare, send or
     chase, overdue payments, work orders to move on, QC holds, low stock and open POs, machine services, interns who
     are behind, complaints and renewals. When the work is done in the app the item ticks itself.
   - Daily checklist for each team (set by the main login or the team's head), fresh every working day.
   - Own items and items a head gives to their team; these carry over until ticked.
   Morning list on WhatsApp at 09:30, a nudge at 18:30 for what is left, and at 19:00 each head gets the team's day. */
module.exports = function todos(ctx) {
  const { app, db, auth, getKV, hasFeat, todayStr } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS todos (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT, date TEXT, title TEXT, link TEXT, src TEXT, ref TEXT,
    done INTEGER DEFAULT 0, done_at INTEGER, by TEXT, added_by TEXT, prio INTEGER DEFAULT 0, created INTEGER);
    CREATE UNIQUE INDEX IF NOT EXISTS todos_key ON todos(user, date, src, ref);`);
  const L = k => { const v = getKV(k, []); return Array.isArray(v) ? v.filter(Boolean) : []; };
  const users = () => db.prepare('SELECT * FROM users WHERE active = 1').all();
  const staff = () => users().filter(u => !u.simple && u.role !== 'Company Login');
  const cfg = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'agents'").get(); return { todos: true, ...(r ? JSON.parse(r.v) : {}) }; };
  const on = () => { const c = cfg(); return !c.stopAll && c.todos !== false; };
  const ist = () => new Date(Date.now() + 5.5 * 36e5);
  const hm = () => ist().toISOString().slice(11, 16);
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const daysSince = d => d ? Math.round((Date.parse(todayStr()) - Date.parse(String(d).slice(0, 10))) / 864e5) : 0;
  const workday = d => new Date(d + 'T00:00:00Z').getUTCDay() !== 0 && !L('holidays').some(h => h.date === d);
  const once = key => { if (db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get(key)) return false; db.prepare('INSERT INTO alerts_sent VALUES (?,?)').run(key, Date.now()); return true; };
  const first = n => String(n || '').split(' ')[0].toLowerCase();
  const byName = n => users().find(u => first(u.name) === first(n));
  const money = (a, c) => (c === 'USD' ? '$' : '₹') + Math.round(+a || 0).toLocaleString('en-IN');
  const pname = id => (L('products').find(p => p.id === id) || {}).name || '';
  const divsOf = u => String(u.divs || '').split(',').filter(Boolean);
  const inDivs = (u, div) => !div || !divsOf(u).length || divsOf(u).includes(div);

  /* ---------- Teams: who a head looks after ---------- */
  const TEAM = { 'Marketing Head': ['Sales Executive'], 'Production Head': ['Lab / R&D', 'Purchase & Store'], HR: ['*'] };
  const teamOf = u => {
    if (u.role === 'Super Admin') return staff().filter(x => x.role !== 'Super Admin');
    const t = TEAM[u.role]; if (!t) return [];
    return staff().filter(x => x.id !== u.id && x.role !== 'Super Admin' && (t.includes('*') || t.includes(x.role)) && (u.role === 'HR' || divsOf(u).length === 0 || divsOf(x).some(d => divsOf(u).includes(d)) || !divsOf(x).length));
  };
  const isHeadOf = (u, x) => u.id === x.id || teamOf(u).some(y => y.id === x.id);

  /* ---------- Daily checklists per team ---------- */
  const DEF_CHECK = {
    'Sales Executive': ['Call every new lead given to you', 'Follow up quotations sent 3+ days ago', 'Update your call and message counter', 'Note every client talk in the CRM'],
    'Marketing Head': ['Clear approvals: quotations, orders, campaigns', 'Check your team\'s calls and new leads', 'Read new inquiries and assign them', 'Plan tomorrow\'s follow-ups'],
    'Production Head': ['Walk the floor: check every work order stage', 'Check machines and services due', 'Check raw material for tomorrow\'s batches', 'Note QC readings for running batches'],
    'Lab / R&D': ['Test batches waiting for QC', 'Prepare approved samples', 'Release or reject lots in quarantine'],
    Accounts: ['Confirm money received', 'Call on overdue payments', 'Check invoice drafts and issue them', 'Post the day\'s entries to Tally'],
    'Purchase & Store': ['Check stock below minimum', 'Follow up open POs with vendors', 'Record goods received (GRN) and send lots to QA'],
    HR: ['Check the attendance list', 'Decide leave requests', 'Check interns\' training progress'],
    'Sample Approver': ['Decide sample requests waiting for you']
  };
  const checklists = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'todo_checklists'").get(); const c = r ? JSON.parse(r.v) : {}; return { roles: { ...DEF_CHECK, ...(c.roles || {}) }, users: c.users || {} }; };
  const saveChecklists = c => db.prepare("INSERT INTO meta VALUES ('todo_checklists', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(JSON.stringify(c));

  /* ---------- What the system knows each person has to do ---------- */
  function autoItems(u) {
    const out = [], add = (ref, title, link, prio = 0) => out.push({ ref, title, link, prio });
    const role = u.role, me = x => x && (x === u.id || first(x) === first(u.name));
    // Approvals waiting for this person
    if (ctx.approvals) ctx.approvals.mine(u).slice(0, 12).forEach(a => add('appr:' + a.id, `Approve: ${ctx.approvals.K[a.kind].label} · ${a.title}`, '/#approvals', 2));
    // Leads given to them
    L('leads').filter(l => l.owner === u.id && l.status === 'New').forEach(l => add('lead:' + l.id, `Call new lead ${l.company}${l.need ? ' (' + l.need + ')' : ''}`, '/#leads', 1));
    const leadOwner = co => (L('leads').find(l => l.company === co) || {}).owner;
    const sales = role === 'Sales Executive' || role === 'Marketing Head';
    if (sales) {
      L('inquiries').filter(q => inDivs(u, q.div)).forEach(q => {
        const own = leadOwner(q.company), mine = own ? own === u.id : role === 'Marketing Head';
        if (!mine) return;
        if (q.status === 'New') add('inq:' + q.id, `Reply to inquiry ${q.id} from ${q.company}`, '/#inquiries', 1);
        if (q.status === 'Quoted' && daysSince(q.quotedOn || q.date) >= 3) add('quote:' + q.id, `Follow up quotation ${q.id} with ${q.company} (${daysSince(q.quotedOn || q.date)} days)`, '/#inquiries');
      });
    }
    // Samples
    L('sampleReqs').filter(r => inDivs(u, r.div)).forEach(r => {
      if (r.status === 'Approved' && (role === 'Production Head' || role === 'Lab / R&D')) add('smp-prep:' + r.id, `Prepare sample ${r.id} for ${r.client} (needed by ${r.needBy})`, '/#sampling', 1);
      if (r.status === 'Prepared' && me(r.by)) add('smp-send:' + r.id, `Send sample ${r.id} to ${r.client} by courier`, '/#sampling', 1);
      if (r.status === 'Sent' && me(r.by) && daysSince(r.sentOn || r.at) >= 5) add('smp-fb:' + r.id, `Get feedback on sample ${r.id} from ${r.client}`, '/#sampling');
    });
    // Money
    if (role === 'Accounts') L('payments').filter(p => p.status === 'Pending' && p.due && p.due < todayStr() && inDivs(u, p.div)).sort((a, b) => a.due < b.due ? -1 : 1).slice(0, 10)
      .forEach(p => add('pay:' + p.id, `Chase ${p.client}: ${p.order} ${money(p.amount, p.currency)} (due ${p.due})`, '/#payments', 1));
    // Production
    if (role === 'Production Head' && ctx.factory) L('workorders').filter(w => w.approved && !w.dispatchedOn && inDivs(u, w.div)).forEach(w => {
      const st = (ctx.factory.flowOf(w)[w.stage] || {}).name || 'next stage';
      add('wo:' + w.id + ':' + w.stage, `${w.id} (${w.client}): finish "${st}" and move it on`, '/#workorders/' + w.id);
    });
    if (role === 'Lab / R&D' || role === 'Production Head') L('workorders').filter(w => w.qcHold && inDivs(u, w.div)).forEach(w => add('qc:' + w.id, `Clear QC hold on ${w.id} (${w.client})`, '/#workorders/' + w.id, 2));
    // Store
    if (role === 'Purchase & Store') {
      const open = L('pos').filter(p => ['Awaiting approval', 'Ordered'].includes(p.status));
      L('inventory').filter(i => i.qty < i.min && inDivs(u, i.div) && !open.some(p => p.code === i.code)).forEach(i => add('low:' + i.code, `Order ${i.name}: ${i.qty} ${i.unit} left, minimum ${i.min}`, '/#procurement', 1));
      open.filter(p => p.status === 'Ordered' && daysSince(p.date) >= 3).forEach(p => add('po:' + p.id, `Follow up ${p.id} with ${(L('vendors').find(v => v.id === p.vendor) || {}).name || p.vendor} (ordered ${p.date})`, '/#procurement'));
    }
    // Machines
    if (role === 'Production Head') L('machines').filter(m => m.last && m.every && inDivs(u, m.div)).forEach(m => { const due = addDays(m.last, +m.every); if (due <= addDays(todayStr(), 1)) add('mach:' + m.id + ':' + due, `Service ${m.name} (due ${due})`, '/#machines', due < todayStr() ? 2 : 0); });
    // Interns who are behind (HR)
    if (role === 'HR' && ctx.interns) ctx.interns.behind().forEach(x => add('intern:' + x.id, `Check on intern ${x.name}: no lesson done for ${x.days} days`, '/#training'));
    // Complaints and renewals
    L('complaints').filter(c => c.status === 'Lab check' && role === 'Lab / R&D' && inDivs(u, c.div)).forEach(c => add('cmp:' + c.id, `Check complaint ${c.id} from ${c.client}${c.batch ? ' (batch ' + c.batch + ')' : ''} and write the finding`, '/#complaints', 2));
    L('renewals').filter(r => r.expires && (r.owner === u.id) && daysSince(r.expires) >= -15 && !r.renewed).forEach(r => add('ren:' + r.id + ':' + r.expires, `Renew ${r.name} (expires ${r.expires})`, '/#renewals', daysSince(r.expires) >= -3 ? 2 : 0));
    (ctx.todoSources || []).forEach(f => { try { (f(u) || []).forEach(x => add(x.ref, x.title, x.link || '', x.prio || 0)); } catch (e) { console.error('todo source', e.message); } });
    // Planner tasks given to them for today or earlier
    L('tasks').filter(t => t.user === u.id && !t.done && (t.due || t.date) <= todayStr()).forEach(t => add('task:' + t.id, t.title + (t.by ? '' : ''), '/#team', 1));
    return out;
  }

  /* ---------- Build / refresh one person's day ---------- */
  const ins = db.prepare('INSERT OR IGNORE INTO todos (user,date,title,link,src,ref,prio,created,added_by) VALUES (?,?,?,?,?,?,?,?,?)');
  function refresh(u, date = todayStr()) {
    if (!u || u.simple || u.role === 'Company Login') return;
    const today = date === todayStr();
    // Daily checklist (working days)
    if (workday(date)) { const c = checklists(); [...(c.roles[u.role] || []), ...(c.users[u.id] || [])].forEach((t, i) => ins.run(u.id, date, t, '', 'check', 'c' + i + ':' + t.slice(0, 40), 0, Date.now(), 'checklist')); }
    if (!today) return;
    const items = autoItems(u), refs = new Set(items.map(x => x.ref));
    items.forEach(x => {
      ins.run(u.id, date, x.title.slice(0, 200), x.link, 'auto', x.ref, x.prio, Date.now(), 'agent');
      db.prepare("UPDATE todos SET title = ?, done = CASE WHEN by = 'system' THEN 0 ELSE done END, by = CASE WHEN by = 'system' THEN NULL ELSE by END WHERE user = ? AND date = ? AND src = 'auto' AND ref = ?").run(x.title.slice(0, 200), u.id, date, x.ref);
    });
    // Done in the app: ticks itself
    db.prepare("SELECT * FROM todos WHERE user = ? AND date = ? AND src = 'auto' AND done = 0").all(u.id, date).filter(t => !refs.has(t.ref))
      .forEach(t => db.prepare("UPDATE todos SET done = 1, done_at = ?, by = 'system' WHERE id = ?").run(Date.now(), t.id));
  }
  const refreshAll = () => { if (!on()) return; staff().forEach(u => { try { refresh(u); } catch (e) { console.error('todos', u.id, e.message); } }); };

  function listFor(u, date = todayStr()) {
    const rows = db.prepare('SELECT * FROM todos WHERE user = ? AND date = ? ORDER BY done, prio DESC, id').all(u.id, date);
    // Own and given items not done carry over
    const carried = date === todayStr() ? db.prepare("SELECT * FROM todos WHERE user = ? AND date < ? AND src IN ('own','head') AND done = 0 ORDER BY date").all(u.id, date).map(t => ({ ...t, carried: t.date })) : [];
    return [...carried, ...rows];
  }
  const stats = (u, date = todayStr()) => { const l = listFor(u, date); return { done: l.filter(t => t.done).length, total: l.length }; };

  /* ---------- Messages ---------- */
  const send = (u, text) => { if (u.phone && ctx.queueWA) ctx.queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'agent_staff', text }); };
  function morning() {
    const d = todayStr(); if (!on() || !workday(d)) return;
    staff().filter(u => u.role !== 'Super Admin').forEach(u => {
      if (!once('todo-am:' + u.id + ':' + d)) return;
      refresh(u); const l = listFor(u).filter(t => !t.done); if (!l.length) return;
      const base = process.env.PUBLIC_URL || '';
      send(u, `Good morning ${u.name.split(' ')[0]}! Your day (${l.length}):\n` + l.slice(0, 12).map((t, i) => `${i + 1}. ${t.title}`).join('\n') + (l.length > 12 ? `\n…and ${l.length - 12} more` : '') + `\nTick them in My Day${base ? ': ' + base + '/#todo' : ''}.`);
    });
    if (ctx.agentLog) ctx.agentLog('To-do agent', 'morning lists', d, 'sent');
  }
  function evening() {
    const d = todayStr(); if (!on() || !workday(d)) return;
    staff().filter(u => u.role !== 'Super Admin').forEach(u => {
      refresh(u); const l = listFor(u).filter(t => !t.done); if (!l.length || !once('todo-pm:' + u.id + ':' + d)) return;
      send(u, `${l.length} item${l.length > 1 ? 's' : ''} still open today: ${l.slice(0, 4).map(t => t.title).join('; ')}${l.length > 4 ? '…' : ''}. Tick what is done, or it carries to tomorrow.`);
    });
  }
  function teamReport() {
    const d = todayStr(); if (!on() || !workday(d)) return;
    staff().filter(u => TEAM[u.role] && u.role !== 'HR').forEach(h => {
      const t = teamOf(h); if (!t.length || !once('todo-team:' + h.id + ':' + d)) return;
      const lines = t.map(x => { const s = stats(x); return `• ${x.name}: ${s.done}/${s.total} done`; });
      send(h, `Team day ${d}:\n${lines.join('\n')}`);
    });
  }

  /* ---------- Screens ---------- */
  const userById = id => db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(id);
  const pub = t => ({ id: t.id, title: t.title, link: t.link, src: t.src, done: !!t.done, by: t.by, added_by: t.added_by, prio: t.prio, date: t.date, carried: t.carried || '' });
  const mayEditChecks = (u, role) => u.role === 'Super Admin' || (TEAM[u.role] && (TEAM[u.role].includes('*') || TEAM[u.role].includes(role) || u.role === role));
  app.get('/api/todos', auth, (req, res) => {
    const me = userById(req.user.id) || req.user, who = req.query.user ? userById(String(req.query.user)) : me;
    if (!who) return res.status(404).json({ error: 'Not found' });
    if (who.id !== me.id && !isHeadOf(me, who)) return res.sendStatus(403);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : todayStr();
    try { refresh(who, date); } catch (e) { console.error('todos', e.message); }
    const team = teamOf(me).map(x => { refresh(x); const s = stats(x); return { id: x.id, name: x.name, role: x.role, ...s }; });
    const c = checklists(), roles = [...new Set([...Object.keys(c.roles), ...staff().map(x => x.role)])].filter(r => r !== 'Super Admin' && r !== 'Company Login' && mayEditChecks(me, r));
    res.json({ date, user: { id: who.id, name: who.name, role: who.role }, items: listFor(who, date).map(pub), team, checklists: roles.map(r => ({ role: r, items: c.roles[r] || [] })), on: on() });
  });
  app.post('/api/todos', auth, (req, res) => {
    const b = req.body || {}, me = userById(req.user.id), who = b.user ? userById(String(b.user)) : me, title = String(b.title || '').trim().slice(0, 200);
    if (!title) return res.status(400).json({ error: 'Write the to-do' });
    if (!who || (who.id !== me.id && !isHeadOf(me, who))) return res.sendStatus(403);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : todayStr();
    const r = db.prepare('INSERT INTO todos (user,date,title,link,src,ref,prio,created,added_by) VALUES (?,?,?,?,?,?,?,?,?)').run(who.id, date, title, '', who.id === me.id ? 'own' : 'head', 'n' + Date.now() + Math.random().toString(36).slice(2, 6), b.prio ? 1 : 0, Date.now(), me.name);
    if (who.id !== me.id) { if (ctx.addNotifs) ctx.addNotifs([{ to: who.id, text: `${me.name} gave you a to-do: ${title}`, link: '/#todo' }]); send(who, `${me.name} added to your day: ${title}`); }
    res.json({ ok: true, id: r.lastInsertRowid });
  });
  app.post('/api/todos/:id', auth, (req, res) => {
    const t = db.prepare('SELECT * FROM todos WHERE id = ?').get(+req.params.id), me = userById(req.user.id);
    if (!t) return res.status(404).json({ error: 'Not found' });
    const who = userById(t.user); if (!who || !isHeadOf(me, who)) return res.sendStatus(403);
    const done = !!(req.body || {}).done;
    db.prepare('UPDATE todos SET done = ?, done_at = ?, by = ? WHERE id = ?').run(done ? 1 : 0, done ? Date.now() : null, done ? me.name : null, t.id);
    // A planner task ticks in the planner too
    if (t.src === 'auto' && t.ref.startsWith('task:')) { const list = L('tasks'), x = list.find(y => y.id === t.ref.slice(5)); if (x) { x.done = done; (ctx.saveKV || ctx.putKV)('tasks', getKV('tasks', []).map(y => y && y.id === x.id ? { ...y, done } : y), me.name); } }
    res.json({ ok: true });
  });
  app.delete('/api/todos/:id', auth, (req, res) => {
    const t = db.prepare('SELECT * FROM todos WHERE id = ?').get(+req.params.id), me = userById(req.user.id);
    if (!t) return res.status(404).json({ error: 'Not found' });
    const who = userById(t.user); if (!who || !isHeadOf(me, who) || !['own', 'head'].includes(t.src)) return res.status(400).json({ error: 'Only your own or given to-dos can be removed' });
    db.prepare('DELETE FROM todos WHERE id = ?').run(t.id); res.json({ ok: true });
  });
  app.put('/api/todos/checklists', auth, (req, res) => {
    const b = req.body || {}, me = userById(req.user.id), role = String(b.role || '');
    if (!role || !mayEditChecks(me, role)) return res.sendStatus(403);
    const items = (Array.isArray(b.items) ? b.items : []).map(x => String(x).trim().slice(0, 160)).filter(Boolean).slice(0, 20);
    const c = checklists(); c.roles[role] = items; saveChecklists({ roles: c.roles, users: c.users });
    // Today's not-ticked checklist items follow the new list
    const d = todayStr(); users().filter(u => u.role === role).forEach(u => { db.prepare("DELETE FROM todos WHERE user = ? AND date = ? AND src = 'check' AND done = 0").run(u.id, d); refresh(u); });
    res.json({ ok: true });
  });

  /* ---------- Timers ---------- */
  setInterval(() => {
    try {
      refreshAll(); const t = hm();
      if (t >= '09:30' && t < '12:00') morning();
      if (t >= '18:30' && t < '21:00') evening();
      if (t >= '19:00' && t < '21:00') teamReport();
    } catch (e) { console.error('todo agent', e); }
  }, 10 * 60e3).unref();
  ctx.afterSaveHooks = ctx.afterSaveHooks || [];
  let tm = null; ctx.afterSaveHooks.push(() => { clearTimeout(tm); tm = setTimeout(refreshAll, 3000); });

  /* ---------- New pages reach each team once (the main login can still take them away) ---------- */
  const want = {};
  ctx.ensurePages = (map) => { Object.entries(map).forEach(([page, roles]) => { want[page] = roles; }); grant(); };
  function grant() {
    const roles = getKV('roles', null); if (!roles || typeof roles !== 'object') return;
    const r = db.prepare("SELECT v FROM meta WHERE k = 'pages-granted'").get(), done = r ? JSON.parse(r.v) : {};
    let changed = false;
    Object.entries(want).forEach(([page, rs]) => Object.keys(roles).forEach(role => {
      const k = page + '|' + role, p = roles[role];
      if (done[k] || !Array.isArray(p) || p.includes('*') || !(rs === '*' || rs.includes(role))) return;
      if (!p.includes(page)) { p.splice(Math.min(1, p.length), 0, page); changed = true; }
      done[k] = 1;
    }));
    // Logins with their own module list get the pages meant for everyone
    db.prepare('SELECT id, mods FROM users WHERE mods IS NOT NULL').all().forEach(u => Object.entries(want).forEach(([page, rs]) => {
      const k = page + '|user:' + u.id; if (rs !== '*' || done[k]) return;
      let m; try { m = JSON.parse(u.mods); } catch (e) { return; } if (!Array.isArray(m)) return;
      if (!m.includes(page)) { m.splice(Math.min(1, m.length), 0, page); db.prepare('UPDATE users SET mods = ? WHERE id = ?').run(JSON.stringify(m), u.id); }
      done[k] = 1;
    }));
    db.prepare("INSERT INTO meta VALUES ('pages-granted', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(JSON.stringify(done));
    if (changed) ctx.putKV('roles', roles, 'server');
  }
  ctx.afterSaveHooks.push(key => { if (key === 'roles') setTimeout(grant, 500); });
  ctx.ensurePages({ todo: '*' });
  function addTodo(userId, title, date, by, link) {
    const r = db.prepare('INSERT INTO todos (user,date,title,link,src,ref,prio,created,added_by) VALUES (?,?,?,?,?,?,?,?,?)').run(userId, date || todayStr(), String(title).slice(0, 200), link || '', 'head', 'n' + Date.now() + Math.random().toString(36).slice(2, 6), 1, Date.now(), by);
    return r.lastInsertRowid;
  }
  ctx.todos = { addTodo, refresh, refreshAll, listFor, stats, teamOf, morning, evening, teamReport };
  return ctx.todos;
};
