/* Phase 1 agents and the Agent Control Center.
   - Order agent: a client's PO (WhatsApp or work mail) becomes a draft sales order "Awaiting confirmation" with checks
     (rate against the price list and the last order, PO number, usual payment terms, overdue amounts, new client); a
     person confirms it in Approvals (then the payment plan and the client confirmation follow).
   - Payments agent: money coming in is read from client WhatsApp messages and screenshots, bank alert mails, bank SMS
     (forwarded by an SMS-forwarder app) and uploaded bank statements, matched to the pending instalment, and Accounts
     confirms it in Approvals (then the payment is marked received, Tally gets it, the client gets a thank-you).
   - Owner brief: every morning (8:30 IST) a short Gujarati WhatsApp to Daddy and Kaka; instant notes for a big order,
     a big payment or a complaint.
   - Control Center: each agent on/off, an emergency stop for all of them, and the log of what they did. */
const crypto = require('crypto');

module.exports = function agents(ctx) {
  const { app, db, auth, getKV, hasFeat, userPages, userDivs, canSee, todayStr } = ctx;
  const save = (k, v, by) => (ctx.saveKV ? ctx.saveKV(k, v, by) : ctx.putKV(k, v, by));
  const log = (...a) => ctx.agentLog && ctx.agentLog(...a);
  const L = k => getKV(k, []) || [];
  const IST = 5.5 * 36e5, istNow = () => new Date(Date.now() + IST);
  const money = (a, c) => (c === 'USD' ? '$' : '₹') + Math.round(+a || 0).toLocaleString('en-IN');
  const last10 = p => String(p || '').replace(/\D/g, '').slice(-10);
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + (+n || 0)); return x.toISOString().slice(0, 10); };

  /* ---------- Control Center settings ---------- */
  const DEF = { stopAll: false, order: true, payment: true, brief: true, production: true, procurement: true, dispatch: true, leads: true, people: true, machines: true, briefTime: '08:30', briefExtra: [], bigOrder: 500000, bigPay: 500000 };
  const cfg = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'agents'").get(); return { ...DEF, ...(r ? JSON.parse(r.v) : {}) }; };
  const on = name => { const c = cfg(); return !c.stopAll && c[name] !== false; };
  ctx.agentsStopped = () => cfg().stopAll;
  const canAdmin = u => u.role === 'Super Admin' || hasFeat(u, 'agent');

  /* ---------- Groq (shared with the follow-up agent) ---------- */
  const groq = async (sys, user) => { const A = ctx.agent; if (!A || !A.groq || !A.KEY()) return null; try { return await A.groq([{ role: 'system', content: sys }, { role: 'user', content: user }], 700); } catch (e) { return null; } };

  /* ================= Order agent ================= */
  function clientByContact({ phone, email, name }) {
    const cs = L('clients');
    return cs.find(c => phone && [c.whatsapp, c.phone].some(x => x && last10(x) === last10(phone))) || cs.find(c => email && same(c.email, email)) || (email && cs.find(c => c.email && c.email.split('@')[1] === String(email).split('@')[1] && !/gmail|yahoo|outlook|hotmail|rediff/i.test(email))) || cs.find(c => name && same(c.name, name)) || null;
  }
  const PO_WORDS = /\b(purchase order|p\.?\s?o\.?\s*(no|number|#)?\s*[:\-]?\s*[A-Z0-9\/-]{3,}|please supply|kindly supply|we are pleased to place|place (an |the )?order|confirm(ed)? (the )?order|order (for|of)\s+\d|order bhej|order de (rahe|diya)|order confirm|ऑर्डर|ઓર્ડર)\b/i;
  async function orderIngest({ source, text, phone, email, from_name, ref }) {
    if (!on('order') || !text || !PO_WORDS.test(text)) return null;
    const client = clientByContact({ phone, email, name: from_name });
    const prods = L('products').filter(p => p && (!client || !client.div || (ctx.grp ? ctx.grp(p.div) === ctx.grp(client.div) : true)));
    const lastOrders = L('orders').filter(o => client && same(o.client, client.name)).slice(0, 5).map(o => ({ product_id: o.productId, qty: o.qty, unit: o.unit, rate: o.rate, currency: o.currency }));
    const sys = `You read purchase orders sent to an Indian manufacturer. From the message, extract the order. Use only what the message says; leave a field empty if it is not there. product_id must be one of the given ids (match by name or export name) or "". Reply with JSON only: {"is_order": true/false, "product_id": "", "qty": number or 0, "unit": "", "rate": number or 0, "currency": "INR" or "USD" or "", "po_no": "", "delivery": "", "notes": ""}. is_order is true only when the client is clearly placing or confirming an order (not asking for a rate).`;
    const x = await groq(sys, JSON.stringify({ products: prods.map(p => ({ id: p.id, name: p.name, export_name: p.alias || '', unit: p.unit })), client_previous_orders: lastOrders, message: String(text).slice(0, 4000) }));
    if (!x || !x.is_order) return null;
    const p = prods.find(q => q.id === x.product_id); if (!p || !(+x.qty > 0)) { log('Order agent', 'could not read the order', ref, (client ? client.name : from_name || phone || email) + ': product or quantity unclear'); return null; }
    const name = client ? client.name : (from_name || phone || email);
    const dup = L('orders').find(o => same(o.client, name) && ((x.po_no && same(o.poNo, x.po_no)) || (o.productId === p.id && +o.qty === +x.qty && o.date >= addDays(todayStr(), -3))));
    if (dup) { log('Order agent', 'duplicate skipped', dup.id, `same order already as ${dup.id}`); return null; }
    const country = (client && client.country) || 'India', exp = !/india/i.test(country), last = L('orders').find(o => same(o.client, name) && o.productId === p.id);
    const list = exp ? (+p.usd || 0) : (+p.price || 0), rate = +x.rate || (last ? last.rate : list);
    const pd = ((getKV('settings', {}) || {}).payDefaults || {})[exp ? 'export' : 'local'] || {};
    const terms = (last && last.terms) || pd.terms || (exp ? [{ pct: 30, days: 0 }, { pct: 70, days: 45 }] : [{ pct: 50, days: 0 }, { pct: 50, days: 30 }]);
    const checks = [];
    if (!client) checks.push('new client, not in Clients');
    if (!x.po_no) checks.push('no PO number in the message');
    if (!x.rate) checks.push(`rate not in the PO, used ${last ? 'last order' : 'list'} rate`);
    if (list && rate < list) checks.push(`rate ${rate} is below the list rate ${list}`);
    if (x.unit && p.unit && !same(x.unit, p.unit)) checks.push(`PO unit ${x.unit}, product unit ${p.unit}`);
    if (+x.qty < (+p.moq || 0)) checks.push(`quantity below MOQ ${p.moq}`);
    const od = L('payments').filter(q => same(q.client, name) && q.status === 'Pending' && q.due && q.due < todayStr());
    const id = 'SO-' + ctx.reserve('SO', 1);
    const o = { id, div: p.div, client: name, country, export: exp, currency: exp ? 'USD' : 'INR', productId: p.id, qty: +x.qty, unit: p.unit, rate, poNo: x.po_no || '', poReceived: !!x.po_no, approvedBy: '', terms, lc: false, date: todayStr(), status: 'Awaiting confirmation',
      source, agent: true, checks, delivery: x.delivery || '', agentNote: String(x.notes || '').slice(0, 200), phone: phone || '', email: email || '', poText: String(text).slice(0, 1500) };
    const os = L('orders'); os.unshift(o); save('orders', os, 'order agent');
    log('Order agent', 'draft sales order', id, `${name}: ${p.name} ${x.qty} ${p.unit} @ ${rate} from ${source}${checks.length ? ' · ' + checks.join('; ') : ''}`);
    return o;
  }

  /* ================= Payments agent ================= */
  const BANK_FROM = /(hdfcbank|icicibank|sbi\.co|onlinesbi|axisbank|kotak|yesbank|idfcfirst|bankofbaroda|bobibanking|pnb|unionbank|canarabank|indusind|federalbank|rblbank|aubank|idbi|bankofindia|centralbank|iob|ucobank|cosmos|saraswat|kalupur|sbm)/i;
  function parse(text) {
    const t = String(text || '').replace(/\s+/g, ' ');
    const am = t.match(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)/i) || t.match(/(?:credited|received|deposited)\D{0,25}([\d,]{3,}(?:\.\d{1,2})?)/i) || t.match(/\b([\d,]{4,}(?:\.\d{1,2})?)\s*(?:rs|inr|rupees)/i);
    const utr = t.match(/\b(?:utr|ref(?:erence)?(?:\s*no)?|txn(?:\s*id)?|imps|neft|rtgs|upi(?:\s*ref)?)\s*[:.#-]?\s*(?:no\.?\s*)?([A-Z0-9]{10,22})\b/i) || t.match(/\b(\d{12})\b/);
    const from = t.match(/\b(?:from|by)\s+([A-Za-z][A-Za-z .&]{2,40}?)(?=\s+(?:on|via|a\/c|ac|ref|utr|imps|neft|rtgs|upi|\.|,)|$)/i);
    return { amount: am ? +am[1].replace(/,/g, '') : 0, utr: utr ? utr[1].toUpperCase() : '', from: from ? from[1].trim() : '' };
  }
  const tok = s => String(s || '').toLowerCase().replace(/pvt|ltd|private|limited|llp|co\b|company|industries|m\/s|&/g, ' ').split(/[^a-z0-9]+/).filter(w => w.length > 2);
  function match({ amount, from, client }) {
    const pend = L('payments').filter(p => p && p.status === 'Pending');
    let cands = client ? pend.filter(p => same(p.client, client)) : pend;
    if (amount) { const near = cands.filter(p => Math.abs(p.amount - amount) <= Math.max(2, p.amount * 0.005)); if (near.length) cands = near; else if (!client) cands = []; }
    if (from && cands.length > 1) { const f = tok(from); const sc = c => tok(c.client).filter(w => f.includes(w)).length; const best = Math.max(...cands.map(sc)); if (best > 0) cands = cands.filter(c => sc(c) === best); }
    if (!cands.length) return null;
    cands.sort((a, b) => (a.due || '').localeCompare(b.due || ''));
    const p = cands[0], exact = amount && Math.abs(p.amount - amount) <= Math.max(2, p.amount * 0.005);
    return { p, text: `${p.order} ${p.label} ${money(p.amount, p.currency)} (due ${p.due})${amount && !exact ? ` · amount differs: received ${money(amount)}` : ''}` };
  }
  function payIngest({ source, text, amount, utr, from_name, phone, client, file }) {
    if (!on('payment')) return null;
    const pr = parse(text); amount = amount || pr.amount; utr = utr || pr.utr; const payer = from_name || pr.from;
    if (!client) { const c = clientByContact({ phone, name: payer }); if (c) client = c.name; }
    if (!client && payer) { const f = tok(payer); const hit = [...new Set(L('payments').filter(p => p.status === 'Pending').map(p => p.client))].find(c => { const ct = tok(c); return ct.length && ct.filter(w => f.includes(w)).length >= Math.min(2, ct.length); }); if (hit) client = hit; }
    if (!amount && !file && !utr) return null;
    const h = crypto.createHash('sha256').update(utr ? 'utr:' + utr : source + ':' + (text || file || '') + ':' + amount).digest('hex');
    if (db.prepare('SELECT 1 FROM pay_matches WHERE hash = ?').get(h)) return null;
    if (utr && L('payments').some(p => p.utr === utr)) return null; // already recorded
    const m = match({ amount, from: payer, client });
    const id = db.prepare(`INSERT INTO pay_matches (at,source,from_name,phone,amount,utr,text,file,client,payment_id,match_text,div,status,hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'pending',?)`)
      .run(Date.now(), source, payer || '', phone || '', amount || 0, utr || '', String(text || '').slice(0, 1000), file || '', client || (m ? m.p.client : ''), m ? m.p.id : '', m ? m.text : '', m ? m.p.div : '', h).lastInsertRowid;
    log('Payments agent', 'payment found', id, `${source}: ${amount ? money(amount) : 'amount not read'} ${client || payer || ''}${m ? ' → ' + m.text : ' → no match yet'}`);
    ctx.approvals && setTimeout(ctx.approvals.sync, 50);
    return id;
  }
  function confirm(id, u) {
    const m = db.prepare('SELECT * FROM pay_matches WHERE id = ?').get(id); if (!m) return false;
    if (!m.payment_id) throw new Error('Choose the instalment first: open Payments → Money received');
    const ps = L('payments'), p = ps.find(x => x.id === m.payment_id); if (!p) throw new Error('The instalment is gone');
    if (p.status === 'Received') throw new Error('Already marked received');
    p.status = 'Received'; p.paidOn = todayStr(); p.utr = m.utr || p.utr || ''; p.receivedVia = m.source; p.confirmedBy = u.name; if (m.amount && Math.abs(m.amount - p.amount) > 2) p.receivedAmount = m.amount;
    save('payments', ps, u.name);
    const os = L('orders'), o = os.find(x => x.id === p.order); if (o && o.status === 'Awaiting payment') { o.status = 'Payment received'; save('orders', os, u.name); }
    db.prepare("UPDATE pay_matches SET status = 'confirmed', by = ?, decided = ? WHERE id = ?").run(u.name, Date.now(), id);
    const c = L('clients').find(x => same(x.name, p.client)) || {}, phone = m.phone || c.whatsapp || c.phone;
    if (phone) ctx.queueWA({ phone, name: p.client, kind: 'agent', text: `Thank you! We have received ${money(m.amount || p.amount, p.currency)} for order ${p.order}${m.utr ? ' (UTR ' + m.utr + ')' : ''}. - Accounts, ${(((getKV('settings', {}) || {}).companies || {})[p.div] || {}).legal || 'Imperial'}` });
    log('Payments agent', 'payment confirmed', p.id, `${u.name} confirmed ${money(m.amount || p.amount, p.currency)} for ${p.order}`);
    return true;
  }
  function dismiss(id, u, why) { db.prepare("UPDATE pay_matches SET status = 'dismissed', by = ?, decided = ?, reason = ? WHERE id = ?").run(u.name, Date.now(), why || '', id); return true; }
  ctx.payments = { ingest: payIngest, confirm, dismiss, parse, match };
  const mayPay = u => u.role === 'Super Admin' || hasFeat(u, 'confirmReceipt') || userPages(u).includes('payments');
  app.get('/api/pay/matches', auth, (req, res) => {
    if (!mayPay(req.user)) return res.sendStatus(403);
    res.json(db.prepare("SELECT * FROM pay_matches ORDER BY id DESC LIMIT 100").all().filter(m => !m.div || req.user.role === 'Super Admin' || !userDivs(req.user).length || canSee(userDivs(req.user), 'payments', m.div)));
  });
  app.post('/api/pay/matches/:id/assign', auth, (req, res) => {
    if (!mayPay(req.user)) return res.sendStatus(403);
    const p = L('payments').find(x => x.id === req.body.payment_id && x.status === 'Pending'); if (!p) return res.status(400).json({ error: 'Choose a pending instalment' });
    db.prepare("UPDATE pay_matches SET payment_id = ?, client = ?, div = ?, match_text = ? WHERE id = ? AND status = 'pending'").run(p.id, p.client, p.div, `${p.order} ${p.label} ${money(p.amount, p.currency)} (due ${p.due}) · chosen by ${req.user.name}`, +req.params.id);
    db.prepare("UPDATE approvals SET sub = ? WHERE kind = 'receipt' AND ref = ? AND status = 'pending'").run(`${p.order} ${p.label} ${money(p.amount, p.currency)} · chosen by ${req.user.name}`, String(req.params.id));
    res.json({ ok: true });
  });
  // Bank SMS forwarded by an app on the accounts phone (header X-Pay-Key = PAY_SMS_KEY).
  app.post('/api/pay/sms', (req, res) => {
    const k = process.env.PAY_SMS_KEY; if (!k || req.get('X-Pay-Key') !== k) return res.sendStatus(401);
    const text = String((req.body || {}).text || (req.body || {}).message || '');
    if (!/credit|received|deposit/i.test(text) || /debited|spent|withdrawn|otp/i.test(text)) return res.json({ ok: true, skipped: true });
    res.json({ ok: true, id: payIngest({ source: 'Bank SMS', text }) });
  });
  // Bank statement: rows read in the browser from CSV or Excel.
  app.post('/api/pay/statement', auth, (req, res) => {
    if (!mayPay(req.user)) return res.sendStatus(403);
    const rows = (Array.isArray(req.body.rows) ? req.body.rows : []).slice(0, 2000);
    let found = 0, matched = 0;
    rows.forEach(r => { const amt = +String(r.credit || '').replace(/[^\d.]/g, ''); if (!(amt > 0)) return; const id = payIngest({ source: 'Bank statement', text: `${r.date || ''} ${r.narration || ''}`, amount: amt, utr: String(r.ref || '').replace(/\W/g, '').toUpperCase().slice(0, 22) || '' }); if (id) { found++; if (db.prepare('SELECT payment_id FROM pay_matches WHERE id = ?').get(id).payment_id) matched++; } });
    res.json({ ok: true, credits: rows.length, found, matched });
  });

  /* ================= Mail coming in ================= */
  ctx.onMail = (box, m) => {
    try {
      const from = String(m.from_addr || ''), text = `${m.subject || ''}\n${m.body || m.preview || ''}`;
      if (BANK_FROM.test(from.split('@')[1] || '') && /credit|received|deposit/i.test(text) && !/debited|otp/i.test(text)) return payIngest({ source: 'Bank mail', text });
      if (/remittance|payment advice|utr|neft|rtgs|transferred|payment (has been )?(made|released)/i.test(text)) payIngest({ source: 'Client mail', text, from_name: m.from_name, client: (clientByContact({ email: from }) || {}).name });
      if (m.cat === 'work' && PO_WORDS.test(text)) orderIngest({ source: 'Mail', text, email: from, from_name: m.from_name, ref: m.id }).catch(e => console.error('order agent', e));
    } catch (e) { console.error('mail agents', e); }
  };

  /* ================= Owner brief ================= */
  const owners = () => db.prepare("SELECT * FROM users WHERE active = 1 AND role = 'Super Admin'").all().filter(u => u.simple || cfg().briefAll);
  function briefText(lang = 'gu') {
    const d = todayStr(), y = addDays(d, -1), inr = p => (p.currency === 'USD' ? p.amount * 84 : +p.amount || 0);
    const orders = L('orders').filter(o => o.date === y && o.status !== 'Rejected'), paid = L('payments').filter(p => p.status === 'Received' && p.paidOn === y);
    const disp = L('workorders').filter(w => w.dispatchedOn === y), prodN = L('workorders').filter(w => w.approved && !w.dispatchedOn).length;
    const od = L('payments').filter(p => p.status === 'Pending' && p.due && p.due < d), top = [...od].sort((a, b) => inr(b) - inr(a))[0];
    const appr = db.prepare("SELECT kind, COUNT(*) n FROM approvals WHERE status = 'pending' GROUP BY kind").all(), apprN = appr.reduce((a, r) => a + r.n, 0);
    const low = L('inventory').filter(i => i.qty < i.min).length;
    const wa = db.prepare("SELECT COUNT(DISTINCT phone) n FROM wa_inbox WHERE status = 'needs_attention'").get().n;
    const val = orders.reduce((a, o) => a + (o.currency === 'USD' ? o.qty * o.rate * 84 : o.qty * o.rate), 0);
    const R = n => '₹' + Math.round(n).toLocaleString('en-IN');
    const date = new Date(d + 'T00:00:00Z').toLocaleDateString(lang === 'gu' ? 'gu-IN' : lang === 'hi' ? 'hi-IN' : 'en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
    const monday = new Date(d + 'T00:00:00Z').getUTCDay() === 1;
    const wk = monday ? (() => { const s = addDays(d, -7); const o = L('orders').filter(x => x.date >= s && x.date < d && x.status !== 'Rejected'), p = L('payments').filter(x => x.status === 'Received' && x.paidOn >= s && x.paidOn < d);
      return { n: o.length, v: o.reduce((a, x) => a + (x.currency === 'USD' ? x.qty * x.rate * 84 : x.qty * x.rate), 0), p: p.reduce((a, x) => a + inr(x), 0) }; })() : null;
    if (lang === 'gu') return [`🌅 Imperial ગ્રુપ · ${date}`, '', '*ગઈકાલે*', `• નવા ઓર્ડર: ${orders.length}${orders.length ? ' (' + R(val) + ')' : ''}`, `• આવેલું પેમેન્ટ: ${paid.length ? R(paid.reduce((a, p) => a + inr(p), 0)) + ' (' + paid.length + ')' : 'નથી'}`, `• ડિસ્પેચ: ${disp.length}`,
      '', '*આજે ધ્યાન આપવું*', `• મુદત વીતેલું પેમેન્ટ: ${od.length ? od.length + ', કુલ ' + R(od.reduce((a, p) => a + inr(p), 0)) + (top ? ' (સૌથી મોટું: ' + top.client + ' ' + R(inr(top)) + ')' : '') : 'નથી'}`, `• ઉત્પાદનમાં બેચ: ${prodN}`,
      `• મંજૂરી બાકી: ${apprN}`, `• ઓછો સ્ટોક: ${low} વસ્તુ`, `• WhatsApp પર જવાબ બાકી: ${wa}`, ...(wk ? ['', '*ગયા અઠવાડિયે*', `• ઓર્ડર: ${wk.n} (${R(wk.v)})`, `• પેમેન્ટ આવ્યું: ${R(wk.p)}`] : [])].join('\n');
    if (lang === 'hi') return [`🌅 Imperial ग्रुप · ${date}`, '', '*कल*', `• नए ऑर्डर: ${orders.length}${orders.length ? ' (' + R(val) + ')' : ''}`, `• आया पेमेंट: ${paid.length ? R(paid.reduce((a, p) => a + inr(p), 0)) : 'नहीं'}`, `• डिस्पैच: ${disp.length}`,
      '', '*आज ध्यान दें*', `• बकाया पेमेंट: ${od.length ? od.length + ', कुल ' + R(od.reduce((a, p) => a + inr(p), 0)) : 'नहीं'}`, `• उत्पादन में बैच: ${prodN}`, `• मंज़ूरी बाकी: ${apprN}`, `• कम स्टॉक: ${low}`, `• WhatsApp जवाब बाकी: ${wa}`].join('\n');
    return [`🌅 Imperial Group · ${date}`, '', '*Yesterday*', `• New orders: ${orders.length}${orders.length ? ' (' + R(val) + ')' : ''}`, `• Payments received: ${paid.length ? R(paid.reduce((a, p) => a + inr(p), 0)) : 'none'}`, `• Dispatches: ${disp.length}`,
      '', '*Needs attention today*', `• Overdue payments: ${od.length ? od.length + ', ' + R(od.reduce((a, p) => a + inr(p), 0)) + (top ? ' (largest: ' + top.client + ')' : '') : 'none'}`, `• Batches in production: ${prodN}`, `• Approvals waiting: ${apprN}`, `• Low stock: ${low}`, `• WhatsApp chats waiting: ${wa}`].join('\n');
  }
  function sendBrief(force) {
    const c = cfg(); if (!force && !on('brief')) return { sent: 0 };
    const list = owners(), extra = (c.briefExtra || []).filter(x => last10(x).length === 10);
    let sent = 0;
    list.forEach(u => { const t = briefText(u.lang || 'gu'); if (ctx.addNotifs) ctx.addNotifs([{ to: u.id, text: t.split('\n')[0] + ': open the dashboard for the summary', link: '/' }]); if (u.phone) { ctx.queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'brief', text: t }); sent++; } });
    extra.forEach(p => { ctx.queueWA({ phone: p, name: 'Owner', kind: 'brief', text: briefText('gu') }); sent++; });
    log('Owner brief', 'sent', todayStr(), `${sent} WhatsApp${sent === 1 ? '' : 's'}${list.filter(u => !u.phone).length ? ' · no WhatsApp number on ' + list.filter(u => !u.phone).map(u => u.name).join(', ') : ''}`);
    return { sent, text: briefText('gu'), owners: list.map(u => ({ name: u.name, phone: !!u.phone })) };
  }
  setInterval(() => {
    const c = cfg(), n = istNow(), hm = String(n.getUTCHours()).padStart(2, '0') + ':' + String(n.getUTCMinutes()).padStart(2, '0'), day = todayStr();
    if (!on('brief') || hm < c.briefTime || db.prepare('SELECT 1 FROM meta WHERE k = ?').get('brief:' + day)) return;
    db.prepare('INSERT INTO meta VALUES (?, ?)').run('brief:' + day, '1'); sendBrief();
  }, 60e3).unref();
  // Instant notes for the owners
  ctx.ownerAlert = (text, key) => {
    if (!on('brief')) return;
    if (key) { if (db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get(key)) return; db.prepare('INSERT INTO alerts_sent VALUES (?,?)').run(key, Date.now()); }
    owners().forEach(u => { if (ctx.addNotifs) ctx.addNotifs([{ to: u.id, text, link: '/' }]); if (u.phone) ctx.queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'owner', text }); });
    log('Owner brief', 'instant note', key || '', text);
  };
  ctx.afterSaveHooks = ctx.afterSaveHooks || [];
  ctx.afterSaveHooks.push((key, before, after) => {
    if (!Array.isArray(after) || !Array.isArray(before) || (ctx.QUIET && ctx.QUIET.until > Date.now())) return;
    const c = cfg(), old = new Map(before.map(x => [x && x.id, x]));
    if (key === 'orders') after.forEach(o => { const was = old.get(o && o.id); const v = o && (o.currency === 'USD' ? o.qty * o.rate * 84 : o.qty * o.rate); if (o && v >= c.bigOrder && o.status !== 'Awaiting confirmation' && o.status !== 'Rejected' && (!was || was.status === 'Awaiting confirmation')) ctx.ownerAlert(`📦 મોટો ઓર્ડર: ${o.client}, ${o.qty} ${o.unit}, ₹${Math.round(v).toLocaleString('en-IN')} (${o.id})`, 'big-order:' + o.id); });
    if (key === 'payments') after.forEach(p => { const was = old.get(p && p.id); const v = p && (p.currency === 'USD' ? p.amount * 84 : +p.amount); if (p && p.status === 'Received' && was && was.status !== 'Received' && v >= c.bigPay) ctx.ownerAlert(`💰 મોટું પેમેન્ટ આવ્યું: ${p.client}, ₹${Math.round(v).toLocaleString('en-IN')} (${p.order})`, 'big-pay:' + p.id); });
  });

  /* ================= Control Center ================= */
  app.get('/api/agents', auth, (req, res) => {
    if (!canAdmin(req.user) && !userPages(req.user).includes('agent')) return res.sendStatus(403);
    const c = cfg(), day = Date.now() - 864e5, cnt = a => db.prepare('SELECT COUNT(*) n FROM agent_log WHERE agent = ? AND at > ?').get(a, day).n;
    const fu = ctx.agent ? ctx.agent.cfg() : {}, bot = ctx.bot ? ctx.bot.settings() : {}, gw = ctx.wa ? ctx.wa.status() : {};
    const list = [
      { id: 'followups', name: 'Follow-up agent', what: 'Follow-ups for leads, quotations, payments, samples, dispatches', on: !!fu.on, mode: fu.mode === 'auto' ? 'Sends by itself' : 'Asks first', today: db.prepare("SELECT COUNT(*) n FROM agent_tasks WHERE status = 'sent' AND sent > ?").get(day).n },
      { id: 'bot', name: 'WhatsApp front desk', what: 'Replies to clients and real leads', on: !!bot.enabled, mode: 'Auto', today: db.prepare("SELECT COUNT(*) n FROM wa_inbox WHERE COALESCE(auto_reply,'') != '' AND at > ?").get(day).n },
      { id: 'campaigns', name: 'Campaigns', what: 'Bulk WhatsApp, Marketing Head approves', on: true, mode: 'Approval', today: db.prepare("SELECT COUNT(*) n FROM campaign_rcpt WHERE status = 'sent' AND at > ?").get(day).n },
      { id: 'order', name: 'Order agent', what: 'Client PO → draft sales order for confirmation', on: c.order, mode: 'Approval', today: cnt('Order agent') },
      { id: 'payment', name: 'Payments agent', what: 'Money in (WhatsApp, bank mail, SMS, statement) → Accounts confirms', on: c.payment, mode: 'Approval', today: cnt('Payments agent') },
      { id: 'brief', name: 'Owner brief', what: `Gujarati summary at ${c.briefTime} to Daddy and Kaka, big-event notes`, on: c.brief, mode: 'Auto', today: cnt('Owner brief') },
      { id: 'production', name: 'Production agent', what: 'Stock check on approval, late stages, QC out of spec → hold', on: c.production, mode: 'Auto (Lab clears holds)', today: cnt('Production agent') },
      { id: 'procurement', name: 'Procurement agent', what: 'Low stock and shortages → PO draft, vendor follow-ups', on: c.procurement, mode: 'Approval', today: cnt('Procurement agent') },
      { id: 'dispatch', name: 'Dispatch and invoice agent', what: 'Invoice draft for Accounts, documents to the client on dispatch', on: c.dispatch, mode: 'Approval', today: cnt('Dispatch agent') },
      { id: 'leads', name: 'Lead and inquiry agent', what: 'Scores and assigns new leads, rate requests → inquiry + quotation draft, complaint mails routed', on: c.leads, mode: 'Marketing Head approves quotes', today: cnt('Lead agent') + cnt('Inquiry agent') + cnt('Mail agent') },
      { id: 'people', name: 'People agent', what: 'HR list at 11:00 (late, no check-out, not in), welcome for new joiners, intern test reminders', on: c.people, mode: 'Auto (HR approves leave)', today: cnt('People agent') },
      { id: 'machines', name: 'Machine agent', what: 'Service tasks 3 days ahead, missed service to Production Head and owners', on: c.machines, mode: 'Auto', today: cnt('Machine agent') },
      { id: 'approvals', name: 'Approvals', what: 'Popup and WhatsApp to approvers, reminders, escalation', on: true, mode: 'People decide', today: db.prepare("SELECT COUNT(*) n FROM approvals WHERE decided > ? AND status IN ('approved','rejected')").get(day).n },
      ...(ctx.extraAgents || []).map(a => ({ id: a.id, name: a.name, what: a.what, on: c[a.id] !== false, mode: a.mode, today: a.agents.reduce((n, x) => n + cnt(x), 0) }))
    ];
    res.json({ extra: (ctx.extraAgents || []).map(a => a.id), cfg: c, canAdmin: canAdmin(req.user), whatsapp: gw.state || 'stopped', groq: !!(ctx.agent && ctx.agent.KEY()), list, pendingApprovals: db.prepare("SELECT COUNT(*) n FROM approvals WHERE status = 'pending'").get().n,
      owners: owners().map(u => ({ name: u.name, phone: !!u.phone })) });
  });
  app.post('/api/agents/config', auth, (req, res) => {
    if (!canAdmin(req.user)) return res.status(403).json({ error: 'Only the main login or the Marketing Head can change the agents' });
    const b = req.body || {}, c = cfg(), n = { ...c };
    ['stopAll', 'order', 'payment', 'brief', 'production', 'procurement', 'dispatch', 'leads', 'people', 'machines', ...(ctx.extraAgents || []).map(a => a.id)].forEach(k => { if (b[k] !== undefined) n[k] = !!b[k]; });
    if (b.briefTime !== undefined) { if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(b.briefTime)) return res.status(400).json({ error: 'Time like 08:30' }); n.briefTime = b.briefTime; }
    if (Array.isArray(b.briefExtra)) n.briefExtra = b.briefExtra.map(x => String(x).replace(/[^\d+]/g, '')).filter(x => last10(x).length === 10).slice(0, 5);
    ['bigOrder', 'bigPay'].forEach(k => { if (b[k] !== undefined && +b[k] >= 0) n[k] = Math.round(+b[k]); });
    db.prepare("INSERT INTO meta VALUES ('agents', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(JSON.stringify(n));
    if (b.stopAll !== undefined) log('Control Center', b.stopAll ? 'EMERGENCY STOP' : 'agents resumed', '', req.user.name);
    res.json({ ok: true, cfg: n });
  });
  app.post('/api/agents/brief-now', auth, (req, res) => { if (!canAdmin(req.user)) return res.sendStatus(403); res.json(sendBrief(true)); });
  app.get('/api/agents/brief-preview', auth, (req, res) => { if (!canAdmin(req.user)) return res.sendStatus(403); res.json({ gu: briefText('gu'), en: briefText('en') }); });

  ctx.orderAgent = { ingest: orderIngest };
  return { cfg };
};
