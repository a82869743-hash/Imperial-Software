/* Follow-up agent (Groq). Watches leads, quotations, payments, samples and dispatches, and writes WhatsApp and
   mail follow-ups the way a person in the sales or accounts team would: different wording each time, the client's
   name, only during office hours (IST, Monday to Saturday, not on holidays), at most one message a day to a client,
   and it stops as soon as the client replies, orders, pays or asks not to be messaged.
   "Ask first" mode (default): the agent drafts, the owner approves in Follow-up Agent. "Auto" mode: it sends.
   Only plain business facts (names, products' client-facing names, quantities, amounts, dates) go to Groq. Recipes,
   formulations, raw materials and internal product codes never do, and every text is checked before it goes out:
   a number that is not in the CRM, or a secret word, and the standard text is used instead.
   GROQ_API_KEY switches Groq on; without it the agent still works with the standard texts. */
const crypto = require('crypto');

module.exports = function agent(ctx) {
  const { app, db, auth, getKV, putKV, addNotifs, hasFeat, userPages, userDivs, canSee, todayStr } = ctx;
  const KEY = () => process.env.GROQ_API_KEY || '';
  const MODELS = [process.env.GROQ_MODEL || 'openai/gpt-oss-120b', 'openai/gpt-oss-20b'].filter((m, i, a) => a.indexOf(m) === i);

  db.exec(`CREATE TABLE IF NOT EXISTS agent_tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT UNIQUE, kind TEXT, ref TEXT, step INTEGER, div TEXT,
      client TEXT, person TEXT, phone TEXT, email TEXT, owner TEXT, facts TEXT, goal TEXT, why TEXT, due INTEGER, status TEXT,
      wa_text TEXT, subject TEXT, mail_text TEXT, ai INTEGER DEFAULT 0, note TEXT, created INTEGER, sent INTEGER, by TEXT, wa_id INTEGER, mail_id INTEGER);
    CREATE INDEX IF NOT EXISTS agent_due ON agent_tasks(status, due);
    CREATE TABLE IF NOT EXISTS agent_optout (who TEXT PRIMARY KEY, at INTEGER, by TEXT);
    CREATE TABLE IF NOT EXISTS wa_inbox (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, phone TEXT, name TEXT, text TEXT, provider_id TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS agent_usage (day TEXT PRIMARY KEY, calls INTEGER, tokens INTEGER, fails INTEGER);`);

  /* ---------- Settings ---------- */
  const DEF = { on: true, mode: 'ask', from: 10, to: 19, days: [1, 2, 3, 4, 5, 6], tone: 'warm', gap: 2, wa: true, mail: true, sign: '',
    kinds: { lead: { on: true, days: [0, 2, 5] }, quote: { on: true, days: [3, 7, 14] }, payment: { on: true, days: [-2, 1, 7, 15] }, sample: { on: true, days: [4, 10] }, dispatch: { on: true, days: [0] }, reply: { on: true, days: [0] } } };
  function cfg() {
    const r = db.prepare("SELECT v FROM meta WHERE k = 'agent'").get(), c = r ? JSON.parse(r.v) : {};
    const out = { ...DEF, ...c, kinds: {} };
    Object.keys(DEF.kinds).forEach(k => { out.kinds[k] = { ...DEF.kinds[k], ...((c.kinds || {})[k] || {}) }; });
    return out;
  }
  const KIND = { lead: ['New leads', ['leads', 'inquiries']], quote: ['Quotations', ['inquiries', 'leads']], payment: ['Payments', ['payments']], sample: ['Samples sent', ['sampling']], dispatch: ['Dispatches', ['orders', 'dispatch']], reply: ['Client replies', ['leads', 'inquiries', 'mail', 'payments']] };
  const canAgent = u => userPages(u).includes('*') || userPages(u).includes('agent');
  const canSettings = u => u.role === 'Super Admin' || hasFeat(u, 'agent');
  // Teams saved before this feature: Marketing Head gets the settings permission, sales and accounts get the page.
  if (!db.prepare("SELECT 1 FROM meta WHERE k = 'feat-agent'").get()) {
    const rf = getKV('roleFeats', null);
    if (rf && Array.isArray(rf['Marketing Head']) && !rf['Marketing Head'].includes('agent')) { rf['Marketing Head'].push('agent'); putKV('roleFeats', rf, 'server'); }
    const roles = getKV('roles', null);
    if (roles) { ['Marketing Head', 'Sales Executive', 'Accounts'].forEach(r => { if (Array.isArray(roles[r]) && !roles[r].includes('agent')) roles[r].splice(2, 0, 'agent'); }); putKV('roles', roles, 'server'); }
    db.prepare("INSERT INTO meta VALUES ('feat-agent', '1')").run();
  }

  /* ---------- Time: office hours in India ---------- */
  const IST = 5.5 * 36e5;
  const istDate = t => new Date(t + IST).toISOString().slice(0, 10);
  const istHM = t => { const d = new Date(t + IST); return d.getUTCHours() + d.getUTCMinutes() / 60; };
  const atIST = (day, hour) => Date.parse(day + 'T00:00:00Z') - IST + hour * 36e5;
  const addDay = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const holidays = () => { const h = getKV('holidays', []); return Array.isArray(h) ? h : Object.values(h || {}).flat(); };
  const workDay = (d, c) => c.days.includes(new Date(d + 'T00:00:00Z').getUTCDay()) && !holidays().some(h => h && h.date === d);
  const ANY = !!process.env.AGENT_ANYTIME; // testing only: ignore office hours
  const inHours = (t, c) => ANY || workDay(istDate(t), c) && istHM(t) >= c.from && istHM(t) < c.to;
  // A natural time on or after `day`: some minute in office hours, never on the hour, never two messages a day to one client.
  function slot(day, c, who) {
    const now = Date.now();
    for (let i = 0; i < 30; i++, day = addDay(day, 1)) {
      if (day < istDate(now) || !workDay(day, c)) continue;
      if (who && takenOn(day, who)) continue;
      if (ANY && day === istDate(now)) return now - 1000;
      const start = Math.max(atIST(day, c.from + 0.25), day === istDate(now) ? now + 3 * 60e3 : 0), end = atIST(day, c.to - 0.5);
      if (start >= end) continue;
      return Math.round(start + Math.random() * Math.min(end - start, 4 * 36e5));
    }
    return atIST(addDay(day, 1), c.from + 1);
  }
  const whoKey = (phone, email) => waNum(phone) || String(email || '').toLowerCase();
  function takenOn(day, who) {
    const a = atIST(day, 0), b = a + 864e5;
    return db.prepare("SELECT 1 FROM agent_tasks WHERE (phone = ? OR lower(email) = ?) AND ((status IN ('planned','draft','approved') AND due >= ? AND due < ?) OR (status = 'sent' AND sent >= ? AND sent < ?)) LIMIT 1").get(who, who, a, b, a, b);
  }
  const waNum = p => { const d = String(p || '').replace(/\D/g, ''); if (!d) return ''; return d.length === 10 ? '91' + d : d.replace(/^0+/, ''); };

  /* ---------- Who is the client, who looks after them ---------- */
  const users = () => db.prepare('SELECT * FROM users WHERE active = 1').all();
  const uById = id => users().find(u => u.id === id);
  const uByName = n => users().find(u => u.name.split(' ')[0].toLowerCase() === String(n || '').split(' ')[0].toLowerCase());
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const grp = d => (ctx.grp ? ctx.grp(d) : d);
  function contact(name, div, extra = {}) {
    const g = grp(div), inG = r => !r.div || grp(r.div) === g;
    const c = (getKV('clients', []) || []).find(x => x && same(x.name, name) && inG(x)) || {};
    const l = (getKV('leads', []) || []).find(x => x && same(x.company, name) && inG(x)) || {};
    const q = (getKV('inquiries', []) || []).find(x => x && same(x.company, name) && inG(x)) || {};
    const s = (getKV('sampleReqs', []) || []).find(x => x && same(x.client, name) && inG(x)) || {};
    return { person: extra.person || c.person || l.person || '', phone: extra.phone || c.whatsapp || c.phone || l.phone || s.phone || '', email: extra.email || c.email || l.email || q.email || s.email || '',
      country: c.country || l.country || q.country || 'India', lang: c.lang || 'en', owner: extra.owner || l.owner || '' };
  }
  const coName = div => (((getKV('settings', {}) || {}).companies || {})[div] || {}).legal || ((getKV('divisions', []) || []).find(d => d.id === div) || {}).name || 'Imperial Group';
  const bank = div => { const c = (((getKV('settings', {}) || {}).companies || {})[div]) || {}; return c.acc ? { bank: c.bank || '', account: c.acc, ifsc: c.ifsc || '' } : null; };
  const products = () => getKV('products', []) || [];
  // What the client knows it as: export clients see the export (declared) name, Indian clients the normal name.
  const prodName = (id, country = 'India') => { const p = products().find(x => x.id === id) || {}; return (/india/i.test(country || 'India') ? p.name : p.alias || p.name) || ''; };
  const money = (a, c) => (c === 'USD' ? 'USD ' : '₹') + Math.round(+a || 0).toLocaleString('en-IN');
  const first = n => String(n || '').trim().split(/\s+/)[0] || '';

  /* ---------- What needs a follow-up ---------- */
  // Each item: { kind, ref, base (YYYY-MM-DD), div, client, extra, facts, owner(s), live() → still open? }
  function items(c) {
    const out = [], today = todayStr();
    if (c.kinds.lead.on) (getKV('leads', []) || []).forEach(l => {
      // New leads, and leads the agent itself has started on (its first message marks them Contacted).
      if (!l || !(l.phone || l.email) || !(l.status === 'New' || (l.status === 'Contacted' && last('lead', l.id)))) return;
      out.push({ kind: 'lead', ref: l.id, base: l.date || today, div: l.div, client: l.company, extra: { person: l.person, phone: l.phone, email: l.email, owner: l.owner },
        facts: { need: l.need || '', source: l.source || '', country: l.country || '' }, live: () => { const x = (getKV('leads', []) || []).find(y => y && y.id === l.id); return x && ['New', 'Contacted'].includes(x.status); } });
    });
    const orders = getKV('orders', []) || [];
    if (c.kinds.quote.on) (getKV('inquiries', []) || []).forEach(q => {
      if (!q || q.status !== 'Quoted' || !q.productId) return;
      const ordered = () => (getKV('orders', []) || []).some(o => o && same(o.client, q.company) && (o.date || '') >= (q.date || ''));
      out.push({ pid: q.productId, kind: 'quote', ref: q.id, base: q.quotedOn || q.date || today, div: q.div, client: q.company, extra: { email: q.email },
        facts: { quotation: q.id, product: prodName(q.productId), qty: q.qty ? q.qty + ' ' + (q.unit || '') : '', quoted_on: q.quotedOn || q.date },
        live: () => { const x = (getKV('inquiries', []) || []).find(y => y && y.id === q.id); return x && x.status === 'Quoted' && !ordered(); } });
    });
    if (c.kinds.payment.on) (getKV('payments', []) || []).forEach(p => {
      if (!p || p.status !== 'Pending' || !p.due) return;
      const o = orders.find(x => x && x.id === p.order) || {};
      out.push({ pid: o.productId, kind: 'payment', ref: p.id, base: p.due, div: p.div, client: p.client,
        facts: { order: p.order, client_po: o.poNo || '', instalment: p.label || '', amount: money(p.amount, p.currency), due_date: p.due, product: prodName(o.productId), ...(bank(p.div) ? { bank: bank(p.div) } : {}) },
        team: 'payments', live: () => { const x = (getKV('payments', []) || []).find(y => y && y.id === p.id); return x && x.status === 'Pending'; } });
    });
    if (c.kinds.sample.on) (getKV('sampleReqs', []) || []).forEach(r => {
      if (!r || r.status !== 'Sent' || !r.sentOn) return;
      out.push({ pid: r.productId, kind: 'sample', ref: r.id, base: r.sentOn, div: r.div, client: r.client, extra: { phone: r.phone, email: r.email, owner: (uByName(r.by) || {}).id },
        facts: { sample: r.id, product: prodName(r.productId), qty: r.qty + ' ' + r.unit, sent_on: r.sentOn, courier: r.courier || '', docket: r.docket || '', purpose: r.purpose || '' },
        live: () => { const x = (getKV('sampleReqs', []) || []).find(y => y && y.id === r.id); return x && x.status === 'Sent'; } });
    });
    if (c.kinds.dispatch.on) (getKV('workorders', []) || []).forEach(w => {
      if (!w || !w.dispatchedOn || w.dispatchedOn < addDay(today, -2)) return;
      const v = (getKV('invoices', []) || []).find(x => x && (x.wo === w.id || x.order === w.order)) || {};
      out.push({ pid: w.productId, kind: 'dispatch', ref: w.id, base: w.dispatchedOn, div: w.div, client: w.client,
        facts: { order: w.order, product: prodName(w.productId), qty: w.qty + ' ' + w.unit, dispatched_on: w.dispatchedOn, invoice: v.id || '', vehicle: v.vehicle || '', eway_bill: v.eway || '', transport: w.transport || '' },
        team: 'orders', live: () => true });
    });
    return out;
  }
  const GOALS = {
    lead: ['First reply to a new enquiry: thank them for their interest in "{need}", ask one useful question the facts do not already answer (application, delivery location or timeline) and offer to share the rate and a sample.',
      'Gentle nudge two days later: you had written about their requirement; ask if a quick call or the rate would help.',
      'Last friendly check-in: keep it short, say you are available whenever the requirement comes up.'],
    quote: ['The quotation was sent a few days ago. Check that they received it and ask if they have any questions.',
      'Offer help to decide: a sample, a technical call or the delivery schedule; ask when they plan to finalise.',
      'Final polite check: ask whether the requirement is still open or postponed, no pressure.'],
    payment: ['Friendly heads-up: the instalment is due on {due_date}. Share the bank details if given.',
      'Polite reminder: the payment was due on {due_date}. Ask when it will be released; share bank details if given.',
      'Firmer reminder: the payment due on {due_date} is still pending. Ask them to send the UTR once paid.',
      'Firm but respectful: the payment due on {due_date} is long overdue; as per the agreed terms further dispatches may be held. Request payment or a call today.'],
    sample: ['Ask if the sample reached them and whether the trial has started; offer technical support.',
      'Ask for the trial result and feedback, and what the next step could be.'],
    dispatch: ['Tell them the material has been dispatched today with the details given, and thank them for the order.'],
    reply: ['Reply to the client\'s message below using only the facts given. If they ask for something not in the facts (price, date, technical detail), say the team will confirm shortly.']
  };
  const fill = (s, f) => String(s).replace(/\{(\w+)\}/g, (m, k) => f[k] ?? '');

  /* ---------- Planning: one step at a time per item ---------- */
  const last = (kind, ref) => db.prepare('SELECT * FROM agent_tasks WHERE kind = ? AND ref = ? ORDER BY step DESC LIMIT 1').get(kind, ref);
  const optedOut = (phone, email) => { const a = waNum(phone), b = String(email || '').toLowerCase(); return !!db.prepare('SELECT 1 FROM agent_optout WHERE who = ? OR who = ?').get(a || '-', b || '-'); };
  // The client wrote to us after `since` (ms): WhatsApp or mail.
  function repliedSince(phone, email, since) {
    const p = waNum(phone), e = String(email || '').toLowerCase();
    if (p && db.prepare('SELECT 1 FROM wa_inbox WHERE phone = ? AND at > ?').get(p, since)) return 'WhatsApp';
    if (e && db.prepare('SELECT 1 FROM mails WHERE lower(from_addr) = ? AND received > ?').get(e, new Date(since).toISOString())) return 'mail';
    return '';
  }
  const owners = it => {
    if (it.extra && it.extra.owner && uById(it.extra.owner)) return [uById(it.extra.owner)];
    const mod = it.team || KIND[it.kind][1][0];
    const list = ctx.recipients ? ctx.recipients({ module: mod, div: it.div, key: it.kind === 'payment' ? 'payments' : 'leads' }) : [];
    const lead = it.kind === 'payment' ? 'Accounts' : 'Sales Executive'; // the people who do this work, else everyone who can
    const doers = list.filter(u => u.role === lead);
    return doers.length ? doers : list;
  };
  let planning = false;
  function plan() {
    const c = cfg(); if (!c.on || planning) return 0;
    planning = true; let n = 0;
    try {
      const today = todayStr();
      items(c).forEach(it => {
        const steps = c.kinds[it.kind].days, prev = last(it.kind, it.ref);
        // The latest step that is due by today; earlier missed steps are not sent late.
        let step = -1; steps.forEach((d, i) => { if (addDay(it.base, d) <= today) step = i; });
        if (step < 0 || (prev && prev.step >= step)) return;
        if (prev && ['planned', 'draft', 'approved'].includes(prev.status)) return;
        if (prev && ['stopped'].includes(prev.status)) return;
        if (prev && prev.sent && Date.now() - prev.sent < c.gap * 864e5) return;
        // Old items: when the agent is first switched on, skip anything whose step date is more than 3 weeks back.
        if (addDay(it.base, steps[step]) < addDay(today, -21)) return;
        const ct = contact(it.client, it.div, it.extra || {});
        if (!ct.phone && !ct.email) return;
        if (optedOut(ct.phone, ct.email)) return;
        const since = prev && prev.sent ? prev.sent : Date.parse(it.base + 'T00:00:00Z') - IST;
        const rep = it.kind !== 'payment' && it.kind !== 'dispatch' && repliedSince(ct.phone, ct.email, since);
        if (rep) return stopSeq(it.kind, it.ref, `${it.client} replied on ${rep}`);
        const own = owners({ ...it, extra: { ...(it.extra || {}), owner: ct.owner } }), who = whoKey(ct.phone, ct.email);
        const facts = { client: it.client, contact_person: ct.person, country: ct.country, ...it.facts };
        if (it.pid && facts.product !== undefined) facts.product = prodName(it.pid, ct.country);
        const goal = fill(GOALS[it.kind][Math.min(step, GOALS[it.kind].length - 1)], facts);
        const why = whyText(it, step, steps);
        db.prepare(`INSERT OR IGNORE INTO agent_tasks (k,kind,ref,step,div,client,person,phone,email,owner,facts,goal,why,due,status,created) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'planned',?)`)
          .run(`${it.kind}:${it.ref}:${step}`, it.kind, it.ref, step, it.div || '', it.client, ct.person, waNum(ct.phone), ct.email, own.map(u => u.id).join(','), JSON.stringify({ ...facts, lang: ct.lang }), goal, why, slot(today, c, who), Date.now());
        n++;
      });
    } finally { planning = false; }
    return n;
  }
  function whyText(it, step, steps) {
    const d = steps[step];
    const ago = Math.round((Date.parse(todayStr()) - Date.parse(it.base)) / 864e5);
    if (it.kind === 'payment') return d < 0 ? `${it.facts.instalment} of ${it.facts.amount} is due on ${it.base}` : `${it.facts.amount} was due on ${it.base} (${ago} day${ago === 1 ? '' : 's'} ago), still pending`;
    if (it.kind === 'lead') return d === 0 ? `New lead from ${it.facts.source || 'enquiry'}, not contacted yet` : `No reply ${ago} days after the lead came in`;
    if (it.kind === 'quote') return `Quotation ${it.ref} sent on ${it.base}, no order or reply after ${ago} days`;
    if (it.kind === 'sample') return `Sample ${it.ref} sent on ${it.base}, no feedback after ${ago} days`;
    if (it.kind === 'dispatch') return `${it.ref} dispatched on ${it.base}`;
    return '';
  }
  function stopSeq(kind, ref, why) {
    const r = db.prepare("UPDATE agent_tasks SET status = 'stopped', note = ? WHERE kind = ? AND ref = ? AND status IN ('planned','draft','approved')").run(why, kind, ref);
    if (!r.changes && !db.prepare("SELECT 1 FROM agent_tasks WHERE kind = ? AND ref = ? AND status = 'stopped'").get(kind, ref))
      db.prepare("INSERT OR IGNORE INTO agent_tasks (k,kind,ref,step,status,note,created,due) VALUES (?,?,?,99,'stopped',?,?,0)").run(`${kind}:${ref}:stop`, kind, ref, why, Date.now());
  }

  /* ---------- Writing the message (Groq) ---------- */
  function usage(calls, tokens, fails) {
    db.prepare('INSERT INTO agent_usage VALUES (?,?,?,?) ON CONFLICT(day) DO UPDATE SET calls = calls + excluded.calls, tokens = tokens + excluded.tokens, fails = fails + excluded.fails').run(todayStr(), calls, tokens, fails);
  }
  async function groq(messages, maxTokens = 900) {
    if (!KEY()) throw new Error('GROQ_API_KEY is not set');
    let err;
    for (const model of MODELS) {
      try {
        const ac = new AbortController(), t = setTimeout(() => ac.abort(), 25e3);
        const r = await fetch('https://api.groq.com/openai/v1/chat/completions', { method: 'POST', signal: ac.signal, headers: { Authorization: 'Bearer ' + KEY(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, messages, temperature: 0.8, max_tokens: maxTokens, reasoning_effort: 'low', response_format: { type: 'json_object' } }) }).finally(() => clearTimeout(t));
        const d = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error((d.error && d.error.message) || 'Groq ' + r.status);
        usage(1, (d.usage || {}).total_tokens || 0, 0);
        return JSON.parse(d.choices[0].message.content);
      } catch (e) { err = e; usage(0, 0, 1); }
    }
    throw err;
  }
  // Words and codes that must never reach a client or Groq output.
  function secrets() {
    const s = new Set(['formula', 'formulation', 'recipe', 'composition', 'ingredient']);
    (getKV('formulations', []) || []).forEach(f => { if (f && f.batch) s.add(String(f.batch).toLowerCase()); });
    const used = new Set(); (getKV('formulations', []) || []).forEach(f => ((f && f.items) || []).forEach(x => used.add(x.code)));
    (getKV('inventory', []) || []).forEach(i => { if (i && i.code) s.add(String(i.code).toLowerCase()); if (i && i.name && used.has(i.code)) s.add(String(i.name).toLowerCase()); });
    products().forEach(p => { if (p && p.code) s.add(String(p.code).toLowerCase()); });
    return s;
  }
  // Numbers in the text must come from the facts (amounts, dates, quantities, ids). Small numbers (days, dates) are fine.
  function check(text, facts) {
    const t = String(text || ''), low = t.toLowerCase();
    for (const w of secrets()) if (w && low.includes(w)) return 'mentions "' + w + '"';
    const pool = JSON.stringify(facts).replace(/[,\s]/g, '');
    const nums = (t.match(/\d[\d,.]*\d|\d/g) || []).map(x => x.replace(/,/g, '').replace(/\.$/, ''));
    for (const n of nums) if (+n > 31 && !/^20\d\d$/.test(n) && !pool.includes(n)) return 'has the number ' + n + ' which is not in the CRM';
    if (/\b(as an ai|language model|automated message|i am a bot)\b/i.test(t)) return 'sounds automated';
    return '';
  }
  function sender(task) {
    const own = String(task.owner || '').split(',').map(uById).filter(Boolean)[0];
    const team = task.kind === 'payment' ? 'Accounts team' : 'Sales team';
    const coPhone = ((((getKV('settings', {}) || {}).companies || {})[task.div]) || {}).phone || '';
    if (task.kind === 'payment' || !own) return { name: team, company: coName(task.div), phone: coPhone };
    return { name: own.name, company: coName(task.div), phone: own.phone || coPhone };
  }
  async function compose(task) {
    const c = cfg(), facts = JSON.parse(task.facts || '{}'), me = sender(task);
    const prev = db.prepare("SELECT wa_text FROM agent_tasks WHERE (phone = ? OR lower(email) = ?) AND status = 'sent' AND id != ? ORDER BY sent DESC LIMIT 3").all(task.phone || '-', String(task.email || '-').toLowerCase(), task.id).map(r => r.wa_text);
    const lang = { hi: 'Hindi (Devanagari)', gu: 'Gujarati (Gujarati script)' }[facts.lang] || 'English';
    const indian = /india/i.test(facts.country || 'India');
    const sys = `You are ${me.name} from ${me.company}, an Indian manufacturer, writing to a business client. Write like a real, courteous person from the team, not a bot.
Rules:
- Use ONLY the facts given. Never invent prices, discounts, quantities, dates, stock, delivery times or promises.
- Never mention recipes, formulas, ingredients, raw materials or internal codes.
- Never say or hint that the message is automated or written by AI.
- Address the contact by first name${indian && c.tone === 'warm' ? ' with "ji"' : ''}; if no contact name, greet the company team.
- Tone: ${c.tone === 'formal' ? 'formal and crisp' : 'warm, polite and natural, like Indian business WhatsApp'}. No emojis${indian ? ' except at most one 🙏' : ''}.
- Do not repeat the wording of earlier messages; vary the opening and the sentence shape.
- No time-of-day greetings (no "good morning/evening"). Do not start the subject with "Re:" unless replying to the client's message.
- Never ask for something the facts already give (for example a quantity already in "need" or "qty").
- WhatsApp text: 2 to 4 short sentences, under 450 characters, no subject line, end with "- ${first(me.name) === 'Sales' || first(me.name) === 'Accounts' ? me.name : first(me.name)}, ${me.company}".
- Email: a subject under 70 characters and a short plain-text email (greeting, 3 to 6 lines, sign-off "Regards,\\n${me.name}\\n${me.company}${me.phone ? '\\n' + me.phone : ''}${c.sign ? '\\n' + c.sign : ''}").
- Language: ${lang}.
Reply with JSON only: {"whatsapp": "...", "subject": "...", "email": "..."}`;
    const user = JSON.stringify({ goal: task.goal, facts, earlier_messages_to_this_client: prev, client_message: facts.client_message || undefined });
    const out = await groq([{ role: 'system', content: sys }, { role: 'user', content: user }]);
    const wa = String(out.whatsapp || '').trim().slice(0, 900), subject = String(out.subject || '').trim().slice(0, 120), mail = String(out.email || '').trim().slice(0, 4000);
    if (!wa || !mail) throw new Error('Empty text from Groq');
    const ok = { facts, me, sign: c.sign }, bad = check(wa, ok) || check(subject, ok) || check(mail, ok);
    if (bad) throw new Error('AI text ' + bad);
    return { wa, subject, mail };
  }
  // Standard texts: used when Groq is off, fails, or writes something that does not pass the check.
  function standard(task) {
    const f = JSON.parse(task.facts || '{}'), me = sender(task), hi = f.contact_person ? `Dear ${first(f.contact_person)}` : `Dear ${task.client} team`;
    const sign = `${me.name}, ${me.company}`, b = f.bank ? `\nBank: ${f.bank.bank} A/c ${f.bank.account} IFSC ${f.bank.ifsc}` : '';
    const T = {
      lead: [`${hi}, thank you for your enquiry for ${f.need || 'our products'}. Could you share the quantity and delivery location? We will send the rate and can arrange a sample.`, `${hi}, following up on your requirement for ${f.need || 'our products'}. Shall I send the rate, or would a quick call suit you?`, `${hi}, just checking in. Whenever the requirement for ${f.need || 'our products'} comes up, we are happy to help.`],
      quote: [`${hi}, we sent quotation ${f.quotation} for ${f.product}${f.qty ? ' (' + f.qty + ')' : ''}. Hope you received it. Any questions, please let me know.`, `${hi}, regarding quotation ${f.quotation} for ${f.product}: we can arrange a sample or a technical call if it helps. When do you plan to finalise?`, `${hi}, is the requirement for ${f.product} (quotation ${f.quotation}) still open, or postponed for now?`],
      payment: [`${hi}, a gentle reminder that ${f.instalment} of ${f.amount} for order ${f.order} is due on ${f.due_date}.${b}`, `${hi}, the payment of ${f.amount} for order ${f.order} was due on ${f.due_date}. Could you let us know when it will be released?${b}`, `${hi}, the payment of ${f.amount} for order ${f.order} (due ${f.due_date}) is still pending. Kindly arrange it and share the UTR.${b}`, `${hi}, the payment of ${f.amount} for order ${f.order} has been overdue since ${f.due_date}. As per our terms, further dispatches may be held. Please arrange it or call us today.${b}`],
      sample: [`${hi}, hope the ${f.product} sample (${f.qty}) reached you. Has the trial started? Our technical team is happy to help.`, `${hi}, how did the trial with the ${f.product} sample go? Your feedback will help us plan the next step.`],
      dispatch: [`${hi}, your order ${f.order} for ${f.product} (${f.qty}) was dispatched on ${f.dispatched_on}${f.invoice ? ', invoice ' + f.invoice : ''}${f.vehicle ? ', vehicle ' + f.vehicle : ''}. Thank you for the order.`],
      reply: [`${hi}, thank you for your message. I will check and get back to you shortly.`]
    }[task.kind] || [''];
    const wa = T[Math.min(task.step, T.length - 1)] + `\n- ${sign}`;
    const subj = { lead: 'Your enquiry for ' + (f.need || 'our products'), quote: 'Quotation ' + (f.quotation || ''), payment: 'Payment reminder: order ' + (f.order || ''), sample: 'Sample ' + (f.sample || '') + ': trial feedback', dispatch: 'Order ' + (f.order || '') + ' dispatched', reply: 'Re: your message' }[task.kind];
    return { wa, subject: subj, mail: wa.replace(/\n- .*$/, '') + `\n\nRegards,\n${me.name}\n${me.company}${me.phone ? '\n' + me.phone : ''}` };
  }
  async function write(task) {
    try { const r = await compose(task); return { ...r, ai: 1, note: '' }; }
    catch (e) { return { ...standard(task), ai: 0, note: KEY() ? 'Standard text used: ' + String(e.message).slice(0, 150) : '' }; }
  }

  /* ---------- Sending ---------- */
  const busy = new Set();
  async function prepare(task) {
    if (busy.has(task.id)) return; busy.add(task.id);
    try {
      const w = await write(task);
      db.prepare('UPDATE agent_tasks SET wa_text = ?, subject = ?, mail_text = ?, ai = ?, note = ? WHERE id = ?').run(w.wa, w.subject, w.mail, w.ai, w.note, task.id);
      return { ...task, wa_text: w.wa, subject: w.subject, mail_text: w.mail };
    } finally { busy.delete(task.id); }
  }
  function send(task, by) {
    const c = cfg(); let wa = null, mail = null;
    if (c.wa && task.phone && task.wa_text) wa = ctx.queueWA({ phone: task.phone, name: task.client, kind: 'agent', text: task.wa_text });
    if (c.mail && task.email && task.mail_text) mail = ctx.queueMail({ div: task.div, to: task.email, subject: task.subject, body: task.mail_text });
    db.prepare("UPDATE agent_tasks SET status = 'sent', sent = ?, by = ?, wa_id = ?, mail_id = ? WHERE id = ?").run(Date.now(), by || 'agent', wa, mail, task.id);
    if (task.kind === 'lead') { // the lead now shows as contacted
      const leads = getKV('leads', []) || [], l = leads.find(x => x && x.id === task.ref);
      if (l && l.status === 'New') { l.status = 'Contacted'; l.lastContact = todayStr(); putKV('leads', leads, 'agent'); }
    }
  }
  const stillOpen = t => {
    if (t.kind === 'reply') return true;
    const it = items(cfg()).find(i => i.kind === t.kind && i.ref === t.ref);
    return it && it.live();
  };
  let ticking = false;
  async function tick(force) {
    const c = cfg(); if (!c.on || ticking) return;
    ticking = true;
    try {
      const now = Date.now();
      if (!force && !inHours(now, c)) return;
      const hoursOK = inHours(now, c);
      // Drafts waiting for approval that are no longer needed (paid, ordered, closed, client replied) leave the list.
      db.prepare("SELECT * FROM agent_tasks WHERE status = 'draft' AND kind != 'reply'").all().forEach(t => {
        const rep = t.kind !== 'payment' && t.kind !== 'dispatch' && repliedSince(t.phone, t.email, t.created);
        if (rep) stopSeq(t.kind, t.ref, `${t.client} replied on ${rep}`);
        else if (!stillOpen(t)) db.prepare("UPDATE agent_tasks SET status = 'stopped', note = ? WHERE id = ?").run('No longer needed (done, paid, ordered or closed)', t.id);
      });
      const due = db.prepare("SELECT * FROM agent_tasks WHERE status IN ('planned','approved') AND due <= ? ORDER BY due LIMIT 8").all(now);
      for (const t of due) {
        if (!hoursOK && t.kind !== 'reply') continue; // client messages only in office hours
        if (!stillOpen(t)) { db.prepare("UPDATE agent_tasks SET status = 'stopped', note = ? WHERE id = ?").run('No longer needed (done, paid, ordered or closed)', t.id); continue; }
        if (optedOut(t.phone, t.email)) { db.prepare("UPDATE agent_tasks SET status = 'stopped', note = 'Client asked not to be messaged' WHERE id = ?").run(t.id); continue; }
        if (t.kind !== 'payment' && t.kind !== 'dispatch' && t.kind !== 'reply') {
          const rep = repliedSince(t.phone, t.email, t.created); if (rep) { stopSeq(t.kind, t.ref, `${t.client} replied on ${rep}`); continue; }
        }
        if (t.status === 'approved') { send(t, t.by); continue; }
        const ready = await prepare(t); if (!ready) continue;
        if (c.mode === 'auto' && t.kind !== 'reply') send(ready, 'agent');
        else {
          db.prepare("UPDATE agent_tasks SET status = 'draft' WHERE id = ?").run(t.id);
          const to = String(t.owner || '').split(',').map(uById).filter(Boolean);
          if (to.length && ctx.alert) ctx.alert({ key: 'agent:' + t.id, type: 'agent', msg: t.kind === 'reply' ? 'agent_reply' : 'agent_draft', vars: { client: t.client, what: KIND[t.kind][0].toLowerCase() }, to, link: '/#agent' });
        }
      }
    } finally { ticking = false; }
  }
  if (!process.env.AGENT_OFF) {
    setInterval(() => { try { plan(); } catch (e) { console.error('agent plan', e); } }, 10 * 60e3).unref();
    setInterval(() => tick().catch(e => console.error('agent', e)), 60e3).unref();
    setTimeout(() => { try { plan(); } catch (e) { console.error('agent plan', e); } }, 25e3).unref();
  }

  /* ---------- Client messages coming in (WhatsApp webhook) ---------- */
  const STOP_WORDS = /^\s*(stop|unsubscribe|don'?t message|do not message|no more messages|band karo|mat bhejo)\b/i;
  function inbound({ phone, name, text, id }) {
    const p = waNum(phone); if (!p || !text) return;
    const r = db.prepare('INSERT OR IGNORE INTO wa_inbox (at,phone,name,text,provider_id) VALUES (?,?,?,?,?)').run(Date.now(), p, name || '', String(text).slice(0, 4000), id || crypto.randomUUID());
    if (!r.changes) return;
    if (STOP_WORDS.test(text)) { db.prepare('INSERT OR IGNORE INTO agent_optout VALUES (?,?,?)').run(p, Date.now(), 'client'); db.prepare("UPDATE agent_tasks SET status = 'stopped', note = 'Client asked not to be messaged' WHERE phone = ? AND status IN ('planned','draft','approved')").run(p); return; }
    // Open sequences to this number stop (payments wait for the team); a reply is drafted for the owner to approve.
    const open = db.prepare("SELECT * FROM agent_tasks WHERE phone = ? AND status IN ('planned','draft','approved') AND kind NOT IN ('payment','reply')").all(p);
    open.forEach(t => stopSeq(t.kind, t.ref, `${t.client} replied on WhatsApp`));
    const lastT = db.prepare("SELECT * FROM agent_tasks WHERE phone = ? AND kind != 'reply' AND facts IS NOT NULL ORDER BY COALESCE(sent, created) DESC LIMIT 1").get(p);
    const c = cfg(), crm = lastT ? null : byPhone(p);
    const client = lastT ? lastT.client : crm ? crm.client : (name || '+' + p);
    const owner = lastT ? lastT.owner : crm && crm.owner ? crm.owner : (ctx.recipients ? ctx.recipients({ module: 'leads', div: crm && crm.div }).filter(u => u.role === 'Sales Executive').map(u => u.id).join(',') || ctx.recipients({ module: 'leads' }).map(u => u.id).join(',') : '');
    const facts = { ...(lastT ? JSON.parse(lastT.facts || '{}') : crm ? crm.facts : { client }), client_message: String(text).slice(0, 1500) };
    if (!c.on || !c.kinds.reply.on) { (owner.split(',').map(uById).filter(Boolean)).forEach(u => addNotifs([{ to: u.id, text: `WhatsApp from ${client}: ${String(text).slice(0, 120)}`, link: '/#agent' }])); return; }
    db.prepare(`INSERT INTO agent_tasks (k,kind,ref,step,div,client,person,phone,email,owner,facts,goal,why,due,status,created) VALUES (?,?,?,0,?,?,?,?,?,?,?,?,?,?,'planned',?)`)
      .run('reply:wa:' + r.lastInsertRowid, 'reply', 'wa:' + r.lastInsertRowid, lastT ? lastT.div : crm ? crm.div : '', client, lastT ? lastT.person : crm ? crm.facts.contact_person : name || '', p, '', owner, JSON.stringify(facts), GOALS.reply[0], `${client} wrote on WhatsApp: "${String(text).slice(0, 140)}"`, Date.now(), Date.now());
    setTimeout(() => tick(true).catch(() => {}), 50);
  }
  // Who is this number in the CRM: client, lead or sample request.
  function byPhone(p) {
    const m = r => [r.whatsapp, r.phone].some(x => x && waNum(x) === p);
    const c = (getKV('clients', []) || []).find(x => x && m(x)), l = (getKV('leads', []) || []).find(x => x && m(x)), s = (getKV('sampleReqs', []) || []).find(x => x && m(x));
    const x = c || l || s; if (!x) return null;
    const client = c ? c.name : l ? l.company : s.client, div = x.div || '';
    const owner = l && l.owner ? l.owner : s && uByName(s.by) ? uByName(s.by).id : '';
    const facts = { client, contact_person: (c || l || {}).person || '', country: (c || l || {}).country || 'India' };
    if (l && l.need) facts.need = l.need;
    if (s) { facts.sample = s.id; facts.sample_product = prodName(s.productId, facts.country); facts.sample_status = s.status; }
    return { client, div, owner, facts };
  }
  app.get('/api/wa/webhook', (req, res) => {
    if (process.env.WA_VERIFY_TOKEN && req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === process.env.WA_VERIFY_TOKEN) return res.send(String(req.query['hub.challenge'] || ''));
    res.sendStatus(403);
  });
  app.post('/api/wa/webhook', (req, res) => {
    const secret = process.env.WA_APP_SECRET;
    if (!secret) return res.sendStatus(403);
    const sig = String(req.headers['x-hub-signature-256'] || ''), want = 'sha256=' + crypto.createHmac('sha256', secret).update(req.rawBody || '').digest('hex');
    if (sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return res.sendStatus(401);
    res.sendStatus(200);
    try {
      (req.body.entry || []).forEach(e => (e.changes || []).forEach(ch => {
        const v = ch.value || {}, names = Object.fromEntries((v.contacts || []).map(x => [x.wa_id, (x.profile || {}).name]));
        (v.messages || []).forEach(m => {
          const text = m.type === 'text' ? (m.text || {}).body : m.type === 'button' ? (m.button || {}).text : m.type === 'interactive' ? JSON.stringify(m.interactive).slice(0, 300) : `[${m.type}]`;
          inbound({ phone: m.from, name: names[m.from], text, id: m.id });
        });
      }));
    } catch (e) { console.error('wa webhook', e.message); }
  });

  /* ---------- Screens ---------- */
  const visible = (u, t) => {
    if (u.role === 'Super Admin') return true;
    const pages = userPages(u);
    const own = String(t.owner || '').split(',').filter(Boolean);
    if (!pages.includes('*') && !KIND[t.kind][1].some(p => pages.includes(p)) && !own.includes(u.id)) return false;
    if (u.role === 'Sales Executive' && own.length && !own.includes(u.id)) return false; // sales people see their own clients
    return !t.div || !userDivs(u).length || canSee(userDivs(u), t.kind === 'payment' ? 'payments' : 'leads', t.div);
  };
  const pub = t => ({ id: t.id, kind: t.kind, ref: t.ref, step: t.step, div: t.div, client: t.client, person: t.person, phone: t.phone, email: t.email, why: t.why, goal: t.goal, due: t.due, status: t.status,
    wa: t.wa_text, subject: t.subject, mail: t.mail_text, ai: !!t.ai, note: t.note, sent: t.sent, by: t.by });
  app.get('/api/agent', auth, (req, res) => {
    if (!canAgent(req.user)) return res.status(403).json({ error: 'This login does not have the follow-up agent' });
    const rows = db.prepare('SELECT * FROM agent_tasks ORDER BY CASE status WHEN \'draft\' THEN 0 WHEN \'approved\' THEN 1 WHEN \'planned\' THEN 2 ELSE 3 END, COALESCE(sent, due) DESC LIMIT 400').all().filter(t => t.kind && KIND[t.kind] && visible(req.user, t));
    const u = db.prepare('SELECT * FROM agent_usage WHERE day = ?').get(todayStr()) || { calls: 0, tokens: 0, fails: 0 };
    const inbox = db.prepare('SELECT * FROM wa_inbox ORDER BY id DESC LIMIT 30').all().filter(m => rows.some(t => t.phone === m.phone) || req.user.role === 'Super Admin');
    res.json({ cfg: cfg(), canSettings: canSettings(req.user), groq: !!KEY(), model: MODELS[0], waLive: !!(process.env.WA_TOKEN && process.env.WA_PHONE_ID), usage: u,
      inHours: inHours(Date.now(), cfg()), tasks: rows.map(pub), inbox, optout: db.prepare('SELECT * FROM agent_optout ORDER BY at DESC').all() });
  });
  app.post('/api/agent/config', auth, (req, res) => {
    if (!canSettings(req.user)) return res.status(403).json({ error: 'Only the main login or the Marketing Head can change the agent settings' });
    const b = req.body || {}, c = cfg(), int = (v, lo, hi, d) => Number.isFinite(+v) ? Math.min(hi, Math.max(lo, Math.round(+v))) : d;
    const n = { on: b.on !== undefined ? !!b.on : c.on, mode: ['ask', 'auto'].includes(b.mode) ? b.mode : c.mode, from: int(b.from, 6, 21, c.from), to: int(b.to, 7, 23, c.to),
      days: Array.isArray(b.days) ? [...new Set(b.days.map(Number).filter(d => d >= 0 && d <= 6))] : c.days, tone: ['warm', 'formal'].includes(b.tone) ? b.tone : c.tone,
      gap: int(b.gap, 1, 14, c.gap), wa: b.wa !== undefined ? !!b.wa : c.wa, mail: b.mail !== undefined ? !!b.mail : c.mail, sign: String(b.sign ?? c.sign).slice(0, 200), kinds: {} };
    if (n.to <= n.from) return res.status(400).json({ error: 'Office hours: the end must be after the start' });
    if (!n.days.length) return res.status(400).json({ error: 'Choose at least one working day' });
    Object.keys(DEF.kinds).forEach(k => {
      const x = (b.kinds || {})[k] || {}, o = c.kinds[k];
      const days = Array.isArray(x.days) ? x.days.map(Number).filter(d => Number.isFinite(d) && d >= -30 && d <= 90).sort((p, q) => p - q).slice(0, 6) : o.days;
      n.kinds[k] = { on: x.on !== undefined ? !!x.on : o.on, days: days.length ? [...new Set(days)] : o.days };
    });
    db.prepare("INSERT INTO meta VALUES ('agent', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(JSON.stringify(n));
    if (!n.on) db.prepare("UPDATE agent_tasks SET status = 'stopped', note = 'Agent switched off' WHERE status = 'planned'").run();
    res.json({ ok: true, cfg: cfg() });
  });
  app.post('/api/agent/run', auth, async (req, res) => {
    if (!canAgent(req.user)) return res.sendStatus(403);
    const n = plan(); await tick(!!req.body.now && canSettings(req.user)).catch(() => {});
    res.json({ ok: true, planned: n });
  });
  const mine = (req, res) => { const t = db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(+req.params.id); if (!t || !visible(req.user, t) || !canAgent(req.user)) { res.sendStatus(404); return null; } return t; };
  app.post('/api/agent/task/:id', auth, async (req, res) => {
    const t = mine(req, res); if (!t) return;
    const a = req.body.action, c = cfg();
    if (a === 'skip') { if (t.status === 'sent') return res.status(400).json({ error: 'Already sent' }); db.prepare("UPDATE agent_tasks SET status = 'skipped', by = ?, note = ? WHERE id = ?").run(req.user.name, String(req.body.note || 'Skipped by ' + req.user.name).slice(0, 200), t.id); return res.json({ ok: true }); }
    if (a === 'stop') { stopSeq(t.kind, t.ref, 'Stopped by ' + req.user.name); return res.json({ ok: true }); }
    if (a === 'rewrite') { if (!['planned', 'draft', 'approved'].includes(t.status)) return res.status(400).json({ error: 'Already done' }); const r = await prepare(t); if (t.status === 'planned') db.prepare("UPDATE agent_tasks SET status = 'draft' WHERE id = ?").run(t.id); return res.json({ ok: true, task: pub(db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(t.id)), ai: !!(r && db.prepare('SELECT ai FROM agent_tasks WHERE id = ?').get(t.id).ai) }); }
    if (a === 'approve') {
      if (!['planned', 'draft'].includes(t.status)) return res.status(400).json({ error: t.status === 'sent' ? 'Already sent' : 'This follow-up is ' + t.status });
      if (!stillOpen(t)) { db.prepare("UPDATE agent_tasks SET status = 'stopped', note = ? WHERE id = ?").run('No longer needed (done, paid, ordered or closed)', t.id); return res.status(400).json({ error: 'Not needed any more: it was paid, ordered or closed. Removed from the list.' }); }
      const wa = req.body.wa !== undefined ? String(req.body.wa).trim().slice(0, 1500) : t.wa_text, mail = req.body.mail !== undefined ? String(req.body.mail).trim().slice(0, 6000) : t.mail_text, subject = req.body.subject !== undefined ? String(req.body.subject).trim().slice(0, 150) : t.subject;
      if (!wa && !mail) return res.status(400).json({ error: 'Write the message first' });
      const now = Date.now(), due = inHours(now, c) && !takenOtherToday(t) ? now : slot(todayStr(), c, null);
      db.prepare("UPDATE agent_tasks SET status = 'approved', wa_text = ?, mail_text = ?, subject = ?, by = ?, due = ? WHERE id = ?").run(wa, mail, subject, req.user.name, due, t.id);
      if (due <= now) send(db.prepare('SELECT * FROM agent_tasks WHERE id = ?').get(t.id), req.user.name);
      return res.json({ ok: true, sentNow: due <= now, due });
    }
    res.status(400).json({ error: 'Unknown action' });
  });
  const takenOtherToday = t => { const a = atIST(todayStr(), 0); return !!db.prepare("SELECT 1 FROM agent_tasks WHERE id != ? AND (phone = ? OR lower(email) = ?) AND status = 'sent' AND sent >= ? AND kind != 'reply'").get(t.id, t.phone || '-', String(t.email || '-').toLowerCase(), a) && t.kind !== 'reply'; };
  app.post('/api/agent/optout', auth, (req, res) => {
    if (!canAgent(req.user)) return res.sendStatus(403);
    const w = String(req.body.who || '').trim(), who = /@/.test(w) ? w.toLowerCase() : waNum(w);
    if (!who) return res.status(400).json({ error: 'Enter a WhatsApp number or email' });
    if (req.body.off === false) db.prepare('DELETE FROM agent_optout WHERE who = ?').run(who);
    else { db.prepare('INSERT OR IGNORE INTO agent_optout VALUES (?,?,?)').run(who, Date.now(), req.user.name); db.prepare("UPDATE agent_tasks SET status = 'stopped', note = 'Client asked not to be messaged' WHERE (phone = ? OR lower(email) = ?) AND status IN ('planned','draft','approved')").run(who, who); }
    res.json({ ok: true });
  });
  // Draft a reply to a mail in the inbox (the user edits and sends it from Mail).
  app.post('/api/agent/draft-mail', auth, async (req, res) => {
    const m = ctx.mailOwn && ctx.mailOwn(req.user, req.body.id); if (!m) return res.sendStatus(404);
    if (!KEY()) return res.status(400).json({ error: 'Groq is not connected. Add GROQ_API_KEY on the server.' });
    const from = String(m.from_addr || '').toLowerCase(), box = ((getKV('settings', {}) || {}).mailboxes || []).find(b => b.address === m.mailbox) || {};
    const div = box.div || '', name = ((getKV('clients', []) || []).find(c => c && same(c.email, from)) || (getKV('leads', []) || []).find(l => l && same(l.email, from)) || (getKV('inquiries', []) || []).find(q => q && same(q.email, from)) || {});
    const client = name.name || name.company || m.from_name || from;
    const facts = { client, contact_person: name.person || m.from_name || '', pending_payments: (getKV('payments', []) || []).filter(p => p && same(p.client, client) && p.status === 'Pending').slice(0, 5).map(p => ({ order: p.order, amount: money(p.amount, p.currency), due: p.due })),
      open_orders: (getKV('orders', []) || []).filter(o => o && same(o.client, client) && o.status !== 'Dispatched').slice(0, 5).map(o => ({ order: o.id, product: prodName(o.productId), qty: o.qty + ' ' + o.unit, status: o.status })),
      price_list: products().filter(p => p && (!div || grp(p.div) === grp(div))).slice(0, 15).map(p => ({ product: p.name, ...(p.alias ? { export_name: p.alias } : {}), price: p.price ? '₹' + p.price + '/' + p.unit + ' + GST ex-works' : '', moq: p.moq ? p.moq + ' ' + p.unit : '' })) };
    const me = { name: req.user.name, company: coName(div) };
    const sys = `You are ${me.name} from ${me.company}, an Indian manufacturer. Draft a reply to this client email as a real person would. Use ONLY the facts given (prices only from price_list; use a product's export_name only for clients outside India). Never mention recipes, formulas, raw materials or internal codes. Never invent dates or discounts; if something is not in the facts, say you will confirm shortly. Plain text, short, polite. Sign off "Regards,\\n${me.name}\\n${me.company}". Reply with JSON only: {"reply":"..."}`;
    try {
      const out = await groq([{ role: 'system', content: sys }, { role: 'user', content: JSON.stringify({ facts, email: { from: m.from_name + ' <' + from + '>', subject: m.subject, body: String(m.body || m.preview || '').slice(0, 4000) } }) }]);
      const reply = String(out.reply || '').trim(), bad = check(reply, { facts, mail: m.body });
      if (!reply) throw new Error('Empty reply');
      res.json({ ok: true, reply, warn: bad ? 'Check this draft: it ' + bad + '.' : '' });
    } catch (e) { res.status(502).json({ error: 'Could not draft: ' + e.message }); }
  });
  app.post('/api/agent/test', auth, async (req, res) => {
    if (!canSettings(req.user)) return res.sendStatus(403);
    const fake = { id: 0, kind: 'quote', step: 0, div: 'CHEM', client: 'Demo Client Pvt Ltd', owner: req.user.id, goal: GOALS.quote[0], facts: JSON.stringify({ client: 'Demo Client Pvt Ltd', contact_person: 'Rakesh Shah', country: 'India', quotation: 'INQ-999', product: 'Demo Product', qty: '800 L', quoted_on: todayStr() }) };
    const t0 = Date.now();
    try { const r = await compose(fake); res.json({ ok: true, ms: Date.now() - t0, model: MODELS[0], ...r }); }
    catch (e) { res.json({ ok: false, error: e.message, standard: standard(fake) }); }
  });
  // Test mode only: pretend a client wrote on WhatsApp (to try the stop and the drafted reply).
  app.post('/api/agent/inbound-test', auth, (req, res) => {
    if (req.user.role !== 'Super Admin' || (process.env.WA_TOKEN && process.env.WA_PHONE_ID)) return res.sendStatus(403);
    inbound({ phone: req.body.phone, name: req.body.name, text: req.body.text });
    res.json({ ok: true });
  });

  ctx.agent = { plan, tick, inbound, cfg, check };
  return ctx.agent;
};
