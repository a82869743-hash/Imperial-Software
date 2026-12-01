/* Phase 3 agents: sales.
   - Lead agent: every new lead (IndiaMART, TradeIndia, website, WhatsApp, mail, typed in) is scored hot / warm / cold
     with the reason, and given to a sales executive of that company in turn when it has no owner; the owner is told
     on the bell and WhatsApp (hot leads marked urgent). The follow-up agent then makes the first contact.
   - Inquiry agent: a rate request by mail (or on WhatsApp with a quantity) becomes an inquiry with the product matched;
     when the product is ours, the quotation is drafted from the price list and waits for the Marketing Head; once
     approved it goes with its PDF. Not in our range: sales is told.
   - Mail routing: complaints from clients go to the Marketing Head and the owners. (Bank alerts and remittances go to
     the payments agent, client POs to the order agent: agents.js.) */
module.exports = function sales(ctx) {
  const { app, db, auth, getKV, hasFeat, todayStr } = ctx;
  const save = (k, v, by) => (ctx.saveKV ? ctx.saveKV(k, v, by) : ctx.putKV(k, v, by));
  const log = (...a) => ctx.agentLog && ctx.agentLog(...a);
  const L = k => getKV(k, []) || [];
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const last10 = p => String(p || '').replace(/\D/g, '').slice(-10);
  const cfg = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'agents'").get(); return { leads: true, ...(r ? JSON.parse(r.v) : {}) }; };
  const on = n => { const c = cfg(); return !c.stopAll && c[n] !== false; };
  const groq = async (sys, user) => { const A = ctx.agent; if (!A || !A.groq || !A.KEY()) return null; try { return await A.groq([{ role: 'system', content: sys }, { role: 'user', content: user }], 500); } catch (e) { return null; } };

  /* ================= Lead agent ================= */
  function ruleScore(l) {
    const t = `${l.need || ''} ${l.company || ''}`.toLowerCase(), q = t.match(/(\d[\d,.]*)\s*(mt|ton|tonne|kl|kilo ?lit|kg|l\b|ltr|litre|liter|pcs|nos|bags|drums)/);
    const big = q && ((/mt|ton|kl|kilo/.test(q[2]) && +q[1].replace(/,/g, '') >= 1) || (+q[1].replace(/,/g, '') >= 1000));
    if (big || /urgent|immediate|asap|regular requirement|monthly|annual/.test(t)) return { score: 'hot', why: big ? `asks for ${q[0]}` : 'urgent or regular requirement' };
    if (!q && (!l.need || l.need.length < 12 || /call me|call back|requested a call/.test(t))) return { score: 'cold', why: 'no product or quantity yet' };
    return { score: 'warm', why: q ? `asks for ${q[0]}` : 'product named, no quantity' };
  }
  async function scoreLead(l) {
    const r = ruleScore(l);
    const g = await groq('You score sales leads for an Indian manufacturer of oilfield chemicals, agro chemicals and packaging. Hot: clear product and quantity, or urgent or regular business. Warm: interested, details missing. Cold: vague, student, job seeker, unrelated or spam. Reply JSON only: {"score":"hot|warm|cold","why":"under 12 words"}',
      JSON.stringify({ company: l.company, need: l.need, country: l.country, source: l.source, email_domain: String(l.email || '').split('@')[1] || '' }));
    return g && ['hot', 'warm', 'cold'].includes(g.score) ? { score: g.score, why: String(g.why || '').slice(0, 100) } : r;
  }
  function pickOwner(div) {
    const team = (ctx.recipients ? ctx.recipients({ module: 'leads', div, key: 'leads' }) : []).filter(u => u.role === 'Sales Executive');
    if (!team.length) return null;
    const k = 'rr-leads:' + (ctx.grp ? ctx.grp(div) : div), r = db.prepare('SELECT v FROM meta WHERE k = ?').get(k), last = r ? r.v : '';
    const i = (team.findIndex(u => u.id === last) + 1) % team.length, u = team[i];
    db.prepare('INSERT INTO meta VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, u.id);
    return u;
  }
  let working = false;
  async function leadSweep() {
    if (!on('leads') || working) return; working = true;
    try {
      const todo = L('leads').filter(l => l && !l.score && ['New', 'Contacted'].includes(l.status)).slice(0, 15);
      for (const l0 of todo) {
        const s = await scoreLead(l0);
        const leads = L('leads'), l = leads.find(x => x.id === l0.id); if (!l || l.score) continue;
        l.score = s.score; l.scoreWhy = s.why;
        let owner = null; if (!l.owner) { owner = pickOwner(l.div); if (owner) { l.owner = owner.id; l.assignedBy = 'Lead agent'; } }
        ctx.putKV('leads', leads, 'lead agent');
        log('Lead agent', `scored ${s.score}${owner ? ', assigned to ' + owner.name : ''}`, l.id, `${l.company}: ${s.why}`);
        if (owner && ctx.alert) ctx.alert({ key: 'lead-assign:' + l.id, type: 'agent', msg: 'lead_assigned', urgent: s.score === 'hot', vars: { id: l.id, company: l.company, score: s.score.toUpperCase(), need: String(l.need || '').slice(0, 100), source: l.source || '' }, to: [owner], link: '/#leads' });
      }
    } catch (e) { console.error('lead agent', e); }
    finally { working = false; }
  }
  ctx.afterSaveHooks = ctx.afterSaveHooks || [];
  let t = null; ctx.afterSaveHooks.push(key => { if (key === 'leads') { clearTimeout(t); t = setTimeout(leadSweep, 1500); } });
  setInterval(leadSweep, 5 * 60e3).unref();

  /* ================= Inquiry agent ================= */
  const RFQ = /\b(rfq|request for quot|quotation|quote|rate|rates|price|pricing|offer|best price|kindly quote|please quote|requirement|need|bhav|kitna|enquiry|inquiry)\b|ભાવ|रेट|भाव/i;
  const PO = /\b(purchase order|please supply|kindly supply|place (an |the )?order|pleased to place|order confirm)/i;
  const money = (a, c) => (c === 'USD' ? '$' : '₹') + (+a || 0).toLocaleString('en-IN');
  function quoteText(q, p) {
    const exp = !/india/i.test(q.country || 'India'), name = exp && p.alias ? p.alias : p.name, st = getKV('settings', {}) || {};
    const pd = (st.payDefaults || {})[exp ? 'export' : 'local'] || {}, terms = (pd.terms || (exp ? [{ pct: 30, days: 0 }, { pct: 70, days: 45 }] : [{ pct: 50, days: 0 }, { pct: 50, days: 30 }])).map(x => `${x.pct}% ${x.days ? 'in ' + x.days + ' days' : 'advance'}`).join(', ');
    const co = ((st.companies || {})[p.div] || {}).legal || ((L('divisions').find(d => d.id === p.div) || {}).name) || 'Imperial';
    const price = exp ? (p.usd ? `USD ${p.usd} / ${p.unit} (FOB Mundra)` : 'on request') : `${money(p.price)} / ${p.unit} + GST (ex-works)`;
    const body = `Dear ${q.person || q.company + ' team'},\n\nThank you for your inquiry${q.qty ? ` for ${q.qty} ${q.unit || p.unit}` : ''}. We manufacture ${name}.\n\n• Price: ${price}\n• MOQ: ${p.moq || '-'} ${p.unit}\n• Packing: 200 L HDPE drums / 1 KL IBC\n• Lead time: 10–12 working days after PO and advance\n• Payment terms: ${terms}\n• Classification: ${p.haz ? 'Hazardous (shipped with HAZ labels)' : 'Non-hazardous'}\n\nPlease find our quotation ${q.id} attached. We look forward to your order.\n\nRegards,\nSales Team\n${co}`;
    return { subject: `Quotation ${q.id}: ${name}`, body, wa: `Dear ${q.person || q.company}, thank you for your inquiry. Our quotation ${q.id} for ${name} is attached: ${price}, MOQ ${p.moq || '-'} ${p.unit}. - ${co}` };
  }
  async function rfqIngest({ source, text, email, phone, from_name, div, client }) {
    if (!on('leads') || !text || PO.test(text) || !RFQ.test(text)) return null;
    const prods = L('products').filter(p => p && p.price);
    const x = await groq('You read rate requests sent to an Indian manufacturer. Reply JSON only: {"is_rfq": true/false, "product_id": "" (one of the given ids, matched by name or export name, or ""), "product_asked": "", "qty": number or 0, "unit": "", "company": "", "person": "", "delivery": ""}. is_rfq is true only when they ask for a price or quotation of a product.',
      JSON.stringify({ products: prods.map(p => ({ id: p.id, name: p.name, export_name: p.alias || '' })), from: from_name || '', message: String(text).slice(0, 3000) }));
    if (!x || !x.is_rfq) return null;
    if (source === 'WhatsApp' && !(+x.qty > 0)) return null; // WhatsApp: the bot already answered the rate; a formal quote only with a quantity
    const cl = client ? L('clients').find(c => same(c.name, client)) : L('clients').find(c => (email && same(c.email, email)) || (phone && [c.phone, c.whatsapp].some(y => y && last10(y) === last10(phone))));
    const lead = L('leads').find(l => (email && same(l.email, email)) || (phone && l.phone && last10(l.phone) === last10(phone)));
    const company = (cl && cl.name) || (lead && lead.company) || x.company || from_name || email || phone;
    const p = prods.find(y => y.id === x.product_id);
    const dup = L('inquiries').find(q => same(q.company, company) && (q.productId || '') === (p ? p.id : '') && q.date >= addDays(todayStr(), -7));
    if (dup) { log('Inquiry agent', 'duplicate skipped', dup.id, company); return null; }
    const id = 'INQ-' + ctx.reserve('INQ', 1);
    const q = { id, div: (p && p.div) || div || (cl && cl.div) || 'CHEM', company, person: (cl && cl.person) || (lead && lead.person) || x.person || '', email: email || (cl && cl.email) || '', phone: phone || '', country: (cl && cl.country) || (lead && lead.country) || 'India',
      text: String(text).slice(0, 600), productId: p ? p.id : null, qty: +x.qty || 0, unit: x.unit || (p && p.unit) || '', status: 'New', date: todayStr(), source, delivery: x.delivery || '' };
    if (p) { const qt = quoteText(q, p); q.status = 'Quote awaiting approval'; const viaWA = source === 'WhatsApp' && q.phone; q.quoteDraft = { ch: viaWA || !q.email ? 'WhatsApp' : 'Mail', ...qt, email: viaWA ? '' : q.email, phone: viaWA || !q.email ? q.phone : '', by: 'Inquiry agent', byId: '', at: todayStr() }; }
    const list = L('inquiries'); list.unshift(q); save('inquiries', list, 'inquiry agent');
    if (!cl && !lead) { const leads = L('leads'), n = Math.max(1000, ...leads.map(l => +(String(l && l.id).match(/(\d+)$/) || [0, 0])[1])) + 1; leads.unshift({ id: 'L-' + n, div: q.div, company, person: q.person, phone: q.phone, email: q.email, country: q.country, source: source === 'Mail' ? 'Mail' : 'WhatsApp', need: (x.product_asked || (p && p.name) || '') + (q.qty ? ' ' + q.qty + ' ' + q.unit : ''), status: 'Contacted', owner: '', date: todayStr() }); save('leads', leads, 'inquiry agent'); }
    log('Inquiry agent', p ? 'inquiry + quotation drafted' : 'inquiry, product not in range', id, `${company}: ${x.product_asked || (p && p.name) || ''} ${q.qty ? q.qty + ' ' + q.unit : ''} from ${source}`);
    if (!p && ctx.alert && ctx.recipients) ctx.alert({ key: 'rfq-nomatch:' + id, type: 'agent', msg: 'rfq_not_ours', vars: { id, company, asked: x.product_asked || 'a product' }, to: ctx.recipients({ module: 'inquiries', div: q.div, key: 'inquiries' }).filter(u => u.role === 'Marketing Head' || u.role === 'Sales Executive'), link: '/#inquiries' });
    return q;
  }
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

  /* ================= Mail routing ================= */
  const prev = ctx.onMail;
  ctx.onMail = (box, m) => {
    if (prev) prev(box, m);
    if (m.cat !== 'work') return;
    const text = `${m.subject || ''}\n${m.body || m.preview || ''}`, from = String(m.from_addr || '').toLowerCase();
    const bdiv = ((((getKV('settings', {}) || {}).mailboxes) || []).find(b => b.address === box) || {}).div || '';
    if (/complain|complaint|not satisfied|poor quality|quality issue|leak|damaged|short (supply|quantity)|wrong material|reject(ed)? (the )?(material|batch)/i.test(text)) {
      const cl = L('clients').find(c => same(c.email, from) || (c.email && c.email.split('@')[1] === from.split('@')[1]));
      if (cl || /complain|complaint/i.test(m.subject || '')) {
        const to = ctx.recipients ? ctx.recipients({ module: 'orders', div: (cl && cl.div) || bdiv, key: 'orders' }).filter(u => u.role === 'Marketing Head') : [];
        if (ctx.alert && to.length) ctx.alert({ key: 'mail-complaint:' + m.id, type: 'agent', msg: 'mail_complaint', urgent: true, vars: { client: (cl && cl.name) || m.from_name || from, subject: m.subject || '' }, to, link: '/#mail' });
        if (ctx.ownerAlert) ctx.ownerAlert(`⚠ ફરિયાદ (મેઇલ) ${(cl && cl.name) || m.from_name || from}: ${String(m.subject || '').slice(0, 120)}`, 'owner-mail-complaint:' + m.id);
        if (ctx.complaints) ctx.complaints.add({ source: 'Mail', client: (cl && cl.name) || m.from_name || from, email: from, text: `${m.subject || ''}: ${String(m.body || m.preview || '').slice(0, 800)}`, div: (cl && cl.div) || bdiv });
        log('Mail agent', 'complaint routed', m.id, `${(cl && cl.name) || from}: ${m.subject}`);
        return;
      }
    }
    rfqIngest({ source: 'Mail', text, email: from, from_name: m.from_name, div: bdiv }).catch(e => console.error('inquiry agent', e));
  };

  app.post('/api/sales/run', auth, async (req, res) => { if (!(req.user.role === 'Super Admin' || hasFeat(req.user, 'agent'))) return res.sendStatus(403); await leadSweep(); res.json({ ok: true }); });
  ctx.sales = { leadSweep, rfqIngest, scoreLead, ruleScore, quoteText };
  return ctx.sales;
};
