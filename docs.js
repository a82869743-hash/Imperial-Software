/* Documents that go out with automatic mails and WhatsApp: quotation, purchase order, work order confirmation, COA and
   tax invoice, made as PDF on the server (pdfkit), plus each product's own documents (TDS, MSDS) uploaded on the
   Products page. Sending queues WhatsApp (one message per document) and one mail with every attachment; both wait in
   the outbox in test mode. Every send is noted on the record. */
const PDFDocument = require('pdfkit'), fs = require('fs'), path = require('path'), crypto = require('crypto');

module.exports = function docs(ctx) {
  const { app, db, auth, getKV, putKV, canWrite, userDivs, canSee, grp, UPLOADS } = ctx;
  const rs = n => 'Rs. ' + (Math.round((+n || 0) * 100) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const usd = n => 'USD ' + (+n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const amt = (n, cur) => cur === 'USD' ? usd(n) : rs(n);
  const istDate = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10);
  const nice = d => { const x = new Date(String(d || istDate()) + 'T00:00:00Z'); return isNaN(x) ? String(d || '') : x.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }); };
  function company(div) {
    const all = (getKV('settings', {}) || {}).companies || {}, own = all[div] || {}, base = div !== grp(div) ? all[grp(div)] || {} : {};
    const name = (getKV('divisions', []).find(d => d.id === div) || {}).name || 'Imperial Group';
    return { legal: own.legal || name, gstin: own.gstin || base.gstin || '', pan: own.pan || base.pan || '', addr: own.addr || base.addr || 'Baska, Halol, Panchmahal, Gujarat 389350',
      phone: own.phone || base.phone || '', email: own.email || base.email || '', bank: own.bank || base.bank || '', acc: own.acc || base.acc || '', ifsc: own.ifsc || base.ifsc || '' };
  }
  const logo = path.join(__dirname, 'public', 'icon-192.png');

  /* ---------- PDF building blocks ---------- */
  function pdf(build) {
    return new Promise((ok, bad) => {
      const d = new PDFDocument({ size: 'A4', margin: 46, info: { Producer: 'Imperial CRM' } }), parts = [];
      d.on('data', c => parts.push(c)); d.on('end', () => ok(Buffer.concat(parts))); d.on('error', bad);
      try { build(d); d.end(); } catch (e) { bad(e); }
    });
  }
  const BLUE = '#1f5fd1', INK = '#0f1b2d', MUTED = '#6b7a90', LINE = '#dfe6ef';
  function letterhead(d, co, title, ref, date) {
    if (fs.existsSync(logo)) d.image(logo, 46, 40, { width: 46 });
    d.fillColor(INK).font('Helvetica-Bold').fontSize(14).text(co.legal, 102, 44, { width: 280 });
    d.font('Helvetica').fontSize(8.5).fillColor(MUTED).text([co.addr, [co.gstin && 'GSTIN ' + co.gstin, co.pan && 'PAN ' + co.pan].filter(Boolean).join('  ·  '), [co.phone, co.email].filter(Boolean).join('  ·  ')].filter(Boolean).join('\n'), 102, 62, { width: 280 });
    d.font('Helvetica-Bold').fontSize(16).fillColor(BLUE).text(title, 360, 44, { width: 190, align: 'right' });
    d.font('Helvetica').fontSize(9).fillColor(INK).text(`${ref}\n${nice(date)}`, 360, 66, { width: 190, align: 'right' });
    d.moveTo(46, 112).lineTo(549, 112).strokeColor(LINE).lineWidth(1).stroke();
    d.y = 124; d.x = 46;
  }
  function block(d, label, text) {
    d.font('Helvetica-Bold').fontSize(8).fillColor(MUTED).text(label.toUpperCase(), 46, d.y, { characterSpacing: 0.6 });
    d.font('Helvetica').fontSize(10).fillColor(INK).text(text || '-', 46, d.y + 2, { width: 503 }); d.moveDown(0.8);
  }
  function table(d, cols, rows) {
    const x0 = 46, W = 503, ws = cols.map(c => c.w * W); let y = d.y + 4;
    d.rect(x0, y, W, 20).fill('#f1f5fb'); d.fillColor(MUTED).font('Helvetica-Bold').fontSize(8);
    let x = x0; cols.forEach((c, i) => { d.text(c.h.toUpperCase(), x + 6, y + 6, { width: ws[i] - 12, align: c.a || 'left' }); x += ws[i]; });
    y += 20; d.font('Helvetica').fontSize(9.5).fillColor(INK);
    rows.forEach(r => {
      const h = Math.max(20, ...r.map((v, i) => d.heightOfString(String(v ?? ''), { width: ws[i] - 12 }) + 10));
      if (y + h > 770) { d.addPage(); y = 50; }
      x = x0; r.forEach((v, i) => { d.text(String(v ?? ''), x + 6, y + 5, { width: ws[i] - 12, align: cols[i].a || 'left' }); x += ws[i]; });
      y += h; d.moveTo(x0, y).lineTo(x0 + W, y).strokeColor(LINE).lineWidth(0.6).stroke();
    });
    d.y = y + 10; d.x = 46;
  }
  function totals(d, lines) {
    lines.forEach(([k, v, bold]) => { d.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 9.5).fillColor(INK).text(k, 330, d.y, { width: 110, align: 'right', continued: false }); d.moveUp(); d.text(v, 445, d.y, { width: 104, align: 'right' }); d.moveDown(0.3); });
    d.moveDown(0.6); d.x = 46;
  }
  function sign(d, co, who = 'Authorised signatory') {
    if (d.y > 700) d.addPage();
    d.moveDown(2).font('Helvetica').fontSize(9).fillColor(MUTED).text(`For ${co.legal}`, 360, d.y, { width: 189, align: 'right' });
    d.moveDown(2.4).fillColor(INK).text(who, 360, d.y, { width: 189, align: 'right' });
    d.fontSize(7.5).fillColor(MUTED).text('This document was generated by the Imperial CRM.', 46, 790, { width: 503, align: 'center' });
  }

  /* ---------- The documents ---------- */
  const byId = (k, id, f = 'id') => (getKV(k, []) || []).find(x => x && x[f] === id);
  const prodOf = id => byId('products', id) || {};
  const terms = list => (list || []).map(t => `${t.pct}% ${t.days ? `within ${t.days} days` : 'advance'}`).join(', ');
  const payDefault = exp => { const pd = ((getKV('settings', {}) || {}).payDefaults || {})[exp ? 'export' : 'local'] || {}; return pd.terms || (exp ? [{ pct: 30, days: 0 }, { pct: 70, days: 45 }] : [{ pct: 50, days: 0 }, { pct: 50, days: 30 }]); };
  const BUILD = {
    quotation(q) {
      const p = prodOf(q.productId), co = company(q.div || p.div), exp = (q.country || 'India') !== 'India', name = exp && p.alias ? p.alias : p.name;
      const rate = exp ? p.usd : p.price, qty = +q.qty || p.moq || 0, cur = exp ? 'USD' : 'INR';
      return { name: `Quotation_${q.id}.pdf`, div: q.div || p.div, build: d => {
        letterhead(d, co, 'QUOTATION', `Ref ${q.id}`, istDate());
        block(d, 'To', `${q.company}${q.country ? '\n' + q.country : ''}${q.email ? '\n' + q.email : ''}`);
        table(d, [{ h: 'Product', w: 0.38 }, { h: 'Quantity', w: 0.16, a: 'right' }, { h: 'Rate', w: 0.2, a: 'right' }, { h: 'Amount', w: 0.26, a: 'right' }],
          [[name + (p.haz ? '\n(hazardous goods)' : ''), `${qty} ${p.unit}`, `${amt(rate, cur)} / ${p.unit}`, amt(qty * rate, cur)]]);
        block(d, 'Terms', [`Prices ${exp ? 'FOB Mundra, in US dollars' : 'Ex-works Halol, GST extra as applicable'}.`, `Minimum order: ${p.moq} ${p.unit}.`, `Payment: ${terms(payDefault(exp))}.`, 'Validity: 15 days from the date above.', 'Delivery: 10 to 15 days after the purchase order and advance.'].join('\n'));
        sign(d, co);
      } };
    },
    po(p) {
      const v = byId('vendors', p.vendor) || {}, i = byId('inventory', p.code, 'code') || {}, co = company(p.div), gst = 18, taxable = p.qty * p.rate;
      return { name: `PurchaseOrder_${p.id}.pdf`, div: p.div, build: d => {
        letterhead(d, co, 'PURCHASE ORDER', p.id, p.date);
        block(d, 'Vendor', [v.name, v.city, v.email, v.phone].filter(Boolean).join('\n'));
        table(d, [{ h: 'Code', w: 0.14 }, { h: 'Material', w: 0.36 }, { h: 'Quantity', w: 0.16, a: 'right' }, { h: 'Rate', w: 0.14, a: 'right' }, { h: 'Amount', w: 0.2, a: 'right' }],
          [[p.code, i.name || '', `${p.qty} ${p.unit}`, rs(p.rate), rs(taxable)]]);
        totals(d, [['Taxable', rs(taxable)], [`GST ${gst}%`, rs(taxable * gst / 100)], ['Total', rs(taxable * (1 + gst / 100)), true]]);
        block(d, 'Terms', [`Deliver to: ${co.addr}.`, p.promised ? `Delivery by ${nice(p.promised)}.` : 'Please confirm the delivery date.', 'Send the test certificate (COA) and invoice with the material, quoting this PO number.'].join('\n'));
        sign(d, co, p.approvedBy ? `Approved by ${p.approvedBy}` : 'Authorised signatory');
      } };
    },
    commercial(o) {
      const p = prodOf(o.productId), co = company(o.div), name = p.alias || p.name, cur = o.currency || 'USD', val = (+o.qty || 0) * (+o.rate || 0);
      return { name: `CommercialInvoice_${o.id}.pdf`, div: o.div, build: d => {
        letterhead(d, co, 'COMMERCIAL INVOICE', o.id, istDate());
        block(d, 'Buyer', `${o.client}${o.country ? '\n' + o.country : ''}${o.poNo ? '\nBuyer PO: ' + o.poNo : ''}`);
        block(d, 'Shipment', `Port of loading: Mundra, India · Country of origin: India${p.haz ? ' · Hazardous: see MSDS for UN number and class' : ''}`);
        table(d, [{ h: 'Description', w: 0.42 }, { h: 'Quantity', w: 0.18, a: 'right' }, { h: 'Rate', w: 0.18, a: 'right' }, { h: 'Amount', w: 0.22, a: 'right' }], [[name, `${o.qty} ${o.unit}`, amt(o.rate, cur), amt(val, cur)]]);
        totals(d, [['Total', amt(val, cur), true]]);
        block(d, 'Declaration', 'We declare that this invoice shows the actual price of the goods described and that all particulars are true and correct.');
        sign(d, co);
      } };
    },
    packing(o) {
      const p = prodOf(o.productId), co = company(o.div), name = p.alias || p.name, per = /kg|L/i.test(o.unit) ? 200 : 0, pk = per ? Math.ceil((+o.qty || 0) / per) : 0;
      const net = /kg/i.test(o.unit) ? +o.qty : /L/i.test(o.unit) ? Math.round((+o.qty || 0) * (+p.density || 1)) : 0;
      return { name: `PackingList_${o.id}.pdf`, div: o.div, build: d => {
        letterhead(d, co, 'PACKING LIST', o.id, istDate());
        block(d, 'Buyer', `${o.client}${o.country ? '\n' + o.country : ''}`);
        table(d, [{ h: 'Description', w: 0.36 }, { h: 'Packages', w: 0.2, a: 'right' }, { h: 'Quantity', w: 0.2, a: 'right' }, { h: 'Net weight', w: 0.24, a: 'right' }],
          [[name, pk ? `${pk} × 200 ${/L/i.test(o.unit) ? 'L' : 'kg'} HDPE drums` : '-', `${o.qty} ${o.unit}`, net ? `${net.toLocaleString('en-IN')} kg` : '-']]);
        block(d, 'Marks', `${o.client} / ${o.id} / Made in India${p.haz ? ' / HAZ labels as per MSDS' : ''}`);
        block(d, 'Note', 'Gross weight and final package count are confirmed at loading.');
        sign(d, co);
      } };
    },
    certificate(c) {
      const co = company(c.div || 'CHEM');
      return { name: `Certificate_${String(c.name).replace(/[^\w]+/g, '_')}.pdf`, div: c.div || 'CHEM', build: d => {
        letterhead(d, co, 'CERTIFICATE', c.id, istDate());
        d.moveDown(3).font('Helvetica').fontSize(12).fillColor(MUTED).text('This is to certify that', 46, d.y, { width: 503, align: 'center' });
        d.moveDown(0.6).font('Helvetica-Bold').fontSize(26).fillColor(INK).text(c.name, { width: 503, align: 'center' });
        d.moveDown(0.6).font('Helvetica').fontSize(12).fillColor(INK).text(`has completed the ${c.role} training programme at ${co.legal}.`, { width: 503, align: 'center' });
        d.moveDown(2); block(d, 'Courses completed', (c.courses || []).join(', ') || '-');
        block(d, 'Average test score', `${c.avg}%`);
        block(d, 'Approved by', `${c.by}, ${nice(istDate())}`);
      } };
    },
    wo(w) {
      const o = byId('orders', w.order) || {}, p = prodOf(w.productId), co = company(w.div), name = w.export && p.alias ? p.alias : p.name;
      return { name: `OrderConfirmation_${w.order || w.id}.pdf`, div: w.div, build: d => {
        letterhead(d, co, 'ORDER CONFIRMATION', w.order || w.id, istDate());
        block(d, 'To', w.client);
        table(d, [{ h: 'Product', w: 0.44 }, { h: 'Quantity', w: 0.2, a: 'right' }, { h: 'Your PO', w: 0.36 }], [[name, `${w.qty} ${w.unit}`, o.poNo || '-']]);
        block(d, 'Details', [`Transport: ${w.transport || 'to be confirmed'}`, `Labelling: ${w.labelling || 'to be confirmed'}`, `Classification: ${w.haz ? 'Hazardous' : 'Non-hazardous'}`, `Expected dispatch: ${nice(w.expected)}`, `Payment: ${terms(o.terms)}`].join('\n'));
        if (w.trackToken) block(d, 'Track your order', `${ctx.PUBLIC_BASE || ''}/track/${w.trackToken}`);
        sign(d, co);
      } };
    },
    coa(w) {
      const p = prodOf(w.productId), co = company(w.div), name = w.export && p.alias ? p.alias : p.name;
      return { name: `COA_${w.batchNo || w.id}.pdf`.replace(/[\\/]/g, '-'), div: w.div, build: d => {
        letterhead(d, co, 'CERTIFICATE OF ANALYSIS', `Batch ${w.batchNo || w.id}`, w.dispatchedOn || istDate());
        table(d, [{ h: 'Product', w: 0.4 }, { h: 'Batch', w: 0.3 }, { h: 'Quantity', w: 0.3, a: 'right' }], [[name, w.batchNo || w.id, `${w.qty} ${w.unit}`]]);
        block(d, 'Customer', w.client);
        table(d, [{ h: 'Test', w: 0.6 }, { h: 'Result', w: 0.4 }], (w.qc || []).map(r => { const s = String(r).replace(/\s*\([^)]*\)\s*$/, ''), m = s.match(/^(.*?)[\s:]+([\d.]+.*)$/); return m ? [m[1], m[2]] : [s, 'As recorded']; }).concat((w.qc || []).length ? [] : [['Appearance', 'Conforms']]));
        block(d, 'Conclusion', 'The batch conforms to the agreed specification.');
        sign(d, co, 'Quality control');
      } };
    },
    // Messages without their own PDF: the text plus any chosen documents (and, for a payment reminder, the order's invoice).
    intro: q => ({ name: null, div: q.div }), update: w => ({ name: null, div: w.div }), payment: p => ({ name: null, div: p.div }),
    invoice(v) {
      const co = company(v.div), tax = (v.cgst || 0) + (v.sgst || 0) + (v.igst || 0);
      return { name: `Invoice_${v.id}.pdf`.replace(/[\\/]/g, '-'), div: v.div, build: d => {
        letterhead(d, co, v.export ? 'EXPORT INVOICE' : 'TAX INVOICE', v.id, v.date);
        block(d, 'Bill to', [v.client, v.addr, v.gstin && 'GSTIN ' + v.gstin, v.state && 'Place of supply: ' + v.state].filter(Boolean).join('\n'));
        table(d, [{ h: 'Description', w: 0.36 }, { h: 'HSN', w: 0.12 }, { h: 'Quantity', w: 0.16, a: 'right' }, { h: 'Rate', w: 0.16, a: 'right' }, { h: 'Taxable', w: 0.2, a: 'right' }],
          [[v.desc, v.hsn, `${v.qty} ${v.unit}`, amt(v.rate, v.currency), amt(v.taxable, v.currency)]]);
        totals(d, [['Taxable', amt(v.taxable, v.currency)], ...(v.cgst ? [[`CGST ${v.gstPct / 2}%`, amt(v.cgst, v.currency)], [`SGST ${v.gstPct / 2}%`, amt(v.sgst, v.currency)]] : []), ...(v.igst ? [[`IGST ${v.gstPct}%`, amt(v.igst, v.currency)]] : []), ...(tax ? [] : [['GST', v.lut ? 'Nil (LUT)' : amt(0, v.currency)]]), ['Total', amt(v.total, v.currency), true]]);
        block(d, 'Details', [v.order && `Order ${v.order}`, v.wo && `Work order ${v.wo}`, v.vehicle && `Vehicle ${v.vehicle}`, v.eway && `E-way bill ${v.eway}`, ((v.einv || {}).irn || v.irn) && `IRN ${(v.einv || {}).irn || v.irn}`].filter(Boolean).join('\n'));
        if (co.bank) block(d, 'Bank', `${co.bank} · A/c ${co.acc} · IFSC ${co.ifsc}`);
        sign(d, co);
      } };
    }
  };
  // Which data, and who may make it.
  const SRC = { quotation: ['inquiries', 'inquiries'], intro: ['inquiries', 'inquiries'], po: ['pos', 'pos'], wo: ['workorders', 'workorders'], update: ['workorders', 'workorders'], coa: ['workorders', 'workorders'], invoice: ['invoices', 'invoices'], payment: ['payments', 'payments'] };
  function load(user, kind, id) {
    const s = SRC[kind]; if (!s) return { error: 'Unknown document' };
    const rec = byId(s[0], id); if (!rec) return { error: 'Record not found' };
    if (!canWrite(user, s[1])) return { error: 'This login cannot send this document' };
    if (userDivs(user).length && rec.div && !canSee(userDivs(user), s[0], rec.div)) return { error: 'Not your company' };
    return { rec, doc: BUILD[kind](rec) };
  }
  async function save(doc) {
    const buf = await pdf(doc.build), file = crypto.randomBytes(16).toString('hex') + '.pdf';
    fs.writeFileSync(path.join(UPLOADS, file), buf);
    return { url: '/files/' + file, name: doc.name, size: buf.length };
  }
  app.get('/api/doc/:kind/:id', auth, async (req, res) => {
    const r = load(req.user, req.params.kind, decodeURIComponent(req.params.id)); if (r.error) return res.status(400).json({ error: r.error });
    try { const buf = await pdf(r.doc.build); res.set('Content-Type', 'application/pdf').set('Content-Disposition', `inline; filename="${r.doc.name}"`).send(buf); } catch (e) { res.status(500).json({ error: 'Could not make the PDF: ' + e.message }); }
  });
  const MSG = {
    quotation: (r, co) => `Dear ${r.company}, thank you for your inquiry. Please find our quotation ${r.id} attached${''}. We look forward to your order. Regards, ${co.legal}`,
    po: (r, co) => `Dear sir/madam, please find purchase order ${r.id} from ${co.legal} attached. Kindly confirm the delivery date. Regards, ${co.legal}`,
    wo: (r, co) => `Dear ${r.client}, we confirm your order ${r.order}. The confirmation is attached.${r.trackToken ? ' Track it live: ' + (ctx.PUBLIC_BASE || '') + '/track/' + r.trackToken : ''} Regards, ${co.legal}`,
    coa: (r, co) => `Dear ${r.client}, please find the certificate of analysis for batch ${r.batchNo || r.id} attached. Regards, ${co.legal}`,
    invoice: (r, co) => `Dear ${r.client}, please find invoice ${r.id} dated ${r.date} attached. Regards, ${co.legal}`,
    intro: (r, co) => `Dear ${r.company}, thank you for reaching out. Regards, ${co.legal}`,
    update: (r, co) => `Dear ${r.client}, an update on your order ${r.order}. Regards, ${co.legal}`,
    payment: (r, co) => `Dear ${r.client}, a gentle reminder that ${r.label} of ${amt(r.amount, r.currency)} for order ${r.order} was due on ${nice(r.due)}. Kindly arrange the payment. Regards, ${co.legal}`
  };
  // Send: generated document + chosen product documents, on WhatsApp and/or mail. extra: [{name, url}] of product documents.
  app.post('/api/send-doc', auth, async (req, res) => {
    const b = req.body || {}, r = load(req.user, b.kind, b.id); if (r.error) return res.status(400).json({ error: r.error });
    const phone = String(b.phone || '').trim(), email = String(b.email || '').trim();
    if (!phone && !email) return res.status(400).json({ error: 'Enter a WhatsApp number or an email' });
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'The email looks wrong' });
    try {
      ctx.PUBLIC_BASE = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
      const co = company(r.doc.div), made = r.doc.name ? [await save(r.doc)] : [];
      if (b.kind === 'payment') { const inv = (getKV('invoices', []) || []).filter(v => v.order === r.rec.order && v.status !== 'Cancelled').pop(); if (inv) made.push(await save(BUILD.invoice(inv))); }
      const main = made[0];
      const extra = (Array.isArray(b.extra) ? b.extra : []).filter(x => x && /^\/files\/[a-f0-9]{32}\.pdf$/.test(x.url)).slice(0, 6).map(x => ({ url: x.url, name: String(x.name || 'Document').replace(/[^\w .-]/g, '').slice(0, 60) + '.pdf' }));
      const files = [...made, ...extra], text = String(b.message || '').trim().slice(0, 900) || MSG[b.kind](r.rec, co);
      const link = f => { const t = crypto.randomBytes(18).toString('base64url'); db.prepare('INSERT INTO doc_links VALUES (?,?,?)').run(t, f.url.split('/').pop(), Date.now() + 30 * 864e5); return ctx.PUBLIC_BASE + '/d/' + t; };
      if (phone) files.forEach((f, i) => ctx.queueWA({ phone, name: r.rec.client || r.rec.company || '', kind: 'doc_' + b.kind, text: i ? f.name : text, doc: link(f) }));
      const subj = String(b.subject || '').trim().slice(0, 200) || `${co.legal}: ${b.kind === 'payment' ? 'Payment reminder for order ' + r.rec.order : main ? main.name.replace(/_/g, ' ').replace(/\.pdf$/, '') : { intro: 'Introduction', update: 'Order update' }[b.kind] || 'Message'}`;
      if (phone && !files.length) ctx.queueWA({ phone, name: r.rec.client || r.rec.company || '', kind: 'msg_' + b.kind, text });
      if (email) ctx.queueMail({ div: r.doc.div, to: email, subject: subj, body: text, attach: JSON.stringify(files.map(f => ({ p: f.url, n: f.name }))) });
      // Note it on the record, for traceability.
      const [key] = SRC[b.kind], list = getKV(key, []), rec = list.find(x => x.id === b.id);
      if (rec) { rec.sentDocs = rec.sentDocs || []; rec.sentDocs.push({ kind: b.kind, file: main ? main.url : '', extra: extra.map(x => x.name), to: [phone, email].filter(Boolean).join(', '), by: req.user.name, at: new Date().toISOString() }); putKV(key, list, req.user.id); }
      res.json({ ok: true, file: main ? main.url : '', wa: !!phone, mail: !!email });
    } catch (e) { res.status(500).json({ error: 'Could not send: ' + e.message }); }
  });
  ctx.makeDoc = async (kind, rec) => save(BUILD[kind](rec));

  /* A purchase order that becomes "Ordered" goes to the vendor at once with its PDF (mail and/or WhatsApp on the vendor).
     Without vendor contact details, the store team is told to add them. */
  ctx.afterSaveHooks = ctx.afterSaveHooks || [];
  ctx.afterSaveHooks.push(async (key, before, after) => {
    if (key !== 'pos' || !Array.isArray(after) || !Array.isArray(before)) return;
    const old = new Map(before.map(p => [p && p.id, p]));
    for (const p of after) {
      if (!p || p.status !== 'Ordered' || (old.get(p.id) || {}).status === 'Ordered' || p.sentToVendor) continue;
      const v = byId('vendors', p.vendor) || {};
      if (!v.email && !v.phone) { ctx.alert && ctx.alert({ key: 'po-nocontact:' + p.id, type: 'approval', msg: 'po_no_contact', vars: { id: p.id, vendor: v.name || p.vendor }, to: ctx.recipients({ module: 'procurement', div: p.div, key: 'pos' }), link: '/#records' }); continue; }
      try {
        ctx.PUBLIC_BASE = ctx.PUBLIC_BASE || process.env.PUBLIC_URL || '';
        const f = await save(BUILD.po(p)), co = company(p.div), text = MSG.po(p, co);
        if (v.phone) { const t = crypto.randomBytes(18).toString('base64url'); db.prepare('INSERT INTO doc_links VALUES (?,?,?)').run(t, f.url.split('/').pop(), Date.now() + 30 * 864e5); ctx.queueWA({ phone: v.phone, name: v.name, kind: 'doc_po', text, doc: (ctx.PUBLIC_BASE || '') + '/d/' + t }); }
        if (v.email) ctx.queueMail({ div: p.div, to: v.email, subject: `${co.legal}: Purchase order ${p.id}`, body: text, attach: JSON.stringify([{ p: f.url, n: f.name }]) });
        const list = getKV('pos', []), rec = list.find(x => x.id === p.id);
        if (rec) { rec.sentToVendor = new Date().toISOString(); rec.sentDocs = [...(rec.sentDocs || []), { kind: 'po', file: f.url, to: [v.phone, v.email].filter(Boolean).join(', '), by: 'automatic', at: rec.sentToVendor }]; putKV('pos', list, 'server'); }
      } catch (e) { console.error('PO auto-send', p.id, e.message); }
    }
  });
  return { BUILD, pdf };
};
