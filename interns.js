/* Intern portal (server): AI tutor, AI-drafted tests, short-answer marking, retakes, progress, the weekly intern
   report, nudges for interns who fall behind, and the certificate.
   - Tutor (Groq): answers from the intern's course material and the product list, in the intern's language. Never
     recipes, formulations or raw materials; no help while a test is running. HR and the Marketing Head read every
     question asked.
   - Tests: AI drafts 8 multiple-choice and 2 short questions from a course; HR or the Marketing Head approves before
     anyone sees it. Pass mark 70%, 3 tries (1 + 2 retakes); HR can give one more.
   - Weekly report on Monday to HR and the Marketing Head. Two days without a lesson: a nudge to the intern; four: HR.
   - All courses done and all tests passed: HR approves the certificate (PDF to the intern), then the Marketing Head
     approves the move to the full role. */
module.exports = function interns(ctx) {
  const { app, db, auth, getKV, hasFeat, todayStr } = ctx;
  const PASS = +process.env.INTERN_PASS || 70, TRIES = 3;
  db.exec(`CREATE TABLE IF NOT EXISTS tutor_log (id INTEGER PRIMARY KEY AUTOINCREMENT, user TEXT, at INTEGER, q TEXT, a TEXT, topic TEXT, course TEXT, lang TEXT, refused INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS test_sessions (user TEXT PRIMARY KEY, test TEXT, started INTEGER, mins INTEGER);`);
  const save = (k, v, by) => (ctx.saveKV ? ctx.saveKV(k, v, by) : ctx.putKV(k, v, by));
  const L = k => { const v = getKV(k, []); return Array.isArray(v) ? v.filter(Boolean) : []; };
  const log = (...a) => ctx.agentLog && ctx.agentLog(...a);
  const users = () => db.prepare('SELECT * FROM users WHERE active = 1').all();
  const userById = id => db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(id);
  const internsList = () => users().filter(u => u.intern);
  const trainer = u => u.role === 'Super Admin' || hasFeat(u, 'manageTraining') || u.role === 'HR';
  const cfg = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'agents'").get(); return { interns: true, ...(r ? JSON.parse(r.v) : {}) }; };
  const on = () => { const c = cfg(); return !c.stopAll && c.interns !== false; };
  const once = key => { if (db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get(key)) return false; db.prepare('INSERT INTO alerts_sent VALUES (?,?)').run(key, Date.now()); return true; };
  const daysSince = d => d ? Math.max(0, Math.round((Date.parse(todayStr()) - Date.parse(String(d).slice(0, 10))) / 864e5)) : 0;
  const ist = () => new Date(Date.now() + 5.5 * 36e5);
  const send = (u, text) => { if (ctx.addNotifs) ctx.addNotifs([{ to: u.id, text: text.slice(0, 300), link: '/#training' }]); if (u.phone && ctx.queueWA) ctx.queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'agent_staff', text }); };
  const groq = async (sys, user, max = 1400) => { const A = ctx.agent; if (!A || !A.groq || !A.KEY()) throw new Error('The AI is not set up yet (Groq key missing)'); return A.groq([{ role: 'system', content: sys }, { role: 'user', content: user }], max); };
  const LANG = { gu: 'Gujarati (ગુજરાતી script)', hi: 'Hindi (Devanagari script)', en: 'simple English' };

  /* ---------- Where an intern stands ---------- */
  const lessonId = (c, i) => ((c.items || [])[i] || {}).id || `${c.id}-${i}`;
  const assigned = (c, u) => { const f = c.for || {}, t = f.teams || [], us = f.users || []; return (!t.length && !us.length) || t.includes(u.role) || us.includes(u.id); };
  const live = t => t && t.status !== 'draft';
  function state(u) {
    const done = (getKV('learn', {}) || {})[u.id] || {}, courses = L('modules').filter(c => assigned(c, u));
    const cs = courses.map(c => { const n = (c.items || []).length, d = (c.items || []).filter((l, i) => done[lessonId(c, i)]).length; return { id: c.id, title: c.title, lessons: n, done: d, pct: n ? Math.round(d / n * 100) : 100, test: c.test || '' }; });
    const tests = L('tests').filter(live).filter(t => t.for === 'interns' || t.for === 'all' || !t.for || courses.some(c => c.test === t.id));
    const res = L('results').filter(r => r.user === u.id);
    const ts = tests.map(t => { const mine = res.filter(r => r.test === t.id), best = mine.reduce((m, r) => Math.max(m, +r.score || 0), -1); return { id: t.id, title: t.title, tries: mine.length, allowed: TRIES + (+((t.extra || {})[u.id]) || 0), best: best < 0 ? null : best, passed: best >= PASS }; });
    const last = Object.values(done).sort().pop() || '';
    const left = cs.filter(c => c.pct < 100).length;
    return { id: u.id, name: u.name, role: u.role, joined: u.joined, day: daysSince(u.joined), courses: cs, tests: ts, lastLesson: last, idle: daysSince(last || u.joined), complete: !!cs.length && !left && ts.every(t => t.passed), pass: PASS };
  }
  const behind = () => internsList().map(state).filter(s => !s.complete && s.courses.some(c => c.pct < 100) && s.idle >= 2).map(s => ({ id: s.id, name: s.name, days: s.idle }));

  /* ---------- AI tutor ---------- */
  const SECRET_Q = /formul|recipe|composition|ingredient|ratio|percent(age)? of|how (is|are) .* made|raw material|फॉर्मूला|फार्मूला|रेसिपी|ફોર્મ્યુલા|રેસીપી|કાચો માલ|कच्चा माल/i;
  function material(u, courseId) {
    const courses = L('modules').filter(c => assigned(c, u) && (!courseId || c.id === courseId));
    const text = courses.map(c => `COURSE: ${c.title}\n${c.desc || ''}\n` + (c.items || []).map((l, i) => `Lesson ${i + 1}: ${l.title}${l.text ? '\n' + l.text : ''}`).join('\n')).join('\n\n');
    const prods = L('products').map(p => `${p.name}${p.alias ? ' (export name ' + p.alias + ')' : ''}: unit ${p.unit}, MOQ ${p.moq || '-'}, ${p.haz ? 'hazardous (UN shipping rules)' : 'non-hazardous'}, company ${p.div}`).join('\n');
    return { text: text.slice(0, 9000), prods: prods.slice(0, 2500) };
  }
  const testing = u => { const s = db.prepare('SELECT * FROM test_sessions WHERE user = ?').get(u.id); return s && Date.now() - s.started < ((+s.mins || 15) + 5) * 60e3 ? s : null; };
  app.post('/api/tutor/ask', auth, async (req, res) => {
    const u = userById(req.user.id), q = String((req.body || {}).q || '').trim().slice(0, 600), course = String((req.body || {}).course || '');
    if (!q) return res.status(400).json({ error: 'Write your question' });
    const lang = ['gu', 'hi'].includes(u.lang) ? u.lang : 'en';
    const put = (a, topic, refused) => { db.prepare('INSERT INTO tutor_log (user,at,q,a,topic,course,lang,refused) VALUES (?,?,?,?,?,?,?,?)').run(u.id, Date.now(), q, a, topic || '', course, lang, refused ? 1 : 0); return res.json({ answer: a, refused: !!refused }); };
    const NO = { en: 'I cannot help during a test. Finish the test first, then ask me.', hi: 'टेस्ट के दौरान मदद नहीं कर सकता। पहले टेस्ट पूरा करें, फिर पूछें।', gu: 'ટેસ્ટ દરમિયાન મદદ ન કરી શકું. પહેલાં ટેસ્ટ પૂરી કરો, પછી પૂછો.' };
    const SEC = { en: 'Recipes, formulations and raw materials are confidential, so I cannot answer that. Ask your head if you need it for work.', hi: 'रेसिपी, फॉर्मूलेशन और कच्चा माल गोपनीय हैं, इसलिए जवाब नहीं दे सकता। काम के लिए चाहिए तो अपने हेड से पूछें।', gu: 'રેસીપી, ફોર્મ્યુલેશન અને કાચો માલ ગોપનીય છે, એટલે જવાબ ન આપી શકું. કામ માટે જોઈએ તો તમારા હેડને પૂછો.' };
    if (testing(u)) return put(NO[lang], 'during test', 1);
    if (SECRET_Q.test(q)) return put(SEC[lang], 'confidential', 1);
    const m = material(u, course);
    try {
      const x = await groq(`You are the training tutor at Imperial, an Indian chemical manufacturer (oilfield chemicals, agro nutrients, packaging). A new team member asks a question. Answer from the course material and product list below. If they do not cover it, give a short general answer and start it with "General:". Be friendly and simple, like a senior colleague. Under 140 words. Never give recipes, formulations, raw materials, percentages, supplier names or internal codes. Do not do their test for them. Answer in ${LANG[lang]}. Reply JSON only: {"answer": "...", "topic": "2 to 4 English words"}.
COURSE MATERIAL:\n${m.text || '(no written material yet)'}\n\nPRODUCTS:\n${m.prods}`, q, 700);
      let a = String((x && x.answer) || '').trim();
      const sec = ctx.agent && ctx.agent.secrets ? ctx.agent.secrets() : new Set();
      if (!a) throw new Error('No answer');
      if ([...sec].some(s => s.length > 3 && a.toLowerCase().includes(s))) return put(SEC[lang], 'confidential', 1);
      return put(a, String((x && x.topic) || '').slice(0, 40));
    } catch (e) { return res.status(503).json({ error: 'The tutor could not answer right now: ' + e.message }); }
  });
  app.get('/api/tutor/mine', auth, (req, res) => res.json(db.prepare('SELECT id, at, q, a, refused FROM tutor_log WHERE user = ? ORDER BY id DESC LIMIT 30').all(req.user.id)));
  app.get('/api/tutor/log', auth, (req, res) => {
    const u = userById(req.user.id); if (!trainer(u) && u.role !== 'Marketing Head') return res.sendStatus(403);
    const rows = req.query.user ? db.prepare('SELECT * FROM tutor_log WHERE user = ? ORDER BY id DESC LIMIT 200').all(String(req.query.user)) : db.prepare('SELECT * FROM tutor_log ORDER BY id DESC LIMIT 200').all();
    const names = Object.fromEntries(users().map(x => [x.id, x.name])); res.json(rows.map(r => ({ ...r, name: names[r.user] || r.user })));
  });

  /* ---------- Tests: session (no tutor), short answers marked by AI, retakes ---------- */
  app.post('/api/tests/testing', auth, (req, res) => {
    const b = req.body || {}, t = L('tests').find(x => x.id === b.test);
    if (b.on && t) db.prepare('INSERT INTO test_sessions VALUES (?,?,?,?) ON CONFLICT(user) DO UPDATE SET test = excluded.test, started = excluded.started, mins = excluded.mins').run(req.user.id, t.id, Date.now(), +t.mins || 15);
    else db.prepare('DELETE FROM test_sessions WHERE user = ?').run(req.user.id);
    res.json({ ok: true });
  });
  app.get('/api/tests/state', auth, (req, res) => { const u = userById(req.user.id); res.json(state(u)); });
  app.post('/api/tests/grade', auth, async (req, res) => {
    const b = req.body || {}, t = L('tests').find(x => x.id === b.test); if (!t) return res.status(404).json({ error: 'Test not found' });
    const shorts = (t.qs || []).map((q, i) => ({ ...q, i })).filter(q => q.type === 'short');
    const ans = b.answers || {};
    const items = shorts.map(q => ({ i: q.i, question: q.q, model_answer: q.model || '', answer: String(ans[q.i] || '').slice(0, 1500) }));
    const empty = items.filter(x => !x.answer.trim()).map(x => ({ i: x.i, score: 0, why: 'No answer' }));
    const todo = items.filter(x => x.answer.trim());
    if (!todo.length) return res.json({ marks: empty });
    try {
      const x = await groq('You mark short answers in a staff training test at a chemical company. Compare each answer with the model answer: give score 1 (right), 0.5 (partly right) or 0 (wrong or off topic), and one short reason in English. Be fair to answers in Hindi or Gujarati and to spelling mistakes. Reply JSON only: {"marks": [{"i": number, "score": 0|0.5|1, "why": "..."}]}', JSON.stringify(todo), 900);
      const got = (x && Array.isArray(x.marks) ? x.marks : []).filter(m => todo.some(y => y.i === +m.i)).map(m => ({ i: +m.i, score: [0, 0.5, 1].includes(+m.score) ? +m.score : 0, why: String(m.why || '').slice(0, 200) }));
      todo.forEach(y => { if (!got.some(m => m.i === y.i)) got.push({ i: y.i, score: 0, why: 'Not marked: HR will check' }); });
      res.json({ marks: [...empty, ...got], ai: true });
    } catch (e) { res.json({ marks: [...empty, ...todo.map(y => ({ i: y.i, score: 0, why: 'AI could not mark: HR will check', check: true }))], ai: false }); }
  });
  app.post('/api/tests/:id/extra-try', auth, (req, res) => {
    const u = userById(req.user.id); if (!trainer(u)) return res.sendStatus(403);
    const list = L('tests'), t = list.find(x => x.id === req.params.id), who = String((req.body || {}).user || '');
    if (!t || !userById(who)) return res.status(404).json({ error: 'Not found' });
    t.extra = t.extra || {}; t.extra[who] = (+t.extra[who] || 0) + 1; save('tests', list, u.name);
    const w = userById(who); send(w, `${u.name} gave you one more try at "${t.title}".`); res.json({ ok: true });
  });

  /* ---------- AI drafts a test from a course; HR / Marketing Head approve ---------- */
  ctx.drafts.kind('test_draft', {
    label: 'AI test', feat: 'manageTraining', key: 'modules', link: '/#training',
    approve: (d, u) => {
      const list = L('tests'), t = { ...d.data.test, id: 'TS' + Date.now().toString(36).toUpperCase(), approvedBy: u.name };
      list.push(t); save('tests', list, u.name);
      const mods = L('modules'), c = mods.find(x => x.id === t.module); if (c && !c.test) { c.test = t.id; save('modules', mods, u.name); }
      internsList().forEach(x => send(x, `New test "${t.title}" (${t.qs.length} questions, ${t.mins} min) is ready in Training & Tests. Pass mark ${PASS}%.`));
      log('Training agent', 'test published', t.id, `${t.title}, approved by ${u.name}`);
    }
  });
  app.post('/api/tests/draft', auth, async (req, res) => {
    const u = userById(req.user.id); if (!trainer(u)) return res.sendStatus(403);
    const c = L('modules').find(x => x.id === (req.body || {}).course); if (!c) return res.status(404).json({ error: 'Course not found' });
    const mat = `COURSE: ${c.title}\n${c.desc || ''}\n` + (c.items || []).map((l, i) => `Lesson ${i + 1}: ${l.title}${l.text ? '\n' + l.text : ''}`).join('\n');
    try {
      const x = await groq('You write a staff training test for an Indian chemical manufacturer from the course material given. Write 8 multiple-choice questions (4 options each, one right) and 2 short-answer questions with a model answer of 1-2 sentences. Only ask what the material teaches; for lessons that are only a title (videos), ask about the topic named. Never ask about recipes, formulations or raw materials. Simple English. Reply JSON only: {"mcq": [{"q": "", "options": ["", "", "", ""], "answer": 0}], "short": [{"q": "", "model": ""}]}', mat.slice(0, 9000), 2500);
      const mcq = (x && Array.isArray(x.mcq) ? x.mcq : []).filter(q => q && q.q && Array.isArray(q.options) && q.options.length >= 2 && +q.answer >= 0 && +q.answer < q.options.length).slice(0, 10)
        .map(q => ({ q: String(q.q).slice(0, 300), o: q.options.map(o => String(o).slice(0, 160)), a: +q.answer }));
      const sh = (x && Array.isArray(x.short) ? x.short : []).filter(q => q && q.q && q.model).slice(0, 3).map(q => ({ type: 'short', q: String(q.q).slice(0, 300), model: String(q.model).slice(0, 500) }));
      if (mcq.length < 3) throw new Error('The AI did not write enough questions. Add written notes to the lessons and try again.');
      const test = { module: c.id, title: `${c.title}: test`, mins: 15, due: '', for: 'interns', qs: [...mcq, ...sh], by: 'AI (Groq)', status: 'live' };
      const id = ctx.drafts.add('test_draft', c.id + ':' + Date.now(), { div: c.div || '', title: `${test.title} (${mcq.length} + ${sh.length} questions)`, sub: `Drafted by AI for ${u.name}. Open Training & Tests → AI test drafts to read the questions.`, data: { test, course: c.id, by: u.name } });
      log('Training agent', 'test drafted', c.id, `${c.title}: ${mcq.length} MCQ + ${sh.length} short`);
      res.json({ ok: true, id });
    } catch (e) { res.status(503).json({ error: e.message }); }
  });
  app.get('/api/tests/drafts', auth, (req, res) => { const u = userById(req.user.id); if (!trainer(u)) return res.sendStatus(403); res.json(ctx.drafts.list('test_draft').slice(0, 30)); });

  /* ---------- Overview for HR / Marketing Head ---------- */
  app.get('/api/interns', auth, (req, res) => {
    const u = userById(req.user.id); if (!trainer(u) && u.role !== 'Marketing Head') return res.sendStatus(403);
    const wk = Date.now() - 7 * 864e5;
    res.json({ pass: PASS, tries: TRIES, list: internsList().map(x => ({ ...state(x), asked: db.prepare('SELECT COUNT(*) n FROM tutor_log WHERE user = ? AND at > ?').get(x.id, wk).n,
      cert: (ctx.drafts.list('intern_cert').find(d => d.data.user === x.id) || {}).status || '' })) });
  });

  /* ---------- Certificate and the move to the full role ---------- */
  const certs = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'intern_certs'").get(); return r ? JSON.parse(r.v) : {}; };
  ctx.drafts.kind('intern_cert', {
    label: 'Training certificate', feat: 'approveLeave', key: 'attendance', link: '/#training',
    approve: async (d, u) => {
      const x = userById(d.data.user); if (!x) return false;
      let f = null; try { f = ctx.makeDoc ? await ctx.makeDoc('certificate', { id: 'CERT-' + x.id + '-' + todayStr().replace(/-/g, ''), name: x.name, role: x.role, courses: d.data.courses, avg: d.data.avg, by: u.name, div: String(x.divs || '').split(',')[0] || '' }) : null; } catch (e) { console.error('certificate', e.message); }
      const c = certs(); c[x.id] = { file: f ? f.url : '', at: todayStr(), by: u.name };
      db.prepare("INSERT INTO meta VALUES ('intern_certs', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(JSON.stringify(c));
      send(x, `Congratulations ${x.name.split(' ')[0]}! You finished your training. Your certificate is in Training & Tests.`);
      ctx.drafts.add('intern_role', x.id, { div: '', title: `${x.name}: move to full ${x.role}`, sub: `Training certificate approved by ${u.name}. Average test score ${d.data.avg}%. Approve to end the intern period.`, data: { user: x.id } });
      log('Training agent', 'certificate issued', x.id, `${x.name}, approved by ${u.name}`);
    }
  });
  ctx.drafts.kind('intern_role', {
    label: 'Intern to full role', feat: 'auditTests', key: 'attendance', link: '/#training',
    approve: (d, u) => { const x = userById(d.data.user); if (!x) return false; db.prepare('UPDATE users SET intern = 0 WHERE id = ?').run(x.id); send(x, `${u.name} confirmed you as ${x.role}. Welcome to the team!`); log('Training agent', 'intern confirmed', x.id, `${x.name} → ${x.role} by ${u.name}`); }
  });
  app.get('/api/interns/cert', auth, (req, res) => res.json(certs()[req.user.id] || null));
  function certCheck() {
    internsList().map(state).filter(s => s.complete).forEach(s => {
      const avg = s.tests.length ? Math.round(s.tests.reduce((a, t) => a + (t.best || 0), 0) / s.tests.length) : 0;
      if (ctx.drafts.add('intern_cert', s.id, { title: `${s.name}: training complete`, sub: `${s.courses.length} course(s) done, ${s.tests.length} test(s) passed, average ${avg}%. Approve to issue the certificate.`, data: { user: s.id, courses: s.courses.map(c => c.title), avg } }))
        log('Training agent', 'training complete', s.id, s.name);
    });
  }

  /* ---------- Nudges and the weekly report ---------- */
  function nudges() {
    if (!on()) return; const d = todayStr(); if (new Date(d + 'T00:00:00Z').getUTCDay() === 0) return;
    const hr = users().filter(u => u.role === 'HR');
    behind().forEach(b => {
      const x = userById(b.id);
      if (b.days >= 2 && once(`intern-nudge:${b.id}:${d}`)) send(x, `Hi ${x.name.split(' ')[0]}, no lesson done for ${b.days} days. Open Training & Tests and do the next one today. Stuck? Ask the AI tutor on your home screen.`);
      if (b.days >= 4 && once(`intern-hr:${b.id}:${d}`)) hr.forEach(h => send(h, `${x.name} (intern) has done no lesson for ${b.days} days. Please check with them.`));
    });
  }
  function weekly(force) {
    const n = ist(); if (!force && (!on() || n.getUTCDay() !== 1 || n.getUTCHours() < 10)) return null;
    const list = internsList().map(state); if (!list.length) return null;
    if (!force && !once('intern-week:' + todayStr())) return null;
    const wk = Date.now() - 7 * 864e5;
    const lines = list.map(s => {
      const avg = s.tests.filter(t => t.best != null); const qs = db.prepare('SELECT q FROM tutor_log WHERE user = ? AND at > ? AND refused = 0 ORDER BY id DESC LIMIT 3').all(s.id, wk).map(r => r.q.slice(0, 50));
      return `• ${s.name} (day ${s.day}): courses ${s.courses.length ? Math.round(s.courses.reduce((a, c) => a + c.pct, 0) / s.courses.length) : 0}%, tests passed ${s.tests.filter(t => t.passed).length}/${s.tests.length}${avg.length ? ', avg ' + Math.round(avg.reduce((a, t) => a + t.best, 0) / avg.length) + '%' : ''}${s.idle >= 2 && !s.complete ? `, ⚠ ${s.idle} days without a lesson` : ''}${qs.length ? `\n   asked AI: ${qs.join(' | ')}` : ''}`;
    });
    const text = `Interns this week (${todayStr()}):\n${lines.join('\n')}`;
    users().filter(u => u.role === 'HR' || u.role === 'Marketing Head').forEach(u => send(u, text));
    log('Training agent', 'weekly intern report', todayStr(), `${list.length} intern(s)`);
    return text;
  }
  app.post('/api/interns/run', auth, (req, res) => { const u = userById(req.user.id); if (!trainer(u)) return res.sendStatus(403); certCheck(); nudges(); res.json({ ok: true, weekly: weekly(true) }); });
  setInterval(() => { try { if (on()) { certCheck(); if (ist().getUTCHours() >= 10) nudges(); weekly(); } } catch (e) { console.error('interns', e); } }, 15 * 60e3).unref();
  ctx.afterSaveHooks = ctx.afterSaveHooks || [];
  let tm = null; ctx.afterSaveHooks.push(key => { if (['learn', 'results', 'tests', 'modules'].includes(key)) { clearTimeout(tm); tm = setTimeout(() => on() && certCheck(), 2000); } });
  (ctx.extraAgents = ctx.extraAgents || []).push({ id: 'interns', name: 'Training agent', what: 'AI tutor, AI test drafts, nudges, Monday intern report, certificate', mode: 'HR approves tests and certificates', agents: ['Training agent'] });
  ctx.interns = { state, behind, weekly, certCheck, nudges };
  return ctx.interns;
};
