/* Approvals: one place for everything that needs a person's OK. The server watches the data, opens an approval when
   something waits (work order, PO, vendor, leave, QA lot, sample, paused payment, quotation, new sales order, payment
   received, campaign), tells the approvers on the dashboard (popup), bell, phone notification and WhatsApp, and closes it
   when it is decided, in the app or by WhatsApp reply ("A12" to approve, "R12 reason" to reject, "pending" for the list).
   Waiting too long: a reminder after 4 office hours, then Daddy and Kaka after a day. */
const crypto = require('crypto');

module.exports = function approvals(ctx) {
  const { app, db, auth, getKV, hasFeat, userDivs, canSee, todayStr } = ctx;
  const save = (k, v, by) => (ctx.saveKV ? ctx.saveKV(k, v, by) : ctx.putKV(k, v, by));
  db.exec(`CREATE TABLE IF NOT EXISTS approvals (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, ref TEXT, div TEXT, title TEXT, sub TEXT, status TEXT,
      created INTEGER, decided INTEGER, by TEXT, reason TEXT, via TEXT, notified TEXT, reminded INTEGER DEFAULT 0, escalated INTEGER DEFAULT 0, data TEXT);
    CREATE INDEX IF NOT EXISTS approvals_open ON approvals(status, kind, ref);
    CREATE TABLE IF NOT EXISTS agent_log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, agent TEXT, action TEXT, ref TEXT, detail TEXT);`);
  const log = (agent, action, ref, detail) => db.prepare('INSERT INTO agent_log (at,agent,action,ref,detail) VALUES (?,?,?,?,?)').run(Date.now(), agent, action, String(ref || ''), String(detail || '').slice(0, 500));
  ctx.agentLog = log;
  // New permissions: quotations and sales orders (Marketing Head), payment received (Accounts). Once for saved teams.
  if (!db.prepare("SELECT 1 FROM meta WHERE k = 'feat-approvals2'").get()) {
    const rf = getKV('roleFeats', null);
    if (rf) {
      const add = (r, f) => { if (Array.isArray(rf[r]) && !rf[r].includes(f)) rf[r].push(f); };
      add('Marketing Head', 'approveQuote'); add('Marketing Head', 'approveOrder'); add('Accounts', 'confirmReceipt');
      ctx.putKV('roleFeats', rf, 'server');
    }
    db.prepare("INSERT INTO meta VALUES ('feat-approvals2', '1')").run();
  }

  /* ---------- What can wait for an OK ---------- */
  const L = k => getKV(k, []) || [];
  const money = (a, c) => (c === 'USD' ? '$' : '₹') + Math.round(+a || 0).toLocaleString('en-IN');
  const pname = id => (L('products').find(p => p.id === id) || {}).name || '';
  const today = () => todayStr();
  const paidFor = oid => L('payments').filter(p => p.order === oid && p.status === 'Received').reduce((a, p) => a + (+p.amount || 0), 0);
  const advOk = o => { if (!o) return true; const pct = o.advancePct ?? ((o.terms || [])[0] || {}).pct ?? 0; return paidFor(o.id) >= Math.round(o.qty * o.rate * pct / 100); };
  const overdueOf = client => L('payments').filter(p => p.client === client && p.status === 'Pending' && p.due && p.due < today());
  const odLine = client => { const l = overdueOf(client); return l.length ? ` ⚠ ${l.length} overdue payment${l.length > 1 ? 's' : ''}: ${money(l.reduce((a, p) => a + (+p.amount || 0), 0), l[0].currency)}` : ''; };
  const upd = (key, find, fn, by) => { const list = L(key), r = list.find(find); if (!r) return false; fn(r, list); save(key, list, by); return true; };
  const K = {
    wo: { label: 'Work order', feat: 'approveWO', key: 'workorders', link: r => '/#workorders/' + r.id,
      items: () => L('workorders').filter(w => w && !w.approved && !w.rejected && advOk(L('orders').find(o => o.id === w.order))),
      title: w => `${w.id} · ${w.client}`, sub: w => `${pname(w.productId)}, ${w.qty} ${w.unit}. Advance received.`,
      approve: (ref, u) => upd('workorders', w => w.id === ref, (w, list) => { w.approved = true; w.approvedBy = u.name; const os = L('orders'), o = os.find(x => x.id === w.order); if (o) { o.status = 'In production'; save('orders', os, u.name); } }, u.name),
      reject: (ref, u, why) => upd('workorders', w => w.id === ref, w => { w.rejected = { by: u.name, reason: why, at: today() }; }, u.name) },
    po: { label: 'Purchase order', feat: 'approvePO', key: 'pos', link: () => '/#procurement',
      items: () => L('pos').filter(p => p && p.status === 'Awaiting approval'),
      title: p => `${p.id} · ${(L('vendors').find(v => v.id === p.vendor) || {}).name || p.vendor}`, sub: p => `${(L('inventory').find(i => i.code === p.code) || {}).name || p.code}, ${p.qty} ${p.unit} @ ₹${p.rate}${p.by ? ' · by ' + p.by : ''}`,
      approve: (ref, u) => upd('pos', p => p.id === ref, p => { p.status = 'Ordered'; p.approvedBy = u.name; }, u.name),
      reject: (ref, u, why) => upd('pos', p => p.id === ref, p => { p.status = 'Rejected'; p.rejectedBy = u.name; p.reason = why; }, u.name) },
    vendor: { label: 'New vendor', feat: 'approveVendor', key: 'vendors', link: () => '/#procurement',
      items: () => L('vendors').filter(v => v && !v.approved && !v.rejected), title: v => v.name, sub: v => `${v.city || ''} · ${Object.keys(v.rates || {}).length} materials quoted`,
      approve: (ref, u) => upd('vendors', v => v.id === ref, v => { v.approved = true; v.approvedBy = u.name; }, u.name),
      reject: (ref, u, why) => upd('vendors', v => v.id === ref, v => { v.rejected = { by: u.name, reason: why }; }, u.name) },
    leave: { label: 'Leave', feat: 'approveLeave', key: 'leaves', link: () => '/#attendance',
      items: () => L('leaves').filter(l => l && l.status === 'Pending'), title: l => `${(db.prepare('SELECT name FROM users WHERE id = ?').get(l.user) || {}).name || l.user} · ${l.from} to ${l.to}`, sub: l => l.reason || '',
      approve: (ref, u) => upd('leaves', l => l.id === ref, l => { l.status = 'Approved'; l.approvedBy = u.name; }, u.name),
      reject: (ref, u, why) => upd('leaves', l => l.id === ref, l => { l.status = 'Rejected'; l.rejectedBy = u.name; l.reason = why; }, u.name) },
    lot: { label: 'QA release', feat: 'qaRelease', key: 'inventory', link: () => '/#inventory',
      items: () => L('inventory').flatMap(i => (i.inward || []).filter(l => l.qa === 'Quarantine').map(l => ({ id: i.code + '|' + l.lot, div: i.div, i, l }))),
      title: x => `${x.i.name} · lot ${x.l.lot}`, sub: x => `${x.l.qty} ${x.i.unit} in quarantine since ${x.l.date}`,
      approve: (ref, u) => { const [code, lot] = ref.split('|'); return upd('inventory', i => i.code === code, i => { const l = (i.inward || []).find(x => x.lot === lot); if (l && l.qa === 'Quarantine') { l.qa = 'Released'; l.releasedBy = u.name; i.qty += +l.qty || 0; i.serial = l.lot; } }, u.name); },
      reject: (ref, u, why) => { const [code, lot] = ref.split('|'); return upd('inventory', i => i.code === code, i => { const l = (i.inward || []).find(x => x.lot === lot); if (l) { l.qa = 'Rejected'; l.rejectedBy = u.name; l.reason = why; } }, u.name); } },
    sample: { label: 'Sample request', feat: 'approveSample', key: 'sampleReqs', link: () => '/#sampling',
      items: () => L('sampleReqs').filter(r => r && r.status === 'Waiting approval'), title: r => `${r.id} · ${r.client}`, sub: r => `${r.qty} ${r.unit} ${pname(r.productId)}, needed by ${r.needBy} · by ${r.by}`,
      approve: (ref, u) => upd('sampleReqs', r => r.id === ref, r => { const f = L('formulations').filter(x => x.productId === r.productId); r.status = 'Approved'; r.formula = (f.find(x => x.approved) || f[0] || {}).batch || ''; r.approvedBy = u.name; (r.log = r.log || []).push({ s: 'Approved', by: u.name, at: today() }); }, u.name),
      reject: (ref, u, why) => upd('sampleReqs', r => r.id === ref, r => { r.status = 'Rejected'; r.reason = why; r.rejectedBy = u.name; (r.log = r.log || []).push({ s: 'Rejected', by: u.name, at: today() }); }, u.name) },
    pay_hold: { label: 'Payment on hold', feat: 'approvePay', key: 'payments', link: () => '/#payments',
      items: () => L('payments').filter(p => p && p.status === 'Paused till approval'), title: p => `${p.order} · ${p.client}`, sub: p => `${p.label}: ${money(p.amount, p.currency)}`,
      approve: (ref, u) => upd('payments', p => p.id === ref, p => { p.status = 'Pending'; }, u.name), reject: () => true },
    quote: { label: 'Quotation', feat: 'approveQuote', key: 'inquiries', link: () => '/#inquiries',
      items: () => L('inquiries').filter(q => q && q.status === 'Quote awaiting approval' && q.quoteDraft),
      title: q => `${q.id} · ${q.company}`, sub: q => `${pname(q.productId) || 'Introduction'}${q.qty ? ', ' + q.qty + ' ' + q.unit : ''} · ${q.quoteDraft.ch || ''} to ${q.quoteDraft.to || q.email || ''} · by ${q.quoteDraft.by || ''}`,
      approve: async (ref, u) => { const q = L('inquiries').find(x => x.id === ref); if (!q) return false; await sendQuote(q, u); return upd('inquiries', x => x.id === ref, x => { x.status = x.productId ? 'Quoted' : 'Intro sent'; x.quotedOn = today(); x.quoteDraft.approvedBy = u.name; }, u.name); },
      reject: (ref, u, why) => upd('inquiries', q => q.id === ref, q => { q.status = 'Quote rejected'; q.quoteDraft.rejected = { by: u.name, reason: why }; }, u.name) },
    order: { label: 'New sales order', feat: 'approveOrder', key: 'orders', link: () => '/#orders',
      items: () => L('orders').filter(o => o && o.status === 'Awaiting confirmation'),
      title: o => `${o.id} · ${o.client}`, sub: o => `${pname(o.productId)}, ${o.qty} ${o.unit} @ ${o.currency === 'USD' ? '$' : '₹'}${o.rate} = ${money(o.qty * o.rate, o.currency)}${o.poNo ? ' · client PO ' + o.poNo : ''}${o.source ? ' · from ' + o.source : ''}${(o.checks || []).length ? ' · check: ' + o.checks.join('; ') : ''}${odLine(o.client)}`,
      approve: (ref, u) => confirmOrder(ref, u), reject: (ref, u, why) => upd('orders', o => o.id === ref, o => { o.status = 'Rejected'; o.rejectedBy = u.name; o.reason = why; }, u.name) },
    receipt: { label: 'Payment received?', feat: 'confirmReceipt', key: 'payments', link: () => '/#payments',
      items: () => db.prepare("SELECT * FROM pay_matches WHERE status = 'pending'").all().map(m => ({ ...m, id: String(m.id) })),
      title: m => `${m.client || m.from_name || 'Unknown payer'} · ${m.amount ? money(m.amount) : 'amount not read'}`,
      sub: m => `${m.source}${m.utr ? ' · UTR ' + m.utr : ''}${m.payment_id ? ' → ' + (m.match_text || m.payment_id) : ' → no matching instalment, choose one in Payments'}`,
      approve: (ref, u) => ctx.payments ? ctx.payments.confirm(+ref, u) : false, reject: (ref, u, why) => ctx.payments ? ctx.payments.dismiss(+ref, u, why) : false },
    campaign: { label: 'Campaign', feat: 'agent', key: 'leads', link: r => '/#campaigns/' + r.id,
      items: () => db.prepare("SELECT * FROM campaigns WHERE status = 'awaiting approval'").all().map(c => ({ ...c, id: String(c.id), n: db.prepare('SELECT COUNT(*) n FROM campaign_rcpt WHERE cid = ?').get(c.id).n })),
      title: c => c.name, sub: c => `${c.n} people · by ${c.by} · "${c.text.slice(0, 90)}${c.text.length > 90 ? '…' : ''}"`,
      approve: (ref, u) => { db.prepare("UPDATE campaigns SET status = 'sending', approved_by = ? WHERE id = ?").run(u.name, +ref); ctx.campaignsRun && setTimeout(ctx.campaignsRun, 100); return true; },
      reject: (ref, u, why) => { db.prepare("UPDATE campaigns SET status = 'cancelled', done = ? WHERE id = ?").run(Date.now(), +ref); db.prepare("UPDATE campaign_rcpt SET status = 'cancelled', note = ? WHERE cid = ? AND status IN ('queued','waiting')").run('Not approved: ' + (why || ''), +ref); return true; } }
  };
  try { db.exec('ALTER TABLE campaigns ADD COLUMN approved_by TEXT'); } catch (e) { /* there */ }
  db.exec(`CREATE TABLE IF NOT EXISTS pay_matches (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, source TEXT, from_name TEXT, phone TEXT, amount REAL, utr TEXT, text TEXT, file TEXT,
      client TEXT, payment_id TEXT, match_text TEXT, div TEXT, status TEXT, by TEXT, decided INTEGER, reason TEXT, hash TEXT UNIQUE)`);
  try { db.exec('CREATE TABLE IF NOT EXISTS campaigns (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, text TEXT, vary INTEGER, stop_line INTEGER, div TEXT, by TEXT, created INTEGER, status TEXT, done INTEGER)'); } catch (e) { /* campaigns.js */ }

  /* ---------- Quotation goes out with its PDF; a confirmed order gets its payment plan and a confirmation ---------- */
  async function sendQuote(q, u) {
    const d = q.quoteDraft || {}, base = process.env.PUBLIC_URL || ctx.PUBLIC_BASE || '';
    let f = null; try { if (q.productId && ctx.makeDoc) f = await ctx.makeDoc('quotation', q); } catch (e) { console.error('quote pdf', e.message); }
    const email = d.email || '', phone = d.phone || '';
    if (email) ctx.queueMail({ div: q.div, to: email, subject: d.subject || 'Quotation ' + q.id, body: d.body || '', attach: f ? JSON.stringify([{ p: f.url, n: f.name }]) : '' });
    if (phone) {
      let link = '';
      if (f) { const t = crypto.randomBytes(18).toString('base64url'); db.prepare('INSERT INTO doc_links VALUES (?,?,?)').run(t, f.url.split('/').pop(), Date.now() + 30 * 864e5); link = base + '/d/' + t; }
      ctx.queueWA({ phone, name: q.company, kind: 'agent', text: (d.wa || d.body || '').slice(0, 900), doc: link });
    }
    log('Quotation', 'sent', q.id, `to ${[email, phone].filter(Boolean).join(', ')} after ${u.name} approved`);
  }
  function confirmOrder(ref, u) {
    const os = L('orders'), o = os.find(x => x.id === ref); if (!o) return false;
    o.status = 'Awaiting payment'; o.confirmedBy = u.name; o.approvedBy = o.approvedBy || u.name;
    const ps = L('payments'), tot = o.qty * o.rate;
    if (!ps.some(p => p.order === o.id)) (o.terms || []).forEach((t, i) => ps.push({ id: 'PAY-' + crypto.randomBytes(3).toString('hex').toUpperCase(), div: o.div, order: o.id, client: o.client, currency: o.currency, label: `Instalment ${i + 1} (${t.pct}%)`, amount: Math.round(tot * t.pct / 100), due: addDays(o.date || today(), t.days), status: 'Pending', reminders: 0 }));
    save('payments', ps, u.name); save('orders', os, u.name);
    // Confirmation to the client
    const c = L('clients').find(x => x.name === o.client) || {}, phone = o.phone || c.whatsapp || c.phone, email = o.email || c.email;
    const terms = (o.terms || []).map(t => `${t.pct}% ${t.days ? 'in ' + t.days + ' days' : 'advance'}`).join(', ');
    const co = (((getKV('settings', {}) || {}).companies || {})[o.div] || {}).legal || ((L('divisions').find(d => d.id === o.div) || {}).name) || 'Imperial';
    const text = `Dear ${c.person ? c.person.split(' ')[0] : o.client}, thank you for your order${o.poNo ? ' (PO ' + o.poNo + ')' : ''}. We confirm sales order ${o.id}: ${pname(o.productId)}, ${o.qty} ${o.unit} at ${o.currency === 'USD' ? '$' : '₹'}${o.rate}/${o.unit}. Payment terms: ${terms}. We will share the dispatch date shortly. - ${co}`;
    if (phone) ctx.queueWA({ phone, name: o.client, kind: 'agent', text });
    if (email) ctx.queueMail({ div: o.div, to: email, subject: `${co}: Order confirmation ${o.id}`, body: text });
    log('Order agent', 'order confirmed', o.id, `${u.name} confirmed; payment plan made; confirmation sent to ${[phone, email].filter(Boolean).join(', ') || 'nobody (no contact)'}`);
    return true;
  }
  const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + (+n || 0)); return x.toISOString().slice(0, 10); };

  /* ---------- Who approves ---------- */
  const approversFor = (kind, div) => {
    const k = K[kind];
    // Decisions only the owners can take (prices, final salaries, incentives) go to every owner, Daddy and Kaka included.
    if (k.feat === 'ownerOnly') return owners();
    return (ctx.recipients ? ctx.recipients({ feat: k.feat, div: div || undefined, key: k.key }) : []).filter(u => !u.simple);
  };
  const owners = () => db.prepare("SELECT * FROM users WHERE active = 1 AND role = 'Super Admin'").all();
  const mayDecide = (u, a) => u.role === 'Super Admin' || (hasFeat(u, K[a.kind].feat) && (!a.div || !userDivs(u).length || canSee(userDivs(u), K[a.kind].key, a.div)));

  /* ---------- Keep the list in step with the data ---------- */
  let syncing = false;
  async function sync() {
    if (syncing) return; syncing = true;
    try {
      const open = db.prepare("SELECT * FROM approvals WHERE status = 'pending'").all();
      for (const [kind, k] of Object.entries(K)) {
        let list; try { list = k.items(); } catch (e) { continue; }
        const ids = new Set(list.map(x => String(x.id)));
        // Decided elsewhere (in the app): close.
        open.filter(a => a.kind === kind && !ids.has(a.ref)).forEach(a => db.prepare("UPDATE approvals SET status = 'closed', decided = ? WHERE id = ?").run(Date.now(), a.id));
        for (const x of list) {
          const ref = String(x.id);
          if (open.some(a => a.kind === kind && a.ref === ref)) continue;
          // Raised by someone who may approve it (e.g. the Marketing Head's own quotation): approved at once.
          const by = kind === 'quote' ? (x.quoteDraft || {}).byId : kind === 'campaign' ? x.by_id : '';
          const self = by && db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(by);
          const id = db.prepare("INSERT INTO approvals (kind,ref,div,title,sub,status,created) VALUES (?,?,?,?,?,'pending',?)").run(kind, ref, x.div || '', k.title(x), k.sub(x), Date.now()).lastInsertRowid;
          if (self && mayDecide(self, { kind, div: x.div })) { await decide(id, self, true, '', 'self'); continue; }
          notify(id);
        }
      }
    } catch (e) { console.error('approvals sync', e); }
    finally { syncing = false; }
  }
  function notify(id, again) {
    const a = db.prepare('SELECT * FROM approvals WHERE id = ?').get(id); if (!a) return;
    const to = approversFor(a.kind, a.div), base = process.env.PUBLIC_URL || '';
    db.prepare('UPDATE approvals SET notified = ? WHERE id = ?').run(to.map(u => u.id).join(','), id);
    if (!ctx.alert) return;
    ctx.alert({ key: 'appr:' + id + (again ? ':r' + again : ''), type: 'approval', msg: again ? 'approval_remind' : 'approval_ask', link: K[a.kind].link({ id: a.ref }),
      vars: { type: K[a.kind].label, title: a.title, sub: a.sub, code: a.id, link: base ? '\nOpen: ' + base + K[a.kind].link({ id: a.ref }) : '' }, to });
  }

  /* ---------- Deciding ---------- */
  async function decide(id, u, ok, reason, via) {
    const a = db.prepare('SELECT * FROM approvals WHERE id = ?').get(id);
    if (!a) return { error: 'Approval not found' };
    if (a.status !== 'pending') return { error: `Already ${a.status === 'closed' ? 'decided in the app' : a.status}${a.by ? ' by ' + a.by : ''}` };
    if (!mayDecide(u, a)) return { error: 'You are not the approver for this' };
    if (!ok && !String(reason || '').trim() && via !== 'self') return { error: 'Give a reason for rejecting' };
    const k = K[a.kind];
    // Still waiting? (someone may have done it in the app a moment ago)
    if (!k.items().some(x => String(x.id) === a.ref)) { db.prepare("UPDATE approvals SET status = 'closed', decided = ? WHERE id = ?").run(Date.now(), id); return { error: 'Already done in the app' }; }
    let r; try { r = await (ok ? k.approve(a.ref, u) : k.reject(a.ref, u, String(reason || '').slice(0, 300))); } catch (e) { return { error: 'Could not finish: ' + e.message }; }
    if (r === false) return { error: 'Could not find the record' };
    db.prepare('UPDATE approvals SET status = ?, decided = ?, by = ?, reason = ?, via = ? WHERE id = ?').run(ok ? 'approved' : 'rejected', Date.now(), u.name, reason || '', via || 'app', id);
    log('Approvals', ok ? 'approved' : 'rejected', `${k.label} ${a.title}`, `${u.name} via ${via || 'app'}${reason ? ': ' + reason : ''}`);
    // Tell the other approvers so nobody acts twice; tell the one who raised it when rejected.
    const others = String(a.notified || '').split(',').filter(x => x && x !== u.id).map(x => db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(x)).filter(Boolean);
    if (others.length && ctx.addNotifs) ctx.addNotifs(others.map(o => ({ to: o.id, text: `${k.label} ${a.title} was ${ok ? 'approved' : 'rejected'} by ${u.name}.`, link: k.link({ id: a.ref }) })));
    return { ok: true, status: ok ? 'approved' : 'rejected' };
  }

  /* ---------- WhatsApp from staff: A12 / R12 reason / pending ---------- */
  const staffByPhone = p => { const d = String(p || '').replace(/\D/g, '').slice(-10); return d.length === 10 ? db.prepare('SELECT * FROM users WHERE active = 1').all().find(u => String(u.phone || '').replace(/\D/g, '').slice(-10) === d) : null; };
  const mine = u => db.prepare("SELECT * FROM approvals WHERE status = 'pending' ORDER BY id").all().filter(a => mayDecide(u, a) && (u.role !== 'Super Admin' || u.simple || String(a.notified || '').includes(u.id) || !a.notified));
  async function fromStaff(u, text, reply) {
    const t = String(text || '').trim(), m = t.match(/^(a|r|approve|reject|ok|no)\s*[-#:]?\s*(\d{1,7})\b\s*([\s\S]*)$/i);
    if (m) {
      const ok = /^(a|approve|ok)$/i.test(m[1]), r = await decide(+m[2], u, ok, m[3].trim(), 'whatsapp');
      const a = db.prepare('SELECT * FROM approvals WHERE id = ?').get(+m[2]);
      return reply(r.ok ? `${ok ? '✅ Approved' : '❌ Rejected'}: ${a.title}${ok ? '' : ' (' + m[3].trim() + ')'}` : `Not done: ${r.error}${/reason/.test(r.error) ? `. Send: R${m[2]} your reason` : ''}`);
    }
    const l = mine(u);
    if (/^(pending|list|approvals|baki|બાકી)\b/i.test(t) || l.length) return reply(l.length ? `Waiting for your OK (${l.length}):\n` + l.slice(0, 10).map(a => `#${a.id} ${K[a.kind].label}: ${a.title}`).join('\n') + `\nReply A<number> to approve, R<number> reason to reject.` : 'Nothing is waiting for your approval.');
    return false; // not an approval message: leave it
  }

  /* ---------- Reminders and escalation (office hours) ---------- */
  function chase() {
    const h = new Date(Date.now() + 5.5 * 36e5).getUTCHours(), day = new Date(Date.now() + 5.5 * 36e5).getUTCDay();
    if (!process.env.AGENT_ANYTIME && (h < 10 || h >= 19 || day === 0)) return;
    const REM = (+process.env.APPROVAL_REMIND_H || 4) * 36e5, ESC = (+process.env.APPROVAL_ESCALATE_H || 24) * 36e5;
    db.prepare("SELECT * FROM approvals WHERE status = 'pending'").all().forEach(a => {
      const age = Date.now() - a.created;
      if (age > REM && !a.reminded) { db.prepare('UPDATE approvals SET reminded = 1 WHERE id = ?').run(a.id); notify(a.id, 1); }
      if (age > ESC && !a.escalated) {
        db.prepare('UPDATE approvals SET escalated = 1 WHERE id = ?').run(a.id);
        const names = String(a.notified || '').split(',').map(x => (db.prepare('SELECT name FROM users WHERE id = ?').get(x) || {}).name).filter(Boolean).join(', ');
        if (ctx.alert) ctx.alert({ key: 'appr-esc:' + a.id, type: 'approval', msg: 'approval_escalate', urgent: true, link: K[a.kind].link({ id: a.ref }), vars: { type: K[a.kind].label, title: a.title, who: names || 'the approver', hours: Math.round(age / 36e5), code: a.id }, to: owners() });
      }
    });
  }

  /* ---------- Screens ---------- */
  const pub = a => ({ escalated: !!a.escalated, hasApprover: !!a.notified, id: a.id, kind: a.kind, label: K[a.kind].label, ref: a.ref, div: a.div, title: a.title, sub: a.sub, status: a.status, created: a.created, decided: a.decided, by: a.by, reason: a.reason, via: a.via, link: K[a.kind].link({ id: a.ref }).replace(/^\//, '') });
  app.get('/api/approvals', auth, async (req, res) => {
    await sync();
    const u = req.user, all = db.prepare("SELECT * FROM approvals WHERE status = 'pending' ORDER BY id DESC").all();
    const recent = db.prepare("SELECT * FROM approvals WHERE status IN ('approved','rejected') AND decided > ? ORDER BY decided DESC LIMIT 30").all(Date.now() - 7 * 864e5).filter(a => mayDecide(u, a));
    res.json({ mine: all.filter(a => mayDecide(u, a)).map(pub), recent: recent.map(pub) });
  });
  app.post('/api/approvals/:id/:act', auth, async (req, res) => {
    const act = req.params.act; if (!['approve', 'reject'].includes(act)) return res.sendStatus(404);
    const r = await decide(+req.params.id, req.user, act === 'approve', String((req.body || {}).reason || ''), 'app');
    if (r.error) return res.status(400).json(r);
    res.json(r);
  });
  app.get('/api/agents/log', auth, (req, res) => {
    if (!(req.user.role === 'Super Admin' || hasFeat(req.user, 'agent'))) return res.sendStatus(403);
    res.json(db.prepare('SELECT * FROM agent_log ORDER BY id DESC LIMIT 200').all());
  });

  ctx.afterSaveHooks = ctx.afterSaveHooks || [];
  let t = null; ctx.afterSaveHooks.push(() => { clearTimeout(t); t = setTimeout(sync, 400); });
  setInterval(sync, 60e3).unref(); setInterval(chase, 10 * 60e3).unref(); setTimeout(sync, 5000).unref();
  ctx.approvals = { sync, decide, fromStaff, staffByPhone, K, chase, mine };
  return ctx.approvals;
};
