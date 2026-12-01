/* WhatsApp gateway: the company phone linked as a "linked device" by QR (Baileys), like WhatsApp Web.
   Incoming: only 1-to-1 text chats; groups, status, broadcasts and newsletters are ignored. Messages typed by staff on
   the phone (fromMe) are passed on as from_me so the reply bot steps back; echoes of our own sends are skipped.
   Outgoing: three queues. reply (bot answers, always first), high (sign-in codes, alerts, follow-ups), bulk (campaigns).
   Limits: replies 1.2–2.5 s apart with "typing…" first, at most 40 a day per number; marketing (bulk and client
   follow-ups) 3 minutes apart per number, 5 a day per number, 1 bulk a day per number, 30 an hour in total; bulk 45–120 s
   apart with a 5–12 minute break every 6–10 messages. Not linked: sends fail with code 503.
   WA_GATEWAY=simulate runs without a phone (for tests): sends are recorded, incoming messages come from a test endpoint. */
const fs = require('fs'), path = require('path');

module.exports = function gateway(ctx) {
  const { app, db, auth } = ctx;
  const SIM = process.env.WA_GATEWAY === 'simulate';
  const FAST = +process.env.WA_FAST || 1; // tests: divide every delay by this
  const AUTH_DIR = path.join(ctx.DATA_DIR || path.join(__dirname, 'data'), 'wa-auth');
  const ms = (a, b) => Math.round((a + Math.random() * (b - a)) / FAST);
  const sleep = t => new Promise(r => setTimeout(r, t));
  const digits = p => String(p || '').replace(/\D/g, '');
  const num = p => { const d = digits(p); return d.length === 10 ? '91' + d : d.replace(/^0+/, ''); };

  db.exec(`CREATE TABLE IF NOT EXISTS wa_sendlog (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, phone TEXT, queue TEXT, marketing INTEGER, msg_id TEXT, text TEXT);
    CREATE INDEX IF NOT EXISTS wa_sendlog_phone ON wa_sendlog(phone, at);`);

  /* ---------- Connection ---------- */
  const st = { state: 'stopped', qr: '', me: null, error: '', since: Date.now() };
  let sock = null, starting = false, retry = 0, wantRunning = false, Bmod = null;
  // A phone finished linking at some point (a QR on screen alone also writes creds.json, without "me").
  const linkedBefore = () => { if (SIM) return true; try { const c = JSON.parse(fs.readFileSync(path.join(AUTH_DIR, 'creds.json'), 'utf8')); return !!(c.me && c.me.id); } catch (e) { return false; } };
  const linked = () => st.state === 'linked';
  const listeners = { incoming: [], linked: [] };
  async function start() {
    if (starting || (sock && st.state !== 'stopped' && st.state !== 'logged_out')) return;
    wantRunning = true; starting = true;
    try {
      if (SIM) { sock = { sim: true }; set('linked'); st.me = { id: '919000000001', name: 'Imperial (simulated)' }; return; }
      const B = require('@whiskeysockets/baileys'), makeWASocket = B.default || B.makeWASocket; Bmod = B;
      fs.mkdirSync(AUTH_DIR, { recursive: true });
      const { state, saveCreds } = await B.useMultiFileAuthState(AUTH_DIR);
      let version; try { version = (await B.fetchLatestBaileysVersion()).version; } catch (e) { /* use the built-in version */ }
      const opts = { auth: state, printQRInTerminal: false, logger: require('pino')({ level: 'silent' }), browser: ['Imperial ERP', 'Chrome', '1.0'], markOnlineOnConnect: false, syncFullHistory: false, ...(version ? { version } : {}) };
      if (process.env.WA_PROXY) { try { const { HttpsProxyAgent } = require('https-proxy-agent'); opts.agent = opts.fetchAgent = new HttpsProxyAgent(process.env.WA_PROXY); } catch (e) { console.error('WA_PROXY set but https-proxy-agent missing'); } }
      sock = makeWASocket(opts);
      sock.ev.on('creds.update', saveCreds);
      sock.ev.on('connection.update', u => {
        if (u.qr) { st.qr = u.qr; set('qr'); }
        if (u.connection === 'open') {
          retry = 0; st.qr = ''; const id = (sock.user && sock.user.id) || '';
          st.me = { id: digits(id.split(':')[0].split('@')[0]), name: (sock.user && sock.user.name) || '' };
          set('linked'); listeners.linked.forEach(f => { try { f(); } catch (e) { console.error(e); } });
        }
        if (u.connection === 'close') {
          const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output ? u.lastDisconnect.error.output.statusCode : 0;
          sock = null;
          if (code === (B.DisconnectReason || {}).loggedOut || code === 401) { fs.rmSync(AUTH_DIR, { recursive: true, force: true }); st.me = null; st.qr = ''; set('logged_out', 'The phone unlinked this device. Link again with the QR.'); return; }
          if (!linkedBefore() && st.state === 'qr' && code !== 515) { wantRunning = false; st.qr = ''; set('stopped', 'The QR expired before it was scanned. Click Link WhatsApp for a new one.'); return; }
          // 515 = WhatsApp asks for a restart right after the QR is scanned; anything else: reconnect.
          set('connecting', code ? 'Connection closed (' + code + '), reconnecting' : 'Reconnecting');
          if (wantRunning) setTimeout(() => start().catch(e => set('stopped', e.message)), Math.min(60e3, 2000 * 2 ** retry++));
        }
      });
      sock.ev.on('messages.upsert', ({ messages, type }) => { if (type === 'notify' || type === 'append') (messages || []).forEach(onMessage); });
      set('connecting');
    } catch (e) { sock = null; set('stopped', 'Could not start WhatsApp: ' + e.message); }
    finally { starting = false; }
  }
  function set(s, err = '') { st.state = s; st.error = err; st.since = Date.now(); }
  async function logout() {
    wantRunning = false;
    if (sock && !SIM) { try { await sock.logout(); } catch (e) { try { sock.end(); } catch (x) {} } }
    sock = null; fs.rmSync(AUTH_DIR, { recursive: true, force: true }); st.me = null; st.qr = ''; set('stopped');
  }
  // Linked before: reconnect by itself after a restart.
  if (!process.env.WA_TOKEN && linkedBefore()) setTimeout(() => start().catch(() => {}), SIM ? 10 : 1500);

  /* ---------- Incoming ---------- */
  const echoes = new Map(); // message id → time (our own sends)
  function isEcho(m, to, text) {
    const now = Date.now(); for (const [k, t] of echoes) if (now - t > 10 * 60e3) echoes.delete(k);
    if (m.key.id && echoes.has(m.key.id)) return true;
    return !!db.prepare("SELECT 1 FROM wa_sendlog WHERE phone = ? AND text = ? AND at > ?").get(to, text, now - 2 * 60e3);
  }
  function textOf(msg) {
    let m = msg || {}; for (let i = 0; i < 3; i++) { const inner = (m.ephemeralMessage || m.viewOnceMessage || m.viewOnceMessageV2 || m.documentWithCaptionMessage || {}).message; if (!inner) break; m = inner; }
    return m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) || '';
  }
  // Photos and PDFs (payment screenshots, POs): saved with the uploads, up to 10 MB.
  function mediaOf(msg) {
    let m = msg || {}; for (let i = 0; i < 3; i++) { const inner = (m.ephemeralMessage || m.viewOnceMessage || m.viewOnceMessageV2 || m.documentWithCaptionMessage || {}).message; if (!inner) break; m = inner; }
    if (m.audioMessage) return { type: 'audio', caption: '', mime: m.audioMessage.mimetype || 'audio/ogg', size: +m.audioMessage.fileLength || 0 };
    if (m.imageMessage) return { type: 'image', caption: m.imageMessage.caption || '', mime: m.imageMessage.mimetype || 'image/jpeg', size: +m.imageMessage.fileLength || 0 };
    if (m.documentMessage && /pdf|image/.test(m.documentMessage.mimetype || '')) return { type: 'document', caption: m.documentMessage.caption || '', mime: m.documentMessage.mimetype, name: m.documentMessage.fileName || 'document', size: +m.documentMessage.fileLength || 0 };
    return null;
  }
  async function saveMedia(m, md) {
    if (!Bmod || md.size > 10 * 1024 * 1024) return null;
    const buf = await Bmod.downloadMediaMessage(m, 'buffer', {}, { logger: require('pino')({ level: 'silent' }), reuploadRequest: sock && sock.updateMediaMessage });
    const ext = /audio|ogg|opus/.test(md.mime) ? 'ogg' : /pdf/.test(md.mime) ? 'pdf' : /png/.test(md.mime) ? 'png' : /webp/.test(md.mime) ? 'webp' : 'jpg', file = require('crypto').randomBytes(16).toString('hex') + '.' + ext;
    fs.writeFileSync(path.join(ctx.UPLOADS, file), buf); return '/files/' + file;
  }
  function onMessage(m) {
    try {
      if (!m || !m.key || !m.message) return;
      let jid = m.key.remoteJid || '';
      if (/@g\.us$|@broadcast$|^status@|@newsletter$/.test(jid)) return;
      if (/@lid$/.test(jid)) jid = m.key.senderPn || m.key.remoteJidAlt || m.key.participantPn || '';
      if (!/@s\.whatsapp\.net$/.test(jid)) return;
      const from = digits(jid.split('@')[0].split(':')[0]), text = textOf(m.message).trim();
      const md = !text && !m.key.fromMe ? mediaOf(m.message) : null;
      if (from && md) { saveMedia(m, md).then(url => url && incoming({ from, name: m.pushName || '', text: md.caption, id: m.key.id || '', from_me: false, media: { type: md.type, url, name: md.name || '' } })).catch(e => console.error('wa media', e.message)); return; }
      if (!from || !text) return; // other media with no text is skipped
      if (m.key.fromMe && isEcho(m, from, text)) return;
      incoming({ from, name: m.pushName || '', text, id: m.key.id || '', from_me: !!m.key.fromMe });
    } catch (e) { console.error('wa incoming', e.message); }
  }
  const incoming = msg => listeners.incoming.forEach(f => Promise.resolve(f(msg)).catch(e => console.error('wa bot', e)));

  /* ---------- Outgoing queues ---------- */
  const Q = { reply: [], high: [], bulk: [] };
  let running = false, lastReply = 0, bulkCount = 0, bulkBreakAt = 6 + Math.floor(Math.random() * 5), nextBulk = 0;
  const count = (phone, since, where = '') => db.prepare(`SELECT COUNT(*) n FROM wa_sendlog WHERE phone = ? AND at > ? ${where}`).get(phone, since).n;
  const dayStart = () => { const d = new Date(Date.now() + 5.5 * 36e5); d.setUTCHours(0, 0, 0, 0); return d.getTime() - 5.5 * 36e5; };
  // When may this message go? 0 = now, a time = wait, -1 = not today (daily limit).
  function allowedAt(job) {
    const now = Date.now(), p = job.to;
    if (job.queue === 'reply') return count(p, dayStart(), "AND queue = 'reply'") >= 40 ? -1 : 0;
    if (!job.marketing) return 0;
    if (count(p, dayStart(), 'AND marketing = 1') >= 5) return -1;
    if (job.queue === 'bulk' && count(p, dayStart(), "AND queue = 'bulk'") >= 1) return -1;
    const last = db.prepare('SELECT MAX(at) t FROM wa_sendlog WHERE phone = ? AND marketing = 1').get(p).t || 0;
    if (now - last < 3 * 60e3 / FAST) return last + 3 * 60e3 / FAST;
    const hour = db.prepare('SELECT at FROM wa_sendlog WHERE marketing = 1 AND at > ? ORDER BY at LIMIT 1 OFFSET 29').get(now - 36e5);
    if (hour) return hour.at + 36e5 + 1000;
    return 0;
  }
  function send({ to, text, queue = 'high', marketing = false, doc = null }) {
    return new Promise((resolve, reject) => {
      const p = num(to); if (!p) return reject(Object.assign(new Error('No number'), { code: 400 }));
      if (!linked()) return reject(Object.assign(new Error('WhatsApp is not linked'), { code: 503 }));
      Q[queue] = Q[queue] || []; Q[queue].push({ to: p, text: String(text || ''), queue, marketing: marketing || queue === 'bulk', doc, resolve, reject, notBefore: 0 });
      pump();
    });
  }
  async function pump() {
    if (running) return; running = true;
    try {
      for (;;) {
        if (!linked()) { ['reply', 'high', 'bulk'].forEach(k => Q[k].splice(0).forEach(j => j.reject(Object.assign(new Error('WhatsApp is not linked'), { code: 503 })))); break; }
        const now = Date.now();
        let job = null, wait = Infinity;
        for (const k of ['reply', 'high', 'bulk']) {
          for (let i = 0; i < Q[k].length; i++) {
            const j = Q[k][i];
            if (k === 'bulk') { // bulk: one at a time, spaced, with breaks
              if (now < Math.max(j.notBefore, nextBulk)) { wait = Math.min(wait, Math.max(j.notBefore, nextBulk) - now); break; }
            } else if (now < j.notBefore) { wait = Math.min(wait, j.notBefore - now); continue; }
            const at = allowedAt(j);
            if (at === -1) { Q[k].splice(i--, 1); j.reject(Object.assign(new Error('Daily limit for this number reached'), { code: 429, retryTomorrow: true })); continue; }
            if (at > now) { j.notBefore = at; wait = Math.min(wait, at - now); if (k === 'bulk') break; continue; }
            job = j; Q[k].splice(i, 1); break;
          }
          if (job) break;
        }
        if (!job) { if (wait === Infinity) break; await sleep(Math.min(wait, 30e3)); continue; }
        if (job.queue === 'reply') { const gap = ms(1200, 2500) - (Date.now() - lastReply); if (gap > 0) await sleep(gap); }
        try { const id = await deliver(job); job.resolve({ ok: true, id }); }
        catch (e) { job.reject(Object.assign(e, { code: e.code || 500 })); }
        if (job.queue === 'reply') lastReply = Date.now();
        if (job.queue === 'bulk') { // next bulk 45–120 s later; every 6–10 messages a 5–12 minute break
          let gap = ms(45e3, 120e3);
          if (++bulkCount >= bulkBreakAt) { gap += ms(5 * 60e3, 12 * 60e3); bulkCount = 0; bulkBreakAt = 6 + Math.floor(Math.random() * 5); }
          nextBulk = Date.now() + gap;
        }
      }
    } finally { running = false; if (Q.reply.length + Q.high.length + Q.bulk.length && linked()) setTimeout(pump, 1000); }
  }
  async function deliver(job) {
    const jid = job.to + '@s.whatsapp.net';
    let id = 'sim-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    if (!SIM) {
      try { await sock.presenceSubscribe(jid); await sock.sendPresenceUpdate('composing', jid); await sleep(ms(800, 1800)); await sock.sendPresenceUpdate('paused', jid); } catch (e) { /* typing is optional */ }
      const content = job.doc ? { document: { url: job.doc }, mimetype: 'application/pdf', fileName: job.doc.split('/').pop().replace(/[^\w.-]/g, '') + (/\.pdf$/i.test(job.doc) ? '' : '.pdf'), caption: job.text } : { text: job.text };
      const r = await sock.sendMessage(jid, content); id = (r && r.key && r.key.id) || '';
    }
    if (id) echoes.set(id, Date.now());
    db.prepare('INSERT INTO wa_sendlog (at,phone,queue,marketing,msg_id,text) VALUES (?,?,?,?,?,?)').run(Date.now(), job.to, job.queue, job.marketing ? 1 : 0, id, job.text);
    return id;
  }

  /* ---------- Screens ---------- */
  const mayLink = u => u.role === 'Super Admin' || (ctx.hasFeat && ctx.hasFeat(u, 'agent'));
  const pub = u => ({ mode: process.env.WA_TOKEN ? 'meta' : SIM ? 'simulate' : 'qr', state: st.state, error: st.error, qr: mayLink(u) ? st.qr : '', me: st.me, canLink: mayLink(u),
    queued: { reply: Q.reply.length, high: Q.high.length, bulk: Q.bulk.length }, linkedBefore: linkedBefore() });
  app.get('/api/wa/status', auth, (req, res) => res.json(pub(req.user)));
  app.post('/api/wa/link', auth, async (req, res) => {
    if (!mayLink(req.user)) return res.status(403).json({ error: 'Only the main login or the Marketing Head can link WhatsApp' });
    if (process.env.WA_TOKEN) return res.status(400).json({ error: 'WhatsApp Business API is set (WA_TOKEN); QR linking is not used' });
    await start(); await sleep(SIM ? 20 : 2500); res.json(pub(req.user));
  });
  app.post('/api/wa/unlink', auth, async (req, res) => {
    if (!mayLink(req.user)) return res.sendStatus(403);
    await logout(); res.json(pub(req.user));
  });
  // Tests without a phone: a message as if a client (or staff on the phone) wrote it.
  app.post('/api/wa/sim-incoming', auth, (req, res) => {
    if (!SIM || req.user.role !== 'Super Admin') return res.sendStatus(403);
    const b = req.body || {}; incoming({ from: num(b.from), name: b.name || '', text: String(b.text || ''), id: b.id || 'simin-' + Date.now() + Math.random(), from_me: !!b.from_me, skipWait: !!b.skipWait, media: b.media && /^\/files\/[a-f0-9]{32}\.(jpg|png|pdf|webp|ogg)$/.test(b.media.url) ? { type: b.media.type === 'document' ? 'document' : b.media.type === 'audio' ? 'audio' : 'image', url: b.media.url, name: String(b.media.name || '') } : undefined });
    res.json({ ok: true });
  });

  ctx.wa = { send, linked, linkedBefore, status: () => ({ ...st }), onIncoming: f => listeners.incoming.push(f), onLinked: f => listeners.linked.push(f), start, logout, num, SIM };
  return ctx.wa;
};
