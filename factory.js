/* Phase 2 agents: production, procurement, dispatch and invoice.
   - Production agent: when a work order is approved, checks raw material stock for the batch (on the server; the AI
     never sees a recipe, and the shortage note goes only to people who may see recipes), asks the procurement agent
     for what is short, nudges the production team when a stage stays too long or the expected date passes, and holds a
     batch whose QC reading is outside the product's spec (Lab is told; moving on needs an override with a reason).
   - Procurement agent: low stock or a work-order shortage → picks the best approved vendor (rate, past deliveries),
     drafts the purchase order "Awaiting approval" (Production Head approves; then it is sent to the vendor), follows
     up the vendor for the dispatch date and the store when delivery is late, flags a rate above the market rate.
   - Dispatch and invoice agent: when the invoice gate is clear (photos, CHA for export, HAZ labels) it drafts the GST
     invoice for Accounts to check; once approved it gets its number; on dispatch the invoice, COA and dispatch details
     go to the client, with an e-way bill reminder for invoices over ₹50,000. */
const crypto = require('crypto');

module.exports = function factory(ctx) {
  const { app, db, auth, getKV, hasFeat, userPages, todayStr } = ctx;
  const save = (k, v, by) => (ctx.saveKV ? ctx.saveKV(k, v, by) : ctx.putKV(k, v, by));
  const log = (...a) => ctx.agentLog && ctx.agentLog(...a);
  const L = k => getKV(k, []) || [];
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + (+n || 0)); return x.toISOString().slice(0, 10); };
  const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  const money = (a, c) => (c === 'USD' ? '$' : '₹') + (Math.round((+a || 0) * 100) / 100).toLocaleString('en-IN');
  const toKg = (q, u, d) => u === 'L' ? q * (+d || 1) : q;
  const fromKg = (kg, u, d) => u === 'L' ? kg / (+d || 1) : kg;
  const DEF_FLOW_KINDS = ['start', 'stock', 'qc', 'pack', 'ship', 'final'];
  const flowOf = w => (Array.isArray(w.flow) && w.flow.length ? w.flow : DEF_FLOW_KINDS.map(kind => ({ kind, name: kind })));
  const kindOf = w => (flowOf(w)[w.stage] || {}).kind || '';
  const cfg = () => { const r = db.prepare("SELECT v FROM meta WHERE k = 'agents'").get(); return { production: true, procurement: true, dispatch: true, stageDays: { start: 1, stock: 2, qc: 1, pack: 1, ship: 2 }, ...(r ? JSON.parse(r.v) : {}) }; };
  const on = n => { const c = cfg(); return !c.stopAll && c[n] !== false; };
  const quiet = () => ctx.QUIET && ctx.QUIET.until > Date.now();
  const once = key => { if (db.prepare('SELECT 1 FROM alerts_sent WHERE key = ?').get(key)) return false; db.prepare('INSERT INTO alerts_sent VALUES (?,?)').run(key, Date.now()); return true; };
  const tell = (to, text, link, key) => { if (key && !once(key)) return; if (ctx.addNotifs) ctx.addNotifs(to.map(u => ({ to: u.id, text, link }))); to.filter(u => u.phone).forEach(u => ctx.queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'agent_staff', text })); };
  const people = (o) => ctx.recipients ? ctx.recipients(o) : [];
  db.exec('CREATE TABLE IF NOT EXISTS material_checks (wo TEXT PRIMARY KEY, at INTEGER, ok INTEGER, short TEXT)');

  /* ================= Production agent ================= */
  // Raw material needed by all open work orders (approved, not past the stock stage) except `skip`.
  function needs(skipId) {
    const forms = L('formulations'), prods = L('products'), need = {};
    L('workorders').filter(w => w && w.approved && w.id !== skipId && !w.deducted && !w.dispatchedOn).forEach(w => {
      const f = forms.find(x => x.batch === w.formula), p = prods.find(x => x.id === w.productId) || {}; if (!f) return;
      const kg = toKg(w.qty, w.unit, p.density);
      (f.items || []).forEach(it => { need[it.code] = (need[it.code] || 0) + kg * it.pct / 100; });
    });
    return need;
  }
  function materialCheck(w) {
    const f = L('formulations').find(x => x.batch === w.formula), p = L('products').find(x => x.id === w.productId) || {}, inv = L('inventory');
    if (!f) return { ok: false, short: [], noFormula: true };
    const kg = toKg(w.qty, w.unit, p.density), others = needs(w.id), short = [];
    (f.items || []).forEach(it => {
      const r = inv.find(x => x.code === it.code) || { code: it.code, name: it.code, unit: 'kg', qty: 0 };
      const need = fromKg(kg * it.pct / 100, r.unit, 1), have = Math.max(0, (+r.qty || 0) - fromKg(others[it.code] || 0, r.unit, 1));
      if (have < need) short.push({ code: it.code, name: r.name, unit: r.unit, need: Math.ceil(need), have: Math.floor(have), div: r.div || w.div });
    });
    return { ok: !short.length, short };
  }
  function onWOApproved(w) {
    if (!on('production')) return;
    const r = materialCheck(w);
    db.prepare('INSERT INTO material_checks VALUES (?,?,?,?) ON CONFLICT(wo) DO UPDATE SET at = excluded.at, ok = excluded.ok, short = excluded.short').run(w.id, Date.now(), r.ok ? 1 : 0, JSON.stringify(r.short));
    const to = people({ feat: 'recipes', module: 'workorders', div: w.div, key: 'workorders' });
    if (r.noFormula) return tell(to, `${w.id} (${w.client}): no approved formulation is linked, so stock could not be checked. Link it in the work order.`, '/#workorders/' + w.id, 'mc-nof:' + w.id);
    if (r.ok) { log('Production agent', 'stock checked', w.id, 'All raw materials available'); return; }
    const pos = r.short.map(s => draftPO(s.code, s.need - s.have, `for ${w.id}`, s.div)).filter(Boolean);
    tell(to, `${w.id} (${w.client}) is short of ${r.short.length} raw material${r.short.length > 1 ? 's' : ''}: ${r.short.map(s => `${s.name} need ${s.need} ${s.unit}, have ${s.have}`).join('; ')}.${pos.length ? ' Purchase order drafted: ' + pos.join(', ') + ' (waiting for approval).' : ''}`, '/#workorders/' + w.id, 'mc:' + w.id);
    log('Production agent', 'stock short', w.id, `${r.short.length} raw material(s) short${pos.length ? '; POs ' + pos.join(', ') : ''}`);
  }
  // QC spec on the product: [{ param, min, max, unit }]. Readings are text like "Viscosity 42 cP".
  function qcCheck(w) {
    const p = L('products').find(x => x.id === w.productId) || {}, specs = (p.specs || []).filter(s => s && s.param);
    if (!specs.length) return null;
    for (const reading of w.qc || []) {
      for (const s of specs) {
        const re = new RegExp('^\\s*' + s.param.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b[^\\d-]*(-?[\\d.]+)', 'i'), m = String(reading).match(re);
        if (!m) continue;
        const v = +m[1], lo = s.min === '' || s.min == null ? -Infinity : +s.min, hi = s.max === '' || s.max == null ? Infinity : +s.max;
        if (v < lo || v > hi) return { param: s.param, value: v, range: `${s.min ?? ''}–${s.max ?? ''} ${s.unit || ''}`.trim(), reading };
      }
    }
    return null;
  }
  function holdIfBad(w) {
    const bad = qcCheck(w); if (!bad) return;
    const list = L('workorders'), x = list.find(y => y.id === w.id); if (!x || x.qcHold) return;
    x.qcHold = { ...bad, at: todayStr() }; ctx.putKV('workorders', list, 'production agent');
    tell([...people({ feat: 'qaRelease', div: w.div, key: 'workorders' }), ...people({ feat: 'approveWO', div: w.div, key: 'workorders' })], `⚠ QC out of spec on ${w.id} (${w.client}): ${bad.param} ${bad.value}, spec ${bad.range}. The batch is on hold until Lab clears it.`, '/#workorders/' + w.id, 'qc:' + w.id + ':' + (w.qc || []).length);
    log('Production agent', 'QC hold', w.id, `${bad.param} ${bad.value} outside ${bad.range}`);
  }
  ctx.afterSaveHooks = ctx.afterSaveHooks || [];
  ctx.afterSaveHooks.push((key, before, after) => {
    if (!Array.isArray(after) || !Array.isArray(before) || quiet()) return;
    const old = new Map(before.map(x => [x && (key === 'inventory' ? x.code : x.id), x]));
    // New or changed QC specs: check the open batches of that product again.
    if (key === 'products' && on('production')) after.forEach(p => { const o = old.get(p && p.id); if (p && JSON.stringify(p.specs || []) !== JSON.stringify((o && o.specs) || [])) L('workorders').filter(w => w.productId === p.id && !w.dispatchedOn && (w.qc || []).length && !w.qcHold).forEach(w => holdIfBad(w)); });
    if (key === 'workorders') after.forEach(w => {
      if (!w) return; const o = old.get(w.id);
      if (w.approved && !(o && o.approved)) onWOApproved(w);
      if (on('production') && (w.qc || []).length !== ((o && o.qc) || []).length) {
        if (!w.qcHold) holdIfBad(w);
      }
      if (w.dispatchedOn && !(o && o.dispatchedOn)) onDispatched(w);
      if (on('dispatch') && !w.invoiced && !w.invDraft && gateOk(w) && !(o && gateOk(o))) draftInvoice(w);
    });
    if (key === 'inventory' && on('procurement')) after.forEach(i => { const o = old.get(i && i.code); if (i && o && o.qty >= o.min && i.qty < i.min) reorder(i); });
  });
  // Stage too long, expected date passed (checked every hour in office hours, once per stage / per day).
  function nudges() {
    if (!on('production')) return;
    const c = cfg(), d = todayStr();
    L('workorders').filter(w => w && w.approved && !w.dispatchedOn).forEach(w => {
      const k = kindOf(w), since = (w.stageLog || []).filter(s => s.s === w.stage).map(s => s.at).pop() || w.date || (w.stageLog || [])[0]?.at || d;
      const limit = (c.stageDays || {})[k]; const stage = (flowOf(w)[w.stage] || {}).name || k;
      if (limit && daysBetween(since, d) > limit) {
        const op = (w.operators || {})[w.stage], opU = op && db.prepare('SELECT * FROM users WHERE active = 1').all().find(u => u.name.split(' ')[0].toLowerCase() === String(op).split(' ')[0].toLowerCase());
        tell([...people({ feat: 'approveWO', div: w.div, key: 'workorders' }), ...(opU ? [opU] : [])], `${w.id} (${w.client}) has been at "${stage}" for ${daysBetween(since, d)} days. Please move it on or note the reason.`, '/#workorders/' + w.id, `stage-late:${w.id}:${w.stage}`);
      }
      if (w.expected && w.expected < d) tell([...people({ feat: 'approveWO', div: w.div, key: 'workorders' }), ...people({ module: 'orders', div: w.div, key: 'orders' }).filter(u => u.role === 'Marketing Head')], `${w.id} (${w.client}) was expected by ${w.expected} and is still at "${stage}". Update the expected date or tell the client.`, '/#workorders/' + w.id, `wo-late:${w.id}:${d}`);
    });
  }

  /* ================= Procurement agent ================= */
  function vendorFor(code) {
    const pos = L('pos'), mkt = (getKV('market', {}) || {})[code];
    const vs = L('vendors').filter(v => v && v.approved && v.rates && v.rates[code] != null);
    if (!vs.length) return null;
    const score = v => { const done = pos.filter(p => p.vendor === v.id && p.status === 'Received'), late = done.filter(p => p.expected && p.receivedOn && p.receivedOn > p.expected).length; return +v.rates[code] * (1 + 0.03 * late) - 0.001 * done.length; };
    const v = vs.sort((a, b) => score(a) - score(b))[0];
    return { v, rate: +v.rates[code], unit: (v.unit || {})[code], market: mkt };
  }
  function draftPO(code, qtyShort, why, div) {
    if (!on('procurement')) return null;
    const i = L('inventory').find(x => x.code === code) || {};
    const open = L('pos').filter(p => p.code === code && ['Awaiting approval', 'Ordered'].includes(p.status)).reduce((a, p) => a + (+p.qty || 0), 0);
    const want = Math.max(qtyShort - open, 0); if (!(want > 0)) return null;
    const vf = vendorFor(code);
    if (!vf) { tell(people({ module: 'procurement', div: div || i.div, key: 'pos' }), `${i.name || code} (${code}) needs ${Math.ceil(want)} ${i.unit || ''} ${why} but no approved vendor has a rate for it. Add a vendor rate.`, '/#procurement', `po-novendor:${code}:${todayStr()}`); return null; }
    if (vf.unit && i.unit && vf.unit !== i.unit) { tell(people({ module: 'procurement', div: div || i.div, key: 'pos' }), `${i.name} (${code}): ${vf.v.name} quotes per ${vf.unit}, stock is in ${i.unit}. Check the unit before ordering.`, '/#procurement', `po-unit:${code}:${todayStr()}`); return null; }
    // Order up to the maximum stock level, at least the shortage.
    const qty = Math.ceil(Math.max(want, (+i.max || 0) - (+i.qty || 0) - open));
    const notes = [why]; if (vf.market && vf.rate > vf.market * 1.05) notes.push(`rate ₹${vf.rate} is ${Math.round((vf.rate / vf.market - 1) * 100)}% above market ₹${vf.market}`);
    const id = 'PO-' + ctx.reserve('PO', 1), lead = +vf.v.leadDays || 7;
    const pos = L('pos'); pos.unshift({ id, div: div || i.div || 'CHEM', vendor: vf.v.id, code, qty, unit: i.unit || vf.unit || 'kg', rate: vf.rate, date: todayStr(), expected: addDays(todayStr(), lead), status: 'Awaiting approval', by: 'Procurement agent', reason: notes.join('; ') });
    save('pos', pos, 'procurement agent');
    log('Procurement agent', 'PO drafted', id, `${i.name || code} ${qty} ${i.unit || ''} from ${vf.v.name} @ ₹${vf.rate} (${notes.join('; ')})`);
    return id;
  }
  function reorder(i) { draftPO(i.code, (+i.min || 0) - (+i.qty || 0) + 1, `stock ${i.qty} ${i.unit} is below the minimum ${i.min}`, i.div); }
  function stockSweep() { if (!on('procurement')) return; L('inventory').filter(i => i && i.qty < i.min).forEach(reorder); }
  // Vendor follow-up: dispatch date 2 days after the PO went; late delivery to the vendor and the store.
  function vendorChase() {
    if (!on('procurement')) return;
    const d = todayStr(), vs = L('vendors');
    L('pos').filter(p => p && p.status === 'Ordered').forEach(p => {
      const v = vs.find(x => x.id === p.vendor) || {}, item = (L('inventory').find(i => i.code === p.code) || {}).name || p.code;
      const co = (((getKV('settings', {}) || {}).companies || {})[p.div] || {}).legal || 'Imperial';
      const sent = (p.sentToVendor || p.date || d).slice(0, 10);
      if (daysBetween(sent, d) >= 2 && !p.vendorDate && v.phone && once('po-chase1:' + p.id)) ctx.queueWA({ phone: v.phone, name: v.name, kind: 'agent', text: `Namaste, this is ${co}. Could you please confirm the dispatch date for our purchase order ${p.id} (${item}, ${p.qty} ${p.unit})? Thank you.` });
      if (daysBetween(sent, d) >= 2 && !p.vendorDate && !v.phone && v.email && once('po-chase1m:' + p.id)) ctx.queueMail({ div: p.div, to: v.email, subject: `${co}: dispatch date for PO ${p.id}`, body: `Dear ${v.name},\n\nKindly confirm the dispatch date for our purchase order ${p.id} (${item}, ${p.qty} ${p.unit}).\n\nRegards,\nPurchase team\n${co}` });
      if (p.expected && p.expected < d) {
        if (v.phone && once('po-late-v:' + p.id)) ctx.queueWA({ phone: v.phone, name: v.name, kind: 'agent', text: `Namaste, our PO ${p.id} (${item}, ${p.qty} ${p.unit}) was due on ${p.expected} and has not reached us yet. Please share the dispatch details today. - ${co}` });
        tell(people({ module: 'inventory', div: p.div, key: 'pos' }), `PO ${p.id} (${item} from ${v.name || p.vendor}) was due on ${p.expected}. If it has arrived, record the inward; if not, the vendor has been reminded.`, '/#procurement', `po-late:${p.id}:${d}`);
      }
    });
  }

  /* ================= Dispatch and invoice agent ================= */
  const gateOk = w => w && (w.photos || []).length && (!w.export || w.cha) && (!w.haz || w.hazDone);
  function co(div) {
    const s = (getKV('settings', {}) || {}).companies || {}, grp = ctx.grp ? ctx.grp(div) : div;
    const shared = grp !== div ? (({ legal, prefix, phone, email, ...rest }) => rest)(s[grp] || {}) : {};
    return { legal: ((L('divisions').find(d => d.id === div) || {}).name) || div, stateCode: '24', prefix: div, ...shared, ...(s[div] || {}) };
  }
  const r2 = x => Math.round(x * 100) / 100;
  function calc(f) {
    const taxable = r2(f.qty * f.rate), c = co(f.div); let cgst = 0, sgst = 0, igst = 0;
    if (!(f.export && f.lut)) { const t = taxable * f.gstPct / 100; if (!f.export && String(f.state).slice(0, 2) === String(c.stateCode)) { cgst = r2(t / 2); sgst = r2(t / 2); } else igst = r2(t); }
    const raw = taxable + cgst + sgst + igst, total = f.currency === 'USD' ? r2(raw) : Math.round(raw);
    return { taxable, cgst, sgst, igst, round: r2(total - raw), total };
  }
  function draftInvoice(w) {
    const o = L('orders').find(x => x.id === w.order) || {}, p = L('products').find(x => x.id === w.productId) || {}, st = getKV('settings', {}) || {};
    const f = { div: w.div, client: w.client, addr: o.addr || '', gstin: o.gstin || '', state: o.state || (w.export ? '96 Outside India (export)' : '24 Gujarat'), desc: (w.export && p.alias ? p.alias : p.name) + (w.batchNo ? ' · Batch ' + w.batchNo : ''),
      hsn: p.hsn || '', gstPct: p.gst ?? st.gst ?? 18, qty: o.unit === w.unit ? w.qty : (o.qty || w.qty), unit: o.unit || w.unit, rate: +o.rate || 0, currency: o.currency || 'INR', export: !!w.export, lut: !!w.export, vehicle: w.vehicle || w.transport || '', eway: '', irn: '', date: todayStr() };
    const checks = []; if (!f.hsn) checks.push('HSN code missing on the product'); if (!f.rate) checks.push('no rate on the order'); if (!f.export && !f.gstin) checks.push('no buyer GSTIN (unregistered buyer?)'); if (!f.addr) checks.push('no billing address');
    const list = L('workorders'), x = list.find(y => y.id === w.id); if (!x || x.invoiced || x.invDraft) return;
    x.invDraft = { ...f, ...calc(f), checks, at: new Date().toISOString(), by: 'Dispatch agent' };
    save('workorders', list, 'dispatch agent');
    log('Dispatch agent', 'invoice drafted', w.id, `${w.client} ${money(x.invDraft.total, f.currency)}${checks.length ? ' · ' + checks.join('; ') : ''}`);
  }
  async function issueInvoice(woId, u) {
    const list = L('workorders'), w = list.find(x => x.id === woId); if (!w || !w.invDraft || w.invoiced) return false;
    const f = w.invDraft; if (!f.hsn) f.hsn = (L('products').find(p => p.id === w.productId) || {}).hsn || '';
    if (!f.hsn) throw new Error('Add the HSN code on the product (Products), then approve again');
    const dt = f.date || todayStr(), y = +dt.slice(2, 4), m = +dt.slice(5, 7), a = String(m >= 4 ? y : y - 1).padStart(2, '0'), b = String((m >= 4 ? y : y - 1) + 1).padStart(2, '0');
    const grp = ctx.grp ? ctx.grp(f.div) : f.div, n = ctx.reserve(`INV-${grp}-${a}${b}`, 1), no = `${co(f.div).prefix || f.div}/${a}-${b}/${String(n).padStart(4, '0')}`;
    const { checks, at, by, ...fields } = f;
    const inv = L('invoices'); inv.unshift({ id: no, wo: w.id, order: w.order, ...fields, status: 'Issued', by: u.name, at: new Date().toISOString(), checkedBy: u.name, drafted: 'Dispatch agent' });
    save('invoices', inv, u.name);
    w.invoiced = true; w.invoiceNo = no; w.invDraft = null; save('workorders', list, u.name);
    log('Dispatch agent', 'invoice issued', no, `${w.id} ${w.client} ${money(fields.total, fields.currency)} checked by ${u.name}`);
    if (fields.total >= 50000 && !fields.export) tell(people({ module: 'dispatch', div: w.div, key: 'workorders' }), `Invoice ${no} (${w.client}, ${money(fields.total)}) needs an e-way bill before the vehicle leaves. Add the e-way bill number on the invoice.`, '/#invoices', 'eway:' + no);
    return true;
  }
  function rejectDraft(woId, u, why) { const list = L('workorders'), w = list.find(x => x.id === woId); if (!w) return false; w.invDraft = null; w.invDraftRejected = { by: u.name, reason: why, at: todayStr() }; save('workorders', list, u.name); return true; }
  // On dispatch: invoice, COA and the dispatch details to the client.
  async function onDispatched(w) {
    if (!on('dispatch') || w.docsSent) return;
    const c = L('clients').find(x => x.name === w.client) || {}, o = L('orders').find(x => x.id === w.order) || {}, phone = o.phone || c.whatsapp || c.phone, email = o.email || c.email;
    if (!phone && !email) return;
    const inv = L('invoices').find(v => v.wo === w.id && v.status !== 'Cancelled'), files = [], base = process.env.PUBLIC_URL || ctx.PUBLIC_BASE || '';
    try { if (inv && ctx.makeDoc) files.push(await ctx.makeDoc('invoice', inv)); if (ctx.makeDoc && (w.qc || []).length) files.push(await ctx.makeDoc('coa', w)); } catch (e) { console.error('dispatch docs', e.message); }
    const name = (L('products').find(p => p.id === w.productId) || {}), cname = co(w.div).legal;
    const text = `Dear ${c.person ? c.person.split(' ')[0] : w.client}, your order ${w.order} (${w.export && name.alias ? name.alias : name.name}, ${w.qty} ${w.unit}) has been dispatched today${inv ? ', invoice ' + inv.id : ''}${inv && inv.vehicle ? ', vehicle ' + inv.vehicle : ''}${inv && inv.eway ? ', e-way bill ' + inv.eway : ''}. ${files.length ? 'The documents are attached. ' : ''}Thank you for your order. - ${cname}`;
    const link = f => { const t = crypto.randomBytes(18).toString('base64url'); db.prepare('INSERT INTO doc_links VALUES (?,?,?)').run(t, f.url.split('/').pop(), Date.now() + 30 * 864e5); return base + '/d/' + t; };
    if (phone) { if (files.length) files.forEach((f, i) => ctx.queueWA({ phone, name: w.client, kind: 'doc_dispatch', text: i ? f.name : text, doc: link(f) })); else ctx.queueWA({ phone, name: w.client, kind: 'agent', text }); }
    if (email) ctx.queueMail({ div: w.div, to: email, subject: `${cname}: order ${w.order} dispatched`, body: text, attach: files.length ? JSON.stringify(files.map(f => ({ p: f.url, n: f.name }))) : '' });
    const list = L('workorders'), x = list.find(y => y.id === w.id); if (x) { x.docsSent = new Date().toISOString(); ctx.putKV('workorders', list, 'dispatch agent'); }
    log('Dispatch agent', 'dispatch documents sent', w.id, `${files.map(f => f.name).join(', ') || 'message only'} to ${[phone, email].filter(Boolean).join(', ')}`);
  }

  /* ---------- Approvals for the invoice draft ---------- */
  const A = ctx.approvals;
  if (A) A.K.invoice = { label: 'Invoice to check', feat: 'checkInvoice', key: 'invoices', link: r => '/#workorders/' + r.id,
    items: () => L('workorders').filter(w => w && w.invDraft && !w.invoiced),
    title: w => `${w.id} · ${w.client}`, sub: w => { const f = w.invDraft; return `${money(f.total, f.currency)} (taxable ${money(f.taxable, f.currency)} + GST ${money(f.cgst + f.sgst + f.igst, f.currency)}) · ${f.qty} ${f.unit} @ ${f.rate} · HSN ${f.hsn || 'missing'}${f.checks.length ? ' · check: ' + f.checks.join('; ') : ''}`; },
    approve: (ref, u) => issueInvoice(ref, u), reject: (ref, u, why) => rejectDraft(ref, u, why) };
  if (!db.prepare("SELECT 1 FROM meta WHERE k = 'feat-checkInvoice'").get()) {
    const rf = getKV('roleFeats', null); if (rf && Array.isArray(rf.Accounts) && !rf.Accounts.includes('checkInvoice')) { rf.Accounts.push('checkInvoice'); ctx.putKV('roleFeats', rf, 'server'); }
    db.prepare("INSERT INTO meta VALUES ('feat-checkInvoice', '1')").run();
  }

  /* ---------- Timers ---------- */
  const inHours = () => { if (process.env.AGENT_ANYTIME) return true; const n = new Date(Date.now() + 5.5 * 36e5); return n.getUTCDay() !== 0 && n.getUTCHours() >= 9 && n.getUTCHours() < 19; };
  const hourly = () => { if (!inHours()) return; try { nudges(); vendorChase(); stockSweep(); } catch (e) { console.error('factory agents', e); } };
  setInterval(hourly, 60 * 60e3).unref(); setTimeout(hourly, 30e3).unref();

  app.get('/api/wo/:id/material', auth, (req, res) => {
    if (!(req.user.role === 'Super Admin' || hasFeat(req.user, 'recipes'))) return res.sendStatus(403);
    const r = db.prepare('SELECT * FROM material_checks WHERE wo = ?').get(String(req.params.id));
    res.json(r ? { at: r.at, ok: !!r.ok, short: JSON.parse(r.short) } : null);
  });
  app.post('/api/factory/run', auth, (req, res) => { if (!(req.user.role === 'Super Admin' || hasFeat(req.user, 'agent'))) return res.sendStatus(403); hourly(); res.json({ ok: true }); });

  ctx.factory = { flowOf, materialCheck, draftPO, draftInvoice, issueInvoice, onDispatched, nudges, vendorChase, qcCheck, cfg };
  return ctx.factory;
};
