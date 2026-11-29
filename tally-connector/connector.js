#!/usr/bin/env node
/* Imperial CRM → Tally connector. Runs on the computer where Tally Prime is open.
   Every minute it asks the CRM for new sales invoices and payments, sends them to Tally's XML link
   (Tally: F1 Help > Settings > Connectivity > "TallyPrime acts as" Server, port 9000) and tells the CRM
   which went in. Needs Node.js 18 or newer. No other installs.

   Settings (environment variables or a file named connector.env next to this file):
     ERP_URL    https://erp.imperialagro.in      the CRM address
     TALLY_KEY  the same long secret as TALLY_KEY in the CRM's .env
     TALLY_URL  http://localhost:9000            Tally's XML link (default)
     INTERVAL   60                               seconds between checks
   Run once to test:  node connector.js --once */
const fs = require('fs'), path = require('path');
const envFile = path.join(__dirname, 'connector.env');
if (fs.existsSync(envFile)) fs.readFileSync(envFile, 'utf8').split(/\r?\n/).forEach(l => { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2]; });
const ERP = (process.env.ERP_URL || '').replace(/\/$/, ''), KEY = process.env.TALLY_KEY, TALLY = process.env.TALLY_URL || 'http://localhost:9000';
const EVERY = Math.max(15, +process.env.INTERVAL || 60) * 1000, ONCE = process.argv.includes('--once');
if (!ERP || !KEY) { console.error('Set ERP_URL and TALLY_KEY (in connector.env or the environment).'); process.exit(1); }

// Vouchers Tally accepted but the CRM has not heard about yet (e.g. internet dropped): never send twice.
const doneFile = path.join(__dirname, 'sent.json');
const sent = new Set(fs.existsSync(doneFile) ? JSON.parse(fs.readFileSync(doneFile, 'utf8')) : []);
const remember = k => { sent.add(k); fs.writeFileSync(doneFile, JSON.stringify([...sent].slice(-5000))); };
const log = (...a) => console.log(new Date().toLocaleString('en-IN'), ...a);

async function toTally(xml) {
  const r = await fetch(TALLY, { method: 'POST', headers: { 'Content-Type': 'text/xml; charset=utf-8' }, body: xml });
  const t = await r.text();
  const num = tag => +((t.match(new RegExp(`<${tag}>(\\d+)</${tag}>`)) || [])[1] || 0);
  const errs = [...t.matchAll(/<LINEERROR>([\s\S]*?)<\/LINEERROR>/g)].map(m => m[1].trim());
  return { ok: num('ERRORS') === 0 && num('CREATED') + num('ALTERED') + num('COMBINED') > 0, created: num('CREATED'), errors: errs.join('; ') || (num('ERRORS') ? 'Tally reported an error' : ''), raw: t };
}
async function erp(p, opts = {}) {
  const r = await fetch(ERP + p, { ...opts, headers: { 'X-Tally-Key': KEY, 'X-Tally-Host': require('os').hostname(), 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  if (!r.ok) throw new Error(`CRM answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
async function round() {
  const { vouchers } = await erp('/api/tally/pending');
  if (!vouchers.length) return log('Nothing new for Tally.');
  const results = [];
  for (const v of vouchers) {
    if (sent.has(v.key)) { results.push({ key: v.key, ok: true }); continue; }
    try {
      await toTally(v.ledger).catch(() => null); // party ledger: "already exists" is fine
      const r = await toTally(v.xml);
      if (r.ok) remember(v.key);
      results.push({ key: v.key, ok: r.ok, error: r.errors });
      log(r.ok ? 'In Tally:' : 'Tally refused:', v.kind, v.ref, r.ok ? '' : r.errors);
    } catch (e) { results.push({ key: v.key, ok: false, error: 'Tally not reachable: ' + e.message }); log('Tally not reachable at', TALLY, '-', e.message); break; }
  }
  await erp('/api/tally/result', { method: 'POST', body: JSON.stringify({ results }) });
}
(async function loop() {
  try { await round(); } catch (e) { log('Error:', e.message); }
  if (!ONCE) setTimeout(loop, EVERY);
})();
