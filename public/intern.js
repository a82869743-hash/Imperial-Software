/* Intern portal (screens). An intern opens on their own home: day of the journey, next lesson, tests with tries left,
   the AI tutor and their day's to-dos. Lessons open one after another. Tests take multiple-choice and short answers
   (marked by AI), pass mark 70%, 3 tries. Trainers (HR, Marketing Head) get "Interns & AI" in Training & Tests:
   progress, every question asked to the tutor, AI-drafted tests, one more try, the weekly report.
   Loaded after todos.js. */

const isInternMe = () => !!(me() && me().intern) && !isMain() && !trainerMe();
let INT = null;

/* ---------- Intern home ---------- */
{
  const base = PAGES.dashboard;
  PAGES.dashboard = (...a) => { if (!isInternMe()) return base(...a); setTimeout(inLoad, 0); return `<div id="inBox">${emptyBox('graduation-cap', 'Loading your training…')}</div>`; };
}
async function inLoad() {
  let st, asked = [], cert = null;
  try { [st, asked, cert] = await Promise.all([api('/api/tests/state'), api('/api/tutor/mine').catch(() => []), api('/api/interns/cert').catch(() => null)]); } catch (e) { const b = $('#inBox'); if (b) b.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  INT = { st, asked, cert }; inDraw(); tdStripLoad();
}
function inDraw() {
  const box = $('#inBox'); if (!box || !INT) return;
  const { st, asked, cert } = INT, steps = [['Test 1', 15], ['Test 2', 30], ['Modules', 60], ['Targets', 90], ['Evaluation', 120]], d = st.day;
  const nextOf = c => { const m = S.modules.find(x => x.id === c.id); if (!m) return null; const dn = doneOf(S.user), i = lessonsOf(m).findIndex((l, k) => !dn[lessonId(m, k)]); return i < 0 ? null : { i, l: lessonsOf(m)[i] }; };
  const courses = st.courses.map(c => { const n = nextOf(c); return `<div class="in-course"><div class="row"><b style="flex:1">${esc(c.title)}</b><span class="pill ${c.pct === 100 ? 'green' : 'blue'}">${c.pct}%</span></div>
    <div class="bar" style="margin:8px 0"><i style="width:${c.pct}%"></i></div>${n ? `<button class="btn sm p" onclick="inOpen('${c.id}',${n.i})"><i data-lucide="play"></i> Lesson ${n.i + 1}: ${esc(n.l.title)}</button>` : '<span class="muted small">All lessons done</span>'}</div>`; }).join('') || emptyBox('book-open', 'No course for you yet. HR will add one.');
  const tests = st.tests.map(t => { const left = t.allowed - t.tries; return `<div class="row in-test"><span class="ai ${t.passed ? 'green' : t.tries ? 'amber' : 'blue'}"><i data-lucide="${t.passed ? 'badge-check' : 'clipboard-list'}"></i></span>
    <div style="flex:1"><b>${esc(t.title)}</b><div class="muted small">${t.best == null ? 'Not taken' : 'Best ' + t.best + '%'} · pass ${st.pass}% · ${Math.max(0, left)} ${left === 1 ? 'try' : 'tries'} left</div></div>
    ${t.passed ? '<span class="pill green">Passed</span>' : left > 0 ? `<button class="btn sm p" onclick="startTest('${t.id}')">${t.tries ? 'Try again' : 'Start'}</button>` : '<span class="pill red">Ask HR for a try</span>'}</div>`; }).join('') || '<div class="muted small">No tests yet.</div>';
  box.innerHTML = `<div class="card in-hero"><div class="row" style="align-items:flex-start;gap:16px"><div style="flex:1"><span class="eyebrow">Your training</span><h2 style="margin:4px 0">Namaste, ${esc(me().name.split(' ')[0])}</h2>
      <div class="muted">Day ${d} of 120 · ${st.complete ? 'Training complete' : st.idle >= 2 ? `<span class="red-t">${st.idle} days without a lesson</span>` : 'Keep going, one lesson a day'}</div></div>
      ${cert && cert.file ? `<a class="btn p" href="${cert.file}" target="_blank" rel="noopener"><i data-lucide="award"></i> My certificate</a>` : ''}</div>
    <div class="stages" style="margin-top:14px">${steps.map(([s, at], i) => `<div class="stage ${d > at ? 'done' : d > (i ? steps[i - 1][1] : 0) ? 'cur' : ''}"><span class="dot">${d > at ? '<i data-lucide="check"></i>' : ''}</span>${s}</div>`).join('')}</div></div>
    <div class="grid g2" style="margin-top:16px"><div class="card"><h3><i data-lucide="book-open"></i> Continue learning</h3>${courses}</div>
      <div class="card"><h3><i data-lucide="clipboard-check"></i> Tests and scores</h3>${tests}</div></div>
    <div class="grid g2" style="margin-top:16px"><div class="card"><h3><i data-lucide="sparkles"></i> Ask the AI tutor</h3>
      <p class="muted small" style="margin-top:0">Ask anything from your lessons or about our products, in Gujarati, Hindi or English. It does not help during a test. HR can see the questions.</p>
      <div class="row" style="gap:8px"><textarea id="inQ" rows="2" style="flex:1" placeholder="e.g. What does a demulsifier do?"></textarea><button class="btn p" id="inAsk" onclick="inAskGo()">Ask</button></div>
      <div id="inAns">${asked.slice(0, 6).map(x => `<div class="in-qa"><div class="small"><b>You:</b> ${esc(x.q)}</div><div class="ag-msg notranslate">${esc(x.a)}</div></div>`).join('')}</div></div>
      <div><div id="tdStrip"></div></div></div>`;
  if (window.lucide) lucide.createIcons();
}
function inOpen(cid, i) { lcOpen = cid; lcAt = i; lcTab = 'my'; location.hash = 'training'; rerender(); }
async function inAskGo() {
  const q = val('inQ').trim(); if (!q) return;
  const b = $('#inAsk'); b.disabled = true; b.textContent = '…';
  try { const r = await api('/api/tutor/ask', { q }); INT.asked.unshift({ q, a: r.answer }); inDraw(); }
  catch (e) { toast(e.message); b.disabled = false; b.textContent = 'Ask'; }
}

/* ---------- Lessons one after another (interns) ---------- */
{
  const base = coursePage;
  coursePage = function (c) {
    if (!isInternMe()) return base(c);
    const ls = lessonsOf(c), dn = doneOf(S.user); let first = ls.findIndex((l, i) => !dn[lessonId(c, i)]); if (first < 0) first = ls.length - 1;
    if (lcAt > first) lcAt = first;
    const html = base(c);
    setTimeout(() => {
      document.querySelectorAll('.lc-list .lc-item').forEach((el, i) => { if (i > first) { el.classList.add('locked'); const b = el.querySelector('button'); if (b) { b.disabled = true; b.title = 'Finish the lesson before'; } } });
      if (!dn[lessonId(c, lcAt)]) { const nav = [...document.querySelectorAll('.lc-nav .btn')].pop(); if (nav && /Next/.test(nav.textContent)) { nav.disabled = true; nav.title = 'Mark this lesson as done first'; } }
    }, 0);
    return html;
  };
}

/* ---------- Tests: multiple choice + short answers, 3 tries, pass 70% ---------- */
const TEST_TRIES = 3, TEST_PASS = 70;
const triesOf = t => S.results.filter(r => r.user === S.user && r.test === t.id).length;
const triesAllowed = t => TEST_TRIES + (+((t.extra || {})[S.user]) || 0);
startTest = function (id) {
  const t = S.tests.find(x => x.id === id); if (!t) return;
  const passed = S.results.some(r => r.user === S.user && r.test === id && r.score >= TEST_PASS);
  if (!passed && triesOf(t) >= triesAllowed(t)) return toast(`No tries left for this test. Ask HR for one more.`);
  testState = { id, flags: 0, left: (+t.mins || 10) * 60 };
  modal(t.title + ' (proctored)', `<div class="alert warn">Camera on · Switching tabs is recorded · Screenshots disabled · AI tutor off · <b id="tleft"></b></div><video id="tcam" class="cam" style="max-height:120px;width:160px;float:right;margin-left:10px" autoplay muted></video>
    <div class="muted small" style="margin-bottom:10px">Pass mark ${TEST_PASS}% · try ${triesOf(t) + 1} of ${triesAllowed(t)}</div>
    ${t.qs.map((q, i) => `<div style="margin-bottom:12px"><b>${i + 1}. ${esc(q.q)}</b>${q.type === 'short' ? `<textarea id="qs${i}" rows="3" style="width:100%;margin-top:6px" placeholder="Write your answer"></textarea>` : q.o.map((o, j) => `<label class="chk"><input type="radio" name="q${i}" value="${j}">${esc(o)}</label>`).join('')}</div>`).join('')}`,
    `<button class="btn p" id="tsub" onclick="submitTest()">Submit</button>`);
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia({ video: true }).then(s => { const v = $('#tcam'); if (v) v.srcObject = s; testState.stream = s; }).catch(() => { });
  testState.timer = setInterval(() => { if (!testState) return; testState.left--; const e = $('#tleft'); if (e) e.textContent = Math.floor(testState.left / 60) + ':' + String(testState.left % 60).padStart(2, '0') + ' left'; if (testState.left <= 0) submitTest(); }, 1000);
  document.documentElement.requestFullscreen?.().catch(() => { });
  api('/api/tests/testing', { test: id, on: true }).catch(() => { });
};
submitTest = async function () {
  if (!testState || testState.busy) return; testState.busy = true;
  const t = S.tests.find(x => x.id === testState.id), b = $('#tsub'); if (b) { b.disabled = true; b.textContent = 'Marking…'; }
  clearInterval(testState.timer);
  const answers = {}; t.qs.forEach((q, i) => { if (q.type === 'short') answers[i] = (($('#qs' + i) || {}).value || ''); });
  let marks = [];
  if (t.qs.some(q => q.type === 'short')) { try { marks = (await api('/api/tests/grade', { test: t.id, answers })).marks || []; } catch (e) { marks = []; } }
  const right = t.qs.reduce((a, q, i) => a + (q.type === 'short' ? ((marks.find(m => m.i === i) || {}).score || 0) : (+(document.querySelector(`input[name=q${i}]:checked`) || {}).value === q.a ? 1 : 0)), 0);
  const score = Math.round(right / t.qs.length * 100), flags = testState.flags;
  testState.stream && testState.stream.getTracks().forEach(x => x.stop());
  const tries = triesOf(t) + 1;
  S.results.unshift({ id: uid('R'), user: S.user, test: t.id, score, date: today(), flags, attempt: tries, passed: score >= TEST_PASS, short: marks });
  testState = null; save(); api('/api/tests/testing', { on: false }).catch(() => { });
  if (document.fullscreenElement) document.exitFullscreen?.();
  const left = triesAllowed(t) - tries;
  modal(score >= TEST_PASS ? 'Passed' : 'Not passed yet', `<div class="kpi"><div class="v">${score}%</div><div class="l">${score >= TEST_PASS ? 'Well done!' : `Pass mark is ${TEST_PASS}%. ${left > 0 ? left + (left === 1 ? ' try' : ' tries') + ' left.' : 'Ask HR for one more try.'}`}</div></div>
    ${marks.length ? `<h3 style="margin-top:14px">Written answers</h3>${marks.map(m => `<div class="small" style="margin:6px 0"><b>Q${m.i + 1}:</b> ${m.score === 1 ? '✅' : m.score ? '◐' : '❌'} ${esc(m.why || '')}</div>`).join('')}` : ''}`,
    `<button class="btn p" onclick="closeModal();rerender()">OK</button>`);
};

/* ---------- Trainers: Interns & AI ---------- */
const mayInterns = () => isMain() || trainerMe() || me().role === 'Marketing Head' || me().role === 'HR';
{
  const base = PAGES.training;
  PAGES.training = (...a) => {
    if (!mayInterns() || lcOpen) return base(...a);
    const keep = lcTab; if (lcTab === 'interns') lcTab = 'my';
    let html = base(...a); lcTab = keep;
    const i = html.indexOf('<div class="seg lc-tabs">'), j = html.indexOf('</div>', i);
    if (i < 0 || j < 0) return html;
    html = html.slice(0, j) + `<button class="${lcTab === 'interns' ? 'on' : ''}" onclick="lcTab='interns';rerender()">Interns & AI</button>` + html.slice(j);
    if (lcTab !== 'interns') return html;
    html = html.replace('<button class="on" onclick="lcTab=\'my\';rerender()">', '<button class="" onclick="lcTab=\'my\';rerender()">');
    const k = html.indexOf('<div style="margin-top:16px">', j);
    setTimeout(itLoad, 0);
    return html.slice(0, k) + `<div style="margin-top:16px" id="itBox">${emptyBox('graduation-cap', 'Loading interns…')}</div>`;
  };
}
let IT = null;
async function itLoad() {
  try { const [o, dr] = await Promise.all([api('/api/interns'), trainerMe() || isMain() ? api('/api/tests/drafts').catch(() => []) : []]); IT = { o, dr }; } catch (e) { const b = $('#itBox'); if (b) b.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; return; }
  itDraw();
}
function itDraw() {
  const box = $('#itBox'); if (!box || !IT) return;
  const { o, dr } = IT, T = trainerMe() || isMain();
  box.innerHTML = `<div class="card"><h3>Interns <span class="sp"></span>${T ? `<button class="btn sm" onclick="itRun()"><i data-lucide="send"></i> Send the weekly report now</button>` : ''}</h3>
    ${o.list.length ? `<div class="tw"><table class="tbl"><tr><th>Intern</th><th>Day</th><th>Courses</th><th>Tests passed</th><th>Last lesson</th><th>Asked AI (7 days)</th><th>Certificate</th><th></th></tr>
    ${o.list.map(s => { const cp = s.courses.length ? Math.round(s.courses.reduce((a, c) => a + c.pct, 0) / s.courses.length) : 0, failed = s.tests.filter(t => !t.passed && t.tries >= t.allowed);
      return `<tr><td><b>${esc(s.name)}</b><div class="muted small">${esc(s.role)}</div></td><td>${s.day}</td><td style="min-width:120px">${cp}%<div class="bar"><i style="width:${cp}%"></i></div></td>
      <td>${s.tests.filter(t => t.passed).length}/${s.tests.length}${failed.length ? `<div class="red-t small">${failed.length} out of tries</div>` : ''}</td><td>${s.lastLesson || '—'}${s.idle >= 2 && !s.complete ? `<div class="red-t small">${s.idle} days idle</div>` : ''}</td>
      <td>${s.asked}</td><td>${s.cert ? `<span class="pill ${s.cert === 'approved' ? 'green' : 'amber'}">${esc(s.cert)}</span>` : s.complete ? '<span class="pill amber">ready</span>' : '—'}</td>
      <td class="row" style="gap:4px"><button class="btn sm" onclick="itAsked('${s.id}')">Questions</button>${T ? failed.map(t => `<button class="btn sm" onclick="itTry('${t.id}','${s.id}')">One more try: ${esc(t.title.slice(0, 18))}</button>`).join('') : ''}</td></tr>`; }).join('')}</table></div>` : emptyBox('users', 'No interns. Tick "Intern / trainee" on a login in Admin & Roles.')}
    <p class="muted small">Pass mark ${o.pass}% · ${o.tries} tries per test. Two days without a lesson: the intern gets a WhatsApp; four days: HR does. Every Monday HR and the Marketing Head get the intern report.</p></div>
    ${T ? `<div class="card" style="margin-top:16px"><h3><i data-lucide="sparkles"></i> Make a test with AI</h3><p class="muted small" style="margin-top:0">AI reads the course (titles and written notes, never recipes) and writes 8 multiple-choice and 2 short questions. You approve it in Approvals before interns see it.</p>
      <div class="row" style="gap:8px"><select id="itC" style="flex:1">${S.modules.map(m => `<option value="${m.id}">${esc(m.title)}</option>`).join('')}</select><button class="btn p" id="itGo" onclick="itDraft()">Draft test</button></div>
      ${dr.length ? `<h3 style="margin-top:16px">AI test drafts</h3>${dr.map(d => `<details class="it-draft"><summary><b>${esc(d.title)}</b> <span class="pill ${d.status === 'pending' ? 'amber' : d.status === 'approved' ? 'green' : 'grey'}">${esc(d.status === 'pending' ? 'waiting for approval' : d.status)}</span></summary>
        <ol>${(d.data.test.qs || []).map(q => `<li>${esc(q.q)}${q.type === 'short' ? `<div class="muted small">Model answer: ${esc(q.model)}</div>` : `<div class="muted small">${q.o.map((x, i) => i === q.a ? '<b>✓ ' + esc(x) + '</b>' : esc(x)).join(' · ')}</div>`}</li>`).join('')}</ol>
        ${d.status === 'pending' ? '<a class="btn sm p" href="#approvals">Approve in Approvals</a>' : ''}</details>`).join('')}` : ''}</div>` : ''}`;
  if (window.lucide) lucide.createIcons();
}
async function itAsked(uid_) {
  let l; try { l = await api('/api/tutor/log?user=' + encodeURIComponent(uid_)); } catch (e) { return toast(e.message); }
  modal('Questions asked to the AI tutor', l.length ? l.map(x => `<div class="in-qa"><div class="small"><span class="muted">${agTime(x.at)}</span> · <b>${esc(x.q)}</b>${x.refused ? ' <span class="pill grey">not answered</span>' : ''}</div><div class="ag-msg notranslate">${esc(x.a)}</div></div>`).join('') : emptyBox('message-circle', 'No questions yet'), `<button class="btn" onclick="closeModal()">Close</button>`);
}
async function itTry(test, user) { try { await api(`/api/tests/${test}/extra-try`, { user }); toast('One more try given'); itLoad(); } catch (e) { toast(e.message); } }
async function itDraft() {
  const b = $('#itGo'); b.disabled = true; b.textContent = 'Writing…';
  try { await api('/api/tests/draft', { course: val('itC') }); toast('Test drafted: approve it in Approvals'); itLoad(); } catch (e) { toast(e.message); b.disabled = false; b.textContent = 'Draft test'; }
}
async function itRun() { try { const r = await api('/api/interns/run', {}); toast(r.weekly ? 'Weekly report sent to HR and the Marketing Head' : 'No interns to report on'); } catch (e) { toast(e.message); } }
