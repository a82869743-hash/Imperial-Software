/* Training & Tests as a learning app. Trainers (HR, Marketing Head, or anyone with "Manage training") make courses
   of lessons: PDFs, videos, audio, PowerPoint/Word/Excel, images, YouTube or other links, and text. Uploads go up to
   1 GB with a progress bar and can be deleted. Each course is for a company and for chosen teams or people. Learners
   see their courses, play each lesson, mark it done (videos and audio mark themselves), and take the course test.
   Trainers see everyone's progress. The timed tests, intern journey and staff desk stay as they were. Loaded after docsend.js. */

FEATURES.push(['manageTraining', 'Manage training (courses, lessons, tests)', 'training']);
['HR', 'Marketing Head'].forEach(r => { DEFAULT_FEATS[r] = [...new Set([...(DEFAULT_FEATS[r] || []), 'manageTraining'])]; });
let lcTab = 'my', lcOpen = null, lcAt = 0;
const trainerMe = () => isMain() || hasFeat('manageTraining');
const lessonsOf = c => c.items || [];
const lessonId = (c, i) => (lessonsOf(c)[i] || {}).id || `${c.id}-${i}`;
const doneOf = uid => (S.learn || {})[uid] || {};
const assigned = (c, u) => { const f = c.for || {}, t = f.teams || [], us = f.users || []; return (!t.length && !us.length) || t.includes(u.role) || us.includes(u.id); };
const courseProgress = (c, uid) => { const n = lessonsOf(c).length, d = doneOf(uid); return n ? Math.round(lessonsOf(c).filter((l, i) => d[lessonId(c, i)]).length / n * 100) : 0; };
const testOf = c => c.test && (S.tests || []).find(t => t.id === c.test);
const resultOf = (uid, tid) => (S.results || []).filter(r => r.user === uid && r.test === tid).sort((a, b) => b.score - a.score)[0];
const LTYPE = { pdf: ['file-text', 'PDF'], video: ['play-circle', 'Video'], audio: ['headphones', 'Audio'], youtube: ['youtube', 'YouTube'], link: ['link', 'Link'], text: ['align-left', 'Reading'], file: ['file-down', 'Document'], image: ['image', 'Image'] };
const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';

const _trainOld = PAGES.training;
PAGES.training = withPeople(() => {
  if (lcOpen) { const c = S.modules.find(m => m.id === lcOpen); if (c) return coursePage(c); lcOpen = null; }
  const tabs = [['my', 'My learning'], ...(trainerMe() ? [['manage', 'Manage courses'], ['progress', 'Progress']] : []), ['tests', 'Tests & interns']];
  let body = '';
  if (lcTab === 'my') {
    const mine = S.modules.filter(c => assigned(c, me()));
    body = mine.length ? `<div class="grid g3">${mine.map(courseCard).join('')}</div>` : emptyBox('graduation-cap', 'No courses for you yet');
  }
  if (lcTab === 'manage') body = `<div class="toolbar" style="margin-bottom:12px"><span class="muted small">${S.modules.length} course(s) for ${S.division === 'all' ? 'all companies' : esc(coName(S.division))}</span><span class="sp"></span><button class="btn p" onclick="courseForm()"><i data-lucide="plus"></i> New course</button></div>
    <div class="grid g3">${S.modules.map(c => courseCard(c, true)).join('') || emptyBox('book-open', 'No courses yet. Create the first one.')}</div>`;
  if (lcTab === 'progress') body = progressTable();
  if (lcTab === 'tests') { const old = _trainOld(), i = old.indexOf('<div class="grid g2" style="margin-top:20px">'); body = i >= 0 ? old.slice(i) : old; }
  return `<div class="seg lc-tabs">${tabs.map(([k, l]) => `<button class="${lcTab === k ? 'on' : ''}" onclick="lcTab='${k}';rerender()">${l}</button>`).join('')}</div><div style="margin-top:16px">${body}</div>`;
});
function courseCard(c, manage) {
  const n = lessonsOf(c).length, p = courseProgress(c, S.user), t = testOf(c), r = t && resultOf(S.user, t.id);
  const who = (c.for && ((c.for.teams || []).length || (c.for.users || []).length)) ? [...(c.for.teams || []), ...(c.for.users || []).map(uname)].join(', ') : 'Everyone';
  return `<div class="card lc-card"><button class="lc-open" onclick="lcOpen='${c.id}';lcAt=0;rerender()"><span class="ai blue"><i data-lucide="book-open"></i></span><b>${esc(c.title)}</b>
    <span class="muted small">${n} lesson${n === 1 ? '' : 's'}${t ? ' · test' : ''}${c.div ? ' · ' + esc(coShort(c.div)) : ''}</span>
    ${manage ? `<span class="muted small">For: ${esc(who)}</span>` : `<span class="lc-bar"><i style="width:${p}%"></i></span><span class="small">${p === 100 ? (t ? (r ? `Done · test ${r.score}%` : 'Lessons done · take the test') : 'Completed') : p ? p + '% done' : 'Not started'}</span>`}</button>
    ${manage ? `<div class="row"><button class="btn sm" onclick="courseForm('${c.id}')">Edit</button><button class="btn sm" onclick="courseDelete('${c.id}')">Delete</button></div>` : ''}</div>`;
}

/* ---------- One course: lesson list + player ---------- */
function coursePage(c) {
  const ls = lessonsOf(c), d = doneOf(S.user), t = testOf(c), r = t && resultOf(S.user, t.id), tr = trainerMe();
  lcAt = Math.min(lcAt, Math.max(0, ls.length - 1));
  const l = ls[lcAt];
  return `<div class="toolbar"><button class="btn sm" onclick="lcOpen=null;rerender()"><i data-lucide="arrow-left"></i> Courses</button><b style="font-size:17px">${esc(c.title)}</b><span class="sp"></span>
    ${tr ? `<button class="btn sm p" onclick="lessonAdd('${c.id}')"><i data-lucide="plus"></i> Add lesson</button><button class="btn sm" onclick="courseForm('${c.id}')">Course settings</button>` : ''}</div>
    ${c.desc ? `<p class="muted">${esc(c.desc)}</p>` : ''}
    <div class="lc-wrap"><div class="card lc-list">${ls.map((x, i) => `<div class="lc-item ${i === lcAt ? 'on' : ''}"><button onclick="lcAt=${i};rerender()"><span class="lc-chk ${d[lessonId(c, i)] ? 'ok' : ''}">${d[lessonId(c, i)] ? '<i data-lucide="check"></i>' : i + 1}</span><span><b>${esc(x.title)}</b><small>${(LTYPE[x.type] || LTYPE.text)[1]}${x.size ? ' · ' + fmtSize(x.size) : ''}</small></span></button>
        ${tr ? `<span class="lc-tools"><button class="btn sm icon" aria-label="Move up" onclick="lessonMove('${c.id}',${i},-1)" ${i ? '' : 'disabled'}><i data-lucide="arrow-up"></i></button><button class="btn sm icon" aria-label="Move down" onclick="lessonMove('${c.id}',${i},1)" ${i < ls.length - 1 ? '' : 'disabled'}><i data-lucide="arrow-down"></i></button><button class="btn sm icon r" aria-label="Delete lesson" onclick="lessonDelete('${c.id}',${i})"><i data-lucide="trash-2"></i></button></span>` : ''}</div>`).join('') || '<div class="muted small" style="padding:10px">No lessons yet.</div>'}
      ${t ? `<div class="lc-test"><b><i data-lucide="clipboard-check"></i> Course test: ${esc(t.title)}</b><span class="muted small">${t.mins} min · ${(t.qs || []).length} questions</span>${r ? `<span class="pill ${r.score >= 60 ? 'green' : 'amber'}">Your score ${r.score}%</span>` : ''}
        ${courseProgress(c, S.user) === 100 ? `<button class="btn sm p" onclick="startTest('${t.id}')">${r ? 'Take again' : 'Start test'}</button>` : '<span class="muted small">Finish the lessons to unlock the test</span>'}</div>` : ''}</div>
    <div class="card lc-player">${l ? lessonView(c, l, lcAt) : emptyBox('book-open', tr ? 'Add the first lesson' : 'This course has no lessons yet')}</div></div>`;
}
function lessonView(c, l, i) {
  const id = lessonId(c, i), done = !!doneOf(S.user)[id], u = esc(l.url || ''), auto = `onended="lcDone('${id}',true)"`;
  let media = '';
  if (l.type === 'pdf') media = `<iframe class="lc-pdf" src="${u}#view=FitH" title="${esc(l.title)}"></iframe><a class="btn sm" href="${u}" target="_blank" rel="noopener"><i data-lucide="external-link"></i> Open full screen</a>`;
  if (l.type === 'video') media = `<video class="lc-video" controls preload="metadata" playsinline src="${u}" ${auto}></video>`;
  if (l.type === 'audio') media = `<audio controls preload="metadata" src="${u}" ${auto} style="width:100%"></audio>`;
  if (l.type === 'image') media = `<img src="${u}" alt="${esc(l.title)}" style="max-width:100%;border-radius:12px">`;
  if (l.type === 'youtube' && ytId(l.url)) media = `<div class="yt"><iframe src="https://www.youtube-nocookie.com/embed/${ytId(l.url)}" title="${esc(l.title)}" allowfullscreen loading="lazy"></iframe></div>`;
  if (l.type === 'link') media = `<a class="btn" href="${u}" target="_blank" rel="noopener" onclick="lcDone('${id}',true)"><i data-lucide="external-link"></i> Open the link</a>`;
  if (l.type === 'file') media = `<a class="btn" href="${u}" target="_blank" rel="noopener" download onclick="lcDone('${id}',true)"><i data-lucide="file-down"></i> Open / download ${esc(l.orig || 'document')}</a><p class="muted small">PowerPoint, Word and Excel files open in the app on your phone or computer.</p>`;
  const ls = lessonsOf(c);
  return `<span class="eyebrow">Lesson ${i + 1} of ${ls.length} · ${(LTYPE[l.type] || LTYPE.text)[1]}</span><h2 style="margin:4px 0 12px">${esc(l.title)}</h2>
    ${media}${l.text ? `<div class="lc-text">${esc(l.text)}</div>` : ''}
    <div class="row lc-nav"><button class="btn" ${i ? '' : 'disabled'} onclick="lcAt=${i - 1};rerender()"><i data-lucide="arrow-left"></i> Previous</button><span class="sp"></span>
      ${done ? `<span class="pill green">Done</span><button class="btn sm" onclick="lcDone('${id}',false)">Mark not done</button>` : `<button class="btn p" onclick="lcDone('${id}',true,true)"><i data-lucide="check"></i> Mark as done</button>`}
      <button class="btn" ${i < ls.length - 1 ? '' : 'disabled'} onclick="lcAt=${i + 1};rerender()">Next <i data-lucide="arrow-right"></i></button></div>`;
}
async function lcDone(id, on, next) {
  if (!!doneOf(S.user)[id] === on && !next) return;
  try {
    await api('/api/learn/done', { lesson: id, done: on });
    // Show it at once; the server already has it, so mark it as saved (learners cannot save this list themselves).
    S.learn = S.learn || {}; const mine = S.learn[S.user] = { ...(S.learn[S.user] || {}) }; if (on) mine[id] = today(); else delete mine[id]; SYNCED.learn = JSON.stringify(S.learn);
    poll(); if (next) { const c = S.modules.find(m => m.id === lcOpen); if (c && lcAt < lessonsOf(c).length - 1) lcAt++; } rerender(); if (on) toast('Lesson done'); }
  catch (e) { toast(e.message); }
}

/* ---------- Trainers: courses ---------- */
function courseForm(id) {
  const c = id ? S.modules.find(m => m.id === id) : { title: '', desc: '', div: S.division !== 'all' ? S.division : '', for: { teams: [], users: [] } };
  const f = c.for || { teams: [], users: [] }, people = S.users.filter(u => u.active !== false && inPeople(u));
  modal(id ? 'Course settings' : 'New course', `<div class="form"><label class="full">Title<input id="cft" value="${esc(c.title)}"></label><label class="full">What it covers<input id="cfd" value="${esc(c.desc || '')}"></label>
    <label>Company<select id="cfdv"><option value="">All companies</option>${S.divisions.map(d => `<option value="${d.id}" ${d.id === c.div ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label>
    <label>Course test<select id="cfts"><option value="">No test</option>${(S.tests || []).map(t => `<option value="${t.id}" ${t.id === c.test ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select></label>
    <div class="full acc-h"><b>Who takes it</b><span>Nothing ticked = everyone in the company</span></div>
    <div class="full acc-grid">${Object.keys(S.roles).filter(r => r !== 'Super Admin').map(r => `<label class="chk acc-c"><input type="checkbox" class="cft" value="${esc(r)}" ${(f.teams || []).includes(r) ? 'checked' : ''}><span>${esc(r)}</span></label>`).join('')}</div>
    <div class="full acc-grid">${people.map(u => `<label class="chk acc-c"><input type="checkbox" class="cfu" value="${u.id}" ${(f.users || []).includes(u.id) ? 'checked' : ''}><span>${esc(u.name)}<small>${esc(u.role)}${u.intern ? ' · intern' : ''}</small></span></label>`).join('')}</div></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="courseSave('${id || ''}')">Save</button>`);
}
function courseSave(id) {
  const title = val('cft').trim(); if (!title) return toast('Give the course a title');
  const pick = cls => [...document.querySelectorAll('#modal .' + cls + ':checked')].map(x => x.value);
  const data = { title, desc: val('cfd').trim(), div: val('cfdv'), test: val('cfts') || null, for: { teams: pick('cft'), users: pick('cfu') } };
  if (id) Object.assign(S.modules.find(m => m.id === id), data);
  else { const c = { id: uid('TM'), ...data, items: [], by: me().name, at: today() }; S.modules.push(c); lcOpen = c.id; lcAt = 0; }
  logA(`Course "${title}" ${id ? 'updated' : 'created'}`); closeModal(); save(); rerender();
}
async function courseDelete(id) {
  const c = S.modules.find(m => m.id === id);
  modal('Delete course', `<p>Delete <b>${esc(c.title)}</b> with its ${lessonsOf(c).length} lesson(s)? Uploaded files are deleted too.</p>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn r" onclick="courseDeleteGo('${id}')">Delete</button>`);
}
async function courseDeleteGo(id) {
  const c = S.modules.find(m => m.id === id);
  for (const l of lessonsOf(c)) await dropFile(l.url);
  S.modules = S.modules.filter(m => m.id !== id); if (lcOpen === id) lcOpen = null;
  logA(`Course "${c.title}" deleted`); closeModal(); save(); rerender();
}
const dropFile = url => /^\/files\/[a-f0-9]{32}\./.test(url || '') ? api('/api/files/' + url.split('/').pop(), undefined, 'DELETE').catch(() => { }) : Promise.resolve();

/* ---------- Trainers: lessons (upload up to 1 GB with progress) ---------- */
const typeOfFile = f => /^video\//.test(f.type) ? 'video' : /^audio\//.test(f.type) ? 'audio' : f.type === 'application/pdf' ? 'pdf' : /^image\//.test(f.type) ? 'image' : 'file';
const EXT_TYPE = { pdf: 'application/pdf', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mp3: 'audio/mpeg', m4a: 'audio/mp4', ogg: 'audio/ogg', wav: 'audio/wav', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
function uploadBig(file, onProgress) {
  const type = file.type || EXT_TYPE[(file.name.split('.').pop() || '').toLowerCase()] || '';
  return new Promise((ok, bad) => {
    const x = new XMLHttpRequest(); x.open('POST', '/api/upload-big'); x.setRequestHeader('Content-Type', type); x.setRequestHeader('X-File-Name', encodeURIComponent(file.name).slice(0, 120));
    x.upload.onprogress = e => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch (e) { } x.status === 200 ? ok({ ...j, type, name: file.name }) : bad(new Error(j.error || 'Upload failed (' + x.status + ')')); };
    x.onerror = () => bad(new Error('Upload failed. Check the connection and try again.'));
    x.send(file);
  });
}
function lessonAdd(cid) {
  modal('Add lessons', `<div class="form"><label class="full">How<select id="lhow" onchange="document.querySelectorAll('[data-how]').forEach(e=>e.hidden=e.dataset.how!==this.value)">
      <option value="upload">Upload files (PDF, video, audio, PowerPoint, Word, Excel, images)</option><option value="youtube">YouTube video</option><option value="link">Website link</option><option value="text">Text to read</option><option value="record">Record audio now</option></select></label>
    <div class="full" data-how="upload"><input id="lfiles" type="file" multiple accept=".pdf,.mp4,.webm,.mov,.mp3,.m4a,.ogg,.wav,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png,.webp,video/*,audio/*,application/pdf,image/*"><p class="muted small">Up to 1 GB per file. Pick several at once: each becomes a lesson named after the file.</p></div>
    <label class="full" data-how="youtube link" hidden>Link<input id="llink" placeholder="https://"></label>
    <div class="full" data-how="record" hidden><div class="row"><button type="button" class="btn sm" id="recBtn" onclick="toggleRec()"><i data-lucide="mic"></i> Start recording</button><span id="recState" class="muted small"></span></div></div>
    <label class="full" data-how="youtube link text record" hidden>Lesson title<input id="ltitle"></label>
    <label class="full">Notes for the learner (optional)<textarea id="lnote" rows="3"></textarea></label>
    <div class="full" id="lprog"></div></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" id="lgo" onclick="lessonSave('${cid}')">Add</button>`);
  document.querySelectorAll('[data-how]').forEach(e => { e.hidden = !e.dataset.how.split(' ').includes('upload'); });
  $('#lhow').onchange = function () { document.querySelectorAll('[data-how]').forEach(e => { e.hidden = !e.dataset.how.split(' ').includes(this.value); }); };
  if (window.lucide) lucide.createIcons();
}
async function lessonSave(cid) {
  const c = S.modules.find(m => m.id === cid), how = val('lhow'), note = val('lnote').trim(), add = [];
  const bar = $('#lprog'); $('#lgo').disabled = true;
  try {
    if (how === 'upload') {
      const files = [...$('#lfiles').files]; if (!files.length) throw new Error('Choose one or more files');
      const big = files.find(f => f.size > 1024 * 1048576); if (big) throw new Error(`${big.name} is larger than 1 GB`);
      for (const [k, f] of files.entries()) {
        bar.innerHTML = `<div class="small">${esc(f.name)} (${k + 1} of ${files.length}, ${fmtSize(f.size)})</div><div class="lc-bar"><i id="lbar" style="width:0%"></i></div><div class="small muted" id="lpct">0%</div>`;
        const r = await uploadBig(f, p => { $('#lbar').style.width = (p * 100).toFixed(0) + '%'; $('#lpct').textContent = (p * 100).toFixed(0) + '%'; });
        add.push({ id: uid('L'), title: f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '), type: typeOfFile({ type: r.type }), url: r.url, size: r.size, orig: f.name, text: note });
      }
    } else if (how === 'record') {
      if (!recorder || !recorder.blob) throw new Error('Record the audio first');
      const r = await uploadBig(new File([recorder.blob], 'recording.webm', { type: recorder.blob.type || 'audio/webm' }));
      add.push({ id: uid('L'), title: val('ltitle').trim() || 'Audio lesson', type: 'audio', url: r.url, size: r.size, text: note }); recorder = null;
    } else {
      const title = val('ltitle').trim(); if (!title) throw new Error('Give the lesson a title');
      if (how !== 'text') { const u = val('llink').trim(); if (!/^https?:\/\/\S+$/.test(u)) throw new Error('Enter a full link starting with https://'); if (how === 'youtube' && !ytId(u)) throw new Error('That is not a YouTube video link'); add.push({ id: uid('L'), title, type: how, url: u, text: note }); }
      else { if (!note) throw new Error('Write the text in the notes box'); add.push({ id: uid('L'), title, type: 'text', text: note }); }
    }
    c.items = [...lessonsOf(c).map((l, i) => ({ ...l, id: lessonId(c, i) })), ...add];
    logA(`${add.length} lesson(s) added to "${c.title}"`); closeModal(); save(); rerender(); toast(add.length > 1 ? add.length + ' lessons added' : 'Lesson added');
  } catch (e) { toast(e.message); $('#lgo').disabled = false; }
}
function lessonMove(cid, i, d) { const c = S.modules.find(m => m.id === cid); c.items = lessonsOf(c).map((l, k) => ({ ...l, id: lessonId(c, k) })); const [x] = c.items.splice(i, 1); c.items.splice(i + d, 0, x); lcAt = i + d; save(); rerender(); }
function lessonDelete(cid, i) {
  const c = S.modules.find(m => m.id === cid), l = lessonsOf(c)[i];
  modal('Delete lesson', `<p>Delete <b>${esc(l.title)}</b>${l.url && l.url.startsWith('/files/') ? ' and its file' : ''}?</p>`, `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn r" onclick="lessonDeleteGo('${cid}',${i})">Delete</button>`);
}
async function lessonDeleteGo(cid, i) {
  const c = S.modules.find(m => m.id === cid); c.items = lessonsOf(c).map((l, k) => ({ ...l, id: lessonId(c, k) }));
  const [l] = c.items.splice(i, 1); await dropFile(l.url); lcAt = Math.max(0, i - 1);
  logA(`Lesson "${l.title}" deleted from "${c.title}"`); closeModal(); save(); rerender();
}

/* ---------- Trainers: who has done what ---------- */
function progressTable() {
  const courses = S.modules, people = S.users.filter(u => u.active !== false && inPeople(u) && courses.some(c => assigned(c, u)));
  if (!courses.length) return emptyBox('bar-chart-3', 'No courses yet');
  return `<div class="card"><div class="tw"><table class="tbl"><tr><th>Person</th>${courses.map(c => `<th>${esc(c.title)}</th>`).join('')}</tr>
    ${people.map(u => `<tr><td><b>${esc(u.name)}</b><div class="muted small">${esc(u.role)}${u.intern ? ' · intern' : ''}</div></td>${courses.map(c => { if (!assigned(c, u)) return '<td class="muted small">—</td>'; const p = courseProgress(c, u.id), t = testOf(c), r = t && resultOf(u.id, t.id);
      return `<td><div class="lc-bar sm"><i style="width:${p}%"></i></div><span class="small">${p}%${r ? ` · test ${r.score}%` : t && p === 100 ? ' · test pending' : ''}</span></td>`; }).join('')}</tr>`).join('') || `<tr><td colspan="${courses.length + 1}" class="muted">No one has a course yet</td></tr>`}</table></div></div>`;
}
