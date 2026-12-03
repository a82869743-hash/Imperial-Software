/* Outlook mail through Microsoft Graph. Each mailbox is linked to a company and to the logins allowed to use it.
   Incoming mail is sorted into Work and Other (spam, newsletters, unknown senders), and a reply always goes
   from the mailbox the mail came in on. Without MS_TENANT_ID / MS_CLIENT_ID / MS_CLIENT_SECRET it runs in
   test mode: sent mail waits in the outbox and sample mails can be loaded to try the filter. */
module.exports = function mail(ctx) {
  const { app, db, auth, getKV, userPages, userDivs, canSee } = ctx;
  const LIVE = !!(process.env.MS_TENANT_ID && process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET);
  db.exec(`CREATE TABLE IF NOT EXISTS mails (id TEXT PRIMARY KEY, mailbox TEXT, from_addr TEXT, from_name TEXT, to_addr TEXT, subject TEXT, preview TEXT, body TEXT,
      received TEXT, cat TEXT, reason TEXT, read INTEGER DEFAULT 0, conv TEXT);
    CREATE INDEX IF NOT EXISTS mails_box ON mails(mailbox, received);
    CREATE TABLE IF NOT EXISTS mail_rules (who TEXT PRIMARY KEY, cat TEXT, by TEXT, at INTEGER);
    CREATE TABLE IF NOT EXISTS mail_sync (mailbox TEXT PRIMARY KEY, last TEXT);`);
  try { db.exec('ALTER TABLE mails ADD COLUMN msgid TEXT'); } catch (e) { /* there already */ } // for threading replies from password-connected mailboxes

  /* ---------- Mailboxes and who may use them ---------- */
  const boxes = () => ((getKV('settings', {}) || {}).mailboxes || []).filter(b => b && /@/.test(b.address));
  const mayUse = (u, b) => (userPages(u).includes('*') || userPages(u).includes('mail')) && (!userDivs(u).length || !b.div || canSee(userDivs(u), 'inquiries', b.div)) && (!(b.users || []).length || b.users.includes(u.id) || u.role === 'Super Admin');
  const myBoxes = u => boxes().filter(b => mayUse(u, b));
  ctx.mailboxFor = div => (boxes().find(b => b.div === div && b.default) || boxes().find(b => b.div === div) || boxes()[0] || {}).address || '';

  /* ---------- Sorting: Work or Other ---------- */
  const SPAMMY_FROM = /no-?reply|newsletter|news@|marketing@|promo|offers?@|deals?@|notifications?@|mailer-daemon|bounce|info@.*(mail|campaign)/i;
  const SPAMMY_TEXT = /unsubscribe|\d+% off|\bsale\b|webinar|limited offer|special offer|deal of|lottery|winner|congratulations|newsletter|click here|free trial|seo services|crypto/i;
  const WORK_TEXT = /\b(inquiry|enquiry|rfq|quotation|quote|purchase order|p\.?o\.?\b|proforma|invoice|payment|remittance|coa|tds|msds|sds|sample|order|dispatch|delivery|requirement|price|rate|lc\b|shipment|container|consignment|specification)/i;
  function known() {
    const set = new Set(), add = e => { const m = String(e || '').toLowerCase().match(/[^@\s<]+@([^>\s]+)/); if (m) { set.add(m[0]); set.add('@' + m[1]); } };
    ['clients', 'leads', 'inquiries', 'vendors'].forEach(k => (getKV(k, []) || []).forEach(r => add(r && r.email)));
    ['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'rediffmail.com'].forEach(d => set.delete('@' + d)); // public domains: match the exact address only
    return set;
  }
  function classify(m, kn = known()) {
    const from = String(m.from_addr || '').toLowerCase(), dom = '@' + from.split('@')[1], text = (m.subject || '') + ' ' + (m.preview || '');
    const rule = db.prepare('SELECT cat FROM mail_rules WHERE who = ? OR who = ? ORDER BY length(who) DESC').get(from, dom);
    if (rule) return [rule.cat, rule.cat === 'work' ? 'You marked this sender as work' : 'You moved this sender to Other'];
    if (kn.has(from) || kn.has(dom)) return ['work', 'Known client, lead or vendor'];
    if (SPAMMY_FROM.test(from) || SPAMMY_TEXT.test(text)) return ['other', 'Looks like a newsletter or promotion'];
    if (WORK_TEXT.test(text)) return ['work', 'Work words in the subject'];
    return ['other', 'Unknown sender'];
  }
  function store(box, m) {
    const [cat, reason] = classify(m);
    const r = db.prepare('INSERT OR IGNORE INTO mails (id,mailbox,from_addr,from_name,to_addr,subject,preview,body,received,cat,reason,conv,msgid) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(m.id, box, m.from_addr, m.from_name, m.to_addr || box, m.subject || '(no subject)', m.preview || '', m.body || '', m.received, cat, reason, m.conv || '', m.msgid || '');
    if (r.changes && ctx.onMail) setImmediate(() => ctx.onMail(box, { ...m, cat })); // agents: bank alerts, client POs, remittances
  }

  /* ---------- Microsoft Graph ---------- */
  let tok = { v: '', exp: 0 };
  async function token() {
    if (tok.exp > Date.now() + 60e3) return tok.v;
    const r = await fetch(`https://login.microsoftonline.com/${process.env.MS_TENANT_ID}/oauth2/v2.0/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: process.env.MS_CLIENT_ID, client_secret: process.env.MS_CLIENT_SECRET, scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error_description || 'Microsoft sign-in failed');
    tok = { v: d.access_token, exp: Date.now() + d.expires_in * 1000 }; return tok.v;
  }
  const graph = async (path, opts = {}) => {
    const r = await fetch('https://graph.microsoft.com/v1.0' + path, { ...opts, headers: { Authorization: 'Bearer ' + await token(), 'Content-Type': 'application/json', ...(opts.headers || {}) } });
    if (r.status === 202 || r.status === 204) return {};
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error((d.error && d.error.message) || 'Graph ' + r.status); return d;
  };
  async function syncBox(b) {
    const last = (db.prepare('SELECT last FROM mail_sync WHERE mailbox = ?').get(b.address) || {}).last || new Date(Date.now() - 14 * 864e5).toISOString();
    // Inbox only: Outlook's Junk folder is never read.
    const d = await graph(`/users/${encodeURIComponent(b.address)}/mailFolders/inbox/messages?$top=50&$orderby=receivedDateTime desc&$filter=receivedDateTime gt ${last}&$select=id,subject,bodyPreview,body,from,toRecipients,receivedDateTime,conversationId,hasAttachments,inferenceClassification`);
    let newest = last;
    for (const x of (d.value || [])) {
      let extra = '';
      if (x.hasAttachments && ctx.pdfText && !db.prepare('SELECT 1 FROM mails WHERE id = ?').get(x.id)) {
        try {
          const at = await graph(`/users/${encodeURIComponent(b.address)}/messages/${x.id}/attachments?$select=name,contentType,size,contentBytes`);
          for (const a of (at.value || []).filter(a => /pdf/i.test(a.contentType || a.name) && a.contentBytes && a.size < 10 * 1024 * 1024).slice(0, 3)) {
            const t = await ctx.pdfText(Buffer.from(a.contentBytes, 'base64')); extra += `\n\n[Attachment: ${a.name}]\n` + (t || '(scanned PDF: no text to read)');
          }
        } catch (e) { console.error('mail attachments', e.message); }
      }
      store(b.address, { id: x.id, from_addr: ((x.from || {}).emailAddress || {}).address, from_name: ((x.from || {}).emailAddress || {}).name, to_addr: ((x.toRecipients || [])[0] || { emailAddress: {} }).emailAddress.address,
        subject: x.subject, preview: x.bodyPreview, body: ((x.body || {}).content || '') + extra.slice(0, 20000), received: x.receivedDateTime, conv: x.conversationId });
      if (x.receivedDateTime > newest) newest = x.receivedDateTime;
    }
    db.prepare('INSERT INTO mail_sync VALUES (?,?) ON CONFLICT(mailbox) DO UPDATE SET last = excluded.last').run(b.address, newest);
  }
  const acct = a => !!(ctx.mailAccounts && ctx.mailAccounts.get(a));
  ctx.mailSyncOne = a => ctx.mailAccounts ? ctx.mailAccounts.sync(a, store) : Promise.resolve(0);
  async function syncAll() {
    if (LIVE) for (const b of boxes().filter(b => !acct(b.address))) { try { await syncBox(b); } catch (e) { console.error('Mail sync', b.address, e.message); } }
    if (ctx.mailAccounts) for (const a of ctx.mailAccounts.list()) await ctx.mailSyncOne(a).catch(e => console.error('Mail sync', a, e.message));
  }
  setInterval(syncAll, 3 * 60e3).unref(); setTimeout(syncAll, 15e3).unref();

  const attachList = attach => { let list = []; try { list = String(attach || '').startsWith('[') ? JSON.parse(attach) : attach ? [{ p: attach, n: 'document.pdf' }] : []; } catch (e) { list = []; } return list.filter(a => /^\/files\/[a-f0-9]{32}\.pdf$/.test(a.p)); };
  async function send({ from, to, subject, body, replyTo, attach }) {
    if (acct(from)) {
      const orig = replyTo ? db.prepare('SELECT msgid FROM mails WHERE id = ?').get(String(replyTo)) : null;
      const co = (((getKV('settings', {}) || {}).companies || {})[(boxes().find(b => b.address === from) || {}).div] || {}).legal || '';
      return ctx.mailAccounts.send(from, { to, subject, body, inReplyTo: (orig && orig.msgid) || '', fromName: co, attachments: attachList(attach).map(a => ({ filename: a.n || 'document.pdf', path: require('path').join(ctx.UPLOADS, a.p.split('/').pop()) })) });
    }
    if (!LIVE) return 'test';
    if (replyTo) await graph(`/users/${encodeURIComponent(from)}/messages/${encodeURIComponent(replyTo)}/reply`, { method: 'POST', body: JSON.stringify({ comment: body }) });
    else {
      // attach: one path, or a JSON list of {p: path, n: file name}
      let list = []; try { list = String(attach || '').startsWith('[') ? JSON.parse(attach) : attach ? [{ p: attach, n: 'document.pdf' }] : []; } catch (e) { list = []; }
      const attachments = list.filter(a => /^\/files\/[a-f0-9]{32}\.pdf$/.test(a.p)).map(a => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: a.n || 'document.pdf', contentType: 'application/pdf', contentBytes: require('fs').readFileSync(require('path').join(ctx.UPLOADS, a.p.split('/').pop())).toString('base64') }));
      await graph(`/users/${encodeURIComponent(from)}/sendMail`, { method: 'POST', body: JSON.stringify({ message: { subject, body: { contentType: 'Text', content: body }, toRecipients: String(to).split(/[,;]\s*/).filter(Boolean).map(a => ({ emailAddress: { address: a } })), attachments } }) });
    }
    return 'sent';
  }
  // Mail queued by alerts and e-invoices (mail_outbox) goes out from the company's mailbox.
  ctx.sendMail = async id => {
    const r = db.prepare('SELECT * FROM mail_outbox WHERE id = ?').get(id); if (!r) return;
    const from = r.mailbox || boxes()[0]?.address;
    if ((!LIVE && !acct(from)) || !from) return db.prepare("UPDATE mail_outbox SET status = 'test', mailbox = ? WHERE id = ?").run(from || '', id);
    try { await send({ from, to: r.to_addr, subject: r.subject, body: r.body, attach: r.attach }); db.prepare("UPDATE mail_outbox SET status = 'sent', mailbox = ? WHERE id = ?").run(from, id); }
    catch (e) { db.prepare("UPDATE mail_outbox SET status = 'failed', error = ? WHERE id = ?").run(e.message, id); }
  };

  /* ---------- API ---------- */
  const pick = r => ({ id: r.id, mailbox: r.mailbox, from: r.from_addr, name: r.from_name, subject: r.subject, preview: r.preview, received: r.received, cat: r.cat, reason: r.reason, read: !!r.read });
  app.get('/api/mail', auth, (req, res) => {
    const mine = myBoxes(req.user), want = mine.filter(b => (!req.query.box || b.address === req.query.box) && (!req.query.div || req.query.div === 'all' || !b.div || ctx.grp(b.div) === ctx.grp(req.query.div)));
    if (!want.length) return res.json({ live: LIVE || mine.some(b => acct(b.address)), boxes: mine, mails: [], counts: { work: 0, other: 0 } });
    const q = want.map(() => '?').join(','), args = want.map(b => b.address);
    const counts = Object.fromEntries(db.prepare(`SELECT cat, COUNT(*) n FROM mails WHERE mailbox IN (${q}) AND read = 0 GROUP BY cat`).all(...args).map(r => [r.cat, r.n]));
    const mails = db.prepare(`SELECT * FROM mails WHERE mailbox IN (${q}) AND cat = ? ORDER BY received DESC LIMIT 200`).all(...args, req.query.cat === 'other' ? 'other' : 'work').map(pick);
    res.json({ live: LIVE || mine.some(b => acct(b.address)), boxes: mine, mails, counts: { work: counts.work || 0, other: counts.other || 0 } });
  });
  const own = (u, id) => { const r = db.prepare('SELECT * FROM mails WHERE id = ?').get(String(id)); return r && myBoxes(u).some(b => b.address === r.mailbox) ? r : null; };
  ctx.mailOwn = own;
  app.get('/api/mail/:id', auth, (req, res) => {
    const r = own(req.user, req.params.id); if (!r) return res.sendStatus(404);
    db.prepare('UPDATE mails SET read = 1 WHERE id = ?').run(r.id);
    res.json({ ...pick(r), to: r.to_addr, body: r.body });
  });
  // Moving a mail teaches the filter that sender (whole domain for company domains).
  app.post('/api/mail/:id/move', auth, (req, res) => {
    const r = own(req.user, req.params.id); if (!r) return res.sendStatus(404);
    const cat = req.body.cat === 'work' ? 'work' : 'other', from = String(r.from_addr || '').toLowerCase();
    const who = req.body.domain && !/@(gmail|yahoo|outlook|hotmail|rediffmail)\./.test(from) ? '@' + from.split('@')[1] : from;
    db.prepare('INSERT INTO mail_rules VALUES (?,?,?,?) ON CONFLICT(who) DO UPDATE SET cat = excluded.cat, by = excluded.by, at = excluded.at').run(who, cat, req.user.name, Date.now());
    const kn = known();
    db.prepare('SELECT * FROM mails WHERE lower(from_addr) = ? OR lower(from_addr) LIKE ?').all(from, '%' + (who.startsWith('@') ? who : '@@none')).forEach(m => { const [c, why] = classify(m, kn); db.prepare('UPDATE mails SET cat = ?, reason = ? WHERE id = ?').run(c, why, m.id); });
    res.json({ ok: true, who });
  });
  app.post('/api/mail/send', auth, async (req, res) => {
    const b = req.body || {}, mine = myBoxes(req.user);
    const reply = b.replyTo ? own(req.user, b.replyTo) : null;
    const from = reply ? reply.mailbox : b.from;
    if (!mine.some(x => x.address === from)) return res.status(403).json({ error: 'You cannot send from that mailbox' });
    if (!reply && !/@/.test(String(b.to || ''))) return res.status(400).json({ error: 'Enter who the mail is to' });
    const to = reply ? reply.from_addr : String(b.to), subject = reply ? 'Re: ' + reply.subject.replace(/^re:\s*/i, '') : String(b.subject || '').slice(0, 300);
    const id = db.prepare("INSERT INTO mail_outbox (at,mailbox,to_addr,subject,body,status) VALUES (?,?,?,?,?, 'sending')").run(Date.now(), from, to, subject, String(b.body || '').slice(0, 50000)).lastInsertRowid;
    try { const st = await send({ from, to, subject, body: String(b.body || ''), replyTo: reply && reply.id }); db.prepare('UPDATE mail_outbox SET status = ? WHERE id = ?').run(st, id); res.json({ ok: true, status: st, from }); }
    catch (e) { db.prepare("UPDATE mail_outbox SET status = 'failed', error = ? WHERE id = ?").run(e.message, id); res.status(502).json({ error: 'The mail server did not accept the mail: ' + e.message }); }
  });
  // Test mode: sample mails to see the Work / Other filter working.
  // Test mode only: one mail as if it arrived (to try the agents).
  app.post('/api/mail/sim', auth, async (req, res) => {
    if (LIVE || req.user.role !== 'Super Admin') return res.sendStatus(403);
    const b = req.body || {}, box = String(b.box || (boxes()[0] || {}).address || 'sales@example.com');
    const extra = b.attach_url && ctx.pdfText ? `\n\n[Attachment]\n` + (await ctx.pdfText(b.attach_url)) : '';
    if (extra) b.body = String(b.body || '') + extra;
    store(box, { id: 'sim-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), from_addr: String(b.from_addr || ''), from_name: String(b.from_name || ''), subject: String(b.subject || ''), preview: String(b.body || '').slice(0, 200), body: String(b.body || ''), received: new Date().toISOString() });
    res.json({ ok: true });
  });
  app.post('/api/mail/demo', auth, (req, res) => {
    if (req.user.role !== 'Super Admin') return res.status(403).json({ error: 'Super Admin only' });
    if (LIVE) return res.status(400).json({ error: 'Outlook is connected; sample mails are only for test mode' });
    const bx = boxes(); if (!bx.length) return res.status(400).json({ error: 'Add a mailbox first' });
    const at = h => new Date(Date.now() - h * 36e5).toISOString(), box = d => (bx.find(b => b.div === d) || bx[0]).address;
    [['CHEM', 'ahmed@gulfpetro.ae', 'Ahmed Khan', 'Re: Demulsifier 5 MT, revised price', 'Please share your best CIF price for the next lot. We need COA with the shipment.', 1],
     ['CHEM', 'procurement@bharatoil.in', 'Bharat Oil Tools', 'RFQ: Corrosion inhibitor 2000 L', 'Kindly quote for 2000 L corrosion inhibitor, delivery Ankleshwar, payment 30 days.', 3],
     ['AGRO', 'sunil@greenfield.in', 'Sunil Patil', 'Sample received, trial next week', 'We received the calcium thiosulphate sample. Trial on grapes next week.', 5],
     ['CHEM', 'accounts@shreeref.in', 'Shree Refinery Accounts', 'Payment remittance advice SO-2402', 'We have released the first instalment. UTR attached.', 7],
     ['CHEM', 'newsletter@chemweekly-mail.com', 'Chem Weekly', 'This week: 20% off on our annual subscription', 'Unsubscribe at any time. Special offer for readers.', 2],
     ['CHEM', 'no-reply@linkedin.com', 'LinkedIn', 'You appeared in 12 searches', 'See who is looking at your profile.', 4],
     ['AGRO', 'seo.expert99@gmail.com', 'Rank Booster', 'Get your website on page 1 of Google', 'Our SEO services guarantee results. Free trial.', 6],
     ['AGRO', 'raj.traders@gmail.com', 'Raj Traders', 'Need thiosulphate requirement 10 KL', 'Please send rate and delivery time for 10 KL ammonium thiosulphate.', 8]]
      .forEach(([d, f, n, s, p, h], i) => store(box(d), { id: 'demo-' + Date.now() + '-' + i, from_addr: f, from_name: n, subject: s, preview: p, body: p + '\n\nRegards,\n' + n, received: at(h) }));
    res.json({ ok: true });
  });
  return { syncAll, classify };
};
