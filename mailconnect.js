/* Mailboxes connected with just an email address and password (IMAP to read, SMTP to send), set up from the app.
   The server settings are found by themselves: known providers by the address (Gmail, Outlook.com, Yahoo, Rediff,
   Zoho), company domains by their mail (MX) records (Google Workspace, Microsoft 365, Zoho, GoDaddy, Hostinger,
   Titan, Rediffmail Pro), and otherwise the usual mail.<domain> / imap.<domain> / smtp.<domain> names. The login is
   tested before anything is saved; the password is kept encrypted on the server (AES-256-GCM) and never sent back.
   Every 3 minutes new mail in the inbox comes in (PDF attachments read for the agents); mail goes out by SMTP and a
   copy is put in the Sent folder. Microsoft 365 with the admin keys (mail.js) keeps working as before.
   Loaded before mail.js, which uses ctx.mailAccounts. */
const crypto = require('crypto'), fs = require('fs'), path = require('path'), dns = require('dns').promises;

module.exports = function mailConnect(ctx) {
  const { app, db, auth, getKV, putKV, hasFeat } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS mail_accounts (address TEXT PRIMARY KEY, provider TEXT, imap_host TEXT, imap_port INTEGER, imap_tls INTEGER, smtp_host TEXT, smtp_port INTEGER, smtp_tls INTEGER,
    username TEXT, pass_enc TEXT, status TEXT, error TEXT, uidvalidity TEXT, last_uid INTEGER, last_sync INTEGER, sent_folder TEXT, added_by TEXT, added INTEGER)`);

  /* ---------- Password encryption ---------- */
  const keyFile = path.join(ctx.DATA_DIR || path.join(__dirname, 'data'), 'mail.key');
  const KEY = (() => {
    if (process.env.MAIL_SECRET) return crypto.createHash('sha256').update(process.env.MAIL_SECRET).digest();
    try { return Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'hex'); } catch (e) { /* first run */ }
    const k = crypto.randomBytes(32); fs.mkdirSync(path.dirname(keyFile), { recursive: true }); fs.writeFileSync(keyFile, k.toString('hex'), { mode: 0o600 }); return k;
  })();
  const enc = s => { const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', KEY, iv), d = Buffer.concat([c.update(String(s), 'utf8'), c.final()]); return [iv, c.getAuthTag(), d].map(b => b.toString('base64')).join('.'); };
  const dec = s => { const [iv, tag, d] = String(s).split('.').map(b => Buffer.from(b, 'base64')); const c = crypto.createDecipheriv('aes-256-gcm', KEY, iv); c.setAuthTag(tag); return Buffer.concat([c.update(d), c.final()]).toString('utf8'); };

  /* ---------- Finding the server settings ---------- */
  const P = (name, imap, smtp, help = '') => ({ name, imap: { host: imap[0], port: imap[1], tls: imap[2] ?? imap[1] === 993 }, smtp: { host: smtp[0], port: smtp[1], tls: smtp[1] === 465 }, help });
  const APP_PW = 'Turn on 2-step verification for this account, create an App Password, and enter that here instead of the normal password.';
  const BY_DOMAIN = [
    [/^(gmail|googlemail)\.com$/, P('Gmail', ['imap.gmail.com', 993], ['smtp.gmail.com', 465], 'Gmail needs an App Password: Google Account → Security → 2-Step Verification → App passwords. ' + APP_PW)],
    [/^(outlook|hotmail|live|msn)\.(com|in|co\.uk)$/, P('Outlook.com', ['outlook.office365.com', 993], ['smtp-mail.outlook.com', 587], 'If the normal password is refused, create an App Password in your Microsoft account (Security → Advanced security options).')],
    [/^(yahoo|ymail)\.(com|co\.in|in)$/, P('Yahoo Mail', ['imap.mail.yahoo.com', 993], ['smtp.mail.yahoo.com', 465], 'Yahoo needs an App Password: Account Security → Generate app password.')],
    [/^rediffmail\.com$/, P('Rediffmail', ['imap.rediffmail.com', 993], ['smtp.rediffmail.com', 465])],
    [/^zoho(mail)?\.com$/, P('Zoho Mail', ['imap.zoho.com', 993], ['smtp.zoho.com', 465], 'In Zoho Mail turn on IMAP access (Settings → Mail Accounts → IMAP). With 2-factor sign-in, use an Application-Specific Password.')],
    [/^zoho(mail)?\.in$/, P('Zoho Mail', ['imap.zoho.in', 993], ['smtp.zoho.in', 465], 'In Zoho Mail turn on IMAP access (Settings → Mail Accounts → IMAP). With 2-factor sign-in, use an Application-Specific Password.')]
  ];
  const BY_MX = [
    [/google(mail)?\.com\.?$/i, P('Google Workspace', ['imap.gmail.com', 993], ['smtp.gmail.com', 465], 'Google Workspace needs an App Password (Google Account → Security → App passwords), and IMAP must be allowed by your admin.')],
    [/(outlook\.com|protection\.outlook\.com)\.?$/i, P('Microsoft 365', ['outlook.office365.com', 993], ['smtp.office365.com', 587], 'Microsoft 365 often blocks password sign-in for mail apps. Your IT admin can allow IMAP and "Authenticated SMTP" for this mailbox, or connect all mailboxes with the Microsoft 365 admin keys instead.')],
    [/zoho\.in\.?$/i, P('Zoho Mail', ['imappro.zoho.in', 993], ['smtppro.zoho.in', 465], 'In Zoho Mail turn on IMAP access (Settings → Mail Accounts → IMAP). With 2-factor sign-in, use an Application-Specific Password.')],
    [/zoho\.(com|eu)\.?$/i, P('Zoho Mail', ['imappro.zoho.com', 993], ['smtppro.zoho.com', 465], 'In Zoho Mail turn on IMAP access (Settings → Mail Accounts → IMAP). With 2-factor sign-in, use an Application-Specific Password.')],
    [/secureserver\.net\.?$/i, P('GoDaddy Workspace', ['imap.secureserver.net', 993], ['smtpout.secureserver.net', 465])],
    [/titan\.email\.?$/i, P('Titan Mail', ['imap.titan.email', 993], ['smtp.titan.email', 465])],
    [/hostinger\.(com|in|io)\.?$/i, P('Hostinger Mail', ['imap.hostinger.com', 993], ['smtp.hostinger.com', 465])],
    [/rediffmailpro\.com\.?$/i, P('Rediffmail Pro', ['imap.rediffmailpro.com', 993], ['smtp.rediffmailpro.com', 465])],
    [/yahoodns\.net\.?$/i, P('Yahoo Mail', ['imap.mail.yahoo.com', 993], ['smtp.mail.yahoo.com', 465], 'Yahoo needs an App Password: Account Security → Generate app password.')]
  ];
  async function detect(address) {
    const dom = String(address).split('@')[1].toLowerCase();
    for (const [re, p] of BY_DOMAIN) if (re.test(dom)) return [p];
    let mx = []; try { mx = (await dns.resolveMx(dom)).sort((a, b) => a.priority - b.priority).map(m => m.exchange); } catch (e) { /* no MX */ }
    for (const [re, p] of BY_MX) if (mx.some(h => re.test(h))) return [p];
    // Own mail server: the usual names, the MX host too
    const hosts = [...new Set([`mail.${dom}`, `imap.${dom}`, ...mx.slice(0, 1)])];
    return hosts.map(h => P('Company mail server', [h.replace(/^imap\./, 'imap.'), 993], [h.replace(/^imap\./, 'smtp.'), 465]));
  }

  /* ---------- Testing a login ---------- */
  const { ImapFlow } = require('imapflow'), nodemailer = require('nodemailer');
  const imapClient = a => new ImapFlow({ host: a.imap_host, port: a.imap_port, secure: !!a.imap_tls, auth: { user: a.username, pass: a.pass }, logger: false, connectionTimeout: 20e3, greetingTimeout: 15e3, socketTimeout: 60e3, tls: { rejectUnauthorized: !process.env.MAIL_TEST_INSECURE } });
  const smtpClient = a => nodemailer.createTransport({ host: a.smtp_host, port: a.smtp_port, secure: !!a.smtp_tls, requireTLS: !a.smtp_tls && a.smtp_port === 587, auth: { user: a.username, pass: a.pass }, connectionTimeout: 20e3, greetingTimeout: 15e3, tls: { rejectUnauthorized: !process.env.MAIL_TEST_INSECURE } });
  function plain(e, help) {
    const m = String((e && (e.responseText || e.response || e.message)) || e);
    if (/application-specific|app password|webloginrequired|534-5\.7\.9|5\.7\.9/i.test(m)) return 'This account needs an App Password, not the normal password. ' + (help || APP_PW);
    if (/auth|credential|login|password|535|invalid user|AUTHENTICATIONFAILED|LOGIN failed/i.test(m)) return 'The email or password was not accepted. ' + (help || 'Check them, and whether this account needs an App Password.');
    if (/SmtpClientAuthentication.*disabled|5\.7\.139|basic authentication is disabled/i.test(m)) return 'Microsoft 365 has password sign-in for mail apps turned off for this mailbox. ' + (help || '');
    if (/ENOTFOUND|EAI_AGAIN/i.test(m)) return 'The mail server for this address could not be found. Enter the server names under Advanced (your email provider can tell you).';
    if (/ETIMEDOUT|ECONNREFUSED|ECONNRESET|timeout/i.test(m)) return 'Could not reach the mail server. Check the server and port under Advanced, or try again in a minute.';
    return 'Could not connect: ' + m.slice(0, 200);
  }
  async function testImap(a) { const c = imapClient(a); try { await c.connect(); const lock = await c.getMailboxLock('INBOX'); lock.release(); let sent = ''; try { const list = await c.list(); sent = (list.find(x => x.specialUse === '\\Sent') || list.find(x => /^(sent|sent items|sent mail|\[gmail\]\/sent mail)$/i.test(x.path)) || {}).path || ''; } catch (e) { /* no list */ } await c.logout(); return { sent }; } catch (e) { try { c.close(); } catch (x) { /* ignore */ } throw e; } }
  async function testSmtp(a) { const t = smtpClient(a); try { await t.verify(); } finally { t.close(); } }

  async function connect({ address, password, username, imap_host, imap_port, smtp_host, smtp_port }) {
    address = String(address || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) return { error: 'Enter a full email address' };
    if (!password) return { error: 'Enter the password' };
    const manual = imap_host && smtp_host;
    const cands = manual ? [P('Your settings', [String(imap_host).trim(), +imap_port || 993], [String(smtp_host).trim(), +smtp_port || 465])] : await detect(address);
    let lastErr = null, help = '';
    for (const p of cands) {
      help = p.help || help;
      const a = { address, username: (username || address).trim(), pass: password, imap_host: p.imap.host, imap_port: p.imap.port, imap_tls: p.imap.tls, smtp_host: p.smtp.host, smtp_port: p.smtp.port, smtp_tls: p.smtp.port === 465 };
      try {
        const { sent } = await testImap(a);
        // SMTP: the provider's port, then the other usual one
        let ok = null;
        for (const port of [a.smtp_port, a.smtp_port === 465 ? 587 : 465]) { try { await testSmtp({ ...a, smtp_port: port, smtp_tls: port === 465 }); ok = port; break; } catch (e) { lastErr = e; if (/auth|535|credential|password|5\.7/i.test(String(e.message || e.response))) break; } }
        if (!ok) return { error: 'Reading mail works, but sending was refused. ' + plain(lastErr, help), provider: p.name };
        return { ok: true, account: { ...a, smtp_port: ok, smtp_tls: ok === 465, provider: p.name, sent_folder: sent } };
      } catch (e) { lastErr = e; if (/auth|AUTHENTICATIONFAILED|credential|password|login|application-specific/i.test(String(e.responseText || e.response || e.message))) break; }
    }
    return { error: plain(lastErr, help), provider: cands[0] && cands[0].name, help };
  }

  /* ---------- Reading new mail ---------- */
  const { simpleParser } = require('mailparser');
  const get = address => { const r = db.prepare('SELECT * FROM mail_accounts WHERE address = ?').get(String(address || '').toLowerCase()); if (!r) return null; try { return { ...r, pass: dec(r.pass_enc) }; } catch (e) { return null; } };
  const busy = new Set();
  async function sync(address, store) {
    const a = get(address); if (!a || busy.has(a.address)) return 0;
    busy.add(a.address); const c = imapClient(a); let n = 0;
    try {
      await c.connect();
      const lock = await c.getMailboxLock('INBOX');
      try {
        const box = c.mailbox, uv = String(box.uidValidity || '');
        let last = a.uidvalidity === uv ? +a.last_uid || 0 : 0;
        let uids;
        if (!last) uids = await c.search({ since: new Date(Date.now() - 14 * 864e5) }, { uid: true });
        else uids = await c.search({ uid: `${last + 1}:*` }, { uid: true });
        uids = (uids || []).filter(u => u > last).sort((x, y) => x - y).slice(-40);
        for (const uid of uids) {
          const msg = await c.fetchOne(String(uid), { source: true, internalDate: true }, { uid: true }); if (!msg || !msg.source) continue;
          const p = await simpleParser(msg.source, { skipImageLinks: true, skipTextToHtml: true });
          let body = (p.text || String(p.html || '').replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ')).trim();
          for (const at of (p.attachments || []).filter(x => /pdf/i.test(x.contentType || x.filename || '') && x.size < 10 * 1024 * 1024).slice(0, 3)) {
            const t = ctx.pdfText ? await ctx.pdfText(at.content).catch(() => '') : ''; body += `\n\n[Attachment: ${at.filename || 'document.pdf'}]\n` + (t || '(scanned PDF: no text to read)');
          }
          const from = (p.from && p.from.value && p.from.value[0]) || {}, to = (p.to && p.to.value && p.to.value[0]) || {};
          store(a.address, { id: `${a.address}:${uv}:${uid}`, from_addr: String(from.address || '').toLowerCase(), from_name: from.name || '', to_addr: to.address || a.address, subject: p.subject || '(no subject)', preview: body.replace(/\s+/g, ' ').slice(0, 220), body: body.slice(0, 40000), received: (p.date || msg.internalDate || new Date()).toISOString(), conv: p.messageId || '', msgid: p.messageId || '' });
          last = uid; n++;
        }
        db.prepare("UPDATE mail_accounts SET uidvalidity = ?, last_uid = ?, last_sync = ?, status = 'connected', error = '' WHERE address = ?").run(uv, last, Date.now(), a.address);
      } finally { lock.release(); }
      await c.logout();
    } catch (e) { try { c.close(); } catch (x) { /* ignore */ } db.prepare("UPDATE mail_accounts SET status = 'error', error = ?, last_sync = ? WHERE address = ?").run(plain(e), Date.now(), a.address); }
    finally { busy.delete(a.address); }
    return n;
  }

  /* ---------- Sending ---------- */
  const MailComposer = require('nodemailer/lib/mail-composer');
  async function send(address, { to, subject, body, attachments = [], inReplyTo = '', fromName = '' }) {
    const a = get(address); if (!a) throw new Error('Mailbox is not connected');
    const mail = { from: fromName ? { name: fromName, address: a.address } : a.address, to, subject, text: body, attachments, ...(inReplyTo ? { inReplyTo, references: inReplyTo } : {}) };
    const raw = await new MailComposer(mail).compile().build();
    const t = smtpClient(a);
    try { await t.sendMail({ envelope: { from: a.address, to: String(to).split(/[,;]\s*/).filter(Boolean) }, raw }); } finally { t.close(); }
    // Gmail and Microsoft 365 keep their own copy; others: put one in the Sent folder.
    if (a.sent_folder && !/gmail|google|office365|outlook/i.test(a.imap_host)) { const c = imapClient(a); try { await c.connect(); await c.append(a.sent_folder, raw, ['\\Seen']); await c.logout(); } catch (e) { try { c.close(); } catch (x) { /* ignore */ } } }
    return 'sent';
  }

  /* ---------- Screens ---------- */
  const mayManage = u => u.role === 'Super Admin' || (hasFeat && hasFeat(u, 'agent'));
  const pub = r => ({ address: r.address, provider: r.provider, imap: `${r.imap_host}:${r.imap_port}`, smtp: `${r.smtp_host}:${r.smtp_port}`, status: r.status, error: r.error, last_sync: r.last_sync, added_by: r.added_by });
  app.get('/api/mail/accounts', auth, (req, res) => {
    const u = req.user, all = db.prepare('SELECT * FROM mail_accounts ORDER BY address').all();
    res.json(all.filter(r => mayManage(u) || r.added_by === u.name).map(pub));
  });
  app.post('/api/mail/connect', auth, async (req, res) => {
    const u = req.user, b = req.body || {};
    if (!(mayManage(u) || (ctx.userPages(u).includes('mail')))) return res.sendStatus(403);
    const r = await connect(b);
    if (r.error) return res.status(400).json(r);
    const a = r.account;
    db.prepare(`INSERT INTO mail_accounts (address, provider, imap_host, imap_port, imap_tls, smtp_host, smtp_port, smtp_tls, username, pass_enc, status, error, sent_folder, added_by, added) VALUES (?,?,?,?,?,?,?,?,?,?, 'connected', '', ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET provider = excluded.provider, imap_host = excluded.imap_host, imap_port = excluded.imap_port, imap_tls = excluded.imap_tls, smtp_host = excluded.smtp_host, smtp_port = excluded.smtp_port, smtp_tls = excluded.smtp_tls, username = excluded.username, pass_enc = excluded.pass_enc, status = 'connected', error = '', sent_folder = excluded.sent_folder`)
      .run(a.address, a.provider, a.imap_host, a.imap_port, a.imap_tls ? 1 : 0, a.smtp_host, a.smtp_port, a.smtp_tls ? 1 : 0, a.username, enc(a.pass), a.sent_folder || '', u.name, Date.now());
    // Add it to the company's mailboxes (staff who are not the main login get it for themselves only)
    const st = getKV('settings', {}) || {}, list = st.mailboxes || [];
    if (!list.some(x => x && x.address === a.address)) { list.push({ address: a.address, div: b.div || '', default: !!b.default, users: mayManage(u) ? [] : [u.id] }); st.mailboxes = list; (ctx.saveKV || putKV)('settings', st, u.name); }
    if (ctx.agentLog) ctx.agentLog('Mail', 'mailbox connected', a.address, `${a.provider} by ${u.name}`);
    if (ctx.mailSyncOne) setTimeout(() => ctx.mailSyncOne(a.address).catch(() => { }), 500);
    res.json({ ok: true, provider: a.provider, imap: `${a.imap_host}:${a.imap_port}`, smtp: `${a.smtp_host}:${a.smtp_port}` });
  });
  app.post('/api/mail/accounts/remove', auth, (req, res) => {
    const u = req.user, addr = String((req.body || {}).address || '').toLowerCase(), r = db.prepare('SELECT * FROM mail_accounts WHERE address = ?').get(addr);
    if (!r) return res.status(404).json({ error: 'Not connected' });
    if (!(mayManage(u) || r.added_by === u.name)) return res.sendStatus(403);
    db.prepare('DELETE FROM mail_accounts WHERE address = ?').run(addr);
    res.json({ ok: true });
  });
  app.post('/api/mail/accounts/sync', auth, async (req, res) => {
    const addr = String((req.body || {}).address || '').toLowerCase(); if (!get(addr)) return res.status(404).json({ error: 'Not connected' });
    const n = ctx.mailSyncOne ? await ctx.mailSyncOne(addr) : 0; const r = db.prepare('SELECT * FROM mail_accounts WHERE address = ?').get(addr);
    res.json({ ok: r.status === 'connected', new: n, error: r.error });
  });

  ctx.mailAccounts = { get: a => !!db.prepare('SELECT 1 FROM mail_accounts WHERE address = ?').get(String(a || '').toLowerCase()), list: () => db.prepare('SELECT address FROM mail_accounts').all().map(r => r.address), sync, send, detect, connect };
  return ctx.mailAccounts;
};
