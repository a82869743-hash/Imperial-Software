/* Round 6, part 2: people and owners.
   16 Payroll: attendance, leave, late marks and overtime → draft salary sheet each month; HR approves, then the owners.
   17 Quarterly review: to-dos, attendance, targets and tests per person → one page to their head.
   18 Hiring: job posts written by AI, CVs from mail sorted and scored, HR approves the shortlist, interview slots sent.
   19 Weekly owner report in Gujarati on Monday at 08:30.
   20 Voice note (or "task: ...") from an owner or head on WhatsApp → a to-do for the right person. */
const fs = require('fs'), path = require('path');
module.exports = function peopleOwner(ctx) {
  const { app, db, auth, getKV, hasFeat, todayStr } = ctx;
  const L = k => { const v = getKV(k, []); return Array.isArray(v) ? v.filter(Boolean) : []; };
  const log = (...a) => ctx.agentLog && ctx.agentLog(...a);
  const cfg = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'agents'").get(); return r ? JSON.parse(r.v) : {}; };
  const on = id => { const c = cfg(); return !c.stopAll && c[id] !== false; };
  const users = () => db.prepare('SELECT * FROM users WHERE active = 1').all();
  const userById = id => db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(id);
  const staff = () => users().filter(u => u.role !== 'Super Admin' && u.role !== 'Company Login');
  const role = r => users().filter(u => u.role === r);
  const once = key => { if (db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get(key)) return false; db.prepare('INSERT INTO alerts_sent VALUES (?,?)').run(key, Date.now()); return true; };
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const ist = () => new Date(Date.now() + 5.5 * 36e5);
  const hm = () => ist().toISOString().slice(11, 16);
  const money = a => '₹' + Math.round(+a || 0).toLocaleString('en-IN');
  const lakh = n => '₹' + (Math.round((+n || 0) / 1e3) / 100).toLocaleString('en-IN') + ' L';
  const tell = (u, text, link = '/') => { if (!u) return; if (ctx.addNotifs) ctx.addNotifs([{ to: u.id, text: text.slice(0, 300), link }]); if (u.phone && ctx.queueWA) ctx.queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'agent_staff', text }); };
  const ai = async (sys, user, max = 900) => { const A = ctx.agent; if (!A || !A.groq || !A.KEY()) return null; try { return await A.groq([{ role: 'system', content: sys }, { role: 'user', content: user }], max); } catch (e) { return null; } };
  const AG = (id, name, what, mode, agents) => (ctx.extraAgents = ctx.extraAgents || []).push({ id, name, what, mode, agents: agents || [name] });
  const isOwner = u => u.role === 'Super Admin';
  const hrOk = u => isOwner(u) || u.role === 'HR' || hasFeat(u, 'salary');
  const holiday = d => L('holidays').some(h => h.date === d);
  const workday = d => new Date(d + 'T00:00:00Z').getUTCDay() !== 0 && !holiday(d);
  const toM = s => { const [h, m] = String(s || '0:0').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
  db.exec(`CREATE TABLE IF NOT EXISTS payroll (month TEXT PRIMARY KEY, rows TEXT, status TEXT, made INTEGER, by TEXT, hr_by TEXT, owner_by TEXT);
    CREATE TABLE IF NOT EXISTS reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT, quarter TEXT, text TEXT, data TEXT, at INTEGER, UNIQUE(user, quarter));
    CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, div TEXT, descr TEXT, post TEXT, status TEXT, created INTEGER, by TEXT);
    CREATE TABLE IF NOT EXISTS candidates (id INTEGER PRIMARY KEY AUTOINCREMENT, job INTEGER, name TEXT, email TEXT, phone TEXT, source TEXT, cv TEXT, score INTEGER, why TEXT, status TEXT, slot TEXT, at INTEGER, UNIQUE(job, email));`);

  /* ================= 16. Payroll ================= */
  AG('payroll', 'Payroll agent', 'Attendance, leave, late marks and overtime → draft salary sheet on the 1st', 'HR approves, then the owners', ['Payroll agent']);
  function payrollRows(month) {
    const from = month + '-01', to = addDays(addDays(from, 32).slice(0, 8) + '01', -1), att = L('attendance'), leaves = L('leaves').filter(l => l.status === 'Approved');
    const wd = []; for (let d = from; d <= to; d = addDays(d, 1)) if (workday(d)) wd.push(d);
    return staff().filter(u => +u.salary > 0).map(u => {
      const mine = att.filter(a => a.user === u.id && a.date >= from && a.date <= to && a.in);
      const present = new Set(mine.map(a => a.date)), leave = wd.filter(d => !present.has(d) && leaves.some(l => l.user === u.id && l.from <= d && l.to >= d)).length;
      const absent = Math.max(0, wd.length - present.size - leave), late = mine.filter(a => toM(a.in) > toM(a.shiftStart || '09:30') + 15).length;
      const perDay = (+u.salary || 0) / (wd.length || 26), lateDays = Math.floor(late / 3) * 0.5;
      const otBlocks = mine.filter(a => a.out).reduce((s, a) => s + Math.max(0, Math.floor(Math.max(0, toM(a.out) - toM(a.shiftEnd || '18:30')) / 30) - 1), 0);
      const ot = Math.round(otBlocks * 0.5 * perDay / 8 * 1.5), cut = Math.round((absent + lateDays) * perDay);
      const incentive = ctx.incentiveFor ? ctx.incentiveFor(u.id, month) : 0;
      return { user: u.id, name: u.name, role: u.role, salary: +u.salary, workdays: wd.length, present: present.size, leave, absent, late, lateDays, otHours: otBlocks / 2, ot, incentive, cut, net: Math.max(0, Math.round(+u.salary - cut + ot + incentive)) };
    });
  }
  const getPay = m => { const r = db.prepare('SELECT * FROM payroll WHERE month = ?').get(m); return r && { ...r, rows: JSON.parse(r.rows || '[]') }; };
  ctx.drafts.kind('payroll', { label: 'Salary sheet (HR)', feat: 'approveLeave', key: 'attendance', link: '/#payroll',
    approve: (d, u) => { db.prepare("UPDATE payroll SET status = 'HR approved', hr_by = ? WHERE month = ?").run(u.name, d.data.month); const p = getPay(d.data.month);
      ctx.drafts.add('payroll_owner', d.data.month, { title: `Salaries ${d.data.month}: ${money(p.rows.reduce((a, r) => a + r.net, 0))} for ${p.rows.length} people`, sub: `HR (${u.name}) approved. ${p.rows.filter(r => r.cut).length} with cuts, ${p.rows.filter(r => r.ot).length} with overtime.`, data: { month: d.data.month } }); },
    reject: (d, u, why) => db.prepare("UPDATE payroll SET status = 'Returned: ' || ? WHERE month = ?").run(why, d.data.month) });
  ctx.drafts.kind('payroll_owner', { label: 'Salary sheet (owners)', feat: 'ownerOnly', key: 'attendance', link: '/#payroll',
    approve: (d, u) => { db.prepare("UPDATE payroll SET status = 'Final', owner_by = ? WHERE month = ?").run(u.name, d.data.month); role('Accounts').concat(role('HR')).forEach(x => tell(x, `Salary sheet ${d.data.month} is final (approved by ${u.name}). Download it from Payroll.`, '/#payroll')); log('Payroll agent', 'final', d.data.month, u.name); },
    reject: (d, u, why) => db.prepare("UPDATE payroll SET status = 'Returned: ' || ? WHERE month = ?").run(why, d.data.month) });
  function draftPayroll(month, by) {
    const cur = getPay(month); if (cur && cur.status === 'Final') return { error: 'Already final' };
    const rows = payrollRows(month);
    db.prepare('INSERT INTO payroll VALUES (?,?,?,?,?,NULL,NULL) ON CONFLICT(month) DO UPDATE SET rows = excluded.rows, status = excluded.status, made = excluded.made, by = excluded.by').run(month, JSON.stringify(rows), 'Waiting for HR', Date.now(), by);
    db.prepare("UPDATE agent_drafts SET status = 'closed' WHERE kind IN ('payroll','payroll_owner') AND ref LIKE ? AND status = 'pending'").run(month + '%');
    ctx.drafts.add('payroll', month + ':' + Date.now(), { title: `Salary sheet ${month}: ${money(rows.reduce((a, r) => a + r.net, 0))}`, sub: `${rows.length} people · ${rows.reduce((a, r) => a + r.absent, 0)} absent days · ${rows.reduce((a, r) => a + r.late, 0)} late marks · overtime ${money(rows.reduce((a, r) => a + r.ot, 0))}`, data: { month } });
    log('Payroll agent', 'draft', month, `${rows.length} people`); return { ok: true, rows };
  }
  app.get('/api/payroll', auth, (req, res) => { const u = userById(req.user.id); if (!hrOk(u)) return res.sendStatus(403); const m = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : addDays(todayStr().slice(0, 8) + '01', -1).slice(0, 7); res.json({ month: m, sheet: getPay(m) || null, preview: payrollRows(m) }); });
  app.post('/api/payroll', auth, (req, res) => { const u = userById(req.user.id); if (!hrOk(u)) return res.sendStatus(403); const m = String((req.body || {}).month || ''); if (!/^\d{4}-\d{2}$/.test(m)) return res.status(400).json({ error: 'Choose a month' }); res.json(draftPayroll(m, u.name)); });
  app.get('/api/payroll/:month.csv', auth, (req, res) => {
    const u = userById(req.user.id); if (!hrOk(u) && u.role !== 'Accounts') return res.sendStatus(403);
    const p = getPay(req.params.month); if (!p) return res.status(404).send('No sheet');
    const head = ['Name', 'Team', 'Salary', 'Working days', 'Present', 'Leave', 'Absent', 'Late marks', 'Late cut (days)', 'OT hours', 'OT pay', 'Incentive', 'Cut', 'Net'];
    const csv = [head, ...p.rows.map(r => [r.name, r.role, r.salary, r.workdays, r.present, r.leave, r.absent, r.late, r.lateDays, r.otHours, r.ot, r.incentive || 0, r.cut, r.net])].map(l => l.map(x => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n');
    res.set('Content-Type', 'text/csv').set('Content-Disposition', `attachment; filename="salaries-${p.month}.csv"`).send('﻿' + csv);
  });

  /* ================= 17. Quarterly review ================= */
  AG('reviews', 'Quarterly review', 'On the 1st of each quarter: to-dos, attendance, targets and tests per person to their head', 'Report only', ['Review agent']);
  const quarterOf = d => { const y = +d.slice(0, 4), q = Math.floor((+d.slice(5, 7) - 1) / 3); return { name: `${y}-Q${q + 1}`, from: `${y}-${String(q * 3 + 1).padStart(2, '0')}-01`, to: addDays(`${q === 3 ? y + 1 : y}-${String(q === 3 ? 1 : q * 3 + 4).padStart(2, '0')}-01`, -1) }; };
  function review(u, Q) {
    const t = db.prepare('SELECT COUNT(*) n, SUM(done) d FROM todos WHERE user = ? AND date BETWEEN ? AND ?').get(u.id, Q.from, Q.to);
    const wd = []; for (let d = Q.from; d <= Q.to && d <= todayStr(); d = addDays(d, 1)) if (workday(d)) wd.push(d);
    const att = L('attendance').filter(a => a.user === u.id && a.date >= Q.from && a.date <= Q.to && a.in), late = att.filter(a => toM(a.in) > toM(a.shiftStart || '09:30') + 15).length;
    const res = L('results').filter(r => r.user === u.id && r.date >= Q.from && r.date <= Q.to), act = (getKV('activity', {}) || {})[u.id] || {};
    const d = { todos: `${t.d || 0}/${t.n || 0}`, todoPct: t.n ? Math.round((t.d || 0) / t.n * 100) : null, attendance: wd.length ? Math.round(new Set(att.map(a => a.date)).size / wd.length * 100) : null, late, tests: res.length ? Math.round(res.reduce((a, r) => a + (+r.score || 0), 0) / res.length) : null, calls: act.tCalls ? `${act.calls || 0}/${act.tCalls}` : null };
    const text = `${u.name} (${u.role}) · ${Q.name}\n• To-dos done: ${d.todos}${d.todoPct != null ? ` (${d.todoPct}%)` : ''}\n• Attendance: ${d.attendance ?? '-'}%, late ${late} times\n${d.calls ? `• Calls today vs target: ${d.calls}\n` : ''}• Tests: ${d.tests != null ? 'average ' + d.tests + '%' : 'none taken'}`;
    return { text, data: d };
  }
  function reviews(force) {
    const d = todayStr(); if (!force && (!on('reviews') || !['01-01', '04-01', '07-01', '10-01'].includes(d.slice(5)) || ist().getUTCHours() < 10)) return 0;
    const Q = quarterOf(addDays(d, force ? 0 : -1)); let n = 0;
    staff().forEach(u => {
      const r = review(u, Q), ins = db.prepare('INSERT OR REPLACE INTO reviews (user, quarter, text, data, at) VALUES (?,?,?,?,?)').run(u.id, Q.name, r.text, JSON.stringify(r.data), Date.now()); n++;
      const heads = ctx.todos ? users().filter(h => h.id !== u.id && ctx.todos.teamOf(h).some(x => x.id === u.id) && h.role !== 'Super Admin') : [];
      if (!force && once(`review:${u.id}:${Q.name}`)) heads.forEach(h => tell(h, `Quarter review\n${r.text}`, '/#todo'));
    });
    log('Review agent', 'reviews made', Q.name, `${n} people`); return n;
  }
  app.get('/api/reviews', auth, (req, res) => {
    const me = userById(req.user.id), who = userById(String(req.query.user || me.id)); if (!who) return res.sendStatus(404);
    if (who.id !== me.id && !(isOwner(me) || (ctx.todos && ctx.todos.teamOf(me).some(x => x.id === who.id)))) return res.sendStatus(403);
    const Q = quarterOf(todayStr()), live = review(who, Q);
    res.json({ current: { quarter: Q.name + ' (so far)', ...live }, past: db.prepare('SELECT quarter, text FROM reviews WHERE user = ? ORDER BY quarter DESC LIMIT 4').all(who.id) });
  });

  /* ================= 18. Hiring ================= */
  AG('hiring', 'Hiring agent', 'Job posts written by AI, CVs from mail scored, interview slots sent after HR approves the shortlist', 'HR approves the shortlist', ['Hiring agent']);
  const jobsOpen = () => db.prepare("SELECT * FROM jobs WHERE status = 'Open'").all();
  async function scoreCV(job, cv) {
    const x = await ai('You screen CVs for an Indian chemical manufacturer. Compare the CV with the job. Score 0-100 for fit (skills, experience, location in Gujarat helps). Reply JSON only: {"score": number, "why": "one short sentence", "name": "", "email": "", "phone": ""}.', JSON.stringify({ job: { title: job.title, needs: job.descr }, cv: String(cv).slice(0, 5000) }), 400);
    return x && typeof x.score === 'number' ? x : { score: 0, why: 'Not scored (AI not available)', name: '', email: '', phone: '' };
  }
  async function addCandidate({ job, name, email, phone, cv, source }) {
    const j = db.prepare('SELECT * FROM jobs WHERE id = ?').get(+job); if (!j) return { error: 'Job not found' };
    const s = await scoreCV(j, cv);
    const r = db.prepare("INSERT OR IGNORE INTO candidates (job,name,email,phone,source,cv,score,why,status,at) VALUES (?,?,?,?,?,?,?,?,'New',?)").run(j.id, name || s.name || email || 'Candidate', String(email || s.email || 'cand-' + Date.now()).toLowerCase(), phone || s.phone || '', source, String(cv).slice(0, 8000), Math.round(s.score), s.why, Date.now());
    if (r.changes) log('Hiring agent', 'CV scored', j.title, `${name || s.name}: ${Math.round(s.score)}`);
    return { ok: !!r.changes, score: Math.round(s.score), why: s.why };
  }
  ctx.drafts.kind('shortlist', { label: 'Interview shortlist', feat: 'approveLeave', key: 'attendance', link: '/#hiring',
    approve: (d, u) => {
      const slots = nextSlots(d.data.ids.length);
      d.data.ids.forEach((id, i) => {
        const c = db.prepare('SELECT * FROM candidates WHERE id = ?').get(id), j = db.prepare('SELECT * FROM jobs WHERE id = ?').get(c.job); if (!c) return;
        db.prepare("UPDATE candidates SET status = 'Interview booked', slot = ? WHERE id = ?").run(slots[i], id);
        const text = `Dear ${c.name.split(' ')[0]}, thank you for applying for ${j.title} at Imperial. We would like to meet you on ${slots[i].replace(' ', ' at ')} at our office in Baska, Halol (Panchmahal). Please reply to confirm, or suggest another time. - Imperial HR`;
        if (c.email && /@/.test(c.email)) ctx.queueMail({ div: j.div || '', to: c.email, subject: `Interview for ${j.title} at Imperial`, body: text });
        if (c.phone) ctx.queueWA({ phone: c.phone, name: c.name, kind: 'agent', text });
      });
      db.prepare("UPDATE candidates SET status = 'Not shortlisted' WHERE job = ? AND status = 'New'").run(d.data.job);
      log('Hiring agent', 'interviews booked', d.data.job, `${d.data.ids.length} by ${u.name}`);
    } });
  function nextSlots(n) {
    const taken = new Set(db.prepare("SELECT slot FROM candidates WHERE slot IS NOT NULL").all().map(r => r.slot)), out = [];
    for (let d = addDays(todayStr(), 2); out.length < n; d = addDays(d, 1)) { if (!workday(d)) continue; for (const t of ['11:00', '11:45', '12:30', '15:00', '15:45', '16:30']) { const s = `${d} ${t}`; if (!taken.has(s) && out.length < n) out.push(s); } }
    return out;
  }
  function shortlist(jobId) {
    const j = db.prepare('SELECT * FROM jobs WHERE id = ?').get(jobId), top = db.prepare("SELECT * FROM candidates WHERE job = ? AND status = 'New' AND score >= 60 ORDER BY score DESC LIMIT 6").all(jobId);
    if (!top.length) return null;
    return ctx.drafts.add('shortlist', jobId + ':' + top.map(c => c.id).join(','), { div: j.div || '', title: `${j.title}: ${top.length} for interview`, sub: top.map(c => `${c.name} ${c.score} (${c.why})`).join(' · ').slice(0, 500), data: { job: jobId, ids: top.map(c => c.id) } });
  }
  app.get('/api/hiring', auth, (req, res) => { const u = userById(req.user.id); if (!hrOk(u) && u.role !== 'HR') return res.sendStatus(403); res.json({ jobs: db.prepare('SELECT * FROM jobs ORDER BY id DESC').all(), candidates: db.prepare('SELECT id, job, name, email, phone, source, score, why, status, slot, at FROM candidates ORDER BY score DESC').all() }); });
  app.post('/api/hiring/jobs', auth, async (req, res) => {
    const u = userById(req.user.id); if (!hrOk(u)) return res.sendStatus(403);
    const b = req.body || {}; if (!String(b.title || '').trim()) return res.status(400).json({ error: 'Job title is needed' });
    const x = await ai('Write a short job post for an Indian chemical manufacturer (Imperial, Baska, Halol, Gujarat) to put on WhatsApp, LinkedIn and Naukri. Plain text, 90-140 words: role, what they will do, what we need, location, how to apply (send CV by mail to the HR mailbox). Reply JSON {"post": "..."}', JSON.stringify({ title: b.title, needs: b.descr || '' }), 600);
    const r = db.prepare("INSERT INTO jobs (title, div, descr, post, status, created, by) VALUES (?,?,?,?,'Open',?,?)").run(String(b.title).slice(0, 100), b.div || '', String(b.descr || '').slice(0, 2000), (x && x.post) || `We are hiring: ${b.title} at Imperial, Baska, Halol (Gujarat). ${b.descr || ''} Send your CV to our HR mailbox.`, Date.now(), u.name);
    res.json({ ok: true, id: r.lastInsertRowid });
  });
  app.post('/api/hiring/jobs/:id/close', auth, (req, res) => { const u = userById(req.user.id); if (!hrOk(u)) return res.sendStatus(403); db.prepare("UPDATE jobs SET status = 'Closed' WHERE id = ?").run(+req.params.id); res.json({ ok: true }); });
  app.post('/api/hiring/candidates', auth, async (req, res) => { const u = userById(req.user.id); if (!hrOk(u)) return res.sendStatus(403); const b = req.body || {}; if (!b.job || !String(b.cv || '').trim()) return res.status(400).json({ error: 'Choose the job and paste the CV' }); res.json(await addCandidate({ ...b, source: 'Entered by ' + u.name })); });
  app.post('/api/hiring/jobs/:id/shortlist', auth, (req, res) => { const u = userById(req.user.id); if (!hrOk(u)) return res.sendStatus(403); const id = shortlist(+req.params.id); res.json(id ? { ok: true, id } : { error: 'No new candidate scored 60 or more yet' }); });
  app.post('/api/hiring/candidates/:id/status', auth, (req, res) => { const u = userById(req.user.id); if (!hrOk(u)) return res.sendStatus(403); const st = String((req.body || {}).status || ''); if (!['Hired', 'Rejected', 'Interview done', 'New'].includes(st)) return res.status(400).json({ error: 'Unknown status' }); db.prepare('UPDATE candidates SET status = ? WHERE id = ?').run(st, +req.params.id); res.json({ ok: true }); });
  const prevMail = ctx.onMail;
  ctx.onMail = (box, m) => {
    if (prevMail) prevMail(box, m);
    if (!on('hiring')) return;
    const text = `${m.subject || ''}\n${m.body || m.preview || ''}`, from = String(m.from_addr || '').toLowerCase();
    if (!/\b(resume|cv|curriculum vitae|job application|applying for|apply for|vacancy|opening)\b/i.test(text)) return;
    if (L('clients').some(c => c.email && c.email.toLowerCase() === from) || L('vendors').some(v => v.email && v.email.toLowerCase() === from)) return;
    const jobs = jobsOpen(); if (!jobs.length) return;
    const j = jobs.find(x => new RegExp(x.title.split(' ')[0], 'i').test(text)) || jobs[0];
    addCandidate({ job: j.id, name: m.from_name, email: from, cv: text, source: 'Mail' }).catch(e => console.error('hiring', e));
  };
  todoSrc(u => u.role !== 'HR' ? [] : db.prepare("SELECT c.*, j.title FROM candidates c JOIN jobs j ON j.id = c.job WHERE c.status = 'Interview booked' AND substr(c.slot, 1, 10) = ?").all(todayStr()).map(c => ({ ref: 'intv:' + c.id, title: `Interview ${c.slot.slice(11)}: ${c.name} for ${c.title}`, link: '/#hiring', prio: 1 })));
  function todoSrc(f) { (ctx.todoSources = ctx.todoSources || []).push(f); }

  /* ================= 19. Weekly owner report ================= */
  AG('ownerweek', 'Weekly owner report', 'Monday 08:30 in Gujarati: last week\'s sales, money, problems and decisions waiting', 'Report only', ['Owner week']);
  function ownerWeek(force) {
    if (!force && (!on('ownerweek') || ist().getUTCDay() !== 1 || hm() < '08:30' || !once('ownerweek:' + todayStr()))) return null;
    const to = addDays(todayStr(), -1), from = addDays(to, -6), usd = +((getKV('settings', {}) || {}).usd) || 84, inr = (a, c) => (+a || 0) * (c === 'USD' ? usd : 1);
    const os = L('orders').filter(o => o.date >= from && o.date <= to && !['Rejected', 'Cancelled'].includes(o.status));
    const got = L('payments').filter(p => p.status === 'Received' && (p.paidOn || '') >= from && (p.paidOn || '') <= to);
    const out = L('pos').filter(p => p.date >= from && p.date <= to && ['Ordered', 'Received'].includes(p.status));
    const over = L('payments').filter(p => p.status === 'Pending' && p.due && p.due < todayStr());
    const late = L('workorders').filter(w => w.approved && !w.dispatchedOn && w.expected && w.expected < todayStr());
    const cmp = L('complaints').filter(c => !['Replied', 'Closed'].includes(c.status)), low = L('inventory').filter(i => i.qty < i.min);
    const waiting = db.prepare("SELECT COUNT(*) n FROM approvals WHERE status = 'pending'").get().n;
    const probs = [over.length && `${over.length} ચુકવણી બાકી (${lakh(over.reduce((a, p) => a + inr(p.amount, p.currency), 0))})`, late.length && `${late.length} વર્ક ઓર્ડર મોડા (${late.slice(0, 3).map(w => w.client).join(', ')})`, cmp.length && `${cmp.length} ફરિયાદ ખુલ્લી`, low.length && `${low.length} કાચો માલ ઓછો`].filter(Boolean);
    const text = `📅 ગયા અઠવાડિયાનો રિપોર્ટ (${from.slice(5)} થી ${to.slice(5)})\n• નવા ઓર્ડર: ${os.length} · ${lakh(os.reduce((a, o) => a + inr(o.qty * o.rate, o.currency), 0))}\n• આવેલા પૈસા: ${lakh(got.reduce((a, p) => a + inr(p.amount, p.currency), 0))}\n• ખરીદી (PO): ${lakh(out.reduce((a, p) => a + (+p.qty || 0) * (+p.rate || 0), 0))}\n\n⚠ મુખ્ય મુદ્દા:\n${probs.slice(0, 5).map(p => '• ' + p).join('\n') || '• કંઈ નહીં'}\n\n🖊 તમારા નિર્ણય બાકી: ${waiting}`;
    if (ctx.ownerAlert) ctx.ownerAlert(text, 'ownerweek-owner:' + todayStr()); log('Owner week', 'sent', todayStr(), ''); return text;
  }

  /* ================= 20. Voice note / text → to-do ================= */
  AG('voicetask', 'Voice-note tasks', 'Owner or head sends a voice note or "task: ..." on WhatsApp → to-do for the right person', 'Auto', ['Voice task']);
  const TASK_RE = /^\s*(task|todo|to-do|kaam|kam|काम|કામ|ટાસ્ક)\s*[:\-–]/i;
  async function transcribe(url) {
    const A = ctx.agent; if (!A || !A.KEY()) throw new Error('The AI is not set up');
    const file = path.join(ctx.UPLOADS, path.basename(url)); const buf = fs.readFileSync(file);
    const fd = new FormData(); fd.append('file', new Blob([buf], { type: 'audio/ogg' }), 'note.ogg'); fd.append('model', 'whisper-large-v3'); fd.append('response_format', 'json');
    const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: 'Bearer ' + A.KEY() }, body: fd });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error((d.error && d.error.message) || 'Transcription failed ' + r.status); return String(d.text || '').trim();
  }
  ctx.voiceTask = {
    wants: (u, m) => on('voicetask') && (u.role === 'Super Admin' || ['Marketing Head', 'Production Head', 'HR'].includes(u.role)) && ((m.media && m.media.type === 'audio') || TASK_RE.test(m.text || '')),
    async handle(u, m) {
      const reply = t => ctx.queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'reply', text: t });
      const gu = u.lang === 'gu';
      let said = String(m.text || '').replace(TASK_RE, '').trim();
      if (m.media && m.media.type === 'audio') { try { said = await transcribe(m.media.url); } catch (e) { return reply(gu ? 'વૉઇસ નોટ સમજાઈ નહીં. ફરી મોકલો અથવા "કામ: ..." લખો.' : 'Could not understand the voice note. Send it again or type "task: ...".'); } }
      if (!said) return;
      const team = staff().map(x => ({ id: x.id, name: x.name, role: x.role }));
      const x = await ai(`An owner or manager of an Indian chemical company gave an instruction (it may be in Gujarati, Hindi or English). Turn it into one task for one team member. Pick the person by name, or by role if no name (e.g. "accounts" → the Accounts person). Today is ${todayStr()}. Reply JSON only: {"user_id": "id from the list or empty", "task": "short task in English, imperative", "due": "YYYY-MM-DD or empty"}`, JSON.stringify({ instruction: said, team }), 300);
      const who = x && team.find(t => t.id === x.user_id);
      if (!who || !x.task) return reply((gu ? 'કોને આપવું તે સમજાયું નહીં: ' : 'Could not tell who this is for: ') + `"${said.slice(0, 120)}". ${gu ? 'નામ સાથે ફરી મોકલો.' : 'Send it again with the name.'}`);
      const due = /^\d{4}-\d{2}-\d{2}$/.test(x.due || '') && x.due >= todayStr() ? x.due : todayStr();
      if (ctx.todos) ctx.todos.addTodo(who.id, x.task, todayStr(), u.name, '');
      tell(userById(who.id), `${u.name} gave you a task${due !== todayStr() ? ' (by ' + due + ')' : ''}: ${x.task}`, '/#todo');
      reply(gu ? `✅ ${who.name} ને કામ આપ્યું${due !== todayStr() ? ' (' + due + ' સુધી)' : ''}: ${x.task}` : `✅ Task for ${who.name}${due !== todayStr() ? ' (by ' + due + ')' : ''}: ${x.task}`);
      log('Voice task', 'task given', who.id, `${u.name} → ${who.name}: ${x.task}`);
    }
  };

  /* ---------- Timers ---------- */
  setInterval(() => {
    try {
      ownerWeek(); reviews();
      const d = todayStr(); if (on('payroll') && d.slice(8) === '01' && ist().getUTCHours() >= 10 && once('payroll:' + d)) draftPayroll(addDays(d, -1).slice(0, 7), 'Payroll agent');
    } catch (e) { console.error('people owner', e); }
  }, 15 * 60e3).unref();
  app.post('/api/people-owner/run', auth, (req, res) => { if (req.user.role !== 'Super Admin' && !hasFeat(req.user, 'agent')) return res.sendStatus(403); res.json({ ok: true, week: ownerWeek(true), reviews: reviews(true) }); });
  ctx.ensurePages && ctx.ensurePages({ payroll: ['HR', 'Accounts'], hiring: ['HR'] });
  ctx.hiring = { addCandidate };
  return { payrollRows, draftPayroll, review, reviews, ownerWeek, shortlist, addCandidate };
};
