/* Phase 4 agents: people and machines.
   - People agent: every working day at 11:00 IST, HR gets one list: who came late, who did not check out yesterday,
     who has not checked in (not on leave, not a holiday). A new team member gets a welcome with the training app, and
     HR is told. Interns get a Monday reminder for tests they have not taken. Leave stays with HR; salaries are never
     touched.
   - Machine agent: a machine due for service within 3 days gets a task in Team & Planner for the person who looks after
     machines, with a WhatsApp; a missed service goes to the Production Head, and to the owners after 3 days. */
module.exports = function peopleAgents(ctx) {
  const { app, db, auth, getKV, hasFeat, todayStr } = ctx;
  const save = (k, v, by) => (ctx.saveKV ? ctx.saveKV(k, v, by) : ctx.putKV(k, v, by));
  const log = (...a) => ctx.agentLog && ctx.agentLog(...a);
  const L = k => { const v = getKV(k, []); return Array.isArray(v) ? v : Object.values(v || {}).flat(); };
  const cfg = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'agents'").get(); return { people: true, machines: true, ...(r ? JSON.parse(r.v) : {}) }; };
  const on = n => { const c = cfg(); return !c.stopAll && c[n] !== false; };
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const ist = () => new Date(Date.now() + 5.5 * 36e5);
  const hm = () => { const n = ist(); return String(n.getUTCHours()).padStart(2, '0') + ':' + String(n.getUTCMinutes()).padStart(2, '0'); };
  const once = key => { if (db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get(key)) return false; db.prepare('INSERT INTO alerts_sent VALUES (?,?)').run(key, Date.now()); return true; };
  const users = () => db.prepare('SELECT * FROM users WHERE active = 1').all();
  const staff = () => users().filter(u => u.role !== 'Super Admin' && u.role !== 'Company Login');
  const send = (u, text, link) => { if (ctx.addNotifs) ctx.addNotifs([{ to: u.id, text, link: link || '/' }]); if (u.phone) ctx.queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'agent_staff', text }); };
  const holiday = d => L('holidays').some(h => h && h.date === d);
  const workday = d => new Date(d + 'T00:00:00Z').getUTCDay() !== 0 && !holiday(d);
  const plusMin = (t, m) => { const [h, mi] = String(t || '09:30').split(':').map(Number); const x = h * 60 + mi + m; return String(Math.floor(x / 60)).padStart(2, '0') + ':' + String(x % 60).padStart(2, '0'); };

  /* ================= People agent ================= */
  function hrList(force) {
    const d = todayStr(); if (!force && (!on('people') || !workday(d))) return null;
    const att = L('attendance'), leaves = L('leaves').filter(l => l.status === 'Approved' && l.from <= d && l.to >= d).map(l => l.user);
    const name = id => (users().find(u => u.id === id) || {}).name || id;
    const late = att.filter(a => a.date === d && a.in && a.in > plusMin(a.shiftStart, 15)).map(a => `${name(a.user)} ${a.in}`);
    let y = addDays(d, -1); while (!workday(y) && y > addDays(d, -7)) y = addDays(y, -1);
    const noOut = att.filter(a => a.date === y && a.in && !a.out).map(a => name(a.user));
    const inToday = new Set(att.filter(a => a.date === d).map(a => a.user));
    const absent = staff().filter(u => !inToday.has(u.id) && !leaves.includes(u.id)).map(u => u.name);
    const text = `Attendance ${d}\n• Late (after shift + 15 min): ${late.join(', ') || 'none'}\n• No check-out on ${y}: ${noOut.join(', ') || 'none'}\n• Not checked in yet: ${absent.join(', ') || 'none'}\n• On leave: ${leaves.map(name).join(', ') || 'none'}`;
    const hr = users().filter(u => u.role === 'HR' || hasFeat(u, 'approveLeave')).filter(u => u.role !== 'Super Admin');
    if (!force && !once('hr-list:' + d)) return { text };
    hr.forEach(u => send(u, text, '/#attendance'));
    log('People agent', 'attendance list', d, `late ${late.length}, no check-out ${noOut.length}, not in ${absent.length}`);
    return { text, to: hr.map(u => u.name) };
  }
  function newJoiners() {
    if (!on('people')) return;
    const d = todayStr(), base = process.env.PUBLIC_URL || '';
    staff().filter(u => u.joined && u.joined >= addDays(d, -1) && u.joined <= d).forEach(u => {
      if (!once('welcome:' + u.id)) return;
      send(u, `Welcome to Imperial, ${u.name.split(' ')[0]}! Sign in to the CRM${base ? ' (' + base + ')' : ''} and open Training & Tests: your courses are there. Ask HR if anything is unclear.`, '/#training');
      users().filter(x => x.role === 'HR').forEach(h => send(h, `${u.name} (${u.role}) joined today. The welcome and training link went to them. Check their documents and intern plan.`, '/#team'));
      log('People agent', 'welcome sent', u.id, u.name);
    });
  }
  function internTests() {
    if (!on('people') || ist().getUTCDay() !== 1) return;
    const d = todayStr(), tests = L('tests'), results = L('results');
    users().filter(u => u.intern).forEach(u => {
      const left = tests.filter(t => t && !results.some(r => r.user === u.id && r.test === t.id));
      if (left.length && once(`tests:${u.id}:${d}`)) { send(u, `Reminder: ${left.length} test${left.length > 1 ? 's' : ''} waiting for you in Training & Tests: ${left.slice(0, 4).map(t => t.title).join(', ')}.`, '/#training'); log('People agent', 'test reminder', u.id, `${u.name}: ${left.length} test(s)`); }
    });
  }

  /* ================= Machine agent ================= */
  function machines() {
    if (!on('machines')) return;
    const d = todayStr(), ms = L('machines').filter(m => m && m.last && m.every);
    const tasks = getKV('tasks', []) || []; let changed = false;
    ms.forEach(m => {
      const due = addDays(m.last, +m.every);
      const keepers = ctx.recipients ? ctx.recipients({ module: 'machines', div: m.div, key: 'machines' }).filter(u => u.role !== 'Super Admin') : [];
      const who = keepers.find(u => u.role === 'Production Head') || keepers[0];
      if (due <= addDays(d, 3) && due >= d && who && !tasks.some(t => t && t.machine === m.id && t.due === due)) {
        tasks.push({ id: 'T-M' + m.id + '-' + due.replace(/-/g, ''), user: who.id, date: due, due, machine: m.id, title: `Service ${m.name} (due ${due}, every ${m.every} days)`, done: false, tag: '', by: 'Machine agent' });
        changed = true; send(who, `Service due: ${m.name} on ${due}. A task is in Team & Planner. Log it in Machines when done.`, '/#machines');
        log('Machine agent', 'service task', m.id, `${m.name} due ${due} → ${who.name}`);
      }
      if (due < d) {
        const late = Math.round((Date.parse(d) - Date.parse(due)) / 864e5);
        if (once(`mach-late:${m.id}:${due}`)) keepers.filter(u => u.role === 'Production Head' || u.role === 'Company Login').forEach(u => send(u, `${m.name} missed its service (due ${due}). Please get it done and log it in Machines.`, '/#machines'));
        if (late >= 3 && ctx.ownerAlert) ctx.ownerAlert(`🔧 ${m.name}: સર્વિસ ${late} દિવસથી બાકી (${due})`, `mach-owner:${m.id}:${due}`);
      }
    });
    if (changed) save('tasks', tasks, 'machine agent');
  }

  /* ---------- Timers ---------- */
  setInterval(() => {
    try {
      const t = hm();
      if (t >= '11:00') hrList();
      if (t >= '09:00') { newJoiners(); internTests(); machines(); }
    } catch (e) { console.error('people agents', e); }
  }, 10 * 60e3).unref();
  app.post('/api/people-agents/run', auth, (req, res) => {
    if (!(req.user.role === 'Super Admin' || hasFeat(req.user, 'agent'))) return res.sendStatus(403);
    newJoiners(); internTests(); machines(); res.json({ ok: true, hr: hrList(true) });
  });
  return { hrList, machines, newJoiners, internTests };
};
