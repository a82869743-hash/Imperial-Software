/* Messaging: alerts to the right person (bell in the app, phone notification, WhatsApp), WhatsApp sign-in codes,
   and messages to clients. WhatsApp runs in test mode (messages kept in an outbox the main login can read) until
   WA_TOKEN and WA_PHONE_ID are set; then it sends through the WhatsApp Business (Meta Cloud) API. */
const crypto = require('crypto');
const webpush = require('web-push');

module.exports = function messaging(ctx) {
  const { app, db, auth, getKV, addNotifs, hasFeat, userPages, userDivs, canSee, todayStr, startSession, T } = ctx;
  const WA_LIVE = !!(process.env.WA_TOKEN && process.env.WA_PHONE_ID);
  const waReal = () => WA_LIVE || !!(ctx.wa && ctx.wa.linked() && !ctx.wa.SIM); // messages really reach phones
  const WA_API = `https://graph.facebook.com/${process.env.WA_API_VERSION || 'v20.0'}/${process.env.WA_PHONE_ID}/messages`;
  const TPL = { alert: process.env.WA_TPL_ALERT || 'imperial_alert', otp: process.env.WA_TPL_OTP || 'imperial_otp', doc: process.env.WA_TPL_DOC || 'imperial_document', followup: process.env.WA_TPL_FOLLOWUP || 'imperial_followup' };

  db.exec(`
    CREATE TABLE IF NOT EXISTS alerts_sent (key TEXT PRIMARY KEY, at INTEGER);
    CREATE TABLE IF NOT EXISTS wa_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, to_phone TEXT, to_name TEXT, user_id TEXT, kind TEXT, text TEXT,
      doc TEXT, status TEXT, send_after INTEGER, provider_id TEXT, error TEXT);
    CREATE TABLE IF NOT EXISTS mail_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, mailbox TEXT, to_addr TEXT, subject TEXT, body TEXT, attach TEXT, status TEXT, error TEXT);
    CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, user_id TEXT, sub TEXT, at INTEGER);
    CREATE TABLE IF NOT EXISTS prefs (user_id TEXT PRIMARY KEY, json TEXT);
    CREATE TABLE IF NOT EXISTS otp (user_id TEXT PRIMARY KEY, hash TEXT, expires INTEGER, tries INTEGER, sent INTEGER, n INTEGER);
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);`);

  /* ---------- Phone notifications (web push) ---------- */
  let vapid = { publicKey: process.env.VAPID_PUBLIC, privateKey: process.env.VAPID_PRIVATE };
  if (!vapid.publicKey) {
    const row = db.prepare("SELECT v FROM meta WHERE k = 'vapid'").get();
    if (row) vapid = JSON.parse(row.v); else { vapid = webpush.generateVAPIDKeys(); db.prepare("INSERT INTO meta VALUES ('vapid', ?)").run(JSON.stringify(vapid)); }
  }
  webpush.setVapidDetails('mailto:' + (process.env.ADMIN_EMAIL || 'admin@imperial.local'), vapid.publicKey, vapid.privateKey);
  app.get('/api/push/key', auth, (req, res) => res.json({ key: vapid.publicKey }));
  app.post('/api/push/subscribe', auth, (req, res) => {
    const s = req.body.sub; if (!s || !s.endpoint || !/^https:\/\//.test(s.endpoint)) return res.status(400).json({ error: 'Bad subscription' });
    db.prepare('INSERT INTO push_subs VALUES (?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, sub = excluded.sub').run(s.endpoint, req.user.id, JSON.stringify(s), Date.now());
    res.json({ ok: true });
  });
  app.post('/api/push/unsubscribe', auth, (req, res) => { db.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').run(String(req.body.endpoint || ''), req.user.id); res.json({ ok: true }); });
  function push(userId, title, body, url) {
    db.prepare('SELECT * FROM push_subs WHERE user_id = ?').all(userId).forEach(r => {
      webpush.sendNotification(JSON.parse(r.sub), JSON.stringify({ title, body, url: url || '/' }), { TTL: 86400 })
        .catch(e => { if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(r.endpoint); });
    });
  }

  /* ---------- WhatsApp ---------- */
  const waNumber = p => { const d = String(p || '').replace(/\D/g, ''); if (!d) return ''; return d.length === 10 ? '91' + d : d.replace(/^0+/, ''); };
  async function waSend(row) {
    if (!WA_LIVE) return gatewaySend(row);
    const kind = row.kind === 'otp' ? 'otp' : row.doc ? 'doc' : 'alert';
    const lang = { code: process.env.WA_TPL_LANG || 'en' };
    // Follow-up agent: free text when the client wrote to us in the last 24 hours (WhatsApp's service window), else the follow-up template.
    const open24 = row.kind === 'agent' && db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'wa_inbox'").get() && db.prepare('SELECT 1 FROM wa_inbox WHERE phone = ? AND at > ?').get(row.to_phone, Date.now() - 23.5 * 36e5);
    const template = row.kind === 'agent' ? { name: TPL.followup, language: lang, components: [{ type: 'body', parameters: [{ type: 'text', text: row.text.replace(/\s*\n\s*/g, ' ').slice(0, 1000) }] }] } : kind === 'otp'
      ? { name: TPL.otp, language: lang, components: [{ type: 'body', parameters: [{ type: 'text', text: row.text }] }, { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: row.text }] }] }
      : kind === 'doc'
        ? { name: TPL.doc, language: lang, components: [{ type: 'header', parameters: [{ type: 'document', document: { link: row.doc, filename: row.doc.split('/').pop() } }] }, { type: 'body', parameters: [{ type: 'text', text: row.text.slice(0, 1000) }] }] }
        : { name: TPL.alert, language: lang, components: [{ type: 'body', parameters: [{ type: 'text', text: row.text.replace(/\s*\n\s*/g, ' ').slice(0, 1000) }] }] };
    try {
      const r = await fetch(WA_API, { method: 'POST', headers: { Authorization: 'Bearer ' + process.env.WA_TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(open24 ? { messaging_product: 'whatsapp', to: row.to_phone, type: 'text', text: { body: row.text.slice(0, 4000) } } : { messaging_product: 'whatsapp', to: row.to_phone, type: 'template', template }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((d.error && d.error.message) || 'HTTP ' + r.status);
      db.prepare("UPDATE wa_outbox SET status = 'sent', provider_id = ? WHERE id = ?").run(((d.messages || [])[0] || {}).id || '', row.id);
    } catch (e) { db.prepare("UPDATE wa_outbox SET status = 'failed', error = ? WHERE id = ?").run(String(e.message).slice(0, 300), row.id); }
  }
  // The company phone linked by QR (wagateway.js). Not linked yet: test mode; linked before but offline: waits.
  async function gatewaySend(row) {
    const gw = ctx.wa;
    if (!gw || !gw.linkedBefore()) { db.prepare("UPDATE wa_outbox SET status = 'test' WHERE id = ?").run(row.id); return; }
    if (!gw.linked()) { db.prepare("UPDATE wa_outbox SET status = 'waiting for link' WHERE id = ?").run(row.id); return; }
    const toClient = !row.user_id && row.kind !== 'otp';
    const queue = row.kind === 'reply' ? 'reply' : row.kind === 'campaign' ? 'bulk' : 'high';
    db.prepare("UPDATE wa_outbox SET status = 'sending' WHERE id = ?").run(row.id);
    try {
      const r = await gw.send({ to: row.to_phone, text: row.text, queue, marketing: toClient && queue !== 'reply', doc: row.doc || null });
      db.prepare("UPDATE wa_outbox SET status = 'sent', provider_id = ? WHERE id = ?").run(r.id || '', row.id);
    } catch (e) {
      db.prepare('UPDATE wa_outbox SET status = ?, error = ? WHERE id = ?').run(e.code === 503 ? 'waiting for link' : e.retryTomorrow ? 'limit reached' : 'failed', String(e.message).slice(0, 300), row.id);
    }
  }
  // When the phone links again, messages from the last day go out (sign-in codes only if under 5 minutes old).
  if (ctx.wa) ctx.wa.onLinked(() => db.prepare("SELECT * FROM wa_outbox WHERE status = 'waiting for link' AND at > ? ORDER BY id").all(Date.now() - 864e5)
    .forEach(r => { if (r.kind === 'otp' && Date.now() - r.at > 5 * 60e3) return db.prepare("UPDATE wa_outbox SET status = 'expired' WHERE id = ?").run(r.id); gatewaySend(r); }));
  function queueWA({ phone, name, userId, kind, text, doc, status = 'queued', sendAfter = 0 }) {
    const to = waNumber(phone); if (!to) return null;
    const info = db.prepare('INSERT INTO wa_outbox (at,to_phone,to_name,user_id,kind,text,doc,status,send_after) VALUES (?,?,?,?,?,?,?,?,?)').run(Date.now(), to, name || '', userId || '', kind, text, doc || '', status, sendAfter);
    const row = db.prepare('SELECT * FROM wa_outbox WHERE id = ?').get(info.lastInsertRowid);
    if (status === 'queued') waSend(row);
    return row.id;
  }
  function queueMail({ mailbox, div, to, subject, body, attach }) {
    if (!to) return null;
    if (!mailbox && ctx.mailboxFor) mailbox = ctx.mailboxFor(div);
    const id = db.prepare("INSERT INTO mail_outbox (at,mailbox,to_addr,subject,body,attach,status) VALUES (?,?,?,?,?,?, 'queued')").run(Date.now(), mailbox || '', to, subject, body, attach || '').lastInsertRowid;
    if (ctx.sendMail) ctx.sendMail(id); else db.prepare("UPDATE mail_outbox SET status = 'test' WHERE id = ?").run(id);
    return id;
  }

  /* ---------- Who gets an alert ---------- */
  const users = () => db.prepare('SELECT * FROM users WHERE active = 1').all();
  const prefsOf = id => { const r = db.prepare('SELECT json FROM prefs WHERE user_id = ?').get(id); return r ? JSON.parse(r.json) : {}; };
  // People who use `module` (or have `feat`) and can see company `div`. Main logins only when nobody else matches.
  function recipients({ module, feat, div, key = 'workorders', names = [] }) {
    const ok = u => (!module || userPages(u).includes('*') || userPages(u).includes(module)) && (!feat || hasFeat(u, feat)) && (!div || !userDivs(u).length || canSee(userDivs(u), key, div));
    const all = users(), staff = all.filter(u => u.role !== 'Super Admin' && ok(u));
    const named = all.filter(u => names.some(n => n && u.name.split(' ')[0].toLowerCase() === String(n).split(' ')[0].toLowerCase()));
    const list = staff.length ? staff : all.filter(u => u.role === 'Super Admin' && !u.simple);
    return [...new Map([...list, ...named].map(u => [u.id, u])).values()];
  }
  const byName = n => users().filter(u => u.name.split(' ')[0].toLowerCase() === String(n || '').split(' ')[0].toLowerCase());
  const istHour = () => new Date(Date.now() + 5.5 * 36e5).getUTCHours();
  const next8am = () => { const d = new Date(Date.now() + 5.5 * 36e5); if (d.getUTCHours() >= 8) d.setUTCDate(d.getUTCDate() + 1); d.setUTCHours(8, 0, 0, 0); return d.getTime() - 5.5 * 36e5; };

  /* One alert: bell + phone notification + WhatsApp, once per key. */
  function alert({ key, type, to, msg, vars = {}, urgent = false, link = '/' }) {
    if (key) { if (db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get(key)) return; db.prepare('INSERT INTO alerts_sent VALUES (?,?)').run(key, Date.now()); }
    const bells = [];
    to.forEach(u => {
      const lang = u.lang || 'en', text = T(lang, msg, vars), p = prefsOf(u.id);
      bells.push({ to: u.id, text, link });
      push(u.id, urgent ? '⚠ Imperial' : 'Imperial', text, link);
      if (!u.phone) return;
      if (!urgent && p.wa && p.wa[type] === false) return;
      const quiet = !urgent && (istHour() >= 21 || istHour() < 8);
      queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: type, text, status: !urgent && p.digest ? 'digest' : quiet ? 'held' : 'queued', sendAfter: quiet ? next8am() : 0 });
    });
    addNotifs(bells);
  }
  ctx.alert = alert; ctx.recipients = recipients; ctx.queueWA = queueWA; ctx.queueMail = queueMail;

  /* ---------- Events from saved data ---------- */
  const byId = (l, k = 'id') => new Map((Array.isArray(l) ? l : []).map(x => [x && x[k], x]));
  const prodName = id => (getKV('products', []).find(p => p.id === id) || {}).name || '';
  const money = (a, c) => (c === 'USD' ? '$' : '₹') + Math.round(+a || 0).toLocaleString('en-IN');
  function onDataChange(key, before, after) {
    if (!Array.isArray(after) || !Array.isArray(before) || (ctx.QUIET && ctx.QUIET.until > Date.now())) return; // the first save of a list and demo data are not news
    const old = byId(before, key === 'inventory' ? 'code' : 'id');
    after.forEach(r => {
      if (!r) return;
      const o = old.get(key === 'inventory' ? r.code : r.id), isNew = !o;
      if (key === 'orders' && isNew) alert({ key: 'order:' + r.id, type: 'order', msg: 'order_new', vars: { id: r.id, client: r.client, qty: r.qty, unit: r.unit, product: prodName(r.productId), value: money(r.qty * r.rate, r.currency) }, to: [...recipients({ module: 'workorders', div: r.div }), ...recipients({ module: 'payments', div: r.div })], link: '/#orders' });
      if (key === 'payments' && o && o.status !== 'Received' && r.status === 'Received') alert({ key: 'paid:' + r.id, type: 'payment', msg: 'payment_received', vars: { order: r.order, client: r.client, amount: money(r.amount, r.currency) }, to: [...recipients({ module: 'workorders', div: r.div }), ...recipients({ module: 'orders', div: r.div })], link: '/#payments' });
      if (key === 'workorders') {
        if (isNew && !ctx.approvals) alert({ key: 'wo:' + r.id, type: 'approval', msg: 'wo_new', vars: { id: r.id, client: r.client }, to: recipients({ feat: 'approveWO', div: r.div }), urgent: true, link: '/#approvals' });
        if (r.dispatchedOn && !(o && o.dispatchedOn)) alert({ key: 'disp:' + r.id, type: 'dispatch', msg: 'dispatched', vars: { id: r.id, client: r.client, qty: r.qty, unit: r.unit }, to: [...recipients({ module: 'orders', div: r.div }), ...recipients({ module: 'invoices', div: r.div })], link: '/#workorders/' + r.id });
      }
      if (key === 'pos' && isNew && r.status === 'Awaiting approval' && !ctx.approvals) alert({ key: 'po:' + r.id, type: 'approval', msg: 'po_new', vars: { id: r.id, code: r.code, qty: r.qty, unit: r.unit, by: r.by || '' }, to: recipients({ feat: 'approvePO', div: r.div }), urgent: true, link: '/#approvals' });
      if (key === 'leaves' && isNew && r.status === 'Pending' && !ctx.approvals) alert({ key: 'leave:' + r.id, type: 'approval', msg: 'leave_new', vars: { from: r.from, to: r.to, name: (users().find(u => u.id === r.user) || {}).name || '' }, to: recipients({ feat: 'approveLeave' }), link: '/#approvals' });
      if (key === 'vendors' && isNew && !r.approved && !ctx.approvals) alert({ key: 'vendor:' + r.id, type: 'approval', msg: 'vendor_new', vars: { name: r.name }, to: recipients({ feat: 'approveVendor' }), link: '/#approvals' });
      if (key === 'inventory' && o && o.qty >= o.min && r.qty < r.min) alert({ key: `low:${r.code}:${todayStr()}`, type: 'stock', msg: 'low_stock', vars: { name: r.name, code: r.code, qty: r.qty, unit: r.unit, min: r.min }, to: recipients({ module: 'procurement', div: r.div, key: 'inventory' }), urgent: r.qty <= 0, link: '/#inventory' });
      if (key === 'sampleReqs') sampleEvent(r, o);
    });
  }
  function sampleEvent(r, o) {
    const v = { id: r.id, client: r.client, qty: r.qty, unit: r.unit, product: prodName(r.productId), needBy: r.needBy, by: r.by, formula: r.formula || '(lab to choose)' };
    const was = o && o.status;
    if (!o && !ctx.approvals) alert({ key: 'sr:new:' + r.id, type: 'sample', msg: 'sample_new', vars: v, to: recipients({ feat: 'approveSample', key: 'sampleReqs', div: r.div }), urgent: true, link: '/#sampling' });
    if (r.status === was) return;
    const asker = byName(r.by);
    if (r.status === 'Approved') {
      alert({ key: 'sr:ok:' + r.id, type: 'sample', msg: 'sample_approved_prod', vars: { ...v, approver: r.approvedBy }, to: recipients({ feat: 'recipes', module: 'workorders', key: 'sampleReqs', div: r.div }), urgent: true, link: '/#sampling' });
      alert({ key: 'sr:ok2:' + r.id, type: 'sample', msg: 'sample_approved_mkt', vars: { ...v, approver: r.approvedBy }, to: asker, link: '/#sampling' });
    }
    if (r.status === 'Rejected') alert({ key: 'sr:no:' + r.id, type: 'sample', msg: 'sample_rejected', vars: { ...v, reason: r.reason || '', approver: r.rejectedBy || '' }, to: asker, link: '/#sampling' });
    if (r.status === 'Prepared') alert({ key: 'sr:prep:' + r.id, type: 'sample', msg: 'sample_ready', vars: { ...v, batch: r.batchNo || '' }, to: asker, link: '/#sampling' });
    if (r.status === 'Sent' && !(o && o.docketSent)) {
      const prod = getKV('products', []).find(p => p.id === r.productId) || {};
      const cv = { client: r.client, product: prod.alias || prod.name || '', courier: r.courier || '', docket: r.docket || '', id: r.id };
      if (r.phone) queueWA({ phone: r.phone, name: r.client, kind: 'client_sample', text: T('en', 'client_sample_sent', cv) });
      if (r.email) queueMail({ div: r.div, to: r.email, subject: T('en', 'client_sample_subject', cv), body: T('en', 'client_sample_sent', cv) });
    }
    if (r.status === 'Feedback') alert({ key: 'sr:fb:' + r.id, type: 'sample', msg: 'sample_feedback', vars: { ...v, feedback: r.feedback || '' }, to: recipients({ feat: 'approveSample', key: 'sampleReqs', div: r.div }), link: '/#sampling' });
  }

  /* ---------- Time-based checks, every 10 minutes ---------- */
  function daily() {
    const d = todayStr(), h = istHour();
    // Quiet-hour messages go out after 8 am; morning summaries at 9.
    db.prepare("SELECT * FROM wa_outbox WHERE status = 'held' AND send_after <= ?").all(Date.now()).forEach(r => { db.prepare("UPDATE wa_outbox SET status = 'queued' WHERE id = ?").run(r.id); waSend(r); });
    if (h < 9) return;
    const dg = db.prepare("SELECT * FROM wa_outbox WHERE status = 'digest'").all(), per = {};
    dg.forEach(r => (per[r.user_id] = per[r.user_id] || []).push(r));
    Object.values(per).forEach(rs => { const u = users().find(x => x.id === rs[0].user_id); db.prepare(`UPDATE wa_outbox SET status = 'in summary' WHERE id IN (${rs.map(r => r.id).join(',')})`).run(); if (u) queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'summary', text: T(u.lang || 'en', 'summary', { n: rs.length }) + '\n' + rs.map(r => '• ' + r.text).join('\n') }); });
    if (db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get('daily:' + d)) return;
    db.prepare('INSERT INTO alerts_sent VALUES (?,?)').run('daily:' + d, Date.now());
    const pays = getKV('payments', []), inv = getKV('inventory', []), srs = getKV('sampleReqs', []), machines = getKV('machines', []), invoices = getKV('invoices', []);
    // One message per person, covering every company they look after.
    const perUser = (items, module, key, send) => {
      if (!items.length) return;
      users().filter(u => u.role !== 'Super Admin' && (userPages(u).includes('*') || userPages(u).includes(module))).forEach(u => {
        const mine = items.filter(x => !x.div || !userDivs(u).length || canSee(userDivs(u), key, x.div));
        if (mine.length) send(u, mine);
      });
    };
    const inr = p => p.currency === 'USD' ? p.amount * 84 : p.amount;
    perUser(pays.filter(p => p.status === 'Pending' && p.due && p.due < d), 'payments', 'payments', (u, l) => alert({ type: 'payment', msg: 'payments_overdue', urgent: true, to: [u], link: '/#payments',
      vars: { n: l.length, total: money(l.reduce((a, p) => a + inr(p), 0)), oldest: [...l].sort((a, b) => a.due.localeCompare(b.due))[0].client } }));
    perUser(inv.filter(i => i.qty < i.min), 'procurement', 'inventory', (u, l) => alert({ type: 'stock', msg: 'low_stock_summary', to: [u], link: '/#inventory', vars: { n: l.length, list: l.slice(0, 6).map(i => i.name).join(', ') + (l.length > 6 ? '…' : '') } }));
    perUser(machines.filter(m => m.last && m.every && new Date(m.last).getTime() + m.every * 864e5 - Date.parse(d) <= 3 * 864e5), 'machines', 'machines', (u, l) => alert({ type: 'machine', msg: 'machines_due', to: [u], link: '/#machines', vars: { n: l.length, list: l.map(m => m.name).join(', ') } }));
    perUser(invoices.filter(v => v.status !== 'Cancelled' && v.gstin && !(v.einv && v.einv.irn) && v.date && v.date < d), 'invoices', 'invoices', (u, l) => alert({ type: 'einvoice', msg: 'einvoice_pending', to: [u], link: '/#invoices', vars: { n: l.length } }));
    srs.filter(r => ['Waiting approval', 'Approved', 'Prepared'].includes(r.status) && r.needBy && r.needBy <= addDay(d, 1)).forEach(r => {
      const holder = r.status === 'Waiting approval' ? recipients({ feat: 'approveSample', div: r.div, key: 'sampleReqs' }) : r.status === 'Approved' ? recipients({ feat: 'recipes', module: 'workorders', div: r.div, key: 'sampleReqs' }) : byName(r.by);
      alert({ key: `srlate:${r.id}:${d}`, type: 'sample', msg: r.needBy < d ? 'sample_late' : 'sample_due', urgent: r.needBy < d, vars: { id: r.id, client: r.client, needBy: r.needBy, status: r.status }, to: holder, link: '/#sampling' });
    });
    srs.filter(r => r.status === 'Sent' && r.sentOn && r.sentOn <= addDay(d, -7)).forEach(r => alert({ key: 'srfollow:' + r.id, type: 'sample', msg: 'sample_followup', vars: { id: r.id, client: r.client }, to: byName(r.by), link: '/#sampling' }));
  }
  const addDay = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  setInterval(() => { try { daily(); } catch (e) { console.error('daily alerts', e); } }, 10 * 60e3).unref();
  setTimeout(() => { try { daily(); } catch (e) { console.error('daily alerts', e); } }, 20e3).unref();

  /* ---------- Sign in with a WhatsApp code ---------- */
  const otpHash = (uid, code) => crypto.createHash('sha256').update(uid + ':' + code + ':' + vapid.privateKey).digest('hex');
  const mask = p => String(p || '').replace(/\D/g, '').replace(/^(\d*)(\d{3})$/, (m, a, b) => '•'.repeat(Math.max(0, a.length - 2)) + a.slice(-2) + b).slice(-10);
  app.post('/api/otp/request', (req, res) => {
    const u = ctx.findLogin(String(req.body.login || ''));
    if (!u || !u.phone) return res.status(400).json({ error: 'No WhatsApp number on this login. Sign in with your password, or ask the admin to add your number.' });
    const row = db.prepare('SELECT * FROM otp WHERE user_id = ?').get(u.id), now = Date.now();
    if (row && now - row.sent < 30e3) return res.status(429).json({ error: 'Wait 30 seconds before asking for a new code' });
    if (row && row.n >= 5 && now - row.sent < 3600e3) return res.status(429).json({ error: 'Too many codes. Try again in an hour or use your password.' });
    const code = String(crypto.randomInt(100000, 1000000)), n = row && now - row.sent < 3600e3 ? row.n + 1 : 1;
    db.prepare('INSERT INTO otp VALUES (?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET hash = excluded.hash, expires = excluded.expires, tries = 0, sent = excluded.sent, n = excluded.n').run(u.id, otpHash(u.id, code), now + 5 * 60e3, 0, now, n);
    queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'otp', text: code });
    if (!waReal()) console.log(`[test mode] WhatsApp sign-in code for ${u.name}: ${code}`);
    res.json({ ok: true, to: mask(u.phone), test: !waReal() });
  });
  app.post('/api/otp/verify', (req, res) => {
    const u = ctx.findLogin(String(req.body.login || '')), code = String(req.body.code || '').replace(/\D/g, '');
    const row = u && db.prepare('SELECT * FROM otp WHERE user_id = ?').get(u.id);
    if (!row || row.expires < Date.now()) return res.status(400).json({ error: 'The code has expired. Ask for a new one.' });
    if (row.tries >= 5) return res.status(429).json({ error: 'Too many wrong codes. Ask for a new one.' });
    if (row.hash !== otpHash(u.id, code)) { db.prepare('UPDATE otp SET tries = tries + 1 WHERE user_id = ?').run(u.id); return res.status(400).json({ error: 'Wrong code. Check the WhatsApp message and try again.' }); }
    db.prepare('DELETE FROM otp WHERE user_id = ?').run(u.id);
    startSession(req, res, u);
    res.json({ ok: true });
  });

  /* ---------- E-invoice to the client: WhatsApp document + mail ---------- */
  db.exec('CREATE TABLE IF NOT EXISTS doc_links (token TEXT PRIMARY KEY, file TEXT, expires INTEGER)');
  // A private link WhatsApp can fetch the PDF from (30 days).
  app.get('/d/:token', (req, res) => {
    const r = db.prepare('SELECT * FROM doc_links WHERE token = ? AND expires > ?').get(String(req.params.token), Date.now());
    if (!r) return res.sendStatus(404);
    res.sendFile(require('path').join(ctx.UPLOADS, r.file), { headers: { 'Cache-Control': 'private, max-age=3600' } }, e => e && res.sendStatus(404));
  });
  app.post('/api/einvoice/send', auth, (req, res) => {
    if (!ctx.canWrite(req.user, 'invoices')) return res.status(403).json({ error: 'This login cannot send invoices' });
    const list = getKV('invoices', []), v = list.find(x => x.id === req.body.no);
    if (!v || !v.einv || !v.einv.file) return res.status(400).json({ error: 'Upload the e-invoice first' });
    if (userDivs(req.user).length && !canSee(userDivs(req.user), 'invoices', v.div)) return res.status(403).json({ error: 'Not your company' });
    const phone = String(req.body.phone || '').trim(), email = String(req.body.email || '').trim();
    if (!phone && !email) return res.status(400).json({ error: 'Enter the client WhatsApp number or email' });
    const file = v.einv.file.replace(/^\/files\//, '');
    if (!/^[a-f0-9]{32}\.[a-z0-9]+$/.test(file)) return res.status(400).json({ error: 'Bad file' });
    const token = crypto.randomBytes(18).toString('base64url');
    db.prepare('INSERT INTO doc_links VALUES (?,?,?)').run(token, file, Date.now() + 30 * 864e5);
    const base = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
    const co = ((getKV('settings', {}).companies || {})[v.div] || {}).legal || (getKV('divisions', []).find(d => d.id === v.div) || {}).name || 'Imperial Group';
    const vars = { client: v.client, no: v.id, date: v.date, amount: money(v.total, v.currency), irn: v.einv.irn || '', company: co };
    const text = T('en', 'client_einvoice', vars);
    const wa = phone ? queueWA({ phone, name: v.client, kind: 'einvoice', text, doc: base + '/d/' + token }) : null;
    const mail = email ? queueMail({ div: v.div, to: email, subject: T('en', 'client_einvoice_subject', vars), body: text, attach: '/files/' + file }) : null;
    v.einv.sent = { at: new Date().toISOString(), by: req.user.name, phone: phone || '', email: email || '', wa: wa ? 'queued' : '', mail: mail ? 'queued' : '' };
    ctx.putKV('invoices', list, req.user.id);
    res.json({ ok: true, sent: v.einv.sent });
  });

  /* ---------- Settings for my alerts; outbox for the main login ---------- */
  app.get('/api/prefs', auth, (req, res) => res.json({ ...prefsOf(req.user.id), push: !!db.prepare('SELECT 1 FROM push_subs WHERE user_id = ?').get(req.user.id), waLive: waReal() }));
  app.post('/api/prefs', auth, (req, res) => {
    const b = req.body || {}, wa = {};
    Object.entries(b.wa || {}).forEach(([k, v]) => { if (/^[a-z]{2,20}$/.test(k)) wa[k] = !!v; });
    db.prepare('INSERT INTO prefs VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json').run(req.user.id, JSON.stringify({ wa, digest: !!b.digest }));
    res.json({ ok: true });
  });
  app.get('/api/outbox', auth, (req, res) => {
    if (req.user.role !== 'Super Admin') return res.status(403).json({ error: 'Super Admin only' });
    res.json({ live: waReal(), wa: db.prepare('SELECT * FROM wa_outbox ORDER BY id DESC LIMIT 150').all().map(r => r.kind === 'otp' && waReal() ? { ...r, text: '••••••' } : r), mail: db.prepare('SELECT * FROM mail_outbox ORDER BY id DESC LIMIT 100').all() });
  });

  return { onDataChange, alert, recipients, queueWA, queueMail, daily };
};
