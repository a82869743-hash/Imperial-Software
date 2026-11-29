/* Attendance checked on the server, so it cannot be faked from the phone.
   - Locations: each has a company. Staff check in only at their own company's locations (Imperial Agro and Imperial
     Chem Incorporation share theirs). Logins with "Check in at any company location" (and the Super Admin) can use
     any of the locations, never anywhere else. A location without a company is open to everyone.
   - Face: the phone finds exactly one face in the selfie and turns it into a face print (128 numbers, face-api.js).
     The server compares it with the person's registered face print. Photos stay on this server.
   - Time comes from the server clock (India time), not the phone. */
module.exports = function attendance(ctx) {
  const { app, db, auth, getKV, putKV, hasFeat, userDivs, grp } = ctx;
  if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'face'").get()) db.exec('ALTER TABLE users ADD COLUMN face TEXT');
  const DEF = { fences: [], shiftStart: '09:30', shiftEnd: '18:30', selfie: true, face: true, faceThreshold: 0.5, maxAccuracy: 150 };
  const cfg = () => ({ ...DEF, ...((getKV('settings', {}) || {}).attendance || {}) });
  const canManage = u => u.role === 'Super Admin' || hasFeat(u, 'approveLeave');
  const anyLoc = u => u.role === 'Super Admin' || hasFeat(u, 'anyLocation') || !userDivs(u).length;
  const fencesFor = (u, c = cfg()) => c.fences.filter(f => !f.div || anyLoc(u) || userDivs(u).some(d => grp(d) === grp(f.div)));
  const dist = (a, b, c, d) => { const t = x => x * Math.PI / 180, h = Math.sin(t(c - a) / 2) ** 2 + Math.cos(t(a)) * Math.cos(t(c)) * Math.sin(t(d - b) / 2) ** 2; return Math.round(2 * 6371000 * Math.asin(Math.sqrt(h))); };
  const nowIST = () => new Date(Date.now() + 5.5 * 36e5), today = () => nowIST().toISOString().slice(0, 10), hhmm = () => nowIST().toISOString().slice(11, 16);
  const faceOf = u => { try { return u.face ? JSON.parse(u.face) : null; } catch (e) { return null; } };
  const okDesc = d => Array.isArray(d) && d.length === 128 && d.every(x => typeof x === 'number' && isFinite(x) && Math.abs(x) < 2);
  const euclid = (a, b) => Math.sqrt(a.reduce((s, x, i) => s + (x - b[i]) ** 2, 0));
  const okPhoto = p => typeof p === 'string' && /^\/files\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(p);

  // Where am I allowed, and am I registered?
  app.get('/api/attendance/config', auth, (req, res) => {
    const c = cfg(), f = faceOf(req.user);
    res.json({ shiftStart: c.shiftStart, shiftEnd: c.shiftEnd, selfie: c.selfie, face: c.face, maxAccuracy: c.maxAccuracy, fences: canManage(req.user) ? c.fences : fencesFor(req.user, c),
      myFences: fencesFor(req.user, c).map(x => x.name), anyLocation: anyLoc(req.user), faceRegistered: !!f, faceAt: f ? f.at : null, canManage: canManage(req.user),
      faces: canManage(req.user) ? db.prepare('SELECT id, face FROM users WHERE active = 1').all().map(u => ({ id: u.id, at: (faceOf(u) || {}).at || null })) : undefined });
  });
  app.post('/api/attendance/config', auth, (req, res) => {
    if (!canManage(req.user)) return res.status(403).json({ error: 'Only HR or the main login can change attendance settings' });
    const b = req.body || {}, divs = getKV('divisions', []).map(d => d.id), c = cfg();
    const fences = Array.isArray(b.fences) ? b.fences : c.fences;
    for (const f of fences) {
      if (!f || !String(f.name || '').trim() || !(Math.abs(+f.lat) <= 90) || !(Math.abs(+f.lng) <= 180) || !(+f.r >= 20 && +f.r <= 5000)) return res.status(400).json({ error: 'Each location needs a name, valid coordinates and a radius from 20 to 5000 m' });
      if (f.div && !divs.includes(f.div)) return res.status(400).json({ error: 'Unknown company for ' + f.name });
    }
    const t = v => /^\d{2}:\d{2}$/.test(v || '');
    const next = { ...c, fences: fences.map(f => ({ name: String(f.name).trim().slice(0, 60), lat: +(+f.lat).toFixed(6), lng: +(+f.lng).toFixed(6), r: Math.round(+f.r), div: f.div || '' })),
      shiftStart: t(b.shiftStart) ? b.shiftStart : c.shiftStart, shiftEnd: t(b.shiftEnd) ? b.shiftEnd : c.shiftEnd,
      selfie: b.selfie !== undefined ? !!b.selfie : c.selfie, face: b.face !== undefined ? !!b.face : c.face };
    const s = getKV('settings', {}) || {}; s.attendance = next; putKV('settings', s, req.user.id);
    res.json({ ok: true });
  });

  // Register a face: the person themself once (with consent), or HR / main login for anyone, any time.
  app.post('/api/face/register', auth, (req, res) => {
    const b = req.body || {}, uid = b.user || req.user.id, target = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    if (!target) return res.status(404).json({ error: 'No such person' });
    const self = uid === req.user.id;
    if (!self && !canManage(req.user)) return res.status(403).json({ error: 'Only HR can register someone else' });
    if (self && faceOf(target) && !canManage(req.user)) return res.status(403).json({ error: 'Your face is already registered. Ask HR to register it again.' });
    if (!b.consent) return res.status(400).json({ error: 'Consent is needed to store a face print' });
    if (!okDesc(b.descriptor)) return res.status(400).json({ error: 'No clear face found. Try again in good light, looking at the camera.' });
    if (b.photo && !okPhoto(b.photo)) return res.status(400).json({ error: 'Bad photo' });
    db.prepare('UPDATE users SET face = ? WHERE id = ?').run(JSON.stringify({ d: b.descriptor.map(x => +x.toFixed(5)), photo: b.photo || '', at: new Date().toISOString(), by: req.user.name, consent: true }), uid);
    res.json({ ok: true });
  });

  function where(u, b, c) {
    const lat = +b.lat, lng = +b.lng, acc = +b.acc || 9999;
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180) || (!lat && !lng)) return { error: 'Location not received. Allow location access and turn on GPS.' };
    if (!c.fences.length) return { geo: 'No plant locations set yet', pos: [lat, lng], acc };
    if (acc > c.maxAccuracy) return { error: `Your location is not accurate enough (about ±${Math.round(acc)} m). Turn on GPS, step outside or near a window, and try again.` };
    const mine = fencesFor(u, c);
    if (!mine.length) return { error: 'No location is set for your company yet. Ask HR to add it.' };
    const near = mine.map(f => ({ f, d: dist(lat, lng, f.lat, f.lng) })).sort((x, y) => x.d - y.d)[0];
    if (near.d > near.f.r + Math.min(acc, 50)) return { error: `You are ${near.d} m from ${near.f.name}. Check-in is allowed within ${near.f.r} m of ${mine.length > 1 ? 'one of your locations' : 'it'}.` };
    return { geo: `${near.f.name} (${near.d} m)`, pos: [lat, lng], acc, div: near.f.div || '' };
  }
  // Location only, before the camera is used: gives the clear reason straight away.
  app.post('/api/attendance/where', auth, (req, res) => { const w = where(req.user, req.body || {}, cfg()); if (w.error) return res.status(400).json({ error: w.error }); res.json({ ok: true, geo: w.geo }); });
  app.post('/api/attendance/in', auth, (req, res) => {
    const b = req.body || {}, c = cfg(), w = where(req.user, b, c);
    if (w.error) return res.status(400).json({ error: w.error });
    let face = null;
    if (c.selfie && !okPhoto(b.photo)) return res.status(400).json({ error: 'A selfie is needed. Allow camera access and try again.' });
    if (c.selfie && c.face) {
      const f = faceOf(req.user);
      if (!f) return res.status(400).json({ error: 'Register your face first (Attendance page, "Register my face"), or ask HR.' });
      if (b.faces !== 1 || !okDesc(b.descriptor)) return res.status(400).json({ error: b.faces > 1 ? 'More than one face in the selfie. Only you should be in the picture.' : 'No face found in the selfie. Look at the camera in good light.' });
      face = euclid(b.descriptor, f.d);
      if (face > (c.faceThreshold || 0.5)) return res.status(400).json({ error: 'The face does not match the registered photo. Try again in good light, or ask HR to register your face again.' });
    }
    const list = getKV('attendance', []), d = today();
    const had = list.find(a => a.user === req.user.id && a.date === d);
    if (had) return res.status(400).json({ error: `You already checked in today at ${had.in}.` });
    const rec = { user: req.user.id, date: d, in: hhmm(), out: '', shiftStart: c.shiftStart, shiftEnd: c.shiftEnd, geo: w.geo, pos: w.pos, acc: Math.round(w.acc), div: w.div, photo: b.photo || false, face: face === null ? null : +face.toFixed(3) };
    list.push(rec); putKV('attendance', list, req.user.id);
    res.json({ ok: true, record: rec });
  });
  app.post('/api/attendance/out', auth, (req, res) => {
    const c = cfg(), w = where(req.user, req.body || {}, c);
    if (w.error) return res.status(400).json({ error: w.error });
    const list = getKV('attendance', []), rec = list.find(a => a.user === req.user.id && a.date === today());
    if (!rec) return res.status(400).json({ error: 'You have not checked in today.' });
    if (rec.out) return res.status(400).json({ error: `You already checked out at ${rec.out}.` });
    rec.out = hhmm(); rec.geoOut = w.geo; putKV('attendance', list, req.user.id);
    res.json({ ok: true, record: rec });
  });
  ctx.canManageAttendance = canManage;
  return { fencesFor, anyLoc };
};
