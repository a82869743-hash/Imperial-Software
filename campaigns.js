/* Marketing campaigns on WhatsApp: one message to many clients and leads, sent through the gateway's bulk queue
   (45–120 s apart, a 5–12 minute break every 6–10 messages, 1 campaign message a day per number, 5 a day per number in
   all, 30 an hour in total), only in office hours. {name} and {company} are filled in per person, and Groq can word
   each message slightly differently so it does not read like a broadcast. Numbers on the do-not-message list or the
   bot's never-reply list are skipped; a reply STOP adds the number to the do-not-message list. */
module.exports = function campaigns(ctx) {
  const { app, db, auth, getKV, putKV, userPages, userDivs, canSee } = ctx;
  const A = () => ctx.agent || {};
  const FAST = +process.env.WA_FAST || 1;
  const IST = 5.5 * 36e5;
  const num = p => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? '91' + d : d.replace(/^0+/, ''); };
  const last10 = p => String(p || '').replace(/\D/g, '').slice(-10);
  db.exec(`CREATE TABLE IF NOT EXISTS campaigns (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, text TEXT, vary INTEGER, stop_line INTEGER, div TEXT, by TEXT, created INTEGER, status TEXT, done INTEGER);
    CREATE TABLE IF NOT EXISTS campaign_rcpt (id INTEGER PRIMARY KEY AUTOINCREMENT, cid INTEGER, name TEXT, company TEXT, phone TEXT, status TEXT, note TEXT, at INTEGER, text TEXT, retry INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS campaign_rcpt_c ON campaign_rcpt(cid, status);`);
  // Teams saved before this page existed get it once.
  if (!db.prepare("SELECT 1 FROM meta WHERE k = 'page-campaigns'").get()) {
    const roles = getKV('roles', null);
    if (roles) { ['Marketing Head', 'Sales Executive'].forEach(r => { if (Array.isArray(roles[r]) && !roles[r].includes('campaigns')) roles[r].splice(3, 0, 'campaigns'); }); putKV('roles', roles, 'server'); }
    db.prepare("INSERT INTO meta VALUES ('page-campaigns', '1')").run();
  }
  const may = u => u.role === 'Super Admin' || userPages(u).includes('*') || userPages(u).includes('campaigns');
  const seesDiv = (u, d) => u.role === 'Super Admin' || !d || !userDivs(u).length || canSee(userDivs(u), 'leads', d);
  const blocked = p => {
    const s = ctx.bot ? ctx.bot.settings() : { blocklist: [] };
    return s.blocklist.some(x => last10(x) === last10(p)) || !!db.prepare('SELECT 1 FROM agent_optout WHERE who = ?').get(num(p));
  };

  /* ---------- People to choose from ---------- */
  app.get('/api/campaigns/contacts', auth, (req, res) => {
    if (!may(req.user)) return res.sendStatus(403);
    const out = new Map();
    const add = (type, r, company, person) => { const ph = r.whatsapp || r.phone; const p = num(ph); if (!p || p.length < 10 || out.has(p) || !seesDiv(req.user, r.div)) return;
      out.set(p, { phone: p, name: person || '', company: company || '', type, div: r.div || '', country: r.country || '', status: r.status || '', blocked: blocked(p) }); };
    (getKV('clients', []) || []).forEach(c => c && add('Client', c, c.name, c.person));
    (getKV('leads', []) || []).forEach(l => l && add('Lead', l, l.company, l.person));
    res.json([...out.values()]);
  });

  /* ---------- Text for one person ---------- */
  const fill = (t, r) => String(t).replace(/\{name\}/gi, (r.name || '').split(/\s+/)[0] || 'Sir/Madam').replace(/\{company\}/gi, r.company || 'your company');
  const STOP_LINE = '\n\nReply STOP if you do not want these messages.';
  async function wordFor(c, r) {
    const base = fill(c.text, r);
    if (!c.vary || !A().groq || !A().KEY || !A().KEY()) return base + (c.stop_line ? STOP_LINE : '');
    try {
      const o = await A().groq([{ role: 'system', content: 'Rewrite this WhatsApp business message so it reads naturally and slightly differently, as a person would type it. Keep the same meaning, language, every fact, number, product name and offer exactly. Do not add anything new, no links, no sign-off changes, at most one emoji. Reply with JSON only: {"text":"..."}' },
        { role: 'user', content: base }], 600);
      const t = String(o.text || '').trim();
      if (!t || t.length > base.length * 1.6 + 40 || (A().check && A().check(t, { base }))) return base + (c.stop_line ? STOP_LINE : '');
      return t + (c.stop_line ? STOP_LINE : '');
    } catch (e) { return base + (c.stop_line ? STOP_LINE : ''); }
  }

  /* ---------- Sending, one at a time through the bulk queue ---------- */
  const inHours = () => {
    if (process.env.AGENT_ANYTIME) return true;
    const c = A().cfg ? A().cfg() : { from: 10, to: 19, days: [1, 2, 3, 4, 5, 6] }, d = new Date(Date.now() + IST), h = d.getUTCHours() + d.getUTCMinutes() / 60, day = d.toISOString().slice(0, 10);
    const hol = getKV('holidays', []); const hs = Array.isArray(hol) ? hol : Object.values(hol || {}).flat();
    return c.days.includes(d.getUTCDay()) && h >= c.from && h < c.to && !hs.some(x => x && x.date === day);
  };
  let running = false;
  async function run() {
    if (running) return; running = true;
    try {
      for (;;) {
        const gw = ctx.wa, test = !gw || !gw.linkedBefore();
        if (!test && !gw.linked()) break; // waits for the phone
        if (!inHours() || (ctx.agentsStopped && ctx.agentsStopped())) break;
        const r = db.prepare(`SELECT r.*, c.text ctext, c.vary, c.stop_line, c.div cdiv FROM campaign_rcpt r JOIN campaigns c ON c.id = r.cid
          WHERE c.status = 'sending' AND (r.status = 'queued' OR (r.status = 'waiting' AND r.retry <= ?)) ORDER BY c.id, r.id LIMIT 1`).get(Date.now());
        if (!r) break;
        if (blocked(r.phone)) { mark(r, 'skipped', 'On the do-not-message list'); continue; }
        const text = await wordFor({ text: r.ctext, vary: r.vary, stop_line: r.stop_line }, r);
        db.prepare("UPDATE campaign_rcpt SET status = 'sending', text = ? WHERE id = ?").run(text, r.id);
        if (test) { ctx.queueWA({ phone: r.phone, name: r.company || r.name, kind: 'campaign', text }); mark(r, 'sent', 'Test mode: kept in the outbox'); await new Promise(x => setTimeout(x, 1500 / FAST)); continue; }
        const ob = db.prepare("INSERT INTO wa_outbox (at,to_phone,to_name,user_id,kind,text,doc,status,send_after) VALUES (?,?,?,'','campaign',?,'','sending',0)").run(Date.now(), r.phone, r.company || r.name, text).lastInsertRowid;
        try { const s = await gw.send({ to: r.phone, text, queue: 'bulk', marketing: true }); db.prepare("UPDATE wa_outbox SET status = 'sent', provider_id = ? WHERE id = ?").run(s.id || '', ob); mark(r, 'sent', ''); }
        catch (e) {
          db.prepare('UPDATE wa_outbox SET status = ?, error = ? WHERE id = ?').run(e.code === 503 ? 'waiting for link' : e.retryTomorrow ? 'limit reached' : 'failed', String(e.message).slice(0, 200), ob);
          if (e.retryTomorrow) { const t = new Date(Date.now() + IST); t.setUTCDate(t.getUTCDate() + 1); t.setUTCHours(10, 30, 0, 0); db.prepare("UPDATE campaign_rcpt SET status = 'waiting', note = ?, retry = ? WHERE id = ?").run('Daily limit for this number reached, tries again tomorrow', t.getTime() - IST, r.id); }
          else if (e.code === 503) { db.prepare("UPDATE campaign_rcpt SET status = 'queued' WHERE id = ?").run(r.id); break; }
          else mark(r, 'failed', e.message);
        }
      }
      db.prepare(`UPDATE campaigns SET status = 'done', done = ? WHERE status = 'sending' AND NOT EXISTS (SELECT 1 FROM campaign_rcpt r WHERE r.cid = campaigns.id AND r.status IN ('queued','waiting','sending'))`).run(Date.now());
    } catch (e) { console.error('campaigns', e); }
    finally { running = false; }
  }
  const mark = (r, status, note) => db.prepare('UPDATE campaign_rcpt SET status = ?, note = ?, at = ? WHERE id = ?').run(status, String(note || '').slice(0, 200), Date.now(), r.id);
  db.prepare("UPDATE campaign_rcpt SET status = 'queued' WHERE status = 'sending'").run(); // after a restart
  setInterval(() => run(), 60e3 / Math.min(FAST, 20)).unref();
  if (ctx.wa) ctx.wa.onLinked(() => setTimeout(run, 2000));
  ctx.campaignsRun = run;

  /* ---------- Screens ---------- */
  const counts = id => db.prepare('SELECT status, COUNT(*) n FROM campaign_rcpt WHERE cid = ? GROUP BY status').all(id).reduce((a, r) => (a[r.status] = r.n, a), {});
  app.get('/api/campaigns', auth, (req, res) => {
    if (!may(req.user)) return res.sendStatus(403);
    const gw = ctx.wa;
    res.json({ test: !gw || !gw.linkedBefore(), linked: !!(gw && gw.linked()), inHours: inHours(), groq: !!(A().KEY && A().KEY()),
      list: db.prepare('SELECT * FROM campaigns ORDER BY id DESC LIMIT 50').all().filter(c => seesDiv(req.user, c.div)).map(c => ({ ...c, counts: counts(c.id) })) });
  });
  app.get('/api/campaigns/:id', auth, (req, res) => {
    const c = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(+req.params.id);
    if (!may(req.user) || !c || !seesDiv(req.user, c.div)) return res.sendStatus(404);
    res.json({ ...c, counts: counts(c.id), rcpt: db.prepare('SELECT id, name, company, phone, status, note, at, text FROM campaign_rcpt WHERE cid = ? ORDER BY id').all(c.id) });
  });
  app.post('/api/campaigns/preview', auth, async (req, res) => {
    if (!may(req.user)) return res.sendStatus(403);
    const b = req.body || {}, r = b.sample || { name: 'Rakesh Shah', company: 'Demo Industries' };
    res.json({ text: await wordFor({ text: String(b.text || '').slice(0, 1000), vary: !!b.vary, stop_line: b.stop_line !== false }, r) });
  });
  app.post('/api/campaigns', auth, (req, res) => {
    if (!may(req.user)) return res.sendStatus(403);
    const b = req.body || {}, text = String(b.text || '').trim(), name = String(b.name || '').trim().slice(0, 80) || 'Campaign ' + new Date(Date.now() + IST).toISOString().slice(0, 10);
    if (text.length < 5) return res.status(400).json({ error: 'Write the message' });
    if (text.length > 1000) return res.status(400).json({ error: 'Keep the message under 1000 characters' });
    if (/\b(formula|recipe|composition)\b/i.test(text)) return res.status(400).json({ error: 'The message mentions a formula or recipe. Remove it.' });
    const seen = new Set(), list = (Array.isArray(b.recipients) ? b.recipients : []).map(r => ({ phone: num(r.phone), name: String(r.name || '').slice(0, 60), company: String(r.company || '').slice(0, 80) }))
      .filter(r => r.phone.length >= 10 && r.phone.length <= 15 && !seen.has(r.phone) && seen.add(r.phone));
    if (!list.length) return res.status(400).json({ error: 'Choose at least one person with a WhatsApp number' });
    if (list.length > 1000) return res.status(400).json({ error: 'At most 1000 people in one campaign' });
    const div = String(b.div || '').slice(0, 10);
    // Sales executives' campaigns wait for the Marketing Head (or the main login).
    const approver = req.user.role === 'Super Admin' || (ctx.hasFeat && ctx.hasFeat(req.user, 'agent'));
    const id = db.prepare('INSERT INTO campaigns (name,text,vary,stop_line,div,by,created,status) VALUES (?,?,?,?,?,?,?,?)').run(name, text, b.vary ? 1 : 0, b.stop_line === false ? 0 : 1, div, req.user.name, Date.now(), approver ? 'sending' : 'awaiting approval').lastInsertRowid;
    const ins = db.prepare("INSERT INTO campaign_rcpt (cid,name,company,phone,status,note) VALUES (?,?,?,?,?,?)");
    let skipped = 0;
    db.transaction(() => list.forEach(r => { const bl = blocked(r.phone); if (bl) skipped++; ins.run(id, r.name, r.company, r.phone, bl ? 'skipped' : 'queued', bl ? 'On the do-not-message list' : ''); }))();
    setTimeout(run, 100);
    if (!approver && ctx.approvals) setTimeout(ctx.approvals.sync, 50);
    res.json({ ok: true, id, total: list.length, skipped, approval: !approver });
  });
  app.post('/api/campaigns/:id/:action', auth, (req, res) => {
    const c = db.prepare('SELECT * FROM campaigns WHERE id = ?').get(+req.params.id);
    if (!may(req.user) || !c || !seesDiv(req.user, c.div)) return res.sendStatus(404);
    const a = req.params.action;
    if (a === 'pause' && c.status === 'sending') db.prepare("UPDATE campaigns SET status = 'paused' WHERE id = ?").run(c.id);
    else if (a === 'resume' && c.status === 'paused') { db.prepare("UPDATE campaigns SET status = 'sending' WHERE id = ?").run(c.id); setTimeout(run, 100); }
    else if (a === 'cancel' && ['sending', 'paused'].includes(c.status)) { db.prepare("UPDATE campaigns SET status = 'cancelled', done = ? WHERE id = ?").run(Date.now(), c.id); db.prepare("UPDATE campaign_rcpt SET status = 'cancelled' WHERE cid = ? AND status IN ('queued','waiting')").run(c.id); }
    else return res.status(400).json({ error: 'Not possible now (campaign is ' + c.status + ')' });
    res.json({ ok: true });
  });
};
