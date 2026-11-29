/* Learning: large uploads (up to 1 GB, written straight to disk, with progress shown in the browser), deleting files,
   and lesson progress per person. Only trainers (feature "Manage training", the Super Admin) change courses and
   tests; learners mark their own lessons done through /api/learn/done. */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
module.exports = function learning(ctx) {
  const { app, db, auth, getKV, putKV, hasFeat, UPLOADS } = ctx;
  const MAX = (+process.env.UPLOAD_MAX_MB || 1024) * 1024 * 1024;
  db.exec('CREATE TABLE IF NOT EXISTS files (name TEXT PRIMARY KEY, user_id TEXT, size INTEGER, type TEXT, orig TEXT, at INTEGER)');
  const TYPES = { 'application/pdf': '.pdf', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'audio/mpeg': '.mp3', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/ogg': '.ogg', 'audio/webm': '.weba', 'audio/wav': '.wav', 'audio/x-wav': '.wav',
    'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp',
    'application/vnd.ms-powerpoint': '.ppt', 'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx', 'application/msword': '.doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx', 'application/vnd.ms-excel': '.xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx' };
  const trainer = u => u.role === 'Super Admin' || hasFeat(u, 'manageTraining');
  // Once: teams saved before this feature existed get it (HR and Marketing Head train people).
  if (!db.prepare("SELECT 1 FROM meta WHERE k = 'feat-manageTraining'").get()) {
    const rf = getKV('roleFeats', null);
    if (rf) { ['HR', 'Marketing Head'].forEach(r => { if (Array.isArray(rf[r]) && !rf[r].includes('manageTraining')) rf[r].push('manageTraining'); }); putKV('roleFeats', rf, 'server'); }
    db.prepare("INSERT INTO meta VALUES ('feat-manageTraining', '1')").run();
  }
  ctx.isTrainer = trainer;

  // Streamed upload: never held in memory, stopped at the size limit.
  app.post('/api/upload-big', auth, (req, res) => {
    const type = String(req.headers['content-type'] || '').split(';')[0].trim(), ext = TYPES[type];
    if (!ext) return res.status(400).json({ error: 'This file type is not allowed. Use PDF, video, audio, images, PowerPoint, Word or Excel.' });
    const len = +req.headers['content-length'] || 0;
    if (len > MAX) return res.status(413).json({ error: `The file is larger than ${Math.round(MAX / 1048576)} MB` });
    const name = crypto.randomBytes(16).toString('hex') + ext, file = path.join(UPLOADS, name), out = fs.createWriteStream(file);
    let size = 0, failed = false;
    const fail = (code, msg) => { if (failed) return; failed = true; out.destroy(); fs.unlink(file, () => { }); if (!res.headersSent) res.status(code).json({ error: msg }); };
    req.on('data', c => { size += c.length; if (size > MAX) { fail(413, `The file is larger than ${Math.round(MAX / 1048576)} MB`); req.destroy(); } });
    req.on('aborted', () => fail(400, 'Upload stopped'));
    out.on('error', () => fail(500, 'Could not save the file (disk full?)'));
    out.on('finish', () => {
      if (failed) return;
      if (!size) { fs.unlink(file, () => { }); return res.status(400).json({ error: 'Empty file' }); }
      db.prepare('INSERT INTO files VALUES (?,?,?,?,?,?)').run(name, req.user.id, size, type, String(req.headers['x-file-name'] || '').slice(0, 120), Date.now());
      res.json({ url: '/files/' + name, size, type });
    });
    req.pipe(out);
  });
  // Delete a file: the person who uploaded it, or a trainer / the main login.
  app.delete('/api/files/:name', auth, (req, res) => {
    const n = String(req.params.name); if (!/^[a-f0-9]{32}\.[a-z0-9]+$/.test(n)) return res.sendStatus(404);
    const row = db.prepare('SELECT * FROM files WHERE name = ?').get(n);
    if (!(trainer(req.user) || (row && row.user_id === req.user.id))) return res.status(403).json({ error: 'Only the trainer or the uploader can delete this file' });
    fs.unlink(path.join(UPLOADS, n), () => { }); db.prepare('DELETE FROM files WHERE name = ?').run(n);
    res.json({ ok: true });
  });
  // Lesson progress: { userId: { lessonId: date } }, written only here.
  app.post('/api/learn/done', auth, (req, res) => {
    const lesson = String(req.body.lesson || '').slice(0, 40); if (!lesson) return res.status(400).json({ error: 'No lesson' });
    const all = getKV('learn', {}) || {}, mine = all[req.user.id] = all[req.user.id] || {};
    if (req.body.done === false) delete mine[lesson]; else mine[lesson] = new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
    putKV('learn', all, req.user.id); res.json({ ok: true });
  });
  return { trainer };
};
