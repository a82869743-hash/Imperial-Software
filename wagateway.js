/* WhatsApp gateway: the company phone linked as a "linked device" by QR (Baileys 7), like WhatsApp Web. Same
   protections as the GK AutoHerb, O3 and GOC gateways.
   Incoming: only 1-to-1 chats; groups, status, broadcasts and newsletters are ignored. WhatsApp's new @lid ids are
   turned back into phone numbers. Messages typed by staff on the phone (fromMe) are passed on as from_me so the reply
   bot steps back; echoes of our own sends are skipped.
   Outgoing: three queues. reply (bot answers, always first), high (alerts, approvals, follow-ups), bulk (campaigns).
   Fixed limits (not changeable by settings, so the number is never pushed harder by mistake): replies 1.2–2.5 s apart,
   at most 40 a day per number; marketing (bulk and client follow-ups) 3 minutes apart per number, 5 a day per number,
   1 bulk a day per number, 30 an hour in total; bulk 45–120 s apart, a 5–12 minute break every 6–10 messages, and no
   bulk between 9 pm and 9 am.
   On top, every message passes baileys-antiban: warm-up of a new number, rate limiter, health score with auto-pause,
   ban recovery, WhatsApp's "reachout timelock" and delivery tracking. Replies to someone who just wrote go straight
   through; alerts wait only when the account itself is in danger; campaigns wait whenever the risk is not low.
   Connection health: reconnects wait longer each time (5 s → 5 min), and disconnect storms, repeated QR re-links and
   restart loops pause campaigns. Before sending: "typing…" for a human-like time, and a check the number is on
   WhatsApp. Copies of sent messages are kept 3 days so a phone that could not decrypt one can ask for it again.
   Not used on purpose: typo injection, invisible characters, device spoofing and proxy rotation (a changing device on
   a linked business phone is itself a red flag).
   WA_GATEWAY=simulate runs without a phone (for tests): sends are recorded, incoming messages come from a test endpoint. */
const fs = require('fs'), path = require('path');

module.exports = function gateway(ctx) {
  const { app, db, auth } = ctx;
  const SIM = process.env.WA_GATEWAY === 'simulate';
  const FAST = +process.env.WA_FAST || 1; // tests: divide every delay by this
  const DATA = ctx.DATA_DIR || path.join(__dirname, 'data');
  const AUTH_DIR = path.join(DATA, 'wa-auth');
  const ms = (a, b) => Math.round((a + Math.random() * (b - a)) / FAST);
  const sleep = t => new Promise(r => setTimeout(r, t));
  const digits = p => String(p || '').replace(/\D/g, '');
  const num = p => { const d = digits(p); return d.length === 10 ? '91' + d : d.replace(/^0+/, ''); };
  const istHour = () => new Date(Date.now() + 5.5 * 36e5).getUTCHours();
  const quiet = () => { const h = istHour(); return h >= 21 || h < 9; };

  db.exec(`CREATE TABLE IF NOT EXISTS wa_sendlog (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, phone TEXT, queue TEXT, marketing INTEGER, msg_id TEXT, text TEXT);
    CREATE INDEX IF NOT EXISTS wa_sendlog_phone ON wa_sendlog(phone, at);
    CREATE TABLE IF NOT EXISTS wa_sent (id TEXT PRIMARY KEY, at INTEGER, msg TEXT);`);

  /* ---------- Anti-ban (baileys-antiban), as in the GK / O3 / GOC gateways ---------- */
  let antiban = null;
  if (!SIM) {
    try {
      const { AntiBan } = require('baileys-antiban');
      antiban = new AntiBan({ preset: 'conservative', autoPauseAt: 'high', warmupDays: 3, day1Limit: 60, persist: path.join(DATA, 'wa-antiban.json'), logging: false,
        onAtRisk: s => { console.warn(`[whatsapp] ban risk ${String(s.risk).toUpperCase()}: campaigns paused. ${s.recommendation || ''}`); if (ctx.ownerAlert) ctx.ownerAlert(`⚠ WhatsApp: ban risk ${s.risk}. Campaigns are paused by themselves. ${s.recommendation || ''}`, 'wa-risk:' + new Date().toISOString().slice(0, 13)); } });
    } catch (e) { console.error('[whatsapp] baileys-antiban not available:', e.message); }
  }
  const DANGER = /^(Health risk|Ban recovery)/;
  const ab = (f, ...a) => { try { return antiban && antiban[f] && antiban[f](...a); } catch (e) { return undefined; } };
  function antibanSummary() {
    if (!antiban) return null;
    try { const s = antiban.getStats(); return { risk: s.health && s.health.risk, score: s.health && s.health.score, reasons: (s.health && s.health.reasons) || [], recommendation: s.health && s.health.recommendation, warmup: s.warmUp, allowed: s.messagesAllowed, held: s.messagesBlocked, recovery: s.banRecovery ? { phase: s.banRecovery.phase } : null, timelocked: !!(antiban.timelock.getState && antiban.timelock.getState().isActive) }; }
    catch (e) { return { error: e.message }; }
  }

  /* ---------- Connection health: disconnect storms, re-links, restart loops ---------- */
  const HFILE = path.join(DATA, 'wa-health.json'), health = { disconnects: [], relinks: [], restarts: [] };
  try { Object.assign(health, JSON.parse(fs.readFileSync(HFILE, 'utf8'))); } catch (e) { /* first run */ }
  const saveHealth = () => { const cut = Date.now() - 864e5; for (const k of Object.keys(health)) health[k] = (health[k] || []).filter(t => t > cut).slice(-50); try { fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(HFILE, JSON.stringify(health), { mode: 0o600 }); } catch (e) { /* ignore */ } };
  if (!SIM) { health.restarts.push(Date.now()); saveHealth(); }
  const RULES = { disconnects: [10 * 60e3, 3, 5, n => `${n} disconnects in 10 min`], relinks: [864e5, 2, 3, n => `phone re-linked ${n} times today`], restarts: [5 * 60e3, 2, 3, n => `server restarted ${n} times in 5 min`] };
  function connectionRisk() {
    const now = Date.now(); let level = 'low'; const signals = [];
    for (const [k, [win, med, high, label]] of Object.entries(RULES)) {
      const n = (health[k] || []).filter(t => now - t < win).length;
      if (n >= high) { level = 'high'; signals.push(label(n)); } else if (n >= med) { if (level === 'low') level = 'medium'; signals.push(label(n)); }
    }
    return { level, signals, recommendation: level === 'high' ? 'Connection is unstable: campaigns and reminders are paused. Check the company phone has internet and stays linked; avoid scanning the QR again and again.' : level === 'medium' ? 'Connection is a little unstable: campaigns wait until it settles.' : 'Connection is stable.' };
  }

  /* ---------- Copies of sent messages (for "waiting for this message" re-send requests) ---------- */
  const sentSave = (id, msg) => { if (!id || !msg) return; try { db.prepare('INSERT OR REPLACE INTO wa_sent VALUES (?,?,?)').run(id, Date.now(), JSON.stringify(msg)); db.prepare('DELETE FROM wa_sent WHERE at < ?').run(Date.now() - 3 * 864e5); } catch (e) { /* ignore */ } };
  const sentGet = id => { try { const r = db.prepare('SELECT msg FROM wa_sent WHERE id = ?').get(id); return r ? JSON.parse(r.msg) : undefined; } catch (e) { return undefined; } };

  /* ---------- Connection ---------- */
  const st = { state: 'stopped', qr: '', me: null, error: '', since: Date.now() };
  let sock = null, starting = false, wantRunning = false, B = null, attempts = 0, reTimer = null, nextAt = 0;
  // A phone finished linking at some point (a QR on screen alone also writes creds.json, without "me").
  const linkedBefore = () => { if (SIM) return true; try { const c = JSON.parse(fs.readFileSync(path.join(AUTH_DIR, 'creds.json'), 'utf8')); return !!(c.me && c.me.id); } catch (e) { return false; } };
  const linked = () => st.state === 'linked';
  const listeners = { incoming: [], linked: [] };
  function reconnect(reason) {
    clearTimeout(reTimer);
    const base = Math.min(300e3, 5000 * 2 ** attempts), wait = Math.round(base * (0.8 + Math.random() * 0.4));
    attempts++; nextAt = Date.now() + wait;
    set('connecting', `Reconnecting in ${Math.round(wait / 1000)} s (${reason})`);
    reTimer = setTimeout(() => { nextAt = 0; start().catch(e => { set('stopped', e.message); reconnect('start failed'); }); }, wait);
  }
  async function start() {
    if (starting || (sock && st.state !== 'stopped' && st.state !== 'logged_out')) return;
    wantRunning = true; starting = true;
    try {
      if (SIM) { sock = { sim: true }; set('linked'); st.me = { id: '919000000001', name: 'Imperial (simulated)' }; return; }
      B = B || await import('@whiskeysockets/baileys');
      const makeWASocket = B.default || B.makeWASocket;
      fs.mkdirSync(AUTH_DIR, { recursive: true });
      const { state, saveCreds } = await B.useMultiFileAuthState(AUTH_DIR);
      let version; try { version = (await B.fetchLatestBaileysVersion()).version; } catch (e) { /* built-in version */ }
      const opts = { auth: state, printQRInTerminal: false, logger: require('pino')({ level: 'silent' }), browser: ['Imperial ERP', 'Chrome', '1.0'], markOnlineOnConnect: false, syncFullHistory: false, getMessage: async key => sentGet(key.id), ...(version ? { version } : {}) };
      if (process.env.WA_PROXY) { try { const { HttpsProxyAgent } = require('https-proxy-agent'); opts.agent = opts.fetchAgent = new HttpsProxyAgent(process.env.WA_PROXY); } catch (e) { console.error('WA_PROXY set but https-proxy-agent missing'); } }
      const s = sock = makeWASocket(opts);
      s.ev.on('creds.update', saveCreds);
      s.ev.on('connection.update', u => {
        if (u.qr) { if (!st.qr) { health.relinks.push(Date.now()); saveHealth(); } st.qr = u.qr; set('qr'); }
        // WhatsApp's "reachout timelock": new chats are blocked for a while; known chats may still be answered
        if (u.reachoutTimeLock && antiban) { try { antiban.timelock.onTimelockUpdate({ isActive: u.reachoutTimeLock.isActive, timeEnforcementEnds: u.reachoutTimeLock.timeEnforcementEnds, enforcementType: u.reachoutTimeLock.enforcementType }); } catch (e) { /* ignore */ } }
        if (u.connection === 'open') {
          attempts = 0; nextAt = 0; st.qr = ''; const id = (s.user && s.user.id) || '';
          st.me = { id: digits(id.split(':')[0].split('@')[0]), name: (s.user && s.user.name) || '' };
          ab('onReconnect');
          set('linked'); listeners.linked.forEach(f => { try { f(); } catch (e) { console.error(e); } });
          pump();
        }
        if (u.connection === 'close') {
          const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output ? u.lastDisconnect.error.output.statusCode : 0;
          if (sock === s) sock = null;
          ab('onDisconnect', code || 'unknown');
          if (code === (B.DisconnectReason || {}).loggedOut || code === 401) { fs.rmSync(AUTH_DIR, { recursive: true, force: true }); st.me = null; st.qr = ''; set('logged_out', 'The phone unlinked this device. Link again with the QR.'); return; }
          if (!linkedBefore() && st.state === 'qr' && code !== 515) { wantRunning = false; st.qr = ''; set('stopped', 'The QR expired before it was scanned. Click Link WhatsApp for a new one.'); return; }
          // 515 = WhatsApp asks for a restart right after the QR is scanned: normal, not a health problem.
          if (code !== 515) { health.disconnects.push(Date.now()); saveHealth(); }
          if (wantRunning) { if (code === 515) setTimeout(() => start().catch(e => set('stopped', e.message)), 1500); else reconnect(code ? 'code ' + code : 'closed'); }
        }
      });
      // Anti-ban signals: delivery ticks, 463 "reachout" errors, retry spirals
      s.ev.on('messages.update', ups => (ups || []).forEach(u => {
        try {
          const p = u && u.update && u.update.messageStubParameters; if (Array.isArray(p) && (p.includes(463) || p.includes('463'))) antiban && antiban.timelock.record463Error();
          antiban && antiban.retryTracker && antiban.retryTracker.onMessageUpdate(u);
          const stt = u && u.update && u.update.status; if (u && u.key && u.key.id && (stt === 3 || stt === 4)) ab('onDeliveryReceipt', u.key.id);
        } catch (e) { /* ignore */ }
      }));
      s.ev.on('messages.upsert', ({ messages, type }) => {
        (messages || []).forEach(m => { try { const j = m.key && m.key.remoteJid; if (!j || /@g\.us$|status@broadcast/.test(j)) return; antiban && antiban.timelock.registerKnownChat(j); if (!m.key.fromMe) ab('onIncomingMessage', j, textOf(m.message)); } catch (e) { /* ignore */ } });
        if (type === 'notify' || type === 'append') (messages || []).forEach(m => onMessage(m).catch(e => console.error('wa incoming', e.message)));
      });
      set('connecting');
    } catch (e) { sock = null; set('stopped', 'Could not start WhatsApp: ' + e.message); }
    finally { starting = false; }
  }
  function set(s, err = '') { st.state = s; st.error = err; st.since = Date.now(); }
  async function logout() {
    wantRunning = false; clearTimeout(reTimer);
    if (sock && !SIM) { try { await sock.logout(); } catch (e) { try { sock.end(); } catch (x) { /* ignore */ } } }
    sock = null; fs.rmSync(AUTH_DIR, { recursive: true, force: true }); st.me = null; st.qr = ''; set('stopped');
  }
  // Linked before: reconnect by itself after a restart.
  if (!process.env.WA_TOKEN && linkedBefore()) setTimeout(() => start().catch(() => { }), SIM ? 10 : 1500);
  process.once('SIGTERM', () => { try { antiban && antiban.destroy(); } catch (e) { /* ignore */ } });

  /* ---------- Incoming ---------- */
  const echoes = new Map(); // message id → time (our own sends)
  function isEcho(m, to, text) {
    const now = Date.now(); for (const [k, t] of echoes) if (now - t > 10 * 60e3) echoes.delete(k);
    if (m.key.id && echoes.has(m.key.id)) return true;
    return !!db.prepare('SELECT 1 FROM wa_sendlog WHERE phone = ? AND text = ? AND at > ?').get(to, text, now - 2 * 60e3);
  }
  const unwrap = msg => { let m = msg || {}; for (let i = 0; i < 3; i++) { const inner = (m.ephemeralMessage || m.viewOnceMessage || m.viewOnceMessageV2 || m.documentWithCaptionMessage || {}).message; if (!inner) break; m = inner; } return m; };
  function textOf(msg) { const m = unwrap(msg); return m.conversation || (m.extendedTextMessage && m.extendedTextMessage.text) || ''; }
  // Photos, PDFs and voice notes (payment screenshots, POs, owners' tasks): saved with the uploads, up to 10 MB.
  function mediaOf(msg) {
    const m = unwrap(msg);
    if (m.audioMessage) return { type: 'audio', caption: '', mime: m.audioMessage.mimetype || 'audio/ogg', size: +m.audioMessage.fileLength || 0 };
    if (m.imageMessage) return { type: 'image', caption: m.imageMessage.caption || '', mime: m.imageMessage.mimetype || 'image/jpeg', size: +m.imageMessage.fileLength || 0 };
    if (m.documentMessage && /pdf|image/.test(m.documentMessage.mimetype || '')) return { type: 'document', caption: m.documentMessage.caption || '', mime: m.documentMessage.mimetype, name: m.documentMessage.fileName || 'document', size: +m.documentMessage.fileLength || 0 };
    return null;
  }
  async function saveMedia(m, md) {
    if (!B || md.size > 10 * 1024 * 1024) return null;
    const buf = await B.downloadMediaMessage(m, 'buffer', {}, { logger: require('pino')({ level: 'silent' }), reuploadRequest: sock && sock.updateMediaMessage });
    const ext = /audio|ogg|opus/.test(md.mime) ? 'ogg' : /pdf/.test(md.mime) ? 'pdf' : /png/.test(md.mime) ? 'png' : /webp/.test(md.mime) ? 'webp' : 'jpg', file = require('crypto').randomBytes(16).toString('hex') + '.' + ext;
    fs.writeFileSync(path.join(ctx.UPLOADS, file), buf); return '/files/' + file;
  }
  async function onMessage(m) {
    if (!m || !m.key || !m.message) return;
    let jid = m.key.remoteJid || '';
    if (/@g\.us$|@broadcast$|^status@|@newsletter$/.test(jid)) return;
    // WhatsApp's newer @lid ids: back to the phone number
    if (/@lid$/.test(jid)) jid = m.key.remoteJidAlt || m.key.senderPn || m.key.participantPn || (sock && sock.signalRepository && sock.signalRepository.lidMapping ? await sock.signalRepository.lidMapping.getPNForLID(jid).catch(() => '') : '') || '';
    if (!/@s\.whatsapp\.net$/.test(jid)) return;
    const from = digits(jid.split('@')[0].split(':')[0]), text = textOf(m.message).trim();
    const md = !text && !m.key.fromMe ? mediaOf(m.message) : null;
    if (from && md) { const url = await saveMedia(m, md).catch(e => { console.error('wa media', e.message); return null; }); if (url) incoming({ from, name: m.pushName || '', text: md.caption, id: m.key.id || '', from_me: false, media: { type: md.type, url, name: md.name || '' } }); return; }
    if (!from || !text) return; // other media with no text is skipped
    if (m.key.fromMe && (sentGet(m.key.id) || isEcho(m, from, text))) return;
    incoming({ from, name: m.pushName || '', text, id: m.key.id || '', from_me: !!m.key.fromMe });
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
    if (job.queue === 'bulk' && quiet() && !SIM) { const d = new Date(Date.now() + 5.5 * 36e5); if (d.getUTCHours() >= 21) d.setUTCDate(d.getUTCDate() + 1); d.setUTCHours(9, 0, 0, 0); return d.getTime() - 5.5 * 36e5; }
    const last = db.prepare('SELECT MAX(at) t FROM wa_sendlog WHERE phone = ? AND marketing = 1').get(p).t || 0;
    if (now - last < 3 * 60e3 / FAST) return last + 3 * 60e3 / FAST;
    const hour = db.prepare('SELECT at FROM wa_sendlog WHERE marketing = 1 AND at > ? ORDER BY at LIMIT 1 OFFSET 29').get(now - 36e5);
    if (hour) return hour.at + 36e5 + 1000;
    return 0;
  }
  // baileys-antiban verdict: { ok, delay } or { ok: false, retry, reason }
  async function antibanCheck(job) {
    if (!antiban || job.queue === 'reply') return { ok: true, delay: 0 };
    let d; try { d = await antiban.beforeSend(job.to + '@s.whatsapp.net', job.text); } catch (e) { return { ok: true, delay: 0 }; }
    const risk = (d.health && d.health.risk) || 'low';
    if (job.marketing) {
      const c = connectionRisk();
      if (c.level !== 'low') return { ok: false, retry: 30 * 60e3, reason: `connection ${c.level}: ${c.signals.join(', ')}` };
      if (!d.allowed) return { ok: false, retry: Math.max(d.delayMs || 0, 10 * 60e3), reason: d.reason };
      if (risk !== 'low') return { ok: false, retry: 30 * 60e3, reason: 'ban risk ' + risk };
      return { ok: true, delay: d.delayMs || 0 };
    }
    if (!d.allowed && DANGER.test(d.reason || '')) return { ok: false, retry: Math.max(d.delayMs || 0, 5 * 60e3), reason: d.reason };
    return { ok: true, delay: d.allowed ? Math.min(d.delayMs || 0, 60e3) : 0 };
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
        const v = await antibanCheck(job);
        if (!v.ok || v.delay > 60e3) { // held back by anti-ban: put it back and look at other messages
          job.notBefore = Date.now() + (v.ok ? v.delay : v.retry); Q[job.queue].unshift(job);
          console.log(`[whatsapp] anti-ban hold ${job.queue} to ${job.to} for ${Math.round((job.notBefore - Date.now()) / 60e3)} min${v.reason ? ' (' + v.reason + ')' : ''}`);
          continue;
        }
        if (v.delay > 0) await sleep(v.delay / FAST);
        if (job.queue === 'reply') { const gap = ms(1200, 2500) - (Date.now() - lastReply); if (gap > 0) await sleep(gap); }
        try { const id = await deliver(job); ab('afterSend', job.to + '@s.whatsapp.net', job.text, id); job.resolve({ ok: true, id }); }
        catch (e) { ab('afterSendFailed', e.message); job.reject(Object.assign(e, { code: e.code || 500 })); }
        if (job.queue === 'reply') lastReply = Date.now();
        if (job.queue === 'bulk') { // next bulk 45–120 s later; every 6–10 messages a 5–12 minute break
          let gap = ms(45e3, 120e3);
          if (++bulkCount >= bulkBreakAt) { gap += ms(5 * 60e3, 12 * 60e3); bulkCount = 0; bulkBreakAt = 6 + Math.floor(Math.random() * 5); }
          nextBulk = Date.now() + gap;
        }
      }
    } finally { running = false; if (Q.reply.length + Q.high.length + Q.bulk.length && linked()) setTimeout(pump, Q.reply.length ? 1000 : 30000 / FAST); }
  }
  async function deliver(job) {
    let jid = job.to + '@s.whatsapp.net';
    let id = 'sim-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
    if (!SIM) {
      const found = await sock.onWhatsApp(jid).catch(() => null); // only numbers on WhatsApp come back
      if (found && !found.length) throw Object.assign(new Error('Number is not on WhatsApp'), { code: 404 });
      if (found && found[0] && found[0].jid) jid = found[0].jid;
      // "typing…": a quick human pace for replies, a little longer for other messages
      try { await sock.presenceSubscribe(jid); await sock.sendPresenceUpdate('composing', jid); } catch (e) { /* optional */ }
      await sleep(job.queue === 'reply' ? 700 + Math.min(3000, job.text.length * 15) + Math.random() * 700 : 1500 + Math.min(6000, job.text.length * 25) + Math.random() * 1500);
      try { await sock.sendPresenceUpdate('paused', jid); } catch (e) { /* optional */ }
      const content = job.doc ? { document: { url: job.doc }, mimetype: 'application/pdf', fileName: job.doc.split('/').pop().replace(/[^\w.-]/g, '') + (/\.pdf$/i.test(job.doc) ? '' : '.pdf'), caption: job.text } : { text: job.text };
      const r = await sock.sendMessage(jid, content); id = (r && r.key && r.key.id) || '';
      if (r && r.key) sentSave(r.key.id, r.message);
    }
    if (id) echoes.set(id, Date.now());
    db.prepare('INSERT INTO wa_sendlog (at,phone,queue,marketing,msg_id,text) VALUES (?,?,?,?,?,?)').run(Date.now(), job.to, job.queue, job.marketing ? 1 : 0, id, job.text);
    return id;
  }

  /* ---------- Screens ---------- */
  const mayLink = u => u.role === 'Super Admin' || (ctx.hasFeat && ctx.hasFeat(u, 'agent'));
  const pub = u => ({ mode: process.env.WA_TOKEN ? 'meta' : SIM ? 'simulate' : 'qr', state: st.state, error: st.error, qr: mayLink(u) ? st.qr : '', me: st.me, canLink: mayLink(u),
    queued: { reply: Q.reply.length, high: Q.high.length, bulk: Q.bulk.length }, linkedBefore: linkedBefore(), quietNow: quiet(),
    antiban: antibanSummary(), connection: { ...connectionRisk(), reconnectIn: nextAt ? Math.max(0, Math.round((nextAt - Date.now()) / 1000)) : null } });
  app.get('/api/wa/status', auth, (req, res) => res.json(pub(req.user)));
  app.post('/api/wa/link', auth, async (req, res) => {
    if (!mayLink(req.user)) return res.status(403).json({ error: 'Only the main login or the Marketing Head can link WhatsApp' });
    if (process.env.WA_TOKEN) return res.status(400).json({ error: 'WhatsApp Business API is set (WA_TOKEN); QR linking is not used' });
    attempts = 0; await start(); await sleep(SIM ? 20 : 2500); res.json(pub(req.user));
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

  ctx.wa = { send, linked, linkedBefore, status: () => ({ ...st }), onIncoming: f => listeners.incoming.push(f), onLinked: f => listeners.linked.push(f), start, logout, num, SIM, antibanSummary, connectionRisk };
  return ctx.wa;
};
