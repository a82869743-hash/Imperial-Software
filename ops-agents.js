/* Round 6, part 1: sales, money, production, dispatch and export agents.
   2  Dormant clients (90 days without an order) → "we miss you" (sales person approves).
   3  Lead nurturing: 3 messages over 3 weeks to cold leads; the Marketing Head approves the series once.
   4  Instant first reply to a new lead outside office hours (the full reply follows in office hours).
   5  Client health score: green / amber / red from paying on time, ordering and complaints.
   6  Tally: unusual entries (very large, B2B without GSTIN) are held until Accounts approves.
   7  Vendor bills from mail: matched to the PO; a quantity or rate mismatch goes to Accounts.
   8  Monthly profit by client and product to the owners (worked out on the server, never sent to AI).
   9  Cash-flow forecast for 5 weeks; owners warned when a week goes negative.
   10 Production plan per reactor for the week, with materials and oldest lots first (Production Head approves).
   11 COA made by itself when a batch passes QC.
   12 Lots near expiry flagged; oldest released lots suggested first (FIFO).
   13 Dispatch: transport booking → truck, driver and arrival to the client (Marketing Head approves).
   14 Export document pack: commercial invoice, packing list, COO request (Marketing Head approves).
   15 Shipment tracker: each stage update goes to the client; a late arrival becomes a to-do. */
const crypto = require('crypto');
module.exports = function opsAgents(ctx) {
  const { app, db, auth, getKV, hasFeat, todayStr } = ctx;
  const save = (k, v, by) => (ctx.saveKV ? ctx.saveKV(k, v, by) : ctx.putKV(k, v, by));
  const L = k => { const v = getKV(k, []); return Array.isArray(v) ? v.filter(Boolean) : []; };
  const log = (...a) => ctx.agentLog && ctx.agentLog(...a);
  const cfg = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'agents'").get(); return r ? JSON.parse(r.v) : {}; };
  const on = id => { const c = cfg(); return !c.stopAll && c[id] !== false; };
  const users = () => db.prepare('SELECT * FROM users WHERE active = 1').all();
  const userById = id => db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(id);
  const role = r => users().filter(u => u.role === r);
  const once = key => { if (db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get(key)) return false; db.prepare('INSERT INTO alerts_sent VALUES (?,?)').run(key, Date.now()); return true; };
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const days = (a, b = todayStr()) => Math.round((Date.parse(b) - Date.parse(String(a).slice(0, 10))) / 864e5);
  const ist = () => new Date(Date.now() + 5.5 * 36e5);
  const hm = () => ist().toISOString().slice(11, 16);
  const officeHours = () => { const n = ist(), h = n.getUTCHours(); return process.env.AGENT_ANYTIME_OFF ? false : n.getUTCDay() !== 0 && h >= 10 && h < 19; };
  const money = (a, c) => (c === 'USD' ? '$' : '₹') + Math.round(+a || 0).toLocaleString('en-IN');
  const lakh = n => '₹' + (Math.round((+n || 0) / 1e3) / 100).toLocaleString('en-IN') + ' L';
  const usd = () => +((getKV('settings', {}) || {}).usd) || 84;
  const inr = (a, c) => (+a || 0) * (c === 'USD' ? usd() : 1);
  const pOf = id => L('products').find(p => p.id === id) || {};
  const coName = div => ((((getKV('settings', {}) || {}).companies || {})[div]) || {}).legal || (L('divisions').find(d => d.id === div) || {}).name || 'Imperial';
  const tell = (u, text, link = '/') => { if (!u) return; if (ctx.addNotifs) ctx.addNotifs([{ to: u.id, text: text.slice(0, 300), link }]); if (u.phone && ctx.queueWA) ctx.queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'agent_staff', text }); };
  const contact = name => { const c = L('clients').find(x => x.name === name) || {}, l = L('leads').find(x => x.company === name) || {}; return { person: c.person || l.person || '', phone: c.whatsapp || c.phone || l.phone || '', email: c.email || l.email || '', country: c.country || l.country || 'India', owner: l.owner || '' }; };
  const toClient = (div, name, { phone, email }, text, subject, attach) => {
    if (phone) ctx.queueWA({ phone, name, kind: 'agent', text });
    if (email) ctx.queueMail({ div, to: email, subject, body: text, attach: attach || '' });
    return [phone, email].filter(Boolean).join(', ') || 'nobody (no contact)';
  };
  const ai = async (sys, user, max = 700) => { const A = ctx.agent; if (!A || !A.groq || !A.KEY()) return null; try { return await A.groq([{ role: 'system', content: sys }, { role: 'user', content: user }], max); } catch (e) { return null; } };
  const clean = (t, facts) => { const A = ctx.agent; return t && (!A || !A.check || !A.check(t, facts)) ? t : null; };
  const optedOut = (phone, email) => { const a = String(phone || '').replace(/\D/g, ''), b = String(email || '').toLowerCase(); return !!db.prepare('SELECT 1 FROM agent_optout WHERE who = ? OR who = ?').get(a || '-', b || '-'); };
  const AG = (id, name, what, mode, agents) => (ctx.extraAgents = ctx.extraAgents || []).push({ id, name, what, mode, agents: agents || [name] });
  const meta = (k, d) => { const r = db.prepare('SELECT v FROM meta WHERE k = ?').get(k); return r ? JSON.parse(r.v) : d; };
  const putMeta = (k, v) => db.prepare('INSERT INTO meta VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
  const owners = () => users().filter(u => u.role === 'Super Admin');
  const isOwner = u => u.role === 'Super Admin';
  ctx.afterSaveHooks = ctx.afterSaveHooks || [];
  const todoSrc = f => (ctx.todoSources = ctx.todoSources || []).push(f);
  db.exec(`CREATE TABLE IF NOT EXISTS nurture_sent (lead TEXT, step INTEGER, at INTEGER, PRIMARY KEY (lead, step));
    CREATE TABLE IF NOT EXISTS vendor_bills (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, vendor TEXT, po TEXT, inv_no TEXT, qty REAL, rate REAL, total REAL, status TEXT, notes TEXT, source TEXT, by TEXT, paid INTEGER DEFAULT 0, UNIQUE(vendor, inv_no));
    CREATE TABLE IF NOT EXISTS dispatch_book (wo TEXT PRIMARY KEY, transporter TEXT, truck TEXT, driver TEXT, phone TEXT, eta TEXT, status TEXT, by TEXT, at INTEGER);
    CREATE TABLE IF NOT EXISTS shipments (ord TEXT PRIMARY KEY, mode TEXT, carrier TEXT, number TEXT, stage TEXT, eta TEXT, updated INTEGER, history TEXT);`);

  /* ---------- Messages the team writes once (Campaigns page) ---------- */
  const DEF_MSGS = {
    instant: 'Thank you for your enquiry about {need}. We have received it and our team will call you in office hours (10 am to 7 pm). - {company}',
    nurture: [
      { day: 3, text: 'Dear {name}, thank you for your interest in {need}. We manufacture it at our own plant in Gujarat with a COA for every batch. May I send you our product sheet? - {company}' },
      { day: 10, text: 'Dear {name}, one of our clients cut their chemical use by switching to our {need}. Happy to share how, and suggest the right grade for you. - {company}' },
      { day: 17, text: 'Dear {name}, would a free sample of {need} help you decide? Reply with your delivery address and we will send it. - {company}' }],
    approved: true, by: 'default'
  };
  const msgs = () => ({ ...DEF_MSGS, ...meta('auto_msgs', {}) });
  const fill = (t, v) => String(t).replace(/\{(\w+)\}/g, (m, k) => v[k] ?? '');
  ctx.drafts.kind('nurture_series', { label: 'Lead messages', feat: 'approveQuote', key: 'leads', link: '/#campaigns',
    approve: (d, u) => { putMeta('auto_msgs', { ...msgs(), ...d.data.msgs, approved: true, by: u.name }); log('Lead nurturing', 'series approved', '', u.name); } });
  app.get('/api/auto-msgs', auth, (req, res) => res.json({ ...msgs(), pending: ctx.drafts.list('nurture_series', 'pending').length }));
  app.put('/api/auto-msgs', auth, (req, res) => {
    const u = userById(req.user.id); if (!(isOwner(u) || hasFeat(u, 'agent') || hasFeat(u, 'approveQuote'))) return res.sendStatus(403);
    const b = req.body || {}, m = { instant: String(b.instant || '').slice(0, 600), nurture: (Array.isArray(b.nurture) ? b.nurture : []).slice(0, 5).map(s => ({ day: Math.max(1, Math.min(60, +s.day || 1)), text: String(s.text || '').slice(0, 700) })).filter(s => s.text) };
    if (!m.instant || !m.nurture.length) return res.status(400).json({ error: 'Write the first reply and at least one message' });
    if (isOwner(u) || hasFeat(u, 'approveQuote')) { putMeta('auto_msgs', { ...m, approved: true, by: u.name }); return res.json({ ok: true, approved: true }); }
    ctx.drafts.add('nurture_series', 'series:' + Date.now(), { title: 'New lead messages', sub: `Written by ${u.name}: "${m.nurture[0].text.slice(0, 120)}"`, data: { msgs: m } });
    res.json({ ok: true, approved: false });
  });

  /* ================= 4. Instant first reply ================= */
  AG('instant', 'Instant lead reply', 'A new lead outside office hours gets a thank-you within minutes; the full reply follows in office hours', 'Auto (wording set once)', ['Lead nurturing']);
  function instant() {
    if (!on('instant') || officeHours()) return;
    const leads = L('leads'); let changed = false;
    leads.filter(l => !l.ackSent && l.status === 'New' && (l.phone || l.email) && l.createdAt && Date.now() - l.createdAt < 3 * 36e5).forEach(l => {
      if (optedOut(l.phone, l.email)) return;
      const text = fill(msgs().instant, { name: (l.person || '').split(' ')[0] || 'Sir/Madam', need: l.need || 'our products', company: coName(l.div) });
      toClient(l.div, l.company, l, text, `${coName(l.div)}: we received your enquiry`); l.ackSent = new Date().toISOString(); changed = true;
      log('Lead nurturing', 'instant reply', l.id, l.company);
    });
    if (changed) save('leads', leads, 'instant reply');
  }
  // Leads arriving from IndiaMART / TradeIndia / website: note when they came in
  ctx.afterSaveHooks.push((key, before, after) => {
    if (key !== 'leads' || !Array.isArray(after)) return;
    const old = new Set((Array.isArray(before) ? before : []).map(l => l && l.id));
    const fresh = after.filter(l => l && !old.has(l.id) && !l.createdAt);
    if (fresh.length && Array.isArray(before) && before.length) { const list = L('leads'); list.forEach(l => { if (fresh.some(f => f.id === l.id)) l.createdAt = Date.now(); }); ctx.putKV('leads', list, 'server'); setTimeout(instant, 500); }
  });

  /* ================= 3. Lead nurturing ================= */
  AG('nurture', 'Lead nurturing', '3 messages over 3 weeks to cold leads: product sheet, a client story, a free sample', 'Marketing Head approves the series once', ['Lead nurturing']);
  function nurture() {
    if (!on('nurture') || !officeHours() && !process.env.AGENT_ANYTIME) return;
    const m = msgs(); if (!m.approved) return;
    L('leads').filter(l => l.score === 'cold' && ['New', 'Contacted'].includes(l.status) && (l.phone || l.email) && l.date).forEach(l => {
      if (optedOut(l.phone, l.email)) return;
      const age = days(l.date);
      m.nurture.forEach((s, i) => {
        if (age < s.day || age > s.day + 7 || db.prepare('SELECT 1 FROM nurture_sent WHERE lead = ? AND step = ?').get(l.id, i)) return;
        if (i && !db.prepare('SELECT 1 FROM nurture_sent WHERE lead = ? AND step = ?').get(l.id, i - 1) && age > s.day) return;
        db.prepare('INSERT INTO nurture_sent VALUES (?,?,?)').run(l.id, i, Date.now());
        const text = fill(s.text, { name: (l.person || '').split(' ')[0] || 'Sir/Madam', need: l.need || 'our products', company: coName(l.div) });
        toClient(l.div, l.company, l, text, `${coName(l.div)}: ${l.need || 'our products'}`);
        log('Lead nurturing', 'message ' + (i + 1), l.id, l.company);
      });
    });
  }

  /* ================= 2. Dormant clients ================= */
  AG('dormant', 'Dormant client agent', 'No order for 90 days → a "we miss you" message with what is new', 'Sales person approves', ['Dormant agent']);
  ctx.drafts.kind('dormant', { label: 'We miss you', feat: 'reorderMsg', key: 'orders', link: '/#clients',
    approve: (d, u) => { const to = toClient(d.div, d.data.client, d.data, d.data.text, `${coName(d.div)}: it has been a while`); log('Dormant agent', 'sent', d.data.client, `to ${to} after ${u.name} approved`); } });
  async function dormant() {
    if (!on('dormant')) return;
    const by = {}; L('orders').filter(o => !['Rejected', 'Cancelled'].includes(o.status)).forEach(o => { if (!by[o.client] || o.date > by[o.client].date) by[o.client] = o; });
    for (const [client, o] of Object.entries(by)) {
      const gap = days(o.date); if (gap < 90) continue;
      const ref = client + '|' + o.date; if (ctx.drafts.exists('dormant', ref)) continue;
      const c = contact(client); if ((!c.phone && !c.email) || optedOut(c.phone, c.email)) continue;
      const p = pOf(o.productId), news = L('products').filter(x => x.div === p.div && x.id !== p.id).slice(0, 2).map(x => x.name).join(' and ');
      let text = `Dear ${c.person ? c.person.split(' ')[0] : client + ' team'}, it has been ${Math.round(gap / 30)} months since your last order of ${p.name || 'our products'}. We would love to support you again${news ? ' — we also make ' + news + ' now' : ''}. Can we send you a fresh quotation? - ${coName(o.div)}`;
      const x = await ai(`Write a short, warm WhatsApp from an Indian chemical manufacturer to a past client who has not ordered for ${gap} days. Say we miss working with them, mention what is new, offer a fresh quotation. No prices, no pressure, max 60 words, sign as ${coName(o.div)}. Reply JSON {"text": "..."}`, JSON.stringify({ client: c.person || client, last_product: p.name, months: Math.round(gap / 30), also_making: news }));
      text = clean(x && x.text, { client, p: p.name, news, gap }) || text;
      ctx.drafts.add('dormant', ref, { div: o.div, title: `${client}: no order for ${gap} days`, sub: `Last: ${p.name || ''} on ${o.date}. "${text.slice(0, 140)}"`, data: { client, phone: c.phone, email: c.email, text } });
      log('Dormant agent', 'drafted', client, `${gap} days since ${o.date}`);
    }
  }

  /* ================= 5. Client health ================= */
  AG('health', 'Client health score', 'Green / amber / red from paying on time, ordering and complaints; weekly list to the Marketing Head', 'Report only', ['Client health']);
  function health() {
    const pays = L('payments'), orders = L('orders').filter(o => !['Rejected', 'Cancelled'].includes(o.status)), cmps = L('complaints');
    const names = [...new Set([...L('clients').map(c => c.name), ...orders.map(o => o.client)])];
    return names.map(name => {
      const ps = pays.filter(p => p.client === name), paid = ps.filter(p => p.status === 'Received' && p.due);
      const late = paid.filter(p => p.paidOn && p.paidOn > addDays(p.due, 3)).length, over = ps.filter(p => p.status === 'Pending' && p.due && p.due < todayStr());
      const os = orders.filter(o => o.client === name), last = os.map(o => o.date).sort().pop() || '';
      const cs = cmps.filter(c => c.client === name && c.at >= addDays(todayStr(), -180)).length;
      let s = 100; const why = [];
      if (over.length) { s -= 35; why.push(`${over.length} overdue (${money(over.reduce((a, p) => a + inr(p.amount, p.currency), 0))})`); }
      if (paid.length && late) { s -= Math.round(late / paid.length * 30); why.push(`${late} of ${paid.length} paid late`); }
      if (!last) { s -= 20; why.push('no order yet'); } else if (days(last) > 180) { s -= 25; why.push(`no order for ${days(last)} days`); } else if (days(last) > 90) { s -= 10; why.push(`last order ${days(last)} days ago`); }
      if (cs) { s -= Math.min(30, cs * 15); why.push(`${cs} complaint${cs > 1 ? 's' : ''} in 6 months`); }
      s = Math.max(0, s);
      return { client: name, score: s, tone: s >= 70 ? 'green' : s >= 40 ? 'amber' : 'red', why: why.join(', ') || 'pays on time, orders regularly', orders: os.length, last };
    }).sort((a, b) => a.score - b.score);
  }
  app.get('/api/clients/health', auth, (req, res) => res.json(health()));
  function healthWeekly(force) {
    const n = ist(); if (!force && (!on('health') || n.getUTCDay() !== 1 || n.getUTCHours() < 10 || !once('health-week:' + todayStr()))) return null;
    const bad = health().filter(h => h.tone !== 'green'); if (!bad.length) return null;
    const text = `Client health (${todayStr()}):\n` + bad.slice(0, 15).map(h => `${h.tone === 'red' ? '🔴' : '🟠'} ${h.client} ${h.score}: ${h.why}`).join('\n');
    role('Marketing Head').forEach(u => tell(u, text, '/#clients')); return text;
  }

  /* ================= 6. Tally: unusual entries held ================= */
  AG('tallycheck', 'Tally check', 'Very large or unusual entries (B2B invoice without GSTIN) wait for Accounts before going to Tally', 'Accounts approves', ['Tally check']);
  db.exec('CREATE TABLE IF NOT EXISTS tally_hold (key TEXT PRIMARY KEY, status TEXT, reason TEXT, at INTEGER)');
  ctx.drafts.kind('tally_check', { label: 'Tally entry check', feat: 'checkInvoice', key: 'invoices', link: '/#dispatch',
    approve: (d, u) => { db.prepare("UPDATE tally_hold SET status = 'ok' WHERE key = ?").run(d.data.key); log('Tally check', 'released', d.data.key, u.name); },
    reject: (d, u, why) => { db.prepare("UPDATE tally_hold SET status = 'rejected', reason = ? WHERE key = ?").run(why, d.data.key); } });
  ctx.tallyHold = (key, v, kind) => {
    const r = db.prepare('SELECT status FROM tally_hold WHERE key = ?').get(key); if (r) return r.status !== 'ok';
    if (!on('tallycheck')) return false;
    const big = +((getKV('settings', {}) || {}).tallyBig) || 1000000, why = [];
    if (kind === 'invoice') { const t = inr(v.total, v.currency); if (t >= big) why.push(`large invoice ${money(t)}`); if (!v.export && !v.gstin && t >= 50000) why.push('no buyer GSTIN on a B2B invoice'); }
    if (kind === 'receipt') { const t = inr(v.amount, v.currency); if (t >= big) why.push(`large receipt ${money(t)}`); }
    if (!why.length) return false;
    db.prepare("INSERT OR IGNORE INTO tally_hold VALUES (?, 'held', ?, ?)").run(key, why.join('; '), Date.now());
    ctx.drafts.add('tally_check', key, { div: v.div, title: `${kind === 'invoice' ? v.id + ' · ' + v.client : (v.order + ' · ' + v.client)}`, sub: `Held from Tally: ${why.join('; ')}. Approve to send it to Tally.`, data: { key } });
    log('Tally check', 'held', key, why.join('; ')); return true;
  };

  /* ================= 7. Vendor bills ================= */
  AG('bills', 'Vendor bill agent', 'Vendor invoice mails matched to the PO; quantity or rate mismatch to Accounts', 'Accounts approves mismatches', ['Bill agent']);
  ctx.drafts.kind('vendor_bill', { label: 'Vendor bill mismatch', feat: 'checkInvoice', key: 'pos', link: '/#bills',
    approve: (d, u) => { db.prepare("UPDATE vendor_bills SET status = 'Accepted', by = ? WHERE id = ?").run(u.name, d.data.bill); log('Bill agent', 'accepted', d.data.bill, u.name); },
    reject: (d, u, why) => {
      db.prepare("UPDATE vendor_bills SET status = 'Disputed', notes = ?, by = ? WHERE id = ?").run(why, u.name, d.data.bill);
      const b = db.prepare('SELECT * FROM vendor_bills WHERE id = ?').get(d.data.bill), v = L('vendors').find(x => x.id === b.vendor) || {};
      const text = `Dear ${v.contact || v.name}, about your invoice ${b.inv_no} against ${b.po}: ${why}. Please send a corrected invoice. - Imperial accounts`;
      if (v.email) ctx.queueMail({ div: '', to: v.email, subject: `Invoice ${b.inv_no}: please correct`, body: text }); else if (v.phone) ctx.queueWA({ phone: v.phone, name: v.name, kind: 'vendor', text });
    } });
  function matchBill({ vendor, po, inv_no, qty, rate, total, source, by }) {
    const v = L('vendors').find(x => x.id === vendor || x.name === vendor) || {};
    const pos = L('pos').filter(p => p.vendor === v.id && ['Ordered', 'Received', 'Part received'].includes(p.status));
    const p = pos.find(x => po && x.id.toLowerCase() === String(po).toLowerCase()) || pos.sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
    const issues = [];
    if (!p) issues.push('no open PO found');
    else {
      const got = +p.receivedQty || (p.status === 'Received' ? +p.qty : 0);
      if (qty && Math.abs(qty - (got || p.qty)) / (got || p.qty) > 0.01) issues.push(`quantity ${qty} vs ${got ? 'received ' + got : 'ordered ' + p.qty} ${p.unit}`);
      if (rate && Math.abs(rate - p.rate) / p.rate > 0.01) issues.push(`rate ₹${rate} vs PO ₹${p.rate}`);
    }
    const status = issues.length ? 'Mismatch' : 'Matched';
    const r = db.prepare('INSERT OR IGNORE INTO vendor_bills (at,vendor,po,inv_no,qty,rate,total,status,notes,source,by) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(Date.now(), v.id || vendor, p ? p.id : (po || ''), inv_no || 'INV-' + Date.now(), +qty || 0, +rate || 0, +total || 0, status, issues.join('; '), source, by || 'Bill agent');
    if (!r.changes) return { dup: true };
    const id = r.lastInsertRowid;
    if (issues.length) ctx.drafts.add('vendor_bill', id, { div: p ? p.div : '', title: `${v.name || vendor} invoice ${inv_no || ''}`, sub: `${issues.join('; ')}${p ? ' · ' + p.id : ''}. Approve to accept, reject with a reason to ask the vendor to correct it.`, data: { bill: id } });
    else role('Accounts').forEach(u => tell(u, `Vendor bill ${inv_no} from ${v.name} matches ${p.id} (${money(total || p.qty * p.rate)}). Pay it on its due date.`, '/#bills'));
    log('Bill agent', status.toLowerCase(), id, `${v.name || vendor} ${inv_no || ''} ${issues.join('; ')}`);
    return { id, status, issues };
  }
  const prevMail = ctx.onMail;
  ctx.onMail = (box, m) => {
    if (prevMail) prevMail(box, m);
    if (!on('bills') || m.cat === 'spam') return;
    const from = String(m.from_addr || '').toLowerCase(), v = L('vendors').find(x => x.email && (x.email.toLowerCase() === from || x.email.split('@')[1] === from.split('@')[1]));
    const text = `${m.subject || ''}\n${m.body || m.preview || ''}`;
    if (!v || !/invoice|bill|tax invoice/i.test(text)) return;
    ai('You read a supplier invoice email for an Indian manufacturer. Reply JSON only: {"invoice_no": "", "po_no": "", "qty": number or 0, "unit": "", "rate": number or 0, "total": number or 0}. Numbers without commas or currency.', text.slice(0, 4000), 300)
      .then(x => { if (x && (x.invoice_no || x.total)) matchBill({ vendor: v.id, po: x.po_no, inv_no: x.invoice_no, qty: +x.qty, rate: +x.rate, total: +x.total, source: 'Mail' }); }).catch(() => { });
  };
  app.get('/api/bills', auth, (req, res) => { const u = userById(req.user.id); if (!(isOwner(u) || ['Accounts', 'Purchase & Store'].includes(u.role))) return res.sendStatus(403); const vs = L('vendors'); res.json(db.prepare('SELECT * FROM vendor_bills ORDER BY id DESC LIMIT 200').all().map(b => ({ ...b, vendorName: (vs.find(v => v.id === b.vendor) || {}).name || b.vendor }))); });
  app.post('/api/bills', auth, (req, res) => {
    const u = userById(req.user.id); if (!(isOwner(u) || ['Accounts', 'Purchase & Store'].includes(u.role))) return res.sendStatus(403);
    const b = req.body || {}; if (!b.vendor || !b.inv_no) return res.status(400).json({ error: 'Vendor and invoice number are needed' });
    res.json(matchBill({ vendor: b.vendor, po: b.po, inv_no: b.inv_no, qty: +b.qty, rate: +b.rate, total: +b.total, source: 'Entered', by: u.name }));
  });
  app.post('/api/bills/:id/paid', auth, (req, res) => { const u = userById(req.user.id); if (!(isOwner(u) || u.role === 'Accounts')) return res.sendStatus(403); db.prepare("UPDATE vendor_bills SET paid = 1, status = CASE WHEN status IN ('Matched','Accepted') THEN 'Paid' ELSE status END WHERE id = ?").run(+req.params.id); res.json({ ok: true }); });
  todoSrc(u => u.role !== 'Accounts' ? [] : db.prepare("SELECT * FROM vendor_bills WHERE status IN ('Matched','Accepted') AND paid = 0").all().map(b => ({ ref: 'bill:' + b.id, title: `Pay vendor bill ${b.inv_no} (${b.po})`, link: '/#bills' })));

  /* ================= 8. Monthly profit ================= */
  AG('profit', 'Monthly profit report', 'On the 1st: profit by client and product to the owners (server only, never sent to AI)', 'Report only', ['Profit report']);
  const costOf = code => { const v = L('vendors').filter(v => v.approved && v.rates && v.rates[code]).map(v => +v.rates[code]); const m = (getKV('market', {}) || {})[code]; return v.length ? Math.min(...v) : +m || 0; };
  const unitCost = pid => { const f = L('formulations').find(x => x.productId === pid && x.approved) || L('formulations').find(x => x.productId === pid); return f ? (f.items || []).reduce((a, i) => a + (+i.pct || 0) / 100 * costOf(i.code), 0) : 0; };
  function profit(month) {
    const os = L('orders').filter(o => String(o.date).slice(0, 7) === month && !['Rejected', 'Cancelled', 'Awaiting confirmation'].includes(o.status));
    const rows = os.map(o => { const rev = inr(o.qty * o.rate, o.currency), cost = (+o.qty || 0) * unitCost(o.productId); return { client: o.client, product: pOf(o.productId).name || o.productId, rev, cost, profit: rev - cost }; });
    const group = k => Object.values(rows.reduce((m, r) => { const g = m[r[k]] = m[r[k]] || { name: r[k], rev: 0, cost: 0, profit: 0 }; g.rev += r.rev; g.cost += r.cost; g.profit += r.profit; return m; }, {})).sort((a, b) => b.profit - a.profit);
    const t = rows.reduce((a, r) => ({ rev: a.rev + r.rev, cost: a.cost + r.cost, profit: a.profit + r.profit }), { rev: 0, cost: 0, profit: 0 });
    return { month, orders: os.length, total: t, byClient: group('client'), byProduct: group('product'), note: 'Raw material cost only (from approved recipes at today\'s best vendor rate); packing, power and labour not included.' };
  }
  app.get('/api/reports/profit', auth, (req, res) => { if (req.user.role !== 'Super Admin') return res.sendStatus(403); res.json(profit(/^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : todayStr().slice(0, 7))); });
  function profitMonthly(force) {
    const d = todayStr(); if (!force && (!on('profit') || d.slice(8) !== '01' || ist().getUTCHours() < 9 || !once('profit:' + d))) return null;
    const prev = addDays(d.slice(0, 8) + '01', -1).slice(0, 7), p = profit(prev);
    const text = `📊 ${prev} નફો (કાચા માલ પછી)\nવેચાણ: ${lakh(p.total.rev)} · કાચો માલ: ${lakh(p.total.cost)} · નફો: ${lakh(p.total.profit)} (${p.total.rev ? Math.round(p.total.profit / p.total.rev * 100) : 0}%)\n\nટોચના ગ્રાહકો:\n${p.byClient.slice(0, 5).map(c => `• ${c.name}: ${lakh(c.profit)}`).join('\n') || '—'}\n\nટોચના પ્રોડક્ટ:\n${p.byProduct.slice(0, 5).map(c => `• ${c.name}: ${lakh(c.profit)}`).join('\n') || '—'}`;
    if (ctx.ownerAlert) ctx.ownerAlert(text, 'profit-owner:' + prev); log('Profit report', 'sent', prev, lakh(p.total.profit)); return text;
  }

  /* ================= 9. Cash flow ================= */
  AG('cashflow', 'Cash-flow forecast', 'Money in and out for the next 5 weeks; owners warned on Monday if a week goes negative', 'Report only', ['Cash flow']);
  function cashflow() {
    const start = todayStr(), weeks = [0, 1, 2, 3, 4].map(i => ({ from: addDays(start, i * 7), to: addDays(start, i * 7 + 6), in: 0, out: 0, items: [] }));
    const wk = d => weeks.find(w => d >= w.from && d <= w.to) || (d < start ? weeks[0] : null);
    L('payments').filter(p => p.status === 'Pending' && p.due).forEach(p => { const w = wk(p.due); if (w) { w.in += inr(p.amount, p.currency); w.items.push(`+ ${p.client} ${money(p.amount, p.currency)}`); } });
    const vs = L('vendors');
    L('pos').filter(p => ['Ordered', 'Received', 'Part received'].includes(p.status) && !p.paid).forEach(p => { const v = vs.find(x => x.id === p.vendor) || {}, due = addDays(p.date || start, +v.creditDays || 30), w = wk(due); if (w) { w.out += (+p.qty || 0) * (+p.rate || 0); w.items.push(`− ${v.name || p.vendor} ${p.id} ${money(p.qty * p.rate)}`); } });
    const sal = users().filter(u => u.role !== 'Super Admin').reduce((a, u) => a + (+u.salary || 0), 0);
    weeks.forEach(w => { for (let d = w.from; d <= w.to; d = addDays(d, 1)) if (d.slice(8) === '01') { w.out += sal; w.items.push(`− Salaries ${money(sal)}`); } });
    weeks.forEach(w => { w.net = w.in - w.out; });
    return { weeks, note: 'Overdue payments are counted in this week. Vendor bills are due 30 days after the PO unless the vendor has its own credit days.' };
  }
  app.get('/api/reports/cashflow', auth, (req, res) => { const u = userById(req.user.id); if (!(isOwner(u) || u.role === 'Accounts')) return res.sendStatus(403); res.json(cashflow()); });
  function cashWarn(force) {
    const n = ist(); if (!force && (!on('cashflow') || n.getUTCDay() !== 1 || n.getUTCHours() < 9 || !once('cash:' + todayStr()))) return null;
    const c = cashflow(), bad = c.weeks.filter(w => w.net < 0); if (!bad.length && !force) return null;
    const text = `💰 આવતા 5 અઠવાડિયા (આવક − જાવક):\n${c.weeks.map(w => `${w.net < 0 ? '🔴' : '🟢'} ${w.from.slice(5)}: ${lakh(w.in)} − ${lakh(w.out)} = ${lakh(w.net)}`).join('\n')}`;
    if (ctx.ownerAlert) ctx.ownerAlert(text, 'cash-owner:' + todayStr()); role('Accounts').forEach(u => tell(u, text, '/#payments')); return text;
  }

  /* ================= 10 + 12. Production plan, expiry and FIFO ================= */
  AG('planning', 'Production planning', 'Weekly plan per reactor from confirmed orders, materials checked, oldest lots first', 'Production Head approves', ['Planning agent']);
  const capOf = m => +m.capacity || (() => { const x = String(m.name).match(/\((\d+(?:\.\d+)?)\s*(KL|MT|kg|L)\)/i); if (!x) return 0; const n = +x[1]; return /KL|MT/i.test(x[2]) ? n * 1000 : n; })();
  const fifo = code => { const i = L('inventory').find(x => x.code === code); return i ? (i.inward || []).filter(l => l.qa === 'Released' || !l.qa).sort((a, b) => String(a.date).localeCompare(String(b.date))).slice(0, 2).map(l => l.lot) : []; };
  function makePlan() {
    const wos = L('workorders').filter(w => w.approved && !w.dispatchedOn && !w.rejected), ms = L('machines'), orders = L('orders');
    const reactors = ms.filter(m => capOf(m) > 0 && !/filling|pack|line/i.test(m.name));
    const busy = {}, rows = [], inv = L('inventory');
    const workdays = []; for (let d = todayStr(); workdays.length < 7; d = addDays(d, 1)) if (new Date(d + 'T00:00:00Z').getUTCDay() !== 0 && !L('holidays').some(h => h.date === d)) workdays.push(d);
    wos.sort((a, b) => String(a.expected || '9').localeCompare(String(b.expected || '9'))).forEach(w => {
      const kinds = (ctx.factory ? ctx.factory.flowOf(w) : []).map(s => s.kind), qcAt = kinds.indexOf('qc');
      if (qcAt >= 0 && w.stage > qcAt) return; // already made
      const r = reactors.filter(m => m.div === w.div).sort((a, b) => (busy[a.id] || 0) - (busy[b.id] || 0))[0];
      const f = L('formulations').find(x => x.batch === w.formula) || L('formulations').find(x => x.productId === w.productId && x.approved);
      const short = f ? (f.items || []).filter(i => { const it = inv.find(x => x.code === i.code); return !it || it.qty < (+i.pct || 0) / 100 * (+w.qty || 0); }).map(i => (inv.find(x => x.code === i.code) || {}).name || i.code) : [];
      const lots = f ? (f.items || []).map(i => ({ m: (inv.find(x => x.code === i.code) || {}).name || i.code, lots: fifo(i.code) })).filter(x => x.lots.length) : [];
      if (!r) { rows.push({ day: workdays[0], machine: 'No reactor set up', wo: w.id, client: w.client, product: pOf(w.productId).name, qty: w.qty, unit: w.unit, batches: 1, short, lots, due: w.expected }); return; }
      const batches = Math.max(1, Math.ceil((+w.qty || 0) / capOf(r)));
      for (let b = 0; b < batches; b++) { const at = busy[r.id] || 0; busy[r.id] = at + 1; rows.push({ day: workdays[Math.min(at, workdays.length - 1)], machine: r.name, wo: w.id, client: w.client, product: pOf(w.productId).name, qty: Math.min(capOf(r), (+w.qty || 0) - b * capOf(r)), unit: w.unit, batch: `${b + 1}/${batches}`, short: b ? [] : short, lots: b ? [] : lots, due: w.expected, late: workdays[Math.min(at, workdays.length - 1)] > (w.expected || '9') }); }
    });
    return rows.sort((a, b) => a.day.localeCompare(b.day) || a.machine.localeCompare(b.machine));
  }
  ctx.drafts.kind('prod_plan', { label: 'Production plan', feat: 'approveWO', key: 'workorders', link: '/#planning',
    approve: (d, u) => { putMeta('prod_plan', { rows: d.data.rows, by: u.name, at: todayStr() }); role('Production Head').forEach(x => tell(x, `Production plan for the week approved by ${u.name}: ${d.data.rows.length} batches. Today's batches are on your My Day.`, '/#planning')); log('Planning agent', 'plan approved', d.id, u.name); } });
  function draftPlan(by) {
    const rows = makePlan(); if (!rows.length) return null;
    const id = ctx.drafts.add('prod_plan', 'plan:' + todayStr() + ':' + Date.now(), { title: `Production plan from ${rows[0].day}: ${rows.length} batches`, sub: `${[...new Set(rows.map(r => r.machine))].length} reactor(s)${rows.some(r => r.short.length) ? ' · ⚠ material short for ' + rows.filter(r => r.short.length).map(r => r.wo).join(', ') : ''}${rows.some(r => r.late) ? ' · ⚠ late for ' + [...new Set(rows.filter(r => r.late).map(r => r.wo))].join(', ') : ''}`, data: { rows, by } });
    log('Planning agent', 'plan drafted', id, `${rows.length} batches`); return id;
  }
  app.get('/api/planning', auth, (req, res) => { const u = userById(req.user.id); if (!(isOwner(u) || hasFeat(u, 'approveWO') || u.role === 'Production Head')) return res.sendStatus(403); res.json({ preview: makePlan(), current: meta('prod_plan', null), pending: ctx.drafts.list('prod_plan', 'pending').length }); });
  app.post('/api/planning', auth, (req, res) => { const u = userById(req.user.id); if (!(isOwner(u) || hasFeat(u, 'approveWO') || u.role === 'Production Head')) return res.sendStatus(403); res.json({ id: draftPlan(u.name) }); });
  todoSrc(u => u.role !== 'Production Head' ? [] : ((meta('prod_plan', null) || {}).rows || []).filter(r => r.day === todayStr()).map(r => ({ ref: `plan:${r.wo}:${r.batch || 1}:${r.day}`, title: `Batch ${r.batch || ''} of ${r.wo} on ${r.machine}: ${r.qty} ${r.unit} ${r.product}`, link: '/#workorders/' + r.wo })));
  function expiry() {
    const soon = addDays(todayStr(), 30), list = [];
    L('inventory').forEach(i => (i.inward || []).filter(l => l.expiry && l.expiry <= soon && l.qa !== 'Rejected' && !l.used).forEach(l => list.push({ i, l })));
    return list;
  }
  todoSrc(u => !['Purchase & Store', 'Production Head'].includes(u.role) ? [] : expiry().map(({ i, l }) => ({ ref: `exp:${i.code}:${l.lot}`, title: `${l.expiry < todayStr() ? 'Expired' : 'Expires ' + l.expiry}: ${i.name} lot ${l.lot} (${l.qty} ${i.unit}) — use it first or set it aside`, link: '/#inventory', prio: l.expiry < todayStr() ? 2 : 1 })));

  /* ================= 11. COA made when QC passes ================= */
  AG('coa', 'COA agent', 'COA made by itself when a batch passes QC; ready for dispatch', 'Auto', ['COA agent']);
  async function coaAuto() {
    if (!on('coa') || !ctx.makeDoc || !ctx.factory) return;
    const list = L('workorders'); let changed = false;
    for (const w of list.filter(w => w.approved && (w.qc || []).length && !w.coaFile && !w.qcHold)) {
      const kinds = ctx.factory.flowOf(w).map(s => s.kind), qcAt = kinds.indexOf('qc'); if (qcAt < 0 || w.stage <= qcAt) continue;
      try { const f = await ctx.makeDoc('coa', w); w.coaFile = f.url; changed = true; log('COA agent', 'COA made', w.id, w.client); } catch (e) { console.error('coa', e.message); }
    }
    if (changed) save('workorders', getKV('workorders', []).map(x => { const y = list.find(z => z.id === (x && x.id)); return y && y.coaFile && !x.coaFile ? { ...x, coaFile: y.coaFile } : x; }), 'COA agent');
  }

  /* ================= 13. Dispatch: transport and the client message ================= */
  AG('dispatchmsg', 'Dispatch message agent', 'Transport booked → truck, driver and arrival to the client', 'Marketing Head approves', ['Dispatch message']);
  const readyToShip = () => L('workorders').filter(w => { if (!w.approved || w.dispatchedOn || !ctx.factory) return false; const k = ctx.factory.flowOf(w).map(s => s.kind), at = k.indexOf('ship'); return at >= 0 && w.stage >= at; });
  ctx.drafts.kind('dispatch_msg', { label: 'Dispatch message', feat: 'approveOrder', key: 'orders', link: '/#shipping',
    approve: (d, u) => { const c = d.data; toClient(c.div, c.client, c, c.text, `${coName(c.div)}: your material is on the way (${c.wo})`); db.prepare("UPDATE dispatch_book SET status = 'Client told' WHERE wo = ?").run(c.wo); log('Dispatch message', 'sent', c.wo, `${c.client} after ${u.name} approved`); } });
  app.get('/api/shipping', auth, (req, res) => {
    const book = Object.fromEntries(db.prepare('SELECT * FROM dispatch_book').all().map(b => [b.wo, b]));
    const ship = Object.fromEntries(db.prepare('SELECT * FROM shipments').all().map(s => [s.ord, { ...s, history: JSON.parse(s.history || '[]') }]));
    res.json({ ready: readyToShip().map(w => ({ id: w.id, client: w.client, product: pOf(w.productId).name, qty: w.qty, unit: w.unit, expected: w.expected, div: w.div, book: book[w.id] || null })),
      exports: L('orders').filter(o => o.export && !['Rejected', 'Cancelled', 'Awaiting confirmation'].includes(o.status)).map(o => ({ id: o.id, client: o.client, country: o.country, product: pOf(o.productId).name, qty: o.qty, unit: o.unit, status: o.status, pack: o.exportPack || null, ship: ship[o.id] || null })), stages: STAGES });
  });
  app.post('/api/shipping/book', auth, (req, res) => {
    const u = userById(req.user.id), b = req.body || {}, w = L('workorders').find(x => x.id === b.wo);
    if (!w) return res.status(404).json({ error: 'Work order not found' });
    if (!b.truck || !b.eta) return res.status(400).json({ error: 'Truck number and arrival date are needed' });
    db.prepare('INSERT INTO dispatch_book VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(wo) DO UPDATE SET transporter = excluded.transporter, truck = excluded.truck, driver = excluded.driver, phone = excluded.phone, eta = excluded.eta, status = excluded.status, by = excluded.by, at = excluded.at')
      .run(w.id, String(b.transporter || '').slice(0, 80), String(b.truck).slice(0, 20).toUpperCase(), String(b.driver || '').slice(0, 60), String(b.phone || '').slice(0, 20), b.eta, 'Waiting for OK', u.name, Date.now());
    const c = contact(w.client), p = pOf(w.productId), base = process.env.PUBLIC_URL || '';
    const text = `Dear ${c.person ? c.person.split(' ')[0] : w.client + ' team'}, your ${p.name} (${w.qty} ${w.unit}, ${w.id}) is booked on truck ${String(b.truck).toUpperCase()}${b.transporter ? ' with ' + b.transporter : ''}. Driver: ${b.driver || '-'}${b.phone ? ', ' + b.phone : ''}. Expected arrival: ${b.eta}.${w.trackToken && base ? ' Track: ' + base + '/t/' + w.trackToken : ''} - ${coName(w.div)}`;
    ctx.drafts.add('dispatch_msg', w.id + ':' + Date.now(), { div: w.div, title: `${w.id} · ${w.client}: truck ${String(b.truck).toUpperCase()}`, sub: `"${text.slice(0, 180)}"`, data: { wo: w.id, client: w.client, div: w.div, phone: c.phone, email: c.email, text } });
    res.json({ ok: true });
  });
  todoSrc(u => u.role !== 'Purchase & Store' && u.role !== 'Production Head' ? [] : readyToShip().filter(w => !db.prepare('SELECT 1 FROM dispatch_book WHERE wo = ?').get(w.id)).map(w => ({ ref: 'book:' + w.id, title: `Book transport for ${w.id} (${w.client}) and enter the truck in Dispatch & shipments`, link: '/#shipping', prio: 1 })));

  /* ================= 14. Export document pack ================= */
  AG('exportpack', 'Export document agent', 'Commercial invoice, packing list and COO request from the order', 'Marketing Head approves', ['Export agent']);
  ctx.drafts.kind('export_pack', { label: 'Export documents', feat: 'approveOrder', key: 'orders', link: '/#shipping',
    approve: (d, u) => {
      const o = L('orders').find(x => x.id === d.data.order); if (!o) return false;
      const c = contact(o.client), st = getKV('settings', {}) || {}, att = JSON.stringify(d.data.files.map(f => ({ p: f.url, n: f.name })));
      const text = `Dear ${c.person ? c.person.split(' ')[0] : o.client + ' team'}, please find the commercial invoice and packing list for ${o.id} attached for your review before shipment. - ${coName(o.div)}`;
      if (c.email) ctx.queueMail({ div: o.div, to: c.email, subject: `${coName(o.div)}: export documents ${o.id}`, body: text, attach: att });
      if (st.chaEmail) ctx.queueMail({ div: o.div, to: st.chaEmail, subject: `Shipping documents ${o.id} (${o.client}, ${o.country})`, body: `Please prepare the shipping bill.\n\n${d.data.sb}`, attach: att });
      if (st.chamberEmail) ctx.queueMail({ div: o.div, to: st.chamberEmail, subject: `Certificate of origin request: ${o.id}`, body: d.data.coo, attach: att });
      const os = L('orders'), x = os.find(y => y.id === o.id); x.exportPack = { files: d.data.files, at: todayStr(), by: u.name, cooRequested: !!st.chamberEmail, cha: !!st.chaEmail }; save('orders', os, u.name);
      log('Export agent', 'documents sent', o.id, `${o.client} after ${u.name} approved`);
    } });
  async function exportPack(force) {
    if (!on('exportpack') || !ctx.makeDoc) return;
    for (const o of L('orders').filter(o => o.export && !o.exportPack && ['Awaiting payment', 'In production', 'Ready', 'Dispatched'].includes(o.status))) {
      if (!force && ctx.drafts.exists('export_pack', o.id)) continue;
      let files = []; try { files = [await ctx.makeDoc('commercial', o), await ctx.makeDoc('packing', o)]; } catch (e) { console.error('export docs', e.message); continue; }
      const p = pOf(o.productId), co = coName(o.div);
      const sb = `Exporter: ${co}\nConsignee: ${o.client}, ${o.country}\nGoods: ${o.export && p.alias ? p.alias : p.name}, ${o.qty} ${o.unit}${p.haz ? ' (hazardous: UN no. and class as per MSDS)' : ''}\nValue: ${o.currency} ${(o.qty * o.rate).toFixed(2)}\nOrder: ${o.id}${o.poNo ? ', buyer PO ' + o.poNo : ''}\nPort of loading: Mundra`;
      const coo = `Dear Sir, please issue a certificate of origin for our export ${o.id} to ${o.client}, ${o.country}: ${p.alias || p.name}, ${o.qty} ${o.unit}. Commercial invoice and packing list attached. - ${co}`;
      ctx.drafts.add('export_pack', o.id, { div: o.div, title: `${o.id} · ${o.client} (${o.country})`, sub: `Commercial invoice + packing list ready; COO request${(getKV('settings', {}) || {}).chaEmail ? ' and CHA mail' : ''} drafted.`, data: { order: o.id, files, sb, coo } });
      log('Export agent', 'documents drafted', o.id, o.client);
    }
  }

  /* ================= 15. Shipment tracker ================= */
  const STAGES = ['Booked', 'Loaded', 'Departed', 'Arrived at port', 'Customs cleared', 'Delivered'];
  AG('shipments', 'Shipment tracker', 'Each stage update goes to the client; a late arrival becomes a to-do', 'Auto', ['Shipment tracker']);
  app.post('/api/shipping/track', auth, (req, res) => {
    const u = userById(req.user.id), b = req.body || {}, o = L('orders').find(x => x.id === b.order);
    if (!o) return res.status(404).json({ error: 'Order not found' });
    if (!STAGES.includes(b.stage)) return res.status(400).json({ error: 'Choose a stage' });
    const cur = db.prepare('SELECT * FROM shipments WHERE ord = ?').get(o.id), hist = cur ? JSON.parse(cur.history || '[]') : [];
    hist.push({ stage: b.stage, at: todayStr(), by: u.name, note: String(b.note || '').slice(0, 200) });
    const s = { mode: b.mode || (cur && cur.mode) || 'Sea', carrier: String(b.carrier || (cur && cur.carrier) || '').slice(0, 60), number: String(b.number || (cur && cur.number) || '').slice(0, 40), eta: b.eta || (cur && cur.eta) || '' };
    db.prepare('INSERT INTO shipments VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(ord) DO UPDATE SET mode = excluded.mode, carrier = excluded.carrier, number = excluded.number, stage = excluded.stage, eta = excluded.eta, updated = excluded.updated, history = excluded.history')
      .run(o.id, s.mode, s.carrier, s.number, b.stage, s.eta, Date.now(), JSON.stringify(hist));
    if (on('shipments')) {
      const c = contact(o.client), p = pOf(o.productId);
      const text = `Dear ${c.person ? c.person.split(' ')[0] : o.client + ' team'}, update on your order ${o.id} (${p.alias || p.name}): ${b.stage}${s.number ? ` · ${s.mode === 'Air' ? 'AWB' : 'container/BL'} ${s.number}` : ''}${s.carrier ? ' · ' + s.carrier : ''}${s.eta && b.stage !== 'Delivered' ? ' · ETA ' + s.eta : ''}.${b.note ? ' ' + b.note : ''} - ${coName(o.div)}`;
      toClient(o.div, o.client, c, text, `${coName(o.div)}: shipment ${o.id} ${b.stage}`);
      log('Shipment tracker', b.stage, o.id, `${o.client} told`);
    }
    res.json({ ok: true });
  });
  todoSrc(u => u.role !== 'Marketing Head' ? [] : db.prepare("SELECT * FROM shipments WHERE stage != 'Delivered' AND eta != '' AND eta < ?").all(todayStr()).map(s => ({ ref: `ship-late:${s.ord}:${s.eta}`, title: `Shipment ${s.ord} is past its ETA (${s.eta}): check with ${s.carrier || 'the carrier'} and update the stage`, link: '/#shipping', prio: 1 })));

  /* ---------- Timers ---------- */
  async function tick() { instant(); nurture(); await dormant(); healthWeekly(); profitMonthly(); cashWarn(); await coaAuto(); await exportPack(); if (ist().getUTCDay() === 1 && hm() >= '08:00' && on('planning') && once('plan-week:' + todayStr())) draftPlan('Planning agent'); }
  setInterval(() => tick().catch(e => console.error('ops agents', e)), 15 * 60e3).unref();
  setTimeout(() => tick().catch(() => { }), 25e3).unref();
  let tm = null; ctx.afterSaveHooks.push(key => { if (['workorders', 'orders'].includes(key)) { clearTimeout(tm); tm = setTimeout(() => { coaAuto().catch(() => { }); exportPack().catch(() => { }); }, 1500); } });
  app.post('/api/ops-agents/run', auth, async (req, res) => {
    if (req.user.role !== 'Super Admin' && !hasFeat(req.user, 'agent')) return res.sendStatus(403);
    instant(); nurture(); await dormant(); await coaAuto(); await exportPack();
    res.json({ ok: true, health: healthWeekly(true), profit: profitMonthly(true), cash: cashWarn(true) });
  });
  ctx.ensurePages && ctx.ensurePages({ planning: ['Production Head'], shipping: ['Marketing Head', 'Sales Executive', 'Accounts', 'Purchase & Store', 'Production Head'], bills: ['Accounts', 'Purchase & Store'] });
  ctx.ops = { health, profit, cashflow, makePlan, draftPlan, matchBill, coaAuto, exportPack, instant, nurture, dormant, expiry, STAGES };
  return ctx.ops;
};
