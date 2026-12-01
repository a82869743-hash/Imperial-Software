/* Tally sync. The CRM runs online; Tally runs on an office computer. A small connector on that computer
   (tally-connector/connector.js) asks the CRM for new vouchers, posts them to Tally's own XML link
   (http://localhost:9000) and reports back. Sales invoices become Sales vouchers, payments received become
   Receipt vouchers. Party ledgers are created in Tally when missing. A Tally XML file can also be downloaded
   and imported by hand. */
module.exports = function tally(ctx) {
  const { app, db, auth, getKV, canWrite, userDivs, canSee } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS tally_sync (key TEXT PRIMARY KEY, status TEXT, at INTEGER, error TEXT);
    CREATE TABLE IF NOT EXISTS tally_seen (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER, host TEXT);`);

  const x = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  const amt = n => (Math.round(n * 100) / 100).toFixed(2);
  const ymd = d => String(d || '').replace(/-/g, '');
  const cfg = () => {
    const t = (getKV('settings', {}) || {}).tally || {};
    return { sales: t.sales || 'Sales', exportSales: t.exportSales || 'Export Sales', cgst: t.cgst || 'CGST', sgst: t.sgst || 'SGST', igst: t.igst || 'IGST', round: t.round || 'Round Off',
      bank: t.bank || 'Bank Account', debtors: t.debtors || 'Sundry Debtors', company: t.company || {}, usd: (getKV('settings', {}) || {}).usd || 84 };
  };
  const coName = (div, c) => c.company[div] || ((getKV('settings', {}).companies || {})[div] || {}).legal || (getKV('divisions', []).find(d => d.id === div) || {}).name || '';
  const envelope = (company, body, report = 'Vouchers') => `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>${report}</REPORTNAME>`
    + `${company ? `<STATICVARIABLES><SVCURRENTCOMPANY>${x(company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : ''}</REQUESTDESC><REQUESTDATA>${body}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;

  function partyLedger(name, v, c) {
    return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${x(name)}" ACTION="Create"><NAME.LIST><NAME>${x(name)}</NAME></NAME.LIST><PARENT>${x(c.debtors)}</PARENT>`
      + `<ISBILLWISEON>Yes</ISBILLWISEON>${v.gstin ? `<PARTYGSTIN>${x(v.gstin)}</PARTYGSTIN><GSTREGISTRATIONTYPE>Regular</GSTREGISTRATIONTYPE>` : '<GSTREGISTRATIONTYPE>Unregistered</GSTREGISTRATIONTYPE>'}`
      + `${v.state ? `<LEDSTATENAME>${x(String(v.state).replace(/^\d+\s*/, ''))}</LEDSTATENAME>` : ''}${v.addr ? `<ADDRESS.LIST><ADDRESS>${x(v.addr)}</ADDRESS></ADDRESS.LIST>` : ''}</LEDGER></TALLYMESSAGE>`;
  }
  const entry = (ledger, amount, extra = '') => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${x(ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${amount < 0 ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${amt(amount)}</AMOUNT>${extra}</ALLLEDGERENTRIES.LIST>`;
  // Tally: debits are negative, credits positive. A voucher must add up to zero.
  function salesVoucher(v, c) {
    const rate = v.currency === 'USD' ? c.usd : 1, inr = n => (+n || 0) * rate;
    const taxable = inr(v.taxable), cg = inr(v.cgst), sg = inr(v.sgst), ig = inr(v.igst), total = Math.round(inr(v.total));
    const round = total - (taxable + cg + sg + ig);
    const lines = [entry(v.client, -total, `<BILLALLOCATIONS.LIST><NAME>${x(v.id)}</NAME><BILLTYPE>New Ref</BILLTYPE><AMOUNT>${amt(-total)}</AMOUNT></BILLALLOCATIONS.LIST>`),
      entry(v.export ? c.exportSales : c.sales, taxable), cg && entry(c.cgst, cg), sg && entry(c.sgst, sg), ig && entry(c.igst, ig), Math.abs(round) >= 0.01 && entry(c.round, round)].filter(Boolean).join('');
    const narr = `${v.desc || ''} ${v.qty} ${v.unit} @ ${v.rate} ${v.currency}${v.currency === 'USD' ? ` (at ₹${c.usd}/USD)` : ''}. WO ${v.wo || ''}${v.irn ? '. IRN ' + v.irn : ''}`;
    return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="Sales" ACTION="Create" OBJVIEW="Accounting Voucher View"><DATE>${ymd(v.date)}</DATE><VOUCHERTYPENAME>Sales</VOUCHERTYPENAME>`
      + `<VOUCHERNUMBER>${x(v.id)}</VOUCHERNUMBER><PARTYLEDGERNAME>${x(v.client)}</PARTYLEDGERNAME><REFERENCE>${x(v.order || '')}</REFERENCE><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>`
      + `<NARRATION>${x(narr.trim())}</NARRATION>${lines}</VOUCHER></TALLYMESSAGE>`;
  }
  function receiptVoucher(p, c) {
    const a = Math.round((p.currency === 'USD' ? c.usd : 1) * p.amount);
    return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="Receipt" ACTION="Create" OBJVIEW="Accounting Voucher View"><DATE>${ymd(p.paidOn || p.due)}</DATE><VOUCHERTYPENAME>Receipt</VOUCHERTYPENAME>`
      + `<PARTYLEDGERNAME>${x(p.client)}</PARTYLEDGERNAME><PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW><NARRATION>${x(`${p.label || 'Payment'} for ${p.order}`)}</NARRATION>`
      + entry(p.client, a, `<BILLALLOCATIONS.LIST><NAME>${x(p.order)}</NAME><BILLTYPE>On Account</BILLTYPE><AMOUNT>${amt(a)}</AMOUNT></BILLALLOCATIONS.LIST>`) + entry(c.bank, -a) + `</VOUCHER></TALLYMESSAGE>`;
  }
  // Everything not yet in Tally (or that failed), oldest first.
  function pending(divFilter) {
    const c = cfg(), done = new Set(db.prepare("SELECT key FROM tally_sync WHERE status = 'done'").all().map(r => r.key)), out = [];
    getKV('invoices', []).filter(v => v && v.status !== 'Cancelled' && (!divFilter || divFilter(v.div))).forEach(v => {
      const key = 'INV:' + v.id; if (done.has(key)) return;
      if (ctx.tallyHold && ctx.tallyHold(key, v, 'invoice')) return; // unusual: waits for Accounts
      out.push({ key, kind: 'Sales invoice', ref: v.id, date: v.date, company: coName(v.div, c), ledger: envelope(coName(v.div, c), partyLedger(v.client, v, c), 'All Masters'), xml: envelope(coName(v.div, c), salesVoucher(v, c)) });
    });
    getKV('payments', []).filter(p => p && p.status === 'Received' && (!divFilter || divFilter(p.div))).forEach(p => {
      const key = 'RCPT:' + p.id; if (done.has(key)) return;
      if (ctx.tallyHold && ctx.tallyHold(key, p, 'receipt')) return;
      out.push({ key, kind: 'Payment received', ref: `${p.order} ${p.label || ''}`.trim(), date: p.paidOn || p.due, company: coName(p.div, c), ledger: envelope(coName(p.div, c), partyLedger(p.client, { state: '' }, c), 'All Masters'), xml: envelope(coName(p.div, c), receiptVoucher(p, c)) });
    });
    return out.sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }

  /* Connector endpoints, protected by TALLY_KEY. */
  const keyOk = req => process.env.TALLY_KEY && req.get('X-Tally-Key') === process.env.TALLY_KEY;
  app.get('/api/tally/pending', (req, res) => {
    if (!keyOk(req)) return res.status(401).json({ error: 'Wrong or missing X-Tally-Key' });
    db.prepare('INSERT INTO tally_seen VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET at = excluded.at, host = excluded.host').run(Date.now(), String(req.get('X-Tally-Host') || req.ip).slice(0, 80));
    res.json({ vouchers: pending().slice(0, 50) });
  });
  app.post('/api/tally/result', (req, res) => {
    if (!keyOk(req)) return res.status(401).json({ error: 'Wrong or missing X-Tally-Key' });
    (req.body.results || []).forEach(r => { if (/^(INV|RCPT):/.test(r.key)) db.prepare('INSERT INTO tally_sync VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET status = excluded.status, at = excluded.at, error = excluded.error').run(r.key, r.ok ? 'done' : 'error', Date.now(), r.ok ? '' : String(r.error || 'Tally error').slice(0, 300)); });
    res.json({ ok: true });
  });

  /* For staff: status, manual XML download, and marking as entered by hand. */
  const staffOk = req => canWrite(req.user, 'invoices');
  const mineDiv = req => d => !userDivs(req.user).length || canSee(userDivs(req.user), 'invoices', d);
  app.get('/api/tally/status', auth, (req, res) => {
    if (!staffOk(req)) return res.status(403).json({ error: 'No access' });
    const seen = db.prepare('SELECT * FROM tally_seen WHERE id = 1').get();
    res.json({ configured: !!process.env.TALLY_KEY, lastSeen: seen ? seen.at : null, host: seen ? seen.host : '', sync: Object.fromEntries(db.prepare('SELECT * FROM tally_sync').all().map(r => [r.key, { status: r.status, error: r.error, at: r.at }])), pending: pending(mineDiv(req)).length });
  });
  app.get('/api/tally/xml', auth, (req, res) => {
    if (!staffOk(req)) return res.status(403).json({ error: 'No access' });
    const from = String(req.query.from || '0000'), to = String(req.query.to || '9999'), div = String(req.query.div || '');
    const list = pending(d => mineDiv(req)(d) && (!div || div === 'all' || d === div)).filter(v => String(v.date) >= from && String(v.date) <= to);
    const c = cfg(), byCo = {};
    list.forEach(v => (byCo[v.company] = byCo[v.company] || []).push(v));
    const strip = s => s.replace(/^[\s\S]*?<REQUESTDATA>/, '').replace(/<\/REQUESTDATA>[\s\S]*$/, '');
    const parts = Object.entries(byCo).map(([co, l]) => envelope(co, l.map(v => strip(v.ledger)).join(''), 'All Masters') + '\n' + envelope(co, l.map(v => strip(v.xml)).join('')));
    res.set('Content-Type', 'application/xml; charset=utf-8').set('Content-Disposition', `attachment; filename="imperial-tally-${from}-${to}.xml"`);
    res.send('<?xml version="1.0" encoding="UTF-8"?>\n<!-- Import in Tally: Gateway of Tally > Import > Masters (first block per company), then Import > Transactions. -->\n' + parts.join('\n'));
    void c;
  });
  app.post('/api/tally/mark', auth, (req, res) => {
    if (!staffOk(req)) return res.status(403).json({ error: 'No access' });
    const keys = (req.body.keys || []).filter(k => /^(INV|RCPT):/.test(k));
    keys.forEach(k => db.prepare("INSERT INTO tally_sync VALUES (?, 'done', ?, 'Entered by hand') ON CONFLICT(key) DO UPDATE SET status = 'done', at = excluded.at, error = 'Entered by hand'").run(k, Date.now()));
    res.json({ ok: true, n: keys.length });
  });
  return { pending, salesVoucher };
};
