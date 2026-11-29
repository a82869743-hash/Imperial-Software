/* Leads from IndiaMART and TradeIndia, through their official APIs for paid members.
   IndiaMART:  INDIAMART_KEY (Lead Manager → CRM API key in the seller panel). The API allows one call every 5 minutes.
   TradeIndia: TRADEINDIA_USERID, TRADEINDIA_PROFILEID, TRADEINDIA_KEY (My Inquiry API in the TradeIndia seller panel).
   New inquiries become leads (no duplicates), the company is guessed from the product, and marketing is alerted. */
module.exports = function leadsync(ctx) {
  const { app, db, auth, getKV, putKV, canWrite } = ctx;
  db.exec('CREATE TABLE IF NOT EXISTS lead_sources (src TEXT PRIMARY KEY, last INTEGER, last_ok INTEGER, error TEXT, added INTEGER)');
  const ON = { IndiaMART: !!process.env.INDIAMART_KEY, TradeIndia: !!(process.env.TRADEINDIA_USERID && process.env.TRADEINDIA_PROFILEID && process.env.TRADEINDIA_KEY) };
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const ist = t => new Date(t + 5.5 * 36e5);
  const imDate = t => { const d = ist(t); return `${String(d.getUTCDate()).padStart(2, '0')}-${MON[d.getUTCMonth()]}-${d.getUTCFullYear()}${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}:00`; };
  const ymd = t => ist(t).toISOString().slice(0, 10);

  async function fetchIndiaMART(since) {
    const url = `${process.env.INDIAMART_API || 'https://mapi.indiamart.com/wservce/crm/crmListing/v2/'}?glusr_crm_key=${encodeURIComponent(process.env.INDIAMART_KEY)}&start_time=${imDate(since)}&end_time=${imDate(Date.now())}`;
    const d = await (await fetch(url)).json();
    if (d.STATUS && d.STATUS !== 'SUCCESS') throw new Error(d.MESSAGE || 'IndiaMART: ' + d.STATUS);
    return (d.RESPONSE || []).map(x => ({ ref: 'IM-' + x.UNIQUE_QUERY_ID, company: x.SENDER_COMPANY || x.SENDER_NAME, person: x.SENDER_NAME, phone: x.SENDER_MOBILE, email: x.SENDER_EMAIL,
      city: x.SENDER_CITY, state: x.SENDER_STATE, country: x.SENDER_COUNTRY_ISO === 'IN' ? 'India' : x.SENDER_COUNTRY_ISO || 'India', need: [x.QUERY_PRODUCT_NAME, x.QUERY_MESSAGE].filter(Boolean).join(': ').slice(0, 500), source: 'IndiaMART' }));
  }
  async function fetchTradeIndia(since) {
    const q = new URLSearchParams({ userid: process.env.TRADEINDIA_USERID, profile_id: process.env.TRADEINDIA_PROFILEID, key: process.env.TRADEINDIA_KEY, from_date: ymd(since), to_date: ymd(Date.now()) });
    const d = await (await fetch('https://www.tradeindia.com/utils/my_inquiry.html?' + q)).json();
    if (!Array.isArray(d)) throw new Error((d && (d.error || d.message)) || 'TradeIndia: unexpected answer');
    return d.map(x => ({ ref: 'TI-' + (x.rfi_id || x.inquiry_id), company: x.sender_co || x.sender_name, person: x.sender_name, phone: x.sender_mobile, email: x.sender_email,
      city: x.sender_city, state: x.sender_state, country: x.sender_country || 'India', need: [x.product_name, x.subject, x.message].filter(Boolean).join(': ').slice(0, 500), source: 'TradeIndia' }));
  }
  // Pick the company from the product asked about; otherwise the default company in Settings (or the first one).
  function companyFor(text) {
    const t = String(text || '').toLowerCase(), prods = getKV('products', []);
    const p = prods.find(x => x.name && t.includes(x.name.toLowerCase())) || prods.find(x => x.name && x.name.toLowerCase().split(/\s+/).filter(w => w.length > 4).some(w => t.includes(w)));
    return (p && p.div) || ((getKV('settings', {}) || {}).leadDefaultDiv) || (getKV('divisions', [])[0] || {}).id || '';
  }
  async function run(src) {
    const row = db.prepare('SELECT * FROM lead_sources WHERE src = ?').get(src) || {};
    if (src === 'IndiaMART' && row.last && Date.now() - row.last < 5 * 60e3) return { src, skipped: 'IndiaMART allows one check every 5 minutes' };
    const since = Math.max(row.last_ok || 0, Date.now() - 7 * 864e5);
    db.prepare('INSERT INTO lead_sources (src, last) VALUES (?, ?) ON CONFLICT(src) DO UPDATE SET last = excluded.last').run(src, Date.now());
    try {
      const got = src === 'IndiaMART' ? await fetchIndiaMART(since) : await fetchTradeIndia(since);
      const leads = getKV('leads', []), have = new Set(leads.map(l => l.ref).filter(Boolean)), fresh = got.filter(g => g.ref && !have.has(g.ref));
      if (fresh.length) {
        const from = ctx.reserve('L', fresh.length);
        fresh.forEach((g, i) => leads.unshift({ id: 'L-' + (from + i), ref: g.ref, div: companyFor(g.need), company: g.company || g.person || 'Unknown', person: g.person || '', phone: g.phone || '', email: g.email || '',
          country: g.country, city: g.city, source: g.source, need: g.need, status: 'New', owner: '', date: ymd(Date.now()) }));
        putKV('leads', leads, 'server');
        ctx.alert({ type: 'order', msg: 'leads_new', vars: { n: fresh.length, src }, to: ctx.recipients({ module: 'leads' }), link: '/#leads' });
      }
      db.prepare('UPDATE lead_sources SET last_ok = ?, error = NULL, added = ? WHERE src = ?').run(Date.now(), fresh.length, src);
      return { src, added: fresh.length, seen: got.length };
    } catch (e) { db.prepare('UPDATE lead_sources SET error = ? WHERE src = ?').run(String(e.message).slice(0, 200), src); return { src, error: e.message }; }
  }
  const runAll = async () => { const out = []; for (const s of Object.keys(ON).filter(s => ON[s])) out.push(await run(s)); return out; };
  setInterval(() => runAll().catch(() => { }), 10 * 60e3).unref();
  setTimeout(() => runAll().catch(() => { }), 30e3).unref();

  app.get('/api/leads/sources', auth, (req, res) => res.json(Object.entries(ON).map(([src, on]) => ({ src, on, ...(db.prepare('SELECT last, last_ok, error, added FROM lead_sources WHERE src = ?').get(src) || {}) }))));
  app.post('/api/leads/fetch', auth, async (req, res) => {
    if (!canWrite(req.user, 'leads')) return res.status(403).json({ error: 'This login cannot add leads' });
    if (!ON.IndiaMART && !ON.TradeIndia) return res.status(400).json({ error: 'IndiaMART and TradeIndia are not connected yet. Add their API keys on the server (see DEPLOY.md).' });
    res.json({ results: await runAll() });
  });
  return { runAll, companyFor };
};
