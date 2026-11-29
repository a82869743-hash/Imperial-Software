/* Attendance on the phone: location + selfie + face check, all confirmed by the server (attendance.js).
   Face check: @vladmandic/face-api (MIT licence, served from this server). Finds exactly one face and makes a face
   print that the server compares with the registered one. Loaded after stickers.js. */

FEATURES.push(['anyLocation', 'Check in at any company location', 'attendance']);
const FACE_URL = '/vendor/face-api';
let faceReady = null, regStream = null;
function loadFace() {
  if (faceReady) return faceReady;
  faceReady = new Promise((ok, bad) => {
    const go = async () => { try { const m = FACE_URL + '/model'; await faceapi.nets.tinyFaceDetector.loadFromUri(m); await faceapi.nets.faceLandmark68TinyNet.loadFromUri(m); await faceapi.nets.faceRecognitionNet.loadFromUri(m); ok(faceapi); } catch (e) { faceReady = null; bad(new Error('The face check could not start: ' + e.message)); } };
    if (window.faceapi) return go();
    const s = document.createElement('script'); s.src = FACE_URL + '/face-api.js'; s.onload = go; s.onerror = () => { faceReady = null; bad(new Error('The face check could not load. Check the internet connection.')); };
    document.head.appendChild(s);
  });
  return faceReady;
}
// Exactly one clear face → its face print (128 numbers). Small faces in the background are ignored.
async function readFace(src) {
  await loadFace();
  const r = await faceapi.detectAllFaces(src, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.5 })).withFaceLandmarks(true).withFaceDescriptors();
  const W = src.videoWidth || src.naturalWidth || src.width || 1, big = r.filter(x => x.detection.box.width >= W * 0.12);
  return { faces: big.length, descriptor: big.length === 1 ? Array.from(big[0].descriptor) : null };
}
async function snapFrom(src) {
  const w = src.videoWidth || src.naturalWidth, h = src.videoHeight || src.naturalHeight;
  if (!w) throw new Error('Camera not ready');
  const s = Math.min(1, 900 / Math.max(w, h)), c = Object.assign(document.createElement('canvas'), { width: Math.round(w * s), height: Math.round(h * s) });
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return uploadFile(await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82)));
}
function where() {
  return new Promise((ok, bad) => {
    if (!navigator.geolocation) return bad(new Error('This device cannot share its location.'));
    navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      e => bad(new Error(e.code === 1 ? 'Location is blocked. Allow location for this site in the browser settings, then try again.' : e.code === 3 ? 'Finding your location took too long. Turn on GPS and try again.' : 'Your location is not available. Turn on GPS and try again.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 });
  });
}
const secureOk = () => window.isSecureContext || (toast('Location and camera work only on the secure (https://) address of the CRM.'), false);
const camSrc = () => window.__faceSource || $('#cam');

checkIn = async function () {
  if (!secureOk()) return;
  const btn = document.querySelector('[onclick="checkIn()"]'); if (btn) btn.disabled = true;
  const say = t => { const g = $('#geo') || $('#attMsg'); if (g) g.textContent = t; };
  try {
    const c = await api('/api/attendance/config');
    say('Finding your location…'); const body = await where();
    await api('/api/attendance/where', body);
    if (c.selfie) {
      const v = camSrc();
      if (!v || (v.tagName === 'VIDEO' && !v.videoWidth)) throw new Error('Allow camera access for this site, then try again.');
      if (c.face) {
        if (!c.faceRegistered) throw new Error('Register your face first with "Register my face" below.');
        say('Checking your face…'); const f = await readFace(v); body.faces = f.faces; body.descriptor = f.descriptor;
        if (f.faces !== 1) throw new Error(f.faces > 1 ? 'Only you should be in the picture.' : 'No face found. Look at the camera in good light.');
      }
      say('Saving…'); body.photo = await snapFrom(v);
    }
    const r = await api('/api/attendance/in', body);
    await poll(); rerender(); toast(`Checked in at ${r.record.in} · ${r.record.geo}`);
  } catch (e) { toast(e.message); say(''); if (btn) btn.disabled = false; }
};
checkOut = async function () {
  if (!secureOk()) return;
  try { const pos = await where(), r = await api('/api/attendance/out', pos); await poll(); rerender(); toast('Checked out at ' + r.record.out); }
  catch (e) { toast(e.message); }
};

/* ---------- Face registration (with consent) ---------- */
function faceRegister(uid) {
  if (!secureOk()) return;
  const u = S.users.find(x => x.id === (uid || S.user)) || me();
  modal('Register face · ' + esc(u.name), `<video id="fcam" class="cam" autoplay playsinline muted></video>
    <label class="chk" style="margin-top:10px"><input type="checkbox" id="fcon"> ${uid && uid !== S.user ? esc(u.name) + ' agrees' : 'I agree'} that Imperial stores a face print and photo for attendance only. They stay on the company server and are deleted when ${uid && uid !== S.user ? 'they leave' : 'I leave'}.</label>
    <p class="muted small">Look straight at the camera in good light. Only one person in the picture.</p><div id="fmsg" class="small"></div>`,
    `<button class="btn" onclick="faceStop();closeModal()">Cancel</button><button class="btn p" id="fgo" onclick="faceSave('${u.id}')">Register</button>`);
  loadFace().catch(e => { $('#fmsg').textContent = e.message; });
  if (!window.__faceSource && navigator.mediaDevices) navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } }).then(s => { regStream = s; const v = $('#fcam'); if (v) v.srcObject = s; }).catch(() => { $('#fmsg').textContent = 'Allow camera access for this site.'; });
}
function faceStop() { if (regStream) { regStream.getTracks().forEach(t => t.stop()); regStream = null; } }
async function faceSave(uid) {
  if (!$('#fcon').checked) return toast('Tick the consent box first');
  const src = window.__faceSource || $('#fcam'); $('#fgo').disabled = true; $('#fmsg').textContent = 'Reading the face…';
  try {
    const f = await readFace(src);
    if (f.faces !== 1) throw new Error(f.faces > 1 ? 'Only one person should be in the picture.' : 'No clear face found. Look at the camera in good light.');
    const photo = await snapFrom(src);
    await api('/api/face/register', { user: uid, descriptor: f.descriptor, photo, consent: true });
    faceStop(); closeModal(); toast('Face registered'); rerender();
  } catch (e) { $('#fmsg').textContent = e.message; $('#fgo').disabled = false; }
}

/* ---------- Attendance page: my face card, and settings from the server ---------- */
const _attPage2 = PAGES.attendance;
PAGES.attendance = () => {
  let html = _attPage2();
  const cut = html.indexOf('<div class="card" style="margin-top:16px"><h3>Attendance settings'); if (cut > 0) html = html.slice(0, cut);
  const rule = '<p class="muted small" id="attRule"></p><div class="small" id="attMsg"></div>';
  html = /<p class="muted small">Allowed only[\s\S]*?<\/p>/.test(html) ? html.replace(/<p class="muted small">Allowed only[\s\S]*?<\/p>/, rule) : html.replace('</video>', '</video>' + rule);
  setTimeout(attExtras, 0);
  return html + '<div id="attCfg"></div>';
};
async function attExtras() {
  const c = await api('/api/attendance/config').catch(() => null); if (!c || !$('#attCfg')) return;
  window.__attCfg = c;
  if ($('#attRule')) $('#attRule').innerHTML = !c.fences.length ? 'No plant locations are set yet, so check-in is allowed anywhere.' : `Check in at ${c.anyLocation ? 'any company location' : esc(c.myFences.join(', ') || 'your company location')}${c.selfie ? ', with a selfie' : ''}${c.selfie && c.face ? ' and face check' : ''}. Time is taken from the server.`
    + (c.selfie && c.face ? (c.faceRegistered ? ' <span class="pill green">Face registered</span>' : ` <button class="btn sm p" onclick="faceRegister()">Register my face</button>`) : '');
  if (!c.canManage) return;
  const fenceRows = c.fences.map((f, i) => `<div class="attn"><span class="ai blue"><i data-lucide="map-pin"></i></span><div style="flex:1"><b>${esc(f.name)}</b><div class="muted small">${f.div ? esc(coName(f.div)) : 'All companies'} · ${f.lat}, ${f.lng} · within ${f.r} m</div></div>
    <a class="btn sm" target="_blank" rel="noopener" href="https://www.openstreetmap.org/?mlat=${f.lat}&mlon=${f.lng}#map=17/${f.lat}/${f.lng}">Map</a><button class="btn sm" onclick="fenceEdit(${i})">Edit</button><button class="btn sm" onclick="fenceDel(${i})">Remove</button></div>`).join('');
  const people = S.users.filter(u => u.active !== false && inPeople(u)), at = Object.fromEntries((c.faces || []).map(f => [f.id, f.at]));
  $('#attCfg').innerHTML = `<div class="card" style="margin-top:16px"><h3>Attendance settings<span class="sp"></span><button class="btn sm p" onclick="fenceEdit()"><i data-lucide="plus"></i> Add location</button></h3>
    <p class="muted small" style="margin-top:-4px">Each location belongs to a company; its staff can check in only there. Locations without a company are open to everyone. Logins with “Check in at any company location” (Admin → Users) and staff with no company can use any location.</p>
    ${fenceRows || '<div class="muted">No locations yet.</div>'}
    <div class="form" style="margin-top:12px"><label>Shift starts<input type="time" value="${c.shiftStart}" onchange="attSet({ shiftStart: this.value })"></label><label>Shift ends<input type="time" value="${c.shiftEnd}" onchange="attSet({ shiftEnd: this.value })"></label>
    <label class="chk"><input type="checkbox" ${c.selfie ? 'checked' : ''} onchange="attSet({ selfie: this.checked })"> Selfie needed</label><label class="chk"><input type="checkbox" ${c.face ? 'checked' : ''} onchange="attSet({ face: this.checked })"> Face must match the registered photo</label></div>
    <h3 style="margin-top:16px">Registered faces</h3><div class="tw"><table class="tbl"><tr><th>Person</th><th>Face</th><th></th></tr>${people.map(u => `<tr><td>${esc(u.name)}<div class="muted small">${esc(u.role)}</div></td><td>${at[u.id] ? `<span class="pill green">Registered ${String(at[u.id]).slice(0, 10)}</span>` : '<span class="pill amber">Not yet</span>'}</td><td><button class="btn sm" onclick="faceRegister('${u.id}')">${at[u.id] ? 'Register again' : 'Register'}</button></td></tr>`).join('')}</table></div></div>`;
  if (window.lucide) lucide.createIcons();
}
async function attSet(part) { await api('/api/attendance/config', part).then(() => { toast('Saved'); attExtras(); }).catch(e => toast(e.message)); }
function fenceEdit(i) {
  const f = i === undefined ? { name: '', lat: '', lng: '', r: 200, div: S.division !== 'all' ? S.division : '' } : window.__attCfg.fences[i];
  modal(i === undefined ? 'Add location' : 'Edit location', `<div class="form"><label class="full">Name<input id="fn" value="${esc(f.name)}" placeholder="Baska plant"></label>
    <label>Company<select id="fdv"><option value="">All companies</option>${S.divisions.map(d => `<option value="${d.id}" ${d.id === f.div ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label>
    <label>Allowed radius (metres)<input id="fr" type="number" min="20" max="5000" value="${f.r}"></label>
    <label>Latitude<input id="fla" type="number" step="any" value="${f.lat}"></label><label>Longitude<input id="flo" type="number" step="any" value="${f.lng}"></label>
    <div class="full"><button type="button" class="btn sm" onclick="hereFence()"><i data-lucide="locate-fixed"></i> Use my current location</button><p class="muted small">Or copy the coordinates from Google Maps or OpenStreetMap.</p></div></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="fenceSave(${i === undefined ? -1 : i})">Save</button>`);
  if (window.lucide) lucide.createIcons();
}
function fenceSave(i) {
  const f = { name: val('fn').trim(), div: val('fdv'), r: +val('fr'), lat: +val('fla'), lng: +val('flo') };
  if (!f.name || $('#fla').value === '' || $('#flo').value === '') return toast('Enter a name and the coordinates');
  const list = [...window.__attCfg.fences]; if (i >= 0) list[i] = f; else list.push(f);
  closeModal(); attSet({ fences: list });
}
function fenceDel(i) { const list = window.__attCfg.fences.filter((x, j) => j !== i); attSet({ fences: list }); }
