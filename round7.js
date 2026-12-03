/* Round 7:
   6  PDFs are read: mail attachments, WhatsApp PDFs and uploads (client POs, vendor bills, CVs). Scanned PDFs without
      text are flagged for a person (that needs OCR).
   7  Price list to clients: a price change → each client who buys the product is told (Marketing Head approves).
   8  Gate register: visitors and trucks in and out with photos; linked to POs (goods arrived) and work orders (left).
   9  Safety: daily round on the Production Head's day, equipment checks due, near-miss / spill / injury reports.
   10 Batch yield: actual output per batch; loss above the limit goes to the Production Head and the owners.
   11 Sales targets and incentives: monthly target per person, live progress, incentive at month end (owners approve).
   12 Customer portal: a private link per client with orders, invoices, COAs, payments due, shipments and reorder.
   (13, the owner phone screen, is in public/round7.js.) */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
module.exports = function round7(ctx) {
  const { app, db, auth, getKV, hasFeat, todayStr, userPages } = ctx;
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
  const ist = () => new Date(Date.now() + 5.5 * 36e5);
  const money = (a, c) => (c === 'USD' ? '$' : '₹') + Math.round(+a || 0).toLocaleString('en-IN');
  const usd = () => +((getKV('settings', {}) || {}).usd) || 84;
  const inr = (a, c) => (+a || 0) * (c === 'USD' ? usd() : 1);
  const pOf = id => L('products').find(p => p.id === id) || {};
  const coName = div => ((((getKV('settings', {}) || {}).companies || {})[div]) || {}).legal || (L('divisions').find(d => d.id === div) || {}).name || 'Imperial';
  const tell = (u, text, link = '/') => { if (!u) return; if (ctx.addNotifs) ctx.addNotifs([{ to: u.id, text: text.slice(0, 300), link }]); if (u.phone && ctx.queueWA) ctx.queueWA({ phone: u.phone, name: u.name, userId: u.id, kind: 'agent_staff', text }); };
  const contact = name => { const c = L('clients').find(x => x.name === name) || {}, l = L('leads').find(x => x.company === name) || {}; return { person: c.person || l.person || '', phone: c.whatsapp || c.phone || l.phone || '', email: c.email || l.email || '', country: c.country || l.country || 'India', owner: l.owner || '' }; };
  const ai = async (sys, user, max = 600) => { const A = ctx.agent; if (!A || !A.groq || !A.KEY()) return null; try { return await A.groq([{ role: 'system', content: sys }, { role: 'user', content: user }], max); } catch (e) { return null; } };
  const AG = (id, name, what, mode, agents) => (ctx.extraAgents = ctx.extraAgents || []).push({ id, name, what, mode, agents: agents || [name] });
  const todoSrc = f => (ctx.todoSources = ctx.todoSources || []).push(f);
  const isOwner = u => u.role === 'Super Admin';
  const meta = (k, d) => { const r = db.prepare('SELECT v FROM meta WHERE k = ?').get(k); return r ? JSON.parse(r.v) : d; };
  const putMeta = (k, v) => db.prepare('INSERT INTO meta VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v));
  const fileOf = url => /^\/files\/[a-f0-9]{32}\.\w+$/.test(String(url || '')) ? path.join(ctx.UPLOADS, path.basename(url)) : null;
  ctx.afterSaveHooks = ctx.afterSaveHooks || [];

  /* ================= 6. Reading PDFs ================= */
  AG('pdfread', 'PDF reader', 'Client POs, vendor bills and CVs in PDF (mail, WhatsApp, upload) are read by the agents', 'Auto', ['PDF reader']);
  // Mozilla's PDF engine (text only, no rendering); quiet about the missing canvas module it does not need here.
  // pdf.js 4 is an ES module: loaded once, on first use; quiet about the canvas module it does not need for text.
  let pdfjsP = null;
  const loadPdfjs = () => pdfjsP || (pdfjsP = (async () => { const w = console.warn, l = console.log; console.warn = console.log = () => { }; try { return await import('pdfjs-dist/legacy/build/pdf.mjs'); } catch (e) { console.error('pdf.js', e.message); return null; } finally { console.warn = w; console.log = l; } })());
  async function pdfText(src) {
    const pdfjs = await loadPdfjs(); if (!pdfjs) return '';
    const buf = Buffer.isBuffer(src) ? src : (fileOf(src) && fs.existsSync(fileOf(src)) ? fs.readFileSync(fileOf(src)) : null);
    if (!buf || buf.length > 10 * 1024 * 1024) return '';
    const read = async () => {
      const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, disableFontFace: true, verbosity: 0 }).promise;
      let out = '';
      try { for (let i = 1; i <= Math.min(doc.numPages, 8); i++) { const c = await (await doc.getPage(i)).getTextContent(); let y = null; for (const it of c.items) { out += y === null ? '' : Math.abs(it.transform[5] - y) > 2 ? '\n' : ' '; out += it.str; y = it.transform[5]; } out += '\n\n'; } }
      finally { await doc.destroy(); }
      return out;
    };
    try { const t = await Promise.race([read(), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 20e3))]); return String(t).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 20000); }
    catch (e) { return ''; }
  }
  ctx.pdfText = pdfText;
  const scanned = t => !t || t.replace(/\s/g, '').length < 40;
  async function billFromText(vendorId, text, source, by) {
    const x = await ai('You read a supplier invoice for an Indian manufacturer. Reply JSON only: {"invoice_no": "", "po_no": "", "qty": number or 0, "rate": number or 0, "total": number or 0}. Numbers without commas or currency. qty and rate of the main item.', String(text).slice(0, 6000), 300);
    if (!x || !(x.invoice_no || x.total) || !ctx.ops) return null;
    return ctx.ops.matchBill({ vendor: vendorId, po: x.po_no, inv_no: x.invoice_no, qty: +x.qty, rate: +x.rate, total: +x.total, source, by });
  }
  // WhatsApp PDFs from clients (POs) and vendors (bills)
  ctx.readPdfFrom = async ({ url, phone, audience, client, name }) => {
    if (!on('pdfread')) return;
    const text = await pdfText(url);
    if (scanned(text)) { log('PDF reader', 'scanned PDF, no text', url, `${client || name || phone}: needs a person (scan)`); return; }
    if (audience === 'vendor') { const last10 = s => String(s || '').replace(/\D/g, '').slice(-10), v = L('vendors').find(x => x.phone && last10(x.phone) === last10(phone)); if (v) { const r = await billFromText(v.id, text, 'WhatsApp PDF'); log('PDF reader', 'vendor bill read', url, `${v.name}: ${r ? r.status || 'duplicate' : 'not a bill'}`); } return; }
    if (ctx.orderAgent) { const o = await ctx.orderAgent.ingest({ source: 'WhatsApp PDF', text, phone, from_name: client || name, ref: url }); if (o) { log('PDF reader', 'client PO read', url, client || name); return; } }
    if (ctx.sales) ctx.sales.rfqIngest({ source: 'WhatsApp', text, phone, client, from_name: name }).catch(() => { });
  };
  // Uploads from the screens
  const staffOk = u => isOwner(u) || ['Accounts', 'Purchase & Store', 'Marketing Head', 'Sales Executive', 'HR'].includes(u.role);
  app.post('/api/pdf/read', auth, async (req, res) => {
    const u = userById(req.user.id), b = req.body || {}; if (!staffOk(u)) return res.sendStatus(403);
    const text = await pdfText(b.url);
    if (scanned(text)) return res.json({ scanned: true, error: 'This PDF is a scan (a picture of paper), so there is no text to read. Enter it by hand.' });
    if (b.kind === 'bill') { const r = await billFromText(b.vendor, text, 'PDF upload', u.name); return res.json(r ? { ok: true, ...r } : { error: 'Could not find an invoice number or total in the PDF' }); }
    if (b.kind === 'po') { if (!ctx.orderAgent) return res.json({ error: 'Order agent is off' }); const o = await ctx.orderAgent.ingest({ source: 'PO upload', text, from_name: b.client, ref: b.url }); return res.json(o ? { ok: true, id: o.id } : { error: 'Could not read a product and quantity from this PO (or the same order already exists)' }); }
    if (b.kind === 'cv') { if (!ctx.hiring) return res.json({ error: 'Hiring is off' }); const r = await ctx.hiring.addCandidate({ job: b.job, name: b.name, email: b.email, phone: b.phone, cv: text, source: 'CV PDF by ' + u.name }); return res.json(r); }
    res.json({ ok: true, text: text.slice(0, 3000) });
  });

  /* ================= 7. Price changes to clients ================= */
  AG('pricenotice', 'Price notice to clients', 'A price change → every client who buys that product is told, a week ahead', 'Marketing Head approves', ['Price notice']);
  ctx.drafts.kind('price_notice', { label: 'Price notice', feat: 'approveQuote', key: 'products', link: '/#products',
    approve: (d, u) => {
      d.data.clients.forEach(c => { const k = contact(c.name); if (k.phone) ctx.queueWA({ phone: k.phone, name: c.name, kind: 'agent', text: c.text }); if (k.email) ctx.queueMail({ div: d.div, to: k.email, subject: `${coName(d.div)}: new price for ${d.data.product}`, body: c.text }); });
      log('Price notice', 'sent', d.data.pid, `${d.data.clients.length} client(s) after ${u.name} approved`);
    } });
  ctx.afterSaveHooks.push((key, before, after) => {
    if (key !== 'products' || !on('pricenotice') || !Array.isArray(before) || !Array.isArray(after)) return;
    after.forEach(p => {
      const o = before.find(x => x && p && x.id === p.id); if (!o || !p || (+o.price === +p.price && +o.usd === +p.usd)) return;
      const from = addDays(todayStr(), 7), buyers = [...new Set(L('orders').filter(x => x.productId === p.id && !['Rejected', 'Cancelled'].includes(x.status)).map(x => x.client))];
      const clients = buyers.map(name => { const k = contact(name), exp = !/india/i.test(k.country || 'India'), was = exp ? o.usd : o.price, now = exp ? p.usd : p.price; if (!now || +was === +now) return null;
        return { name, text: `Dear ${k.person ? k.person.split(' ')[0] : name + ' team'}, from ${from} the price of ${exp && p.alias ? p.alias : p.name} will be ${exp ? 'USD ' + now : money(now)} per ${p.unit}${exp ? '' : ' + GST'} (now ${exp ? 'USD ' + was : money(was)}). Orders confirmed before ${from} keep the current price. Thank you for your business. - ${coName(p.div)}` }; }).filter(Boolean);
      if (!clients.length) return;
      ctx.drafts.add('price_notice', `${p.id}:${p.price}:${p.usd}`, { div: p.div, title: `${p.name}: tell ${clients.length} client(s) the new price`, sub: `${money(o.price)} → ${money(p.price)} from ${from}. ${clients.map(c => c.name).join(', ')}`, data: { pid: p.id, product: p.name, clients } });
    });
  });

  /* ================= 8. Gate register ================= */
  AG('gate', 'Gate register', 'Visitors and trucks in and out with photos; goods arrived → store told; truck left → Marketing Head told', 'Auto', ['Gate']);
  db.exec(`CREATE TABLE IF NOT EXISTS gate (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, day TEXT, kind TEXT, name TEXT, company TEXT, phone TEXT, vehicle TEXT, purpose TEXT, meet TEXT, ref TEXT, photo TEXT, out_at INTEGER, by TEXT)`);
  const gateOk = u => isOwner(u) || ['Purchase & Store', 'Production Head', 'HR', 'Company Login'].includes(u.role) || userPages(u).includes('gate');
  app.get('/api/gate', auth, (req, res) => { const u = userById(req.user.id); if (!gateOk(u)) return res.sendStatus(403); const day = /^\d{4}-\d{2}-\d{2}$/.test(req.query.day || '') ? req.query.day : todayStr();
    res.json({ day, rows: db.prepare('SELECT * FROM gate WHERE day = ? OR (out_at IS NULL AND kind IN (\'Visitor\', \'Truck in\')) ORDER BY id DESC').all(day), pos: L('pos').filter(p => p.status === 'Ordered').map(p => ({ id: p.id, vendor: (L('vendors').find(v => v.id === p.vendor) || {}).name || p.vendor, what: ((L('inventory').find(i => i.code === p.code) || {}).name || p.code) + ' ' + p.qty + ' ' + p.unit })),
      wos: L('workorders').filter(w => w.approved && !w.dispatchedOn).map(w => ({ id: w.id, client: w.client })), people: users().filter(x => x.role !== 'Company Login').map(x => ({ id: x.id, name: x.name })) }); });
  app.post('/api/gate', auth, (req, res) => {
    const u = userById(req.user.id), b = req.body || {}; if (!gateOk(u)) return res.sendStatus(403);
    if (!['Visitor', 'Truck in', 'Truck out'].includes(b.kind)) return res.status(400).json({ error: 'Choose visitor or truck' });
    if (!String(b.name || b.vehicle || '').trim()) return res.status(400).json({ error: 'Write the name or the vehicle number' });
    const r = db.prepare('INSERT INTO gate (at, day, kind, name, company, phone, vehicle, purpose, meet, ref, photo, by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(Date.now(), todayStr(), b.kind, String(b.name || '').slice(0, 80), String(b.company || '').slice(0, 80), String(b.phone || '').slice(0, 20), String(b.vehicle || '').toUpperCase().slice(0, 20), String(b.purpose || '').slice(0, 120), String(b.meet || ''), String(b.ref || ''), /^\/files\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(b.photo || '') ? b.photo : '', u.name);
    const t = ist().toISOString().slice(11, 16);
    if (on('gate')) {
      if (b.kind === 'Visitor' && b.meet) tell(userById(b.meet), `Visitor at the gate (${t}): ${b.name}${b.company ? ' from ' + b.company : ''}${b.purpose ? ' · ' + b.purpose : ''}`, '/#gate');
      if (b.kind === 'Truck in' && /^PO-/.test(b.ref || '')) { const p = L('pos').find(x => x.id === b.ref); role('Purchase & Store').forEach(x => tell(x, `Truck ${String(b.vehicle || '').toUpperCase()} at the gate (${t}) with goods for ${b.ref}${p ? ' (' + ((L('inventory').find(i => i.code === p.code) || {}).name || p.code) + ' ' + p.qty + ' ' + p.unit + ')' : ''}. Check and record the GRN.`, '/#inventory')); }
      if (b.kind === 'Truck out' && /^WO-/.test(b.ref || '')) { db.prepare("UPDATE dispatch_book SET status = 'Left the gate' WHERE wo = ?").run(b.ref); const w = L('workorders').find(x => x.id === b.ref); role('Marketing Head').forEach(x => tell(x, `${b.ref}${w ? ' (' + w.client + ')' : ''} left the gate at ${t} on truck ${String(b.vehicle || '').toUpperCase()}.`, '/#shipping')); }
    }
    log('Gate', b.kind, r.lastInsertRowid, `${b.name || ''} ${b.vehicle || ''} ${b.ref || ''}`.trim());
    res.json({ ok: true, id: r.lastInsertRowid });
  });
  app.post('/api/gate/:id/out', auth, (req, res) => { const u = userById(req.user.id); if (!gateOk(u)) return res.sendStatus(403); db.prepare('UPDATE gate SET out_at = ? WHERE id = ?').run(Date.now(), +req.params.id); res.json({ ok: true }); });

  /* ================= 9. Safety ================= */
  AG('safety', 'Safety agent', 'Daily safety round, equipment checks due, incident reports (spills and injuries straight to the owners)', 'Auto', ['Safety']);
  db.exec(`CREATE TABLE IF NOT EXISTS safety_items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, kind TEXT, place TEXT, every INTEGER, last TEXT, by TEXT);
    CREATE TABLE IF NOT EXISTS incidents (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, day TEXT, kind TEXT, place TEXT, what TEXT, chemical TEXT, qty TEXT, hurt TEXT, action TEXT, photo TEXT, status TEXT, by TEXT, closed_by TEXT, closed_note TEXT);`);
  const DEF_ROUND = ['PPE worn on the floor (goggles, gloves, shoes)', 'Fire exits and paths clear', 'Spill kits stocked and in place', 'Eye-wash and safety shower working', 'Chemical drums labelled and closed', 'No leaks at reactors, pumps and valves'];
  const round = () => meta('safety_round', DEF_ROUND);
  const dueOf = i => i.last ? addDays(i.last, +i.every || 30) : todayStr();
  const safetyOk = u => isOwner(u) || ['Production Head', 'HR', 'Lab / R&D', 'Purchase & Store'].includes(u.role) || userPages(u).includes('safety');
  todoSrc(u => {
    if (u.role !== 'Production Head' || !on('safety')) return [];
    const d = todayStr(), work = new Date(d + 'T00:00:00Z').getUTCDay() !== 0;
    const items = work ? round().map((t, i) => ({ ref: `safety-round:${i}:${d}`, title: 'Safety round: ' + t, link: '/#safety' })) : [];
    db.prepare('SELECT * FROM safety_items').all().filter(i => dueOf(i) <= d).forEach(i => items.push({ ref: `safety-check:${i.id}:${dueOf(i)}`, title: `Check ${i.name}${i.place ? ' (' + i.place + ')' : ''}: due ${dueOf(i)}`, link: '/#safety', prio: dueOf(i) < d ? 2 : 1 }));
    return items;
  });
  app.get('/api/safety', auth, (req, res) => { const u = userById(req.user.id); if (!safetyOk(u)) return res.sendStatus(403); res.json({ round: round(), items: db.prepare('SELECT * FROM safety_items ORDER BY id').all().map(i => ({ ...i, due: dueOf(i) })), incidents: db.prepare('SELECT * FROM incidents ORDER BY id DESC LIMIT 100').all() }); });
  app.put('/api/safety/round', auth, (req, res) => { const u = userById(req.user.id); if (!(isOwner(u) || u.role === 'Production Head')) return res.sendStatus(403); putMeta('safety_round', (req.body.items || []).map(x => String(x).trim().slice(0, 140)).filter(Boolean).slice(0, 20)); res.json({ ok: true }); });
  app.post('/api/safety/items', auth, (req, res) => { const u = userById(req.user.id), b = req.body || {}; if (!safetyOk(u)) return res.sendStatus(403); if (!String(b.name || '').trim()) return res.status(400).json({ error: 'Name the equipment' });
    if (b.id) db.prepare('UPDATE safety_items SET name = ?, kind = ?, place = ?, every = ? WHERE id = ?').run(b.name, b.kind || '', b.place || '', Math.max(1, +b.every || 30), +b.id);
    else db.prepare('INSERT INTO safety_items (name, kind, place, every, last, by) VALUES (?,?,?,?,?,?)').run(b.name, b.kind || '', b.place || '', Math.max(1, +b.every || 30), b.last || todayStr(), u.name);
    res.json({ ok: true }); });
  app.post('/api/safety/items/:id/checked', auth, (req, res) => { const u = userById(req.user.id); if (!safetyOk(u)) return res.sendStatus(403); db.prepare('UPDATE safety_items SET last = ?, by = ? WHERE id = ?').run(todayStr(), u.name, +req.params.id); res.json({ ok: true }); });
  app.post('/api/safety/incidents', auth, (req, res) => {
    const u = userById(req.user.id), b = req.body || {};
    if (!['Near miss', 'Spill', 'Injury', 'Fire', 'Other'].includes(b.kind) || !String(b.what || '').trim()) return res.status(400).json({ error: 'Choose what happened and describe it' });
    const r = db.prepare("INSERT INTO incidents (at, day, kind, place, what, chemical, qty, hurt, action, photo, status, by) VALUES (?,?,?,?,?,?,?,?,?,?,'Open',?)").run(Date.now(), todayStr(), b.kind, String(b.place || '').slice(0, 80), String(b.what).slice(0, 800), String(b.chemical || '').slice(0, 80), String(b.qty || '').slice(0, 40), String(b.hurt || '').slice(0, 120), String(b.action || '').slice(0, 400), /^\/files\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(b.photo || '') ? b.photo : '', u.name);
    const line = `${b.kind}${b.place ? ' at ' + b.place : ''}: ${String(b.what).slice(0, 160)}${b.chemical ? ' · ' + b.chemical + ' ' + (b.qty || '') : ''}${b.hurt ? ' · hurt: ' + b.hurt : ''} (reported by ${u.name})`;
    [...role('Production Head'), ...(b.kind === 'Near miss' ? [] : role('HR'))].forEach(x => tell(x, '⚠ Safety: ' + line, '/#safety'));
    if (b.kind !== 'Near miss' && ctx.ownerAlert) ctx.ownerAlert(`🚨 સલામતી: ${{ Spill: 'કેમિકલ ઢોળાયું', Injury: 'ઈજા', Fire: 'આગ', Other: 'ઘટના' }[b.kind]}${b.place ? ' (' + b.place + ')' : ''}: ${String(b.what).slice(0, 140)}${b.hurt ? ' · ઈજા: ' + b.hurt : ''}`, 'incident:' + r.lastInsertRowid);
    log('Safety', b.kind, r.lastInsertRowid, line);
    res.json({ ok: true, id: r.lastInsertRowid });
  });
  app.post('/api/safety/incidents/:id/close', auth, (req, res) => { const u = userById(req.user.id); if (!(isOwner(u) || ['Production Head', 'HR'].includes(u.role))) return res.sendStatus(403); db.prepare("UPDATE incidents SET status = 'Closed', closed_by = ?, closed_note = ? WHERE id = ?").run(u.name, String((req.body || {}).note || '').slice(0, 300), +req.params.id); res.json({ ok: true }); });
  setInterval(() => { if (!on('safety')) return; const d = todayStr(); db.prepare('SELECT * FROM safety_items').all().filter(i => dueOf(i) <= addDays(d, -3)).forEach(i => { if (once(`safety-late:${i.id}:${dueOf(i)}`) && ctx.ownerAlert) ctx.ownerAlert(`⚠ સલામતી તપાસ બાકી: ${i.name}${i.place ? ' (' + i.place + ')' : ''}, ${dueOf(i)} થી`, `safety-owner:${i.id}:${dueOf(i)}`); }); }, 60 * 60e3).unref();

  /* ================= 10. Batch yield ================= */
  AG('yield', 'Batch yield', 'Actual output per batch; loss above the limit to the Production Head and owners', 'Auto', ['Yield']);
  app.get('/api/yield', auth, (req, res) => {
    const u = userById(req.user.id); if (!(isOwner(u) || ['Production Head', 'Lab / R&D'].includes(u.role) || hasFeat(u, 'approveWO'))) return res.sendStatus(403);
    const flow = w => (ctx.factory ? ctx.factory.flowOf(w) : []).map(s => s.kind), lim = ((getKV('settings', {}) || {}).maxLoss) || 2;
    const wos = L('workorders').filter(w => w.approved);
    res.json({ limit: lim, todo: wos.filter(w => w.actualQty == null && (() => { const k = flow(w), q = k.indexOf('qc'); return q >= 0 && w.stage > q; })()).map(w => ({ id: w.id, client: w.client, product: pOf(w.productId).name, qty: w.qty, unit: w.unit })),
      done: wos.filter(w => w.actualQty != null).sort((a, b) => String(b.yieldOn || '').localeCompare(String(a.yieldOn || ''))).slice(0, 40).map(w => ({ id: w.id, client: w.client, product: pOf(w.productId).name, qty: w.qty, actual: w.actualQty, unit: w.unit, loss: w.lossPct, on: w.yieldOn, by: w.yieldBy, limit: +pOf(w.productId).maxLoss || lim })) });
  });
  app.post('/api/yield', auth, (req, res) => {
    const u = userById(req.user.id), b = req.body || {}; if (!(isOwner(u) || ['Production Head', 'Lab / R&D'].includes(u.role) || hasFeat(u, 'approveWO'))) return res.sendStatus(403);
    const list = getKV('workorders', []), w = list.find(x => x && x.id === b.wo); if (!w) return res.status(404).json({ error: 'Work order not found' });
    const act = +b.actual; if (!(act >= 0)) return res.status(400).json({ error: 'Enter the actual output' });
    const loss = w.qty ? Math.round((1 - act / w.qty) * 1000) / 10 : 0, lim = +pOf(w.productId).maxLoss || ((getKV('settings', {}) || {}).maxLoss) || 2;
    w.actualQty = act; w.lossPct = loss; w.yieldOn = todayStr(); w.yieldBy = u.name; save('workorders', list, u.name);
    if (loss > lim && on('yield')) {
      const line = `${w.id} (${pOf(w.productId).name}, ${w.client}): planned ${w.qty} ${w.unit}, got ${act} ${w.unit}, loss ${loss}% (limit ${lim}%)`;
      role('Production Head').forEach(x => tell(x, '⚠ High batch loss: ' + line + '. Please find the cause and note it on the work order.', '/#workorders/' + w.id));
      if (ctx.ownerAlert) ctx.ownerAlert(`⚠ બેચમાં વધુ ઘટ: ${w.id} ${pOf(w.productId).name} — ${loss}% (મર્યાદા ${lim}%)`, 'yield:' + w.id);
      log('Yield', 'high loss', w.id, line);
    }
    res.json({ ok: true, loss, over: loss > lim });
  });

  /* ================= 11. Sales targets and incentives ================= */
  AG('targets', 'Targets and incentives', 'Monthly target per sales person, live progress, incentive worked out at month end', 'Owners approve the incentives', ['Targets']);
  db.exec(`CREATE TABLE IF NOT EXISTS targets (user TEXT, month TEXT, amount REAL, PRIMARY KEY (user, month));
    CREATE TABLE IF NOT EXISTS incentives (user TEXT, month TEXT, sales REAL, target REAL, pct REAL, amount REAL, status TEXT, by TEXT, PRIMARY KEY (user, month));`);
  const slabs = () => meta('incentive_slabs', [{ from: 100, pct: 1 }, { from: 120, pct: 1.5 }]);
  const seller = o => { const own = (L('leads').find(l => l.company === o.client) || {}).owner; if (own) return own; const n = String(o.ownerName || o.by || o.approvedBy || '').split(' ')[0].toLowerCase(); const u = n && users().find(x => x.name.split(' ')[0].toLowerCase() === n && ['Sales Executive', 'Marketing Head'].includes(x.role)); return u ? u.id : ''; };
  function progress(month) {
    const sales = users().filter(u => ['Sales Executive', 'Marketing Head'].includes(u.role));
    const os = L('orders').filter(o => String(o.date).slice(0, 7) === month && !['Rejected', 'Cancelled', 'Awaiting confirmation'].includes(o.status));
    return sales.map(u => {
      const mine = os.filter(o => seller(o) === u.id), got = mine.reduce((a, o) => a + inr(o.qty * o.rate, o.currency), 0);
      const t = (db.prepare('SELECT amount FROM targets WHERE user = ? AND month = ?').get(u.id, month) || {}).amount || 0, pct = t ? Math.round(got / t * 100) : 0;
      const slab = slabs().filter(s => pct >= s.from).sort((a, b) => b.from - a.from)[0];
      return { user: u.id, name: u.name, role: u.role, target: t, sales: got, orders: mine.length, pct, incPct: slab ? slab.pct : 0, incentive: slab ? Math.round(got * slab.pct / 100) : 0 };
    });
  }
  const canSet = u => isOwner(u) || u.role === 'Marketing Head';
  app.get('/api/targets', auth, (req, res) => {
    const u = userById(req.user.id), m = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : todayStr().slice(0, 7);
    let rows = progress(m); if (!canSet(u)) rows = rows.filter(r => r.user === u.id);
    if (!canSet(u) && !rows.length) return res.sendStatus(403);
    res.json({ month: m, rows, slabs: slabs(), canSet: canSet(u), final: db.prepare('SELECT * FROM incentives WHERE month = ?').all(m).filter(r => canSet(u) || r.user === u.id) });
  });
  app.post('/api/targets', auth, (req, res) => {
    const u = userById(req.user.id), b = req.body || {}; if (!canSet(u)) return res.sendStatus(403);
    if (!/^\d{4}-\d{2}$/.test(b.month || '')) return res.status(400).json({ error: 'Choose a month' });
    (b.rows || []).forEach(r => { if (userById(r.user)) db.prepare('INSERT INTO targets VALUES (?,?,?) ON CONFLICT(user, month) DO UPDATE SET amount = excluded.amount').run(r.user, b.month, Math.max(0, +r.amount || 0)); });
    if (Array.isArray(b.slabs) && isOwner(u)) putMeta('incentive_slabs', b.slabs.map(s => ({ from: Math.max(1, +s.from || 100), pct: Math.max(0, Math.min(20, +s.pct || 0)) })).filter(s => s.pct).slice(0, 5));
    res.json({ ok: true });
  });
  ctx.drafts.kind('incentive', { label: 'Sales incentives', feat: 'ownerOnly', key: 'orders', link: '/#targets',
    approve: (d, u) => { d.data.rows.forEach(r => { db.prepare('INSERT OR REPLACE INTO incentives VALUES (?,?,?,?,?,?,?,?)').run(r.user, d.data.month, r.sales, r.target, r.incPct, r.incentive, 'Approved', u.name); if (r.incentive) tell(userById(r.user), `Well done! Your incentive for ${d.data.month}: ${money(r.incentive)} (${r.pct}% of target). It is added to your salary.`, '/#targets'); }); role('Accounts').forEach(x => tell(x, `Sales incentives for ${d.data.month} approved by ${u.name}: ${money(d.data.rows.reduce((a, r) => a + r.incentive, 0))}. They are in the salary sheet.`, '/#payroll')); } });
  function monthEnd(force) {
    const d = todayStr(); if (!force && (!on('targets') || d.slice(8) !== '01' || ist().getUTCHours() < 9 || !once('incentive:' + d))) return null;
    const m = force && /^\d{4}-\d{2}$/.test(force) ? force : addDays(d, -1).slice(0, 7), rows = progress(m).filter(r => r.target);
    if (!rows.length) return null;
    return ctx.drafts.add('incentive', m + ':' + Date.now(), { title: `Sales incentives ${m}: ${money(rows.reduce((a, r) => a + r.incentive, 0))}`, sub: rows.map(r => `${r.name} ${r.pct}% → ${money(r.incentive)}`).join(' · '), data: { month: m, rows } });
  }
  ctx.incentiveFor = (userId, month) => (db.prepare("SELECT amount FROM incentives WHERE user = ? AND month = ? AND status = 'Approved'").get(userId, month) || {}).amount || 0;
  app.post('/api/targets/close', auth, (req, res) => { const u = userById(req.user.id); if (!canSet(u)) return res.sendStatus(403); const id = monthEnd(String((req.body || {}).month || '')); res.json(id ? { ok: true, id } : { error: 'No targets set for that month' }); });

  /* ================= 12. Customer portal ================= */
  AG('portal', 'Customer portal', 'Each client gets a private link: orders, invoices, COAs, payments due, shipments, reorder', 'Auto (reorders go to the Marketing Head)', ['Portal']);
  db.exec('CREATE TABLE IF NOT EXISTS portal_links (token TEXT PRIMARY KEY, client TEXT, created INTEGER, expires INTEGER, by TEXT, seen INTEGER, reorders INTEGER DEFAULT 0, day TEXT)');
  const link = (file, days = 30) => { const t = crypto.randomBytes(18).toString('base64url'); db.prepare('INSERT INTO doc_links VALUES (?,?,?)').run(t, path.basename(file), Date.now() + days * 864e5); return '/d/' + t; };
  const invPdf = new Map();
  const portalOf = t => { const r = db.prepare('SELECT * FROM portal_links WHERE token = ?').get(String(t || '')); return r && r.expires > Date.now() ? r : null; };
  app.post('/api/portal/link', auth, (req, res) => {
    const u = userById(req.user.id), c = L('clients').find(x => x.name === (req.body || {}).client);
    if (!(isOwner(u) || ['Marketing Head', 'Sales Executive', 'Accounts'].includes(u.role))) return res.sendStatus(403);
    if (!c) return res.status(404).json({ error: 'Client not found' });
    const t = crypto.randomBytes(24).toString('base64url'); db.prepare('INSERT INTO portal_links (token, client, created, expires, by) VALUES (?,?,?,?,?)').run(t, c.name, Date.now(), Date.now() + 180 * 864e5, u.name);
    const url = (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`) + '/portal/' + t, k = contact(c.name);
    const text = `Dear ${k.person ? k.person.split(' ')[0] : c.name + ' team'}, here is your private ${coName(c.div)} page: your orders, invoices, test certificates (COA), payments due and shipments, and a button to reorder. ${url} (keep this link private)`;
    if ((req.body || {}).send !== false) { if (k.phone) ctx.queueWA({ phone: k.phone, name: c.name, kind: 'agent', text }); if (k.email) ctx.queueMail({ div: c.div, to: k.email, subject: `${coName(c.div)}: your orders and documents`, body: text }); }
    log('Portal', 'link sent', c.name, `by ${u.name}`); res.json({ ok: true, url });
  });
  app.get('/portal/:token', (req, res) => res.sendFile(path.join(__dirname, 'public', 'portal.html')));
  app.get('/api/portal/:token', async (req, res) => {
    const p = portalOf(req.params.token); if (!p) return res.status(404).json({ error: 'This link has expired. Ask us for a new one.' });
    db.prepare('UPDATE portal_links SET seen = ? WHERE token = ?').run(Date.now(), p.token);
    const name = p.client, c = L('clients').find(x => x.name === name) || {}, exp = !/india/i.test(c.country || 'India');
    const orders = L('orders').filter(o => o.client === name && !['Rejected', 'Cancelled'].includes(o.status)).sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 30);
    const wos = L('workorders').filter(w => w.client === name), ships = Object.fromEntries(db.prepare('SELECT * FROM shipments').all().map(s => [s.ord, s]));
    const base = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
    const invs = []; for (const v of L('invoices').filter(v => v.client === name && v.status !== 'Cancelled').slice(-20)) { let url = ''; try { if (ctx.makeDoc) { const k = v.id + ':' + v.total; if (!invPdf.has(k)) invPdf.set(k, (await ctx.makeDoc('invoice', v)).url); url = link(invPdf.get(k)); } } catch (e) { } invs.push({ id: v.id, date: v.date, total: money(v.total, v.currency), order: v.order, url }); }
    res.json({ client: name, company: coName(c.div), orders: orders.map(o => { const w = wos.filter(x => x.order === o.id), s = ships[o.id];
        return { id: o.id, date: o.date, product: exp && pOf(o.productId).alias ? pOf(o.productId).alias : pOf(o.productId).name, qty: o.qty, unit: o.unit, value: money(o.qty * o.rate, o.currency), status: o.status, poNo: o.poNo || '',
          batches: w.map(x => ({ id: x.id, stage: ((ctx.factory ? ctx.factory.flowOf(x) : [])[x.stage] || {}).name || '', expected: x.expected, dispatched: x.dispatchedOn || '', track: x.trackToken ? base + '/t/' + x.trackToken : '', coa: x.coaFile ? link(x.coaFile) : '' })),
          ship: s ? { stage: s.stage, number: s.number, carrier: s.carrier, eta: s.eta } : null }; }),
      invoices: invs, due: L('payments').filter(x => x.client === name && x.status === 'Pending').sort((a, b) => String(a.due).localeCompare(String(b.due))).map(x => ({ order: x.order, label: x.label, amount: money(x.amount, x.currency), due: x.due, late: x.due < todayStr() })),
      products: [...new Set(orders.map(o => o.productId))].map(id => ({ id, name: exp && pOf(id).alias ? pOf(id).alias : pOf(id).name, unit: pOf(id).unit, moq: pOf(id).moq })) });
  });
  app.post('/api/portal/:token/reorder', (req, res) => {
    const p = portalOf(req.params.token); if (!p) return res.status(404).json({ error: 'This link has expired.' });
    const b = req.body || {}, pr = pOf(b.product), qty = +b.qty; if (!pr.id || !(qty > 0)) return res.status(400).json({ error: 'Choose a product and quantity' });
    const day = todayStr(); if (p.day === day && p.reorders >= 5) return res.status(429).json({ error: 'Too many requests today. Please call us.' });
    db.prepare('UPDATE portal_links SET reorders = CASE WHEN day = ? THEN reorders + 1 ELSE 1 END, day = ? WHERE token = ?').run(day, day, p.token);
    const c = L('clients').find(x => x.name === p.client) || {}, k = contact(p.client), id = 'INQ-' + ctx.reserve('INQ', 1);
    const q = { id, div: pr.div || c.div, company: p.client, person: k.person, email: k.email, phone: k.phone, country: k.country, text: `Reorder from the customer portal: ${qty} ${pr.unit} ${pr.name}${b.note ? '. ' + String(b.note).slice(0, 300) : ''}${b.date ? '. Needed by ' + b.date : ''}`, productId: pr.id, qty, unit: pr.unit, status: 'New', date: day, source: 'Customer portal' };
    if (ctx.sales && ctx.sales.quoteText) { const qt = ctx.sales.quoteText(q, pr); q.status = 'Quote awaiting approval'; q.quoteDraft = { ch: k.email ? 'Mail' : 'WhatsApp', ...qt, email: k.email, phone: k.email ? '' : k.phone, by: 'Customer portal', byId: '', at: day }; }
    const list = getKV('inquiries', []); list.unshift(q); save('inquiries', list, 'customer portal');
    role('Marketing Head').forEach(x => tell(x, `Reorder from ${p.client} on their portal: ${qty} ${pr.unit} ${pr.name}. Quotation ${id} waits for your approval.`, '/#approvals'));
    log('Portal', 'reorder', id, `${p.client}: ${qty} ${pr.unit} ${pr.name}`);
    res.json({ ok: true, id });
  });

  /* ---------- Timers, pages ---------- */
  setInterval(() => { try { monthEnd(); } catch (e) { console.error('round7', e); } }, 30 * 60e3).unref();
  ctx.ensurePages && ctx.ensurePages({ gate: ['Purchase & Store', 'Production Head', 'HR', 'Company Login'], safety: ['Production Head', 'HR', 'Lab / R&D', 'Purchase & Store'], targets: ['Marketing Head', 'Sales Executive'] });
  return { pdfText, progress, monthEnd };
};
