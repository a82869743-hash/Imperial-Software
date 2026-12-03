/* WhatsApp reply bot (same logic as the GK Auto Herb agent, for Imperial). The company WhatsApp number may also be
   someone's personal number, so the bot: (a) replies only to clients and real leads, (b) never to friends or family,
   (c) steps back whenever a person from the team types in that chat.
   Flow for each client message: join quick bursts (3.5 s) → duplicate check → who is it (client / lead / new lead /
   unknown) → a person chatting? never-reply list? bot off? → wait (20 s for clients, 75 s for others) so a person can
   answer first → Groq writes the reply as JSON from the client's real data → the server checks the action → reply goes
   out through the reply queue → saved in the inbox, team alerted when it needs a person.
   Unknown numbers get a reply only when the message is about our business (about_business true); otherwise silence. */
module.exports = function bot(ctx) {
  const { app, db, auth, getKV, putKV, userPages, userDivs, canSee, hasFeat } = ctx;
  const A = () => ctx.agent || {};
  const FAST = +process.env.WA_FAST || 1;
  const WAIT_CLIENT = (+process.env.WA_REPLY_WAIT_CUSTOMER_MS || 20000), WAIT_OTHER = (+process.env.WA_REPLY_WAIT_LEAD_MS || 75000);
  const IST = 5.5 * 36e5, istDay = t => new Date(t + IST).toISOString().slice(0, 10);
  const last10 = p => String(p || '').replace(/\D/g, '').slice(-10);
  const num = p => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? '91' + d : d.replace(/^0+/, ''); };
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const sleep = t => new Promise(r => setTimeout(r, t));

  ['client TEXT', 'div TEXT', 'category TEXT', 'intent TEXT', 'auto_reply TEXT', 'auto_action TEXT', "status TEXT", "dir TEXT DEFAULT 'in'", 'by_user TEXT']
    .forEach(c => { try { db.exec('ALTER TABLE wa_inbox ADD COLUMN ' + c); } catch (e) { /* already there */ } });
  db.exec(`CREATE TABLE IF NOT EXISTS wa_human (phone TEXT PRIMARY KEY, at INTEGER);
    CREATE TABLE IF NOT EXISTS wa_seen (id TEXT PRIMARY KEY, at INTEGER);
    CREATE INDEX IF NOT EXISTS wa_inbox_phone ON wa_inbox(phone, at);`);

  /* ---------- Settings: on/off and "never reply to" ---------- */
  const settings = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'wabot'").get(); return { enabled: true, blocklist: [], ...(r ? JSON.parse(r.v) : {}) }; };
  const canSettings = u => u.role === 'Super Admin' || hasFeat(u, 'agent');
  const canInbox = u => u.role === 'Super Admin' || userPages(u).includes('*') || userPages(u).includes('agent');

  /* ---------- A person from the team is chatting ---------- */
  const humanAt = p => (db.prepare('SELECT at FROM wa_human WHERE phone = ?').get(p) || {}).at || 0;
  const humanActive = p => { const t = humanAt(p); return t && (Date.now() - t < 2 * 36e5 || istDay(t) === istDay(Date.now())); };
  const markHuman = p => db.prepare('INSERT INTO wa_human VALUES (?,?) ON CONFLICT(phone) DO UPDATE SET at = excluded.at').run(p, Date.now());

  /* ---------- Incoming: join quick bursts ---------- */
  const buf = new Map();
  function incoming(m) {
    const p = num(m.from); if (!p || (!m.text && !m.media)) return;
    if (m.from_me) { // typed by staff on the phone: the bot steps back in this chat
      markHuman(p);
      save({ phone: p, name: '', text: m.text, id: m.id, dir: 'out', by: 'phone', status: 'done' });
      db.prepare("SELECT * FROM agent_tasks WHERE phone = ? AND status IN ('planned','draft','approved') AND kind NOT IN ('payment','reply')").all(p).forEach(t => A().stopSeq && A().stopSeq(t.kind, t.ref, 'The team is chatting with the client'));
      return;
    }
    // Our own staff writing from their phones: approvals by reply (A12 / R12 reason / pending). Never a customer reply.
    const staff = ctx.approvals && ctx.approvals.staffByPhone(p);
    if (staff) {
      if (db.prepare('SELECT 1 FROM wa_seen WHERE id = ?').get(m.id || '-')) return;
      db.prepare('INSERT OR IGNORE INTO wa_seen VALUES (?,?)').run(m.id || 'st-' + Date.now() + Math.random(), Date.now());
      if (ctx.voiceTask && ctx.voiceTask.wants(staff, m)) { ctx.voiceTask.handle(staff, m).catch(e => console.error('voice task', e)); return; }
      if (m.media && !m.text) return;
      const send = text => { ctx.queueWA({ phone: p, name: staff.name, userId: staff.id, kind: 'reply', text }); save({ phone: p, name: staff.name, text: m.text, dir: 'in', client: staff.name, category: 'staff', reply: text, action: 'approval', status: 'done' }); return true; };
      Promise.resolve(ctx.approvals.fromStaff(staff, m.text, send)).then(done => { if (done === false) save({ phone: p, name: staff.name, text: m.text, dir: 'in', client: staff.name, category: 'staff', action: 'staff_message', status: 'done' }); }).catch(e => console.error('approval reply', e));
      return;
    }
    // Photos and documents from clients (payment screenshots, POs): to Accounts / the team; nothing from unknown numbers.
    if (m.media) return media(p, m);
    const b = buf.get(p) || { texts: [], ids: [], name: m.name, skipWait: false };
    b.texts.push(String(m.text).slice(0, 1500)); b.ids.push(m.id || 'x' + Date.now() + Math.random()); b.name = m.name || b.name; b.skipWait = b.skipWait || !!m.skipWait;
    clearTimeout(b.timer);
    b.timer = setTimeout(() => { buf.delete(p); handle(p, b).catch(e => console.error('wa bot', e)); }, 3500 / FAST);
    buf.set(p, b);
  }

  function media(p, m) {
    if (db.prepare('SELECT 1 FROM wa_seen WHERE id = ?').get(m.id || '-')) return;
    db.prepare('INSERT OR IGNORE INTO wa_seen VALUES (?,?)').run(m.id || 'md-' + Date.now() + Math.random(), Date.now());
    const w = who(p, m.text || ''), clientName = w.client ? w.client.name : w.lead ? w.lead.company : w.sample ? w.sample.client : '';
    const text = (m.media.type === 'image' ? '📷 Photo' : m.media.type === 'audio' ? '🎤 Voice note' : '📄 ' + (m.media.name || 'Document')) + (m.text ? ': ' + m.text : '');
    if (m.media.type === 'document' && /\.pdf$/.test(m.media.url) && ctx.readPdfFrom) ctx.readPdfFrom({ url: m.media.url, phone: p, audience: w.audience, client: clientName, name: m.name }).catch(e => console.error('pdf', e.message));
    const base = { phone: p, name: m.name, text: text + '\n' + m.media.url, id: m.id, dir: 'in', client: clientName, div: (w.client || w.lead || {}).div || '', category: w.audience };
    if (w.audience !== 'customer' && w.audience !== 'lead') return save({ ...base, status: 'done', action: 'not_for_bot' });
    const pending = (getKV('payments', []) || []).some(x => x && same(x.client, clientName) && x.status === 'Pending');
    if (pending && ctx.payments && (m.media.type === 'image' || /pay|utr|neft|rtgs|imps|receipt|transfer/i.test(m.text || ''))) {
      ctx.payments.ingest({ source: 'Client WhatsApp screenshot', text: m.text || '', phone: p, client: clientName, file: m.media.url });
      const r = 'Thank you, received. Our accounts team will check and confirm.';
      if (!humanActive(p)) reply(p, r);
      return save({ ...base, reply: humanActive(p) ? '' : r, action: 'payment_update', status: 'needs_attention' });
    }
    const id = save({ ...base, status: 'needs_attention', action: 'handoff' }); alertTeam(id, w, base, 'handoff');
  }

  /* ---------- Who is it ---------- */
  const KEYWORDS = /\b(rate|rates|price|pricing|kitna|kitne|bhav|quotation|quote|demulsifier|corrosion|inhibitor|scale|h2s|scavenger|oilfield|chemical|chemicals|thiosulph?ate|thiosulf|polysulph?ide|fertili[sz]er|agro|calcium|magnesium|potassium|ammonium|sulph?ur|pouch|pouches|packaging|laminat\w*|sack|sacks|woven|hdpe|bag|bags|sample|coa|tds|msds|sds|order|purchase|dispatch|delivery|invoice|payment|gst|moq|kl|mt|litre|liter|ltr|kg|ton|tonne|drum|drums|ibc|supply|supplier|manufactur\w*|requirement|enquiry|inquiry|imperial|bhavin|flexipack|dealer|dealership|distributor|catalogue|catalog|product|products|maal|stock|available)\b|रेट|कीमत|भाव|सैंपल|ऑर्डर|खाद|माल|ભાવ|કિંમત|સેમ્પલ|ઓર્ડર|ખાતર|રેટ|માલ/i;
  function who(p, text) {
    const m = r => [r && r.whatsapp, r && r.phone].some(x => x && last10(x) === last10(p));
    const client = (getKV('clients', []) || []).find(m);
    const lead = (getKV('leads', []) || []).find(m), sample = (getKV('sampleReqs', []) || []).find(m);
    if (client) return { audience: 'customer', client, lead, sample };
    const vendor = (getKV('vendors', []) || []).find(m);
    if (vendor) return { audience: 'vendor', vendor };
    const before = db.prepare("SELECT 1 FROM wa_inbox WHERE phone = ? AND at > ? AND dir = 'in' AND (COALESCE(auto_reply,'') != '' OR category IN ('lead','new_lead','customer')) AND id IS NOT NULL LIMIT 1").get(p, Date.now() - 90 * 864e5);
    if (lead || sample || before) return { audience: 'lead', lead, sample, before: !!before };
    if (KEYWORDS.test(text)) return { audience: 'new_lead' };
    return { audience: 'unknown', before: !!db.prepare("SELECT 1 FROM wa_inbox WHERE phone = ? AND dir = 'in' LIMIT 1").get(p) };
  }

  /* ---------- What the agent may use ---------- */
  const divName = d => A().coName ? A().coName(d) : d;
  const grp = d => (ctx.grp ? ctx.grp(d) : d);
  const money = (a, c) => (c === 'USD' ? 'USD ' : '₹') + Math.round(+a || 0).toLocaleString('en-IN');
  function business() {
    const s = getKV('settings', {}) || {}, cfg = A().cfg ? A().cfg() : { from: 10, to: 19, days: [1, 2, 3, 4, 5, 6] };
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const cos = (getKV('divisions', []) || []).filter(d => d && d.id).map(d => {
      const c = (s.companies || {})[d.id] || {};
      return { company: c.legal || d.name, makes: [...new Set((getKV('products', []) || []).filter(p => p && p.div === d.id).map(p => p.name))].slice(0, 8).join(', '), phone: c.phone || '', email: c.email || '' };
    });
    const co0 = Object.values(s.companies || {})[0] || {};
    return { name: 'Imperial Group', what: 'Indian manufacturer: oilfield chemicals, agro chemicals and fertiliser solutions, flexible packaging and woven sacks', address: co0.addr || 'Baska, Halol, Panchmahal, Gujarat 389350',
      companies: cos, office_hours: `${days[cfg.days[0]]}–${days[cfg.days[cfg.days.length - 1]]} ${cfg.from}:00–${cfg.to}:00 IST`, prices_are: 'ex-works, GST extra, for India unless shown in USD' };
  }
  function context(w, p) {
    const out = {}, country = (w.client || w.lead || {}).country || 'India', india = /india/i.test(country);
    const name = w.client ? w.client.name : w.lead ? w.lead.company : w.sample ? w.sample.client : '';
    const div = (w.client || w.lead || w.sample || {}).div || '';
    if (name) {
      Object.assign(out, { client: name, contact_person: (w.client || w.lead || {}).person || '', country, our_company: div ? divName(div) : '' });
      if (w.lead && !w.client) Object.assign(out, { lead_need: w.lead.need || '', lead_status: w.lead.status || '' });
      const mine = r => r && same(r.client || r.company, name);
      const pn = id => A().prodName ? A().prodName(id, country) : id;
      out.open_orders = (getKV('orders', []) || []).filter(o => mine(o) && !['Dispatched', 'Cancelled', 'Delivered'].includes(o.status)).slice(0, 5).map(o => ({ order: o.id, product: pn(o.productId), qty: o.qty + ' ' + o.unit, status: o.status, ordered_on: o.date, client_po: o.poNo || '' }));
      out.pending_payments = (getKV('payments', []) || []).filter(x => mine(x) && x.status === 'Pending').slice(0, 5).map(x => ({ order: x.order, instalment: x.label, amount: money(x.amount, x.currency), due: x.due }));
      out.open_quotations = (getKV('inquiries', []) || []).filter(q => mine(q) && q.status === 'Quoted').slice(0, 3).map(q => ({ quotation: q.id, product: pn(q.productId), qty: q.qty ? q.qty + ' ' + q.unit : '', sent_on: q.date }));
      out.samples = (getKV('sampleReqs', []) || []).filter(mine).slice(0, 3).map(r => ({ sample: r.id, product: pn(r.productId), status: r.status, courier: r.courier || '', docket: r.docket || '', sent_on: r.sentOn || '' }));
      const inv = getKV('invoices', []) || [];
      out.recent_dispatches = (getKV('workorders', []) || []).filter(x => mine(x) && x.dispatchedOn).slice(0, 3).map(x => { const v = inv.find(i => i && (i.wo === x.id || i.order === x.order)) || {}; return { order: x.order, product: pn(x.productId), qty: x.qty + ' ' + x.unit, dispatched_on: x.dispatchedOn, invoice: v.id || '', vehicle: v.vehicle || '' }; });
      const c = ((getKV('settings', {}) || {}).companies || {})[div] || {};
      if (out.pending_payments.length && c.acc) out.bank_details = { bank: c.bank || '', account: c.acc, ifsc: c.ifsc || '' };
    }
    out.price_list = (getKV('products', []) || []).filter(x => x && x.price && (!div || grp(x.div) === grp(div))).slice(0, 40).map(x => ({
      product: india ? x.name : x.alias || x.name, company: divName(x.div), price: india ? `₹${x.price}/${x.unit} + GST, ex-works` : x.usd ? `USD ${x.usd}/${x.unit}` : '', moq: x.moq ? x.moq + ' ' + x.unit : '' }));
    return { ctx: out, div, name, india };
  }
  function history(p) {
    return db.prepare('SELECT * FROM wa_inbox WHERE phone = ? ORDER BY id DESC LIMIT 6').all(p).reverse().flatMap(r => {
      const t = [];
      if (r.dir === 'out') t.push({ role: 'assistant', content: r.text });
      else { t.push({ role: 'user', content: r.text }); if (r.auto_reply) t.push({ role: 'assistant', content: r.auto_reply }); }
      return t;
    });
  }

  /* ---------- Groq ---------- */
  const MODELS = [process.env.GROQ_AGENT_MODEL, process.env.GROQ_MODEL, 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant']
    .filter((m, i, a) => m && !/qwen/i.test(m) && a.indexOf(m) === i);
  async function groq(messages) {
    const key = process.env.GROQ_API_KEY; if (!key) return null;
    for (const model of MODELS) {
      try {
        const ac = new AbortController(), t = setTimeout(() => ac.abort(), 12e3);
        const r = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', signal: ac.signal, headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, messages, temperature: 0.6, max_tokens: 700, response_format: { type: 'json_object' }, ...(/gpt-oss/.test(model) ? { reasoning_effort: 'low' } : {}) }) }).finally(() => clearTimeout(t));
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((d.error && d.error.message) || 'Groq ' + r.status);
        db.prepare('INSERT INTO agent_usage VALUES (?,?,?,0) ON CONFLICT(day) DO UPDATE SET calls = calls + 1, tokens = tokens + excluded.tokens').run(istDay(Date.now()), 1, (d.usage || {}).total_tokens || 0);
        const o = JSON.parse(d.choices[0].message.content); o.model = model; return o;
      } catch (e) { db.prepare('INSERT INTO agent_usage VALUES (?,0,0,1) ON CONFLICT(day) DO UPDATE SET fails = fails + 1').run(istDay(Date.now())); }
    }
    return null;
  }
  const INTENTS = ['order_query', 'pricing_query', 'payment', 'sample', 'documents', 'dispatch_status', 'complaint', 'feedback', 'greeting', 'other'];
  const ACTIONS = ['none', 'new_inquiry', 'sample_request', 'payment_update', 'document_request', 'handoff'];
  async function decide(w, p, text, cx) {
    const now = new Date(Date.now() + IST), when = now.toUTCString().slice(0, 22) + ' IST';
    const sys = `You are the WhatsApp front desk of Imperial Group, an Indian manufacturer (oilfield chemicals, agro chemicals and fertiliser solutions, flexible packaging, woven sacks) in Gujarat. You chat like a friendly, sharp person from the sales team — never say you are a bot or AI.
How to write:
* Reply in the SAME language, script and style as the client: Gujarati script if they write Gujarati script, Hindi (Devanagari) if Hindi, Hinglish (Roman letters) if Hinglish, English if English. Never switch language.
* Short like a real WhatsApp chat: usually 1–2 lines, max 4. No sign-off, no "Dear customer", no formal templates. At most one emoji, often none.
* Answer exactly what they asked, using ONLY the facts below. Never invent prices, discounts, stock, delivery dates, timings or promises. If you don't know, say the team will check and get back shortly (action "handoff").
* Never mention recipes, formulas, ingredients, raw materials or internal codes.
* Do not paste links. For an order or exact quote, ask for the product, quantity and delivery location so the team can confirm (action "new_inquiry").
* Use the name only sometimes, not in every message.
* A bare "no"/"nahi"/"yes"/"ok" with no clear question from us just before it is NOT an order or a confirmation: reply with an empty string or one short clarifying question.
* Never say an action is already done (order booked, payment received, sample sent, document sent) unless the facts show it; the team does it and confirms separately.
* Prices in the data are ex-works with GST extra for India. For export, a different pack size or a big quantity, say the team will share the exact rate (action "handoff").
* When sharing a price, add a short helpful nudge (e.g. ask the quantity and delivery location).
* If the message is clearly not meant for the business (a personal chat, a message to a staff member, just "ok"/"👍" closing a conversation, spam), reply with an empty string.
Actions (pick one, the system double-checks it):
* "new_inquiry": they want a rate, quotation or to place an order.
* "sample_request": they want a sample.
* "payment_update": they say they paid, will pay on a date, or ask for bank details/ledger.
* "document_request": they want COA, TDS, MSDS, invoice copy or other documents.
* "handoff": complaint, quality issue, damage, refund, anything you can't answer, or they want a call/person.
* "none": anything else.
${w.audience === 'customer' ? '' : `This number is NOT a registered client (${w.before ? 'they chatted with us before' : 'first message'}${w.audience === 'lead' ? ', they are a known lead' : ''}). This WhatsApp number is also someone's personal number, so friends and family message it too. Set "about_business" true ONLY if the message is about our products, prices, orders, samples, documents, payments or the company. Otherwise set it false and reply "". For real leads: be welcoming, answer, and ask what they need (product, quantity, location).\n`}Now (IST): ${when}
Business: ${JSON.stringify(business())}
Client data: ${JSON.stringify(cx.ctx)}
Reply ONLY with JSON: {"reply": "...", "intent": one of ${JSON.stringify(INTENTS)}, "action": one of ${JSON.stringify(ACTIONS)}, "about_business": true/false}`;
    return groq([{ role: 'system', content: sys }, ...history(p), { role: 'user', content: text.slice(0, 1500) }]);
  }

  /* ---------- Rules when Groq is down ---------- */
  function rules(w, p, text, cx) {
    if (w.audience === 'unknown') return null;
    const stranger = w.audience === 'new_lead';
    const t = text.toLowerCase(), pl = cx.ctx.price_list || [];
    if (/complain|complaint|problem|issue|damage|leak|kharab|shikayat|bad quality|not working|refund/.test(t)) return { reply: 'Sorry about this. Our team will call you shortly to sort it out.', intent: 'complaint', action: 'handoff' };
    if (/\b(rate|price|kitna|bhav|quotation|quote)\b|रेट|भाव|ભાવ/.test(t) && pl.length) return { reply: 'Our current rates:\n' + pl.slice(0, 6).map(x => `${x.product}: ${x.price}`).join('\n') + '\nShare the quantity and delivery location for an exact quote.', intent: 'pricing_query', action: 'new_inquiry' };
    if (/bank|account|ifsc|neft|rtgs/.test(t) && cx.ctx.bank_details) { const b = cx.ctx.bank_details; return { reply: `Bank: ${b.bank}\nA/c: ${b.account}\nIFSC: ${b.ifsc}`, intent: 'payment', action: 'payment_update' }; }
    if (/status|dispatch|kab|when|delivery/.test(t) && (cx.ctx.open_orders || []).length) return { reply: cx.ctx.open_orders.map(o => `${o.order} (${o.product}, ${o.qty}): ${o.status}`).join('\n'), intent: 'order_query', action: 'none' };
    if (/sample|coa|tds|msds|sds/.test(t)) return { reply: 'Noted, the team will share it shortly.', intent: /sample/.test(t) ? 'sample' : 'documents', action: /sample/.test(t) ? 'sample_request' : 'document_request' };
    if (/^(thanks|thank you|thx|dhanyavad|aabhar|shukriya)\b/.test(t)) return { reply: 'Welcome 🙏', intent: 'feedback', action: 'none' };
    if (/^(hi|hello|hey|namaste|namaskar|kem cho|jai shree krishna|good morning|good evening)\b/.test(t)) return { reply: 'Namaste! How can we help you today?', intent: 'greeting', action: 'none' };
    const recent = db.prepare("SELECT 1 FROM wa_inbox WHERE phone = ? AND auto_action = 'generic' AND at > ?").get(p, Date.now() - 12 * 36e5);
    if (stranger) return null; // new numbers only get a rule reply when it clearly matched
    return recent ? { reply: '', intent: 'other', action: 'handoff' } : { reply: 'Thanks for your message. Our team will reply shortly.', intent: 'other', action: 'handoff', generic: true };
  }
  const sanitize = s => String(s || '').replace(/\*\*|__|`/g, '').replace(/https?:\/\/\S+/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1000);
  const BARE = /^\s*(no|nahi|nai|na|ok|okay|k|yes|ha|haa|haan|hmm|👍|🙏)\s*[.!]*\s*$/i;

  /* ---------- One message ---------- */
  async function handle(p, b) {
    const text = b.texts.join('\n'), firstId = b.ids[0];
    // 1. Duplicate
    if (b.ids.some(id => db.prepare('SELECT 1 FROM wa_seen WHERE id = ?').get(id))) return;
    b.ids.forEach(id => db.prepare('INSERT OR IGNORE INTO wa_seen VALUES (?,?)').run(id, Date.now()));
    const w = who(p, text), clientName = w.client ? w.client.name : w.lead ? w.lead.company : w.sample ? w.sample.client : '';
    const base = { phone: p, name: b.name, text, id: firstId, dir: 'in', client: clientName, div: (w.client || w.lead || w.sample || {}).div || '', category: w.audience };
    // Follow-ups stop when a client writes; STOP = do not message.
    const stop = A().clientWrote ? A().clientWrote(p, text) : '';
    // Vendors: never the customer bot. Their message goes to purchase and onto the open PO.
    if (w.audience === 'vendor') {
      const pos = getKV('pos', []) || [], po = pos.filter(x => x && x.vendor === w.vendor.id && x.status === 'Ordered').pop();
      if (po) { po.vendorReplies = [...(po.vendorReplies || []), { at: new Date().toISOString(), text: text.slice(0, 500) }].slice(-10); const dm = text.match(/\b(\d{1,2}[\/.-]\d{1,2}(?:[\/.-]\d{2,4})?|today|tomorrow|kal|aaj)\b/i); if (dm && !po.vendorDate) po.vendorDate = dm[1]; putKV('pos', pos, 'whatsapp'); }
      const id = save({ ...base, client: w.vendor.name, category: 'vendor', status: 'needs_attention', action: 'vendor_message' });
      if (ctx.recipients && ctx.addNotifs) ctx.addNotifs(ctx.recipients({ module: 'procurement', div: po && po.div, key: 'pos' }).map(u => ({ to: u.id, text: `Vendor ${w.vendor.name} on WhatsApp${po ? ' about ' + po.id : ''}: "${text.slice(0, 120)}"`, link: '/#agent' })));
      return id;
    }
    // 2. A person is chatting
    if (humanActive(p)) return save({ ...base, status: 'needs_attention', action: 'human_chatting' });
    // 3. Admin switches
    const st = settings();
    if (st.blocklist.some(x => last10(x) === last10(p))) return save({ ...base, status: 'done', action: 'blocked_number' });
    if (stop) { const r = w.audience === 'unknown' ? '' : 'Done, you will not get any more messages from us.'; if (r) await reply(p, r); return save({ ...base, status: 'done', action: 'opted_out', reply: r }); }
    if (!st.enabled || (ctx.agentsStopped && ctx.agentsStopped())) { const id = save({ ...base, status: 'needs_attention', action: 'bot_off' }); return alertTeam(id, w, base, 'bot_off'); }
    // 4. Wait so a person can answer first
    const t0 = Date.now();
    if (!b.skipWait) await sleep((w.audience === 'customer' ? WAIT_CLIENT : WAIT_OTHER) / FAST);
    if (humanAt(p) > t0) return save({ ...base, status: 'needs_attention', action: 'human_chatting' });
    // 5. The agent
    const cx = context(w, p);
    let d = await decide(w, p, text, cx), via = d ? 'ai' : 'rules';
    if (!d) d = rules(w, p, text, cx);
    const stranger = w.audience === 'unknown' || w.audience === 'new_lead';
    if (!d || (stranger && via === 'ai' && !d.about_business)) return save({ ...base, status: 'done', action: 'not_for_bot' });
    if (stranger) base.category = 'new_lead';
    let action = ACTIONS.includes(d.action) ? d.action : 'none', intent = INTENTS.includes(d.intent) ? d.intent : 'other';
    let out = sanitize(d.reply);
    if (BARE.test(text) && action !== 'handoff') action = 'none';
    // Nothing invented, nothing secret: else a safe line and a person takes over.
    if (out && via === 'ai' && A().check) { const bad = A().check(out, { cx: cx.ctx, biz: business(), said: text, history: history(p) }); if (bad) { out = 'Let me check this with the team and get back to you shortly.'; action = 'handoff'; } }
    // 6. Server-side actions
    let needs = ['handoff', 'new_inquiry', 'sample_request', 'payment_update', 'document_request'].includes(action) || intent === 'complaint';
    if (w.audience !== 'customer' && !w.lead && (base.category === 'new_lead' || out)) addLead(p, b.name, text, w);
    if (out) await reply(p, out);
    const id = save({ ...base, intent, reply: out, action: d.generic ? 'generic' : out ? action : 'no_reply_needed', status: needs ? 'needs_attention' : out ? 'replied' : 'done', via });
    if (needs) alertTeam(id, w, base, action);
    // Agents: payments told on WhatsApp, orders placed on WhatsApp, complaints to the owners.
    if (w.audience === 'customer' || w.audience === 'lead') {
      if (ctx.payments && (action === 'payment_update' || /\b(paid|payment (done|made|sent|transferred)|transferred|utr|neft|rtgs|imps|bhej diya|kar diya|jama)\b/i.test(text))) ctx.payments.ingest({ source: 'Client WhatsApp', text, phone: p, client: clientName });
      // A rate request that names a quantity is an inquiry, whatever label the AI picked (it can say handoff instead).
      const rfq = action === 'new_inquiry' || (intent === 'pricing_query' && /\d[\d,.]*\s*(kg|kgs|kilo|ton|tons|tonne|tonnes|mt|ltr|ltrs|litre|litres|liter|liters|l|kl|drum|drums|bag|bags|pcs|nos|carboy|carboys|ibc)\b/i.test(text));
      if (ctx.sales && rfq) ctx.sales.rfqIngest({ source: 'WhatsApp', text, phone: p, client: clientName, from_name: b.name }).catch(e => console.error('inquiry agent', e));
      if (ctx.orderAgent && (action === 'new_inquiry' || intent === 'order_query')) ctx.orderAgent.ingest({ source: 'WhatsApp', text, phone: p, from_name: clientName || b.name, ref: 'wa:' + id }).catch(e => console.error('order agent', e));
      if (intent === 'complaint' && ctx.complaints) ctx.complaints.add({ source: 'WhatsApp', client: clientName || b.name || '+' + p, phone: p, text });
      if (intent === 'complaint' && ctx.ownerAlert) ctx.ownerAlert(`⚠ ફરિયાદ ${clientName || b.name || '+' + p}: "${text.slice(0, 160)}"`, 'complaint:' + id);
    }
    return id;
  }
  async function reply(p, text) {
    if (!ctx.queueWA) return;
    ctx.queueWA({ phone: p, kind: 'reply', text });
  }
  function save(r) {
    const info = db.prepare(`INSERT OR IGNORE INTO wa_inbox (at,phone,name,text,provider_id,client,div,category,intent,auto_reply,auto_action,status,dir,by_user) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(Date.now(), r.phone, r.name || '', String(r.text).slice(0, 4000), r.id || 'local-' + Date.now() + Math.random(), r.client || '', r.div || '', r.category || '', r.intent || '', r.reply || '', r.action || '', r.status || '', r.dir || 'in', r.by || '');
    return info.lastInsertRowid;
  }
  // A new number asking about our products becomes a lead (source WhatsApp); the follow-up agent continues from there.
  function addLead(p, name, text, w) {
    const leads = getKV('leads', []) || [];
    if (leads.some(l => l && [l.phone, l.whatsapp].some(x => x && last10(x) === last10(p)))) return;
    const n = Math.max(1000, ...leads.map(l => +(String(l && l.id).match(/(\d+)$/) || [0, 0])[1])) + 1;
    const div = (w.sample || {}).div || (/thiosulph|thiosulf|fertili|agro|calcium|magnesium|potassium|ammonium|polysulph|crop|farm|खाद|ખાતર/i.test(text) ? 'AGRO' : /pouch|packag|laminat|sack|woven|bag|પાઉચ|પેકિંગ|થેલી|बोरी|पाउच|थैली/i.test(text) ? 'PACK' : 'CHEM');
    leads.unshift({ id: 'L-' + n, div, company: name || '+' + p, person: name || '', phone: '+' + p, email: '', country: p.startsWith('91') ? 'India' : '', source: 'WhatsApp', need: text.slice(0, 160), status: 'Contacted', owner: '', date: istDay(Date.now()) });
    putKV('leads', leads, 'whatsapp');
    db.prepare("INSERT OR IGNORE INTO agent_tasks (k,kind,ref,step,div,client,person,phone,status,created,sent,by,facts,why) VALUES (?,?,?,0,?,?,?,?,'sent',?,?,'whatsapp bot','{}',?)")
      .run(`lead:L-${n}:0`, 'lead', 'L-' + n, div, name || '+' + p, name || '', p, Date.now(), Date.now(), 'Answered on WhatsApp by the reply bot');
  }
  function alertTeam(id, w, base, action) {
    if (!ctx.alert || !ctx.recipients) return;
    const div = base.div;
    let to = [];
    if (action === 'payment_update') to = ctx.recipients({ module: 'payments', div, key: 'payments' }).filter(u => u.role === 'Accounts');
    if (!to.length && w.lead && w.lead.owner) to = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').all(w.lead.owner);
    if (!to.length) { const all = ctx.recipients({ module: 'leads', div }); to = all.filter(u => u.role === 'Sales Executive'); if (!to.length) to = all; }
    ctx.alert({ key: 'wa:' + id, type: 'agent', msg: 'wa_attention', vars: { client: base.client || base.name || '+' + base.phone, text: base.text.slice(0, 120) }, to, link: '/#agent' });
  }

  /* ---------- Screens: settings and inbox ---------- */
  app.get('/api/wa/bot-settings', auth, (req, res) => { if (!canInbox(req.user)) return res.sendStatus(403); res.json({ ...settings(), canSettings: canSettings(req.user) }); });
  app.put('/api/wa/bot-settings', auth, (req, res) => {
    if (!canSettings(req.user)) return res.status(403).json({ error: 'Only the main login or the Marketing Head can change the reply bot' });
    const b = req.body || {}, cur = settings();
    const list = Array.isArray(b.blocklist) ? [...new Set(b.blocklist.map(last10).filter(x => x.length === 10))].slice(0, 500) : cur.blocklist;
    const n = { enabled: b.enabled !== undefined ? !!b.enabled : cur.enabled, blocklist: list };
    db.prepare("INSERT INTO meta VALUES ('wabot', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(JSON.stringify(n));
    res.json({ ok: true, ...n });
  });
  const seeConv = (u, r) => u.role === 'Super Admin' || !r.div || !userDivs(u).length || canSee(userDivs(u), 'leads', r.div);
  app.get('/api/wa/inbox', auth, (req, res) => {
    if (!canInbox(req.user)) return res.sendStatus(403);
    const rows = db.prepare(`SELECT w.* FROM wa_inbox w JOIN (SELECT phone, MAX(id) mid FROM wa_inbox GROUP BY phone) l ON l.mid = w.id ORDER BY w.id DESC LIMIT 150`).all().filter(r => seeConv(req.user, r));
    const open = db.prepare("SELECT phone, COUNT(*) n FROM wa_inbox WHERE status = 'needs_attention' GROUP BY phone").all().reduce((a, r) => (a[r.phone] = r.n, a), {});
    const info = db.prepare("SELECT phone, MAX(client) client, MAX(name) name, MAX(div) div, MAX(category) category FROM wa_inbox GROUP BY phone").all().reduce((a, r) => (a[r.phone] = r, a), {});
    res.json(rows.map(r => ({ phone: r.phone, client: (info[r.phone] || {}).client || '', name: (info[r.phone] || {}).name || r.name, category: (info[r.phone] || {}).category || r.category, last: r.dir === 'in' && r.auto_reply ? r.auto_reply : r.text, lastDir: r.dir === 'in' && !r.auto_reply ? 'in' : 'out', at: r.at, open: open[r.phone] || 0, human: humanActive(r.phone) })));
  });
  app.get('/api/wa/inbox/:phone', auth, (req, res) => {
    if (!canInbox(req.user)) return res.sendStatus(403);
    const p = num(req.params.phone), rows = db.prepare('SELECT * FROM wa_inbox WHERE phone = ? ORDER BY id DESC LIMIT 60').all(p).reverse();
    if (rows.length && !seeConv(req.user, rows[rows.length - 1])) return res.sendStatus(404);
    res.json({ phone: p, human: humanActive(p), blocked: settings().blocklist.includes(last10(p)), rows: rows.map(r => ({ id: r.id, at: r.at, dir: r.dir, text: r.text, by: r.by_user, reply: r.auto_reply, action: r.auto_action, status: r.status, intent: r.intent, category: r.category, client: r.client, name: r.name })) });
  });
  app.post('/api/wa/inbox/:phone/reply', auth, async (req, res) => {
    if (!canInbox(req.user)) return res.sendStatus(403);
    const p = num(req.params.phone), text = String(req.body.text || '').trim().slice(0, 2000);
    if (!text) return res.status(400).json({ error: 'Write the reply' });
    markHuman(p); // a person is handling this chat now
    ctx.queueWA({ phone: p, kind: 'reply', text });
    save({ phone: p, text, dir: 'out', by: req.user.name, status: 'done' });
    db.prepare("UPDATE wa_inbox SET status = 'done' WHERE phone = ? AND status = 'needs_attention'").run(p);
    res.json({ ok: true });
  });
  app.post('/api/wa/inbox/:phone/done', auth, (req, res) => {
    if (!canInbox(req.user)) return res.sendStatus(403);
    db.prepare("UPDATE wa_inbox SET status = 'done' WHERE phone = ? AND status = 'needs_attention'").run(num(req.params.phone));
    res.json({ ok: true });
  });
  // Hand the chat back to the bot before the pause ends.
  app.post('/api/wa/inbox/:phone/resume', auth, (req, res) => {
    if (!canInbox(req.user)) return res.sendStatus(403);
    db.prepare('DELETE FROM wa_human WHERE phone = ?').run(num(req.params.phone)); res.json({ ok: true });
  });

  if (ctx.wa) ctx.wa.onIncoming(incoming);
  ctx.bot = { incoming, settings, handle };
  return ctx.bot;
};
