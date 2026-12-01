/* More agents, each with a person's OK where it matters (approvals come from drafts.js / approvals.js):
   1. Quote closer: a quotation with no answer for 7 days → a message offering a short call or a sample (Marketing Head).
   2. Price revision: a raw material costs 5%+ more → new selling price worked out from the approved recipe, on the
      server only, never sent to AI (owners approve).
   3. Reorder prediction: a client who buys a product regularly gets "time to plan the next lot?" a week before their
      usual date (sales person approves).
   4. Sample to order: client approved the sample → inquiry and quotation draft (Marketing Head approves the quote).
   5. Collections: overdue 7 days → call task, 15 → Marketing Head, 30 → owners; Accounts approves each step.
   6. Daily sales report at 19:00 to the Marketing Head: calls, messages, to-dos, leads, quotations, orders per person.
   7. Vendor price compare: a PO draft goes to the cheapest approved vendor; the others are asked for a fresh rate.
   8. Renewals: licences, MSDS, insurance, GST filings; reminders 30/15/7/1 days before, owners told when expired.
   9. Complaints: logged from WhatsApp, mail or by hand, linked to the client's last batch, Lab writes the finding,
      AI drafts the reply, Marketing Head approves, the client gets it. */
const crypto = require('crypto');
module.exports = function moreAgents(ctx) {
  const { app, db, auth, getKV, hasFeat, todayStr } = ctx;
  const save = (k, v, by) => (ctx.saveKV ? ctx.saveKV(k, v, by) : ctx.putKV(k, v, by));
  const L = k => { const v = getKV(k, []); return Array.isArray(v) ? v.filter(Boolean) : []; };
  const log = (...a) => ctx.agentLog && ctx.agentLog(...a);
  const cfg = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'agents'").get(); return r ? JSON.parse(r.v) : {}; };
  const on = id => { const c = cfg(); return !c.stopAll && c[id] !== false; };
  const users = () => db.prepare('SELECT * FROM users WHERE active = 1').all();
  const userById = id => db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(id);
  const once = key => { if (db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get(key)) return false; db.prepare('INSERT INTO alerts_sent VALUES (?,?)').run(key, Date.now()); return true; };
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
  const days = (a, b = todayStr()) => Math.round((Date.parse(b) - Date.parse(String(a).slice(0, 10))) / 864e5);
  const ist = () => new Date(Date.now() + 5.5 * 36e5);
  const hm = () => ist().toISOString().slice(11, 16);
  const money = (a, c) => (c === 'USD' ? '$' : '₹') + Math.round(+a || 0).toLocaleString('en-IN');
  const pOf = id => L('products').find(p => p.id === id) || {};
  const coName = div => ((((getKV('settings', {}) || {}).companies || {})[div]) || {}).legal || (L('divisions').find(d => d.id === div) || {}).name || 'Imperial';
  const tell = (u, text, link = '/') => { if (!u) return; if (ctx.addNotifs) ctx.addNotifs([{ to: u.id, text: text.slice(0, 300), link }]); if (u.phone && ctx.queueWA) ctx.queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'agent_staff', text }); };
  const role = r => users().filter(u => u.role === r);
  const mainAdmins = () => users().filter(u => u.role === 'Super Admin' && !u.simple);
  const contact = name => { const c = L('clients').find(x => x.name === name) || {}, l = L('leads').find(x => x.company === name) || {}; return { person: c.person || l.person || '', phone: c.whatsapp || c.phone || l.phone || '', email: c.email || l.email || '', country: c.country || l.country || 'India', owner: l.owner || '' }; };
  const toClient = (div, name, { phone, email }, text, subject) => {
    if (phone) ctx.queueWA({ phone, name, kind: 'agent', text });
    if (email) ctx.queueMail({ div, to: email, subject, body: text });
    return [phone, email].filter(Boolean).join(', ') || 'nobody (no contact)';
  };
  const ai = async (sys, user, max = 600) => { const A = ctx.agent; if (!A || !A.groq || !A.KEY()) return null; try { return await A.groq([{ role: 'system', content: sys }, { role: 'user', content: user }], max); } catch (e) { return null; } };
  const clean = (t, facts) => { const A = ctx.agent; return t && (!A || !A.check || !A.check(t, facts)) ? t : null; };
  const AG = (id, name, what, mode, agents) => (ctx.extraAgents = ctx.extraAgents || []).push({ id, name, what, mode, agents: agents || [name] });

  if (!db.prepare("SELECT 1 FROM meta WHERE k = 'feat-reorder'").get()) {
    const rf = getKV('roleFeats', null);
    if (rf) { ['Sales Executive', 'Marketing Head'].forEach(r => { if (Array.isArray(rf[r]) && !rf[r].includes('reorderMsg')) rf[r].push('reorderMsg'); }); ctx.putKV('roleFeats', rf, 'server'); }
    db.prepare("INSERT INTO meta VALUES ('feat-reorder', '1')").run();
  }

  /* ================= 1. Quote closer ================= */
  AG('closer', 'Quote closer', 'Quotation unanswered 7 days → offer a short call or a sample', 'Marketing Head approves');
  ctx.drafts.kind('closer', { label: 'Closing message', feat: 'approveQuote', key: 'inquiries', link: '/#inquiries',
    approve: (d, u) => { const to = toClient(d.div, d.data.company, d.data, d.data.text, d.data.subject); upd('inquiries', d.data.id, q => { q.closerSent = todayStr(); }, u.name); log('Quote closer', 'sent', d.data.id, `to ${to} after ${u.name} approved`); } });
  async function closer() {
    if (!on('closer')) return;
    const orders = L('orders');
    for (const q of L('inquiries').filter(q => q.status === 'Quoted' && !q.closerSent && days(q.quotedOn || q.date) >= 7)) {
      if (ctx.drafts.exists('closer', q.id) || orders.some(o => o.client === q.company && o.date >= (q.quotedOn || q.date))) continue;
      const c = contact(q.company), phone = q.phone || c.phone, email = q.email || c.email; if (!phone && !email) continue;
      const p = pOf(q.productId), name = /india/i.test(q.country || c.country || 'India') ? p.name : p.alias || p.name;
      let text = `Dear ${c.person ? c.person.split(' ')[0] : q.company + ' team'}, following up on our quotation ${q.id} for ${name || 'your requirement'}. If it helps, we can do a 15-minute call this week to go through it, or send a free sample for your trial. Which suits you? - ${coName(q.div)}`;
      const x = await ai(`Write a short, warm follow-up from an Indian chemical manufacturer to a buyer who has not answered a quotation for ${days(q.quotedOn || q.date)} days. Offer a 15-minute call this week or a free sample for their trial. No prices, no pressure, max 60 words, sign as ${coName(q.div)}. Reply JSON {"text": "..."}`, JSON.stringify({ buyer: c.person || q.company, company: q.company, product: name, quotation: q.id }));
      text = clean(x && x.text, { q: q.id, company: q.company, name }) || text;
      ctx.drafts.add('closer', q.id, { div: q.div, title: `${q.id} · ${q.company}`, sub: `No answer for ${days(q.quotedOn || q.date)} days. "${text.slice(0, 160)}"`, data: { id: q.id, company: q.company, phone, email, text, subject: `${coName(q.div)}: quotation ${q.id}` } });
      log('Quote closer', 'drafted', q.id, q.company);
    }
  }
  const upd = (key, id, fn, by) => { const list = L(key), r = list.find(x => x.id === id); if (r) { fn(r); save(key, list, by); } return !!r; };

  /* ================= 2. Price revision ================= */
  AG('pricing', 'Price revision agent', 'Raw material up 5%+ → new selling price from the approved recipe (worked out on the server, never sent to AI)', 'Owners approve', ['Price agent']);
  const costOf = code => { const v = L('vendors').filter(v => v.approved && v.rates && v.rates[code]).map(v => +v.rates[code]); const m = (getKV('market', {}) || {})[code]; return v.length ? Math.min(...v) : +m || 0; };
  const snap = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'cost_snap'").get(); return r ? JSON.parse(r.v) : null; };
  const putSnap = s => db.prepare("INSERT INTO meta VALUES ('cost_snap', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").run(JSON.stringify(s));
  ctx.drafts.kind('price', { label: 'Price change', feat: 'ownerOnly', key: 'products', link: '/#products',
    approve: (d, u) => { upd('products', d.data.product, p => { p.priceOld = p.price; p.price = d.data.to; if (p.usd && d.data.from) p.usd = Math.round(p.usd * d.data.to / d.data.from * 100) / 100; p.priceBy = u.name; p.priceOn = todayStr(); }, u.name); const s = snap() || {}; Object.assign(s, d.data.costs); putSnap(s); log('Price agent', 'price changed', d.data.product, `${d.data.name} ${money(d.data.from)} → ${money(d.data.to)} by ${u.name}`); },
    reject: d => { const s = snap() || {}; Object.assign(s, d.data.costs); putSnap(s); } });
  function pricing() {
    if (!on('pricing')) return;
    const inv = L('inventory'), codes = [...new Set(L('formulations').flatMap(f => (f.items || []).map(i => i.code)))];
    let s = snap(); if (!s) { s = Object.fromEntries(codes.map(c => [c, costOf(c)])); putSnap(s); return; }
    codes.filter(c => !(c in s)).forEach(c => { s[c] = costOf(c); }); putSnap(s);
    const up = codes.filter(c => s[c] > 0 && costOf(c) >= s[c] * 1.05);
    if (!up.length) return;
    L('products').filter(p => p.price).forEach(p => {
      const f = L('formulations').find(x => x.productId === p.id && x.approved) || L('formulations').find(x => x.productId === p.id); if (!f) return;
      const hit = (f.items || []).filter(i => up.includes(i.code)); if (!hit.length) return;
      if (db.prepare("SELECT 1 FROM agent_drafts WHERE kind = 'price' AND status = 'pending' AND json_extract(data, '$.product') = ?").get(p.id)) return;
      const delta = hit.reduce((a, i) => a + (+i.pct || 0) / 100 * (costOf(i.code) - s[i.code]), 0);
      if (delta / p.price < 0.01) return;
      const to = Math.round((p.price + delta) * 100) / 100, costs = Object.fromEntries(hit.map(i => [i.code, costOf(i.code)]));
      const why = hit.map(i => { const n = (inv.find(x => x.code === i.code) || {}).name || i.code; return `${n} ${money(s[i.code])} → ${money(costOf(i.code))} (+${Math.round((costOf(i.code) / s[i.code] - 1) * 100)}%)`; }).join(', ');
      ctx.drafts.add('price', p.id + ':' + JSON.stringify(costs), { div: p.div, title: `${p.name}: ${money(p.price)} → ${money(to)} / ${p.unit}`, sub: `Raw material cost up: ${why}. Keeps the same margin per ${p.unit}.`, data: { product: p.id, name: p.name, from: p.price, to, costs } });
      if (ctx.ownerAlert) ctx.ownerAlert(`💹 ${p.name}: ભાવ ${money(p.price)} → ${money(to)} સૂચવેલ (કાચો માલ મોંઘો). મંજૂરી માટે Approvals જુઓ.`, 'price:' + p.id + ':' + todayStr());
      log('Price agent', 'price change drafted', p.id, `${p.name} ${money(p.price)} → ${money(to)}`);
    });
  }

  /* ================= 3. Reorder prediction ================= */
  AG('reorder', 'Reorder agent', 'Spots each client\'s buying cycle → "time to plan the next lot?" a week before', 'Sales person approves');
  ctx.drafts.kind('reorder', { label: 'Reorder reminder', feat: 'reorderMsg', key: 'orders', link: '/#clients',
    approve: (d, u) => { const to = toClient(d.div, d.data.client, d.data, d.data.text, `${coName(d.div)}: your next lot of ${d.data.product}`); log('Reorder agent', 'sent', d.data.client, `${d.data.product} to ${to} after ${u.name} approved`); } });
  async function reorder() {
    if (!on('reorder')) return;
    const groups = {}; L('orders').filter(o => !['Rejected', 'Cancelled'].includes(o.status)).forEach(o => { const k = o.client + '|' + o.productId; (groups[k] = groups[k] || []).push(o); });
    for (const [k, os] of Object.entries(groups)) {
      if (os.length < 2) continue;
      const ds = os.map(o => o.date).sort(), gaps = ds.slice(1).map((d, i) => days(ds[i], d)).filter(g => g > 5);
      if (!gaps.length) continue;
      const avg = Math.round(gaps.reduce((a, b) => a + b, 0) / gaps.length), last = ds[ds.length - 1], next = addDays(last, avg);
      if (todayStr() < addDays(next, -7) || todayStr() > addDays(next, 14)) continue;
      const [client, pid] = k.split('|'); const ref = `${client}|${pid}|${next}`; if (ctx.drafts.exists('reorder', ref)) continue;
      if (L('inquiries').some(q => q.company === client && q.productId === pid && q.date >= addDays(todayStr(), -20))) continue;
      const c = contact(client); if (!c.phone && !c.email) continue;
      const p = pOf(pid), lastO = os.find(o => o.date === last) || {}, pname = c.country && !/india/i.test(c.country) && p.alias ? p.alias : p.name;
      let text = `Dear ${c.person ? c.person.split(' ')[0] : client + ' team'}, your last lot of ${pname} (${lastO.qty} ${lastO.unit}) was on ${last}. You usually order about every ${avg} days, so shall we plan the next lot now to keep your stock safe? Just reply with the quantity. - ${coName(p.div)}`;
      const x = await ai(`Write a short, friendly WhatsApp from an Indian chemical manufacturer to a regular buyer: their usual reorder time is near, ask if they want to plan the next lot and the quantity. Max 55 words, no prices, sign as ${coName(p.div)}. Reply JSON {"text": "..."}`, JSON.stringify({ buyer: c.person || client, product: pname, last_order: last, last_qty: `${lastO.qty} ${lastO.unit}`, usual_gap_days: avg }));
      text = clean(x && x.text, { client, pname, last, qty: lastO.qty, avg }) || text;
      ctx.drafts.add('reorder', ref, { div: p.div, title: `${client} · ${pname}`, sub: `Orders about every ${avg} days, last ${last}; next expected ${next}. "${text.slice(0, 140)}"`, data: { client, product: pname, phone: c.phone, email: c.email, text } });
      log('Reorder agent', 'reminder drafted', client, `${pname}, next expected ${next}`);
    }
  }

  /* ================= 4. Sample to order ================= */
  AG('samples', 'Sample-to-order agent', 'Client approved the sample → inquiry + quotation draft', 'Marketing Head approves the quote', ['Sample agent']);
  function sampleToOrder() {
    if (!on('samples') || !ctx.sales || !ctx.sales.quoteText) return;
    const list = L('sampleReqs'), todo = list.filter(r => r.status === 'Feedback' && r.feedback === 'Approved' && !r.inquiry && r.productId);
    if (!todo.length) return;
    const inqs = L('inquiries');
    todo.forEach(r => {
      const p = pOf(r.productId); if (!p.id) return;
      const c = contact(r.client), id = 'INQ-' + ctx.reserve('INQ', 1);
      const q = { id, div: r.div || p.div, company: r.client, person: c.person, email: r.email || c.email, phone: r.phone || c.phone, country: c.country, text: `Sample ${r.id} approved by the client${r.feedbackNote ? ': ' + r.feedbackNote : ''}`, productId: p.id, qty: Math.max(+p.moq || 0, 0), unit: p.unit, status: 'Quote awaiting approval', date: todayStr(), source: 'Sample ' + r.id };
      const qt = ctx.sales.quoteText(q, p); q.quoteDraft = { ch: q.email ? 'Mail' : 'WhatsApp', ...qt, email: q.email, phone: q.email ? '' : q.phone, by: 'Sample agent', byId: '', at: todayStr() };
      inqs.unshift(q); r.inquiry = id; (r.log = r.log || []).push({ s: 'Quotation drafted', by: 'Sample agent', at: todayStr() });
      log('Sample agent', 'quotation drafted', id, `${r.client}: sample ${r.id} approved → ${p.name}`);
    });
    save('inquiries', inqs, 'sample agent'); save('sampleReqs', list, 'sample agent');
  }

  /* ================= 5. Collections ================= */
  AG('collect', 'Collections agent', 'Overdue 7 days → call task, 15 → Marketing Head, 30 → owners', 'Accounts approves each step', ['Collections agent']);
  const STEPS = [[7, 'call', 'Give the sales person a call task'], [15, 'head', 'Tell the Marketing Head'], [30, 'owners', 'Tell Daddy and Kaka']];
  ctx.drafts.kind('collect', { label: 'Collections step', feat: 'confirmReceipt', key: 'payments', link: '/#payments',
    approve: (d, u) => {
      const p = L('payments').find(x => x.id === d.data.pay); if (!p || p.status !== 'Pending') return;
      const line = `${p.client}: ${p.order} ${p.label} ${money(p.amount, p.currency)}, due ${p.due} (${days(p.due)} days overdue)`;
      if (d.data.step === 'call') {
        const o = L('orders').find(x => x.id === p.order) || {}, own = userById(contact(p.client).owner) || users().find(x => x.name.split(' ')[0] === String(o.approvedBy || '').split(' ')[0]) || role('Marketing Head')[0];
        const tasks = getKV('tasks', []) || []; tasks.push({ id: 'T-C' + p.id, user: own ? own.id : u.id, date: todayStr(), due: todayStr(), title: `Call ${p.client} about payment ${p.order} ${money(p.amount, p.currency)}`, done: false, tag: '', by: 'Collections agent' }); save('tasks', tasks, u.name);
        tell(own, `Please call ${line}. Accounts asked for it.`, '/#payments');
      }
      if (d.data.step === 'head') role('Marketing Head').forEach(h => tell(h, `⚠ Payment overdue: ${line}. Please speak to the client.`, '/#payments'));
      if (d.data.step === 'owners' && ctx.ownerAlert) ctx.ownerAlert(`⚠ ચુકવણી ${days(p.due)} દિવસ મોડી: ${p.client} ${money(p.amount, p.currency)} (${p.order})`, 'collect-owner:' + p.id);
      log('Collections agent', d.data.step, p.id, `${line}, approved by ${u.name}`);
    } });
  function collections() {
    if (!on('collect')) return;
    L('payments').filter(p => p.status === 'Pending' && p.due && p.due < todayStr()).forEach(p => {
      const late = days(p.due), st = STEPS.filter(s => late >= s[0]).pop(); if (!st) return;
      ctx.drafts.add('collect', p.id + ':' + st[1], { div: p.div, title: `${p.client} · ${p.order} ${money(p.amount, p.currency)}`, sub: `${late} days overdue (due ${p.due}). Next step: ${st[2]}.`, data: { pay: p.id, step: st[1] } });
    });
  }

  /* ================= 6. Daily sales report ================= */
  AG('salesreport', 'Daily sales report', 'At 19:00 to the Marketing Head: calls, messages, to-dos, leads, quotations, orders per person', 'Auto (report only)', ['Sales report']);
  function salesReport(force) {
    const d = todayStr(); if (!force && (!on('salesreport') || hm() < '19:00' || new Date(d + 'T00:00:00Z').getUTCDay() === 0)) return null;
    const act = getKV('activity', {}) || {}, team = users().filter(u => u.role === 'Sales Executive' || u.role === 'Marketing Head');
    if (!team.length) return null;
    const leads = L('leads'), inq = L('inquiries'), orders = L('orders');
    const lines = team.map(u => {
      const a = act[u.id] || {}, t = ctx.todos ? ctx.todos.stats(u) : null;
      const newL = leads.filter(l => l.owner === u.id && String(l.date || '').slice(0, 10) === d).length;
      const touched = leads.filter(l => l.owner === u.id && l.status !== 'New').length;
      const quotes = inq.filter(q => (q.quotedOn === d) && (leads.find(l => l.company === q.company) || {}).owner === u.id).length;
      const ord = orders.filter(o => o.date === d && String(o.approvedBy || o.by || '').split(' ')[0] === u.name.split(' ')[0]).length;
      return `• ${u.name}: calls ${a.calls || 0}/${a.tCalls || '-'}, msgs ${a.msgs || 0}/${a.tMsgs || '-'}${t ? `, to-dos ${t.done}/${t.total}` : ''}, new leads ${newL}, leads worked ${touched}, quotes ${quotes}, orders ${ord}`;
    });
    const text = `Sales team ${d}:\n${lines.join('\n')}\nOrders today: ${orders.filter(o => o.date === d).length} · Inquiries today: ${inq.filter(q => q.date === d).length}`;
    if (!force && !once('salesreport:' + d)) return null;
    role('Marketing Head').forEach(h => tell(h, text, '/#team'));
    log('Sales report', 'sent', d, `${team.length} people`);
    return text;
  }

  /* ================= 7. Vendor price compare ================= */
  AG('vendorcompare', 'Vendor price compare', 'PO draft → cheapest approved vendor; others asked for a fresh rate', 'Purchase / owners approve the PO', ['Vendor compare']);
  function vendorCompare() {
    if (!on('vendorcompare')) return;
    const pos = L('pos'), vs = L('vendors'); let changed = false;
    pos.filter(p => p.status === 'Awaiting approval' && !p.compared).forEach(p => {
      const offers = vs.filter(v => v.approved && v.rates && +v.rates[p.code] > 0).map(v => ({ vendor: v.id, name: v.name, rate: +v.rates[p.code] })).sort((a, b) => a.rate - b.rate);
      p.compared = todayStr(); changed = true; if (!offers.length) return;
      p.offers = offers.slice(0, 4);
      const best = offers[0], cur = offers.find(o => o.vendor === p.vendor);
      if (best.vendor !== p.vendor && (!cur || best.rate <= cur.rate * 0.98)) {
        const save1 = Math.round(((cur ? cur.rate : +p.rate) - best.rate) * (+p.qty || 0));
        p.switched = { from: p.vendor, fromRate: cur ? cur.rate : +p.rate, saving: save1 }; p.vendor = best.vendor; p.rate = best.rate;
        log('Vendor compare', 'switched to cheaper vendor', p.id, `${best.name} @ ₹${best.rate} (saves ₹${save1.toLocaleString('en-IN')})`);
      }
      // Ask the others for a fresh rate
      const item = (L('inventory').find(i => i.code === p.code) || {}).name || p.code;
      offers.filter(o => o.vendor !== p.vendor).slice(0, 3).forEach(o => {
        const v = vs.find(x => x.id === o.vendor) || {}, text = `Dear ${v.contact || v.name}, please send your best rate for ${item}, ${p.qty} ${p.unit}, delivery Halol, by tomorrow. Our last rate from you was ₹${o.rate}/${p.unit}. - ${coName(p.div)} purchase`;
        if ((v.phone || v.email) && once('rfq:' + p.id + ':' + v.id)) { if (v.phone) ctx.queueWA({ phone: v.phone, name: v.name, kind: 'vendor', text }); if (v.email) ctx.queueMail({ div: p.div, to: v.email, subject: `Rate request: ${item}`, body: text }); }
      });
    });
    if (changed) save('pos', pos, 'vendor compare');
  }
  const K = ctx.approvals.K;
  if (K.po) { const base = K.po.sub; K.po.sub = p => base(p) + (p.switched ? ` · cheapest of ${(p.offers || []).length} vendors, saves ₹${(+p.switched.saving || 0).toLocaleString('en-IN')}` : p.offers && p.offers.length > 1 ? ` · cheapest of ${p.offers.length} vendors` : ''); }

  /* ================= 8. Renewals ================= */
  AG('renewals', 'Renewals agent', 'Licences, MSDS, insurance, GST filings: reminders 30/15/7/1 days before', 'Auto (reminders)', ['Renewals agent']);
  function renewals() {
    if (!on('renewals')) return;
    const d = todayStr();
    L('renewals').filter(r => r.expires && !r.renewed).forEach(r => {
      const left = -days(r.expires), owner = userById(r.owner), to = [owner, ...mainAdmins()].filter(Boolean);
      // First check inside each window (30, 15, 7, 1 days, the day itself), so a missed day still gets its reminder; after expiry once a week
      const step = left < 0 ? 'late' + Math.floor((-left - 1) / 7) : [0, 1, 7, 15, 30].find(n => left <= n); if (step === undefined) return;
      if (!once(`ren:${r.id}:${r.expires}:${step}`)) return;
      const text = left >= 0 ? `Renewal: ${r.name}${r.type ? ' (' + r.type + ')' : ''} expires on ${r.expires}${left ? ` (in ${left} day${left > 1 ? 's' : ''})` : ' (today)'}. Start the renewal and mark it renewed in Renewals.` : `⚠ ${r.name} EXPIRED on ${r.expires} (${-left} days ago). Renew it now.`;
      [...new Map(to.map(u => [u.id, u])).values()].forEach(u => tell(u, text, '/#renewals'));
      if (left < 0 && ctx.ownerAlert) ctx.ownerAlert(`⚠ ${r.name} ની મુદત ${r.expires} એ પૂરી થઈ`, `ren-owner:${r.id}:${r.expires}`);
      log('Renewals agent', left < 0 ? 'expired' : 'reminder', r.id, `${r.name}, expires ${r.expires}`);
    });
    // GST filings: GSTR-1 by the 11th, GSTR-3B by the 20th
    const day = +d.slice(8, 10), mon = d.slice(0, 7);
    [[5, 'GSTR-1', 11], [9, 'GSTR-1', 11], [15, 'GSTR-3B', 20], [18, 'GSTR-3B', 20]].forEach(([at, form, due]) => {
      if (day === at && once(`gst:${form}:${mon}:${at}`)) role('Accounts').forEach(u => tell(u, `Reminder: file ${form} for last month by the ${due}th. Days left: ${due - day}.`, '/#renewals'));
    });
  }

  /* ================= 9. Complaints ================= */
  AG('complaints', 'Complaint agent', 'Logs complaints, links the batch, Lab finding → AI reply draft', 'Lab writes finding, Marketing Head approves the reply', ['Complaint agent']);
  function addComplaint({ source, client, phone, email, text, div }) {
    const list = L('complaints'), cl = L('clients').find(c => c.name === client) || {};
    if (list.some(c => c.client === client && c.status !== 'Closed' && c.at >= addDays(todayStr(), -2) && c.text === String(text).slice(0, 1000))) return null;
    const wos = L('workorders').filter(w => w.client === client && (w.dispatchedOn || w.stage >= 4)).sort((a, b) => String(b.dispatchedOn || b.date).localeCompare(String(a.dispatchedOn || a.date)));
    const w = wos[0] || {}, id = 'CMP-' + ctx.reserve('CMP', 1);
    const c = { id, div: div || w.div || cl.div || 'CHEM', client: client || phone || email, phone: phone || cl.whatsapp || cl.phone || '', email: email || cl.email || '', text: String(text).slice(0, 1000), source, at: todayStr(), wo: w.id || '', batch: w.batch || w.serial || w.id || '', product: w.productId || '', status: 'Lab check', log: [{ s: 'Logged from ' + source, at: todayStr(), by: 'Complaint agent' }] };
    list.unshift(c); save('complaints', list, 'complaint agent');
    users().filter(u => u.role === 'Lab / R&D').forEach(u => tell(u, `Complaint ${id} from ${c.client}${c.batch ? ', batch ' + c.batch : ''}: "${c.text.slice(0, 140)}". Check it and write your finding in Complaints.`, '/#complaints'));
    log('Complaint agent', 'logged', id, `${c.client} via ${source}${c.wo ? ', linked to ' + c.wo : ''}`);
    return c;
  }
  ctx.complaints = { add: addComplaint };
  ctx.drafts.kind('complaint_reply', { label: 'Complaint reply', feat: 'approveQuote', key: 'orders', link: '/#complaints',
    approve: (d, u) => { const list = L('complaints'), c = list.find(x => x.id === d.data.id); if (!c) return false; const to = toClient(c.div, c.client, c, d.data.text, `${coName(c.div)}: about your complaint ${c.id}`); c.status = 'Replied'; c.reply = d.data.text; (c.log = c.log || []).push({ s: 'Reply sent to ' + to, at: todayStr(), by: u.name }); save('complaints', list, u.name); log('Complaint agent', 'reply sent', c.id, `to ${to} after ${u.name} approved`); },
    reject: (d, u, why) => { const list = L('complaints'), c = list.find(x => x.id === d.data.id); if (c) { c.status = 'Finding ready'; c.draftRejected = why; c.replyDraft = ''; (c.log = c.log || []).push({ s: 'Reply draft rejected: ' + why, at: todayStr(), by: u.name }); save('complaints', list, u.name); } } });
  async function complaintReplies() {
    if (!on('complaints')) return;
    for (const c of L('complaints').filter(c => c.status === 'Finding ready' && c.finding && !c.replyDraft)) {
      const p = pOf(c.product);
      let text = `Dear ${contact(c.client).person.split(' ')[0] || c.client + ' team'}, thank you for telling us about the issue${c.batch ? ' with batch ' + c.batch : ''}. Our lab has checked it: ${c.finding}${c.action ? ' What we will do: ' + c.action : ''} We are sorry for the trouble and will keep you updated. - ${coName(c.div)}`;
      const x = await ai(`Write a reply from an Indian chemical manufacturer to a client complaint, using the lab finding. Polite, take responsibility where the finding says so, say what happens next, no blame, no recipes or raw materials. Max 110 words, sign as ${coName(c.div)} quality team. Reply JSON {"text": "..."}`, JSON.stringify({ client: c.client, complaint: c.text, product: p.name || '', batch: c.batch, lab_finding: c.finding, action: c.action || '' }), 700);
      text = (x && x.text && !(ctx.agent && ctx.agent.check && ctx.agent.check(x.text, { c }))) ? x.text : text;
      const list = L('complaints'), r = list.find(y => y.id === c.id); if (!r) continue;
      r.replyDraft = text; r.status = 'Reply waiting approval'; (r.log = r.log || []).push({ s: 'Reply drafted', at: todayStr(), by: 'Complaint agent' }); save('complaints', list, 'complaint agent');
      ctx.drafts.add('complaint_reply', c.id + ':' + Date.now(), { div: c.div, title: `${c.id} · ${c.client}`, sub: `Lab: ${c.finding.slice(0, 120)} · Reply: "${text.slice(0, 160)}"`, data: { id: c.id, text } });
    }
  }
  app.post('/api/complaints', auth, (req, res) => {
    const b = req.body || {}; if (!String(b.client || '').trim() || !String(b.text || '').trim()) return res.status(400).json({ error: 'Client and complaint are needed' });
    const c = addComplaint({ source: 'Entered by ' + req.user.name, client: String(b.client).trim(), text: String(b.text).trim(), div: b.div || '' });
    res.json(c ? { ok: true, id: c.id } : { error: 'Already logged' });
  });

  /* ---------- Timers, hooks, manual run ---------- */
  async function hourly() { await closer(); pricing(); await reorder(); collections(); vendorCompare(); renewals(); }
  setInterval(() => { const h = ist().getUTCHours(); if (process.env.AGENT_ANYTIME || (h >= 9 && h < 20)) hourly().catch(e => console.error('more agents', e)); salesReport(); }, 30 * 60e3).unref();
  setTimeout(() => hourly().catch(() => { }), 20e3).unref();
  ctx.afterSaveHooks = ctx.afterSaveHooks || [];
  let t1 = null; ctx.afterSaveHooks.push(key => {
    if (['sampleReqs', 'complaints', 'pos', 'vendors', 'market'].includes(key)) { clearTimeout(t1); t1 = setTimeout(() => { sampleToOrder(); complaintReplies().catch(e => console.error('complaints', e)); vendorCompare(); pricing(); }, 1500); }
  });
  app.post('/api/more-agents/run', auth, async (req, res) => {
    if (!(req.user.role === 'Super Admin' || hasFeat(req.user, 'agent'))) return res.sendStatus(403);
    await hourly(); sampleToOrder(); await complaintReplies(); res.json({ ok: true, report: salesReport(true) });
  });
  ctx.ensurePages && ctx.ensurePages({ complaints: ['Marketing Head', 'Sales Executive', 'Lab / R&D', 'Production Head', 'Company Login'], renewals: ['Accounts', 'HR', 'Marketing Head', 'Production Head', 'Purchase & Store'] });
  return { closer, pricing, reorder, sampleToOrder, collections, salesReport, vendorCompare, renewals, complaintReplies, addComplaint };
};
