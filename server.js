/* Imperial ERP server: auth (email or mobile + password), role-checked data API, public order tracking. */
const express = require('express');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'imperial.db'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE, phone TEXT UNIQUE,
  role TEXT NOT NULL, pass TEXT NOT NULL, salary REAL DEFAULT 0, intern INTEGER DEFAULT 0,
  joined TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, version INTEGER NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT);
`);
// Company lock: comma list of company codes the login may see (empty = whole group).
if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'divs'").get()) db.exec("ALTER TABLE users ADD COLUMN divs TEXT DEFAULT ''");
// Per-login access: username to sign in with, modules (JSON list, null = team template), features (JSON list, null = team template),
// and whether the login may see all its companies combined.
const addCol = (c, def) => { if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = ?").get(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} ${def}`); };
addCol('username', 'TEXT'); addCol('mods', 'TEXT'); addCol('feats', 'TEXT'); addCol('allco', 'INTEGER DEFAULT 0'); addCol('simple', 'INTEGER DEFAULT 0'); addCol('lang', "TEXT DEFAULT 'en'"); // simple = owner view (big numbers only)
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users(username)');
db.exec("UPDATE users SET allco = 1 WHERE role = 'Super Admin' AND allco = 0 AND mods IS NULL AND feats IS NULL AND username IS NULL");
// Bhavin Sir's company logins approve their own work orders and POs (Flexipack flow).
db.exec(`UPDATE users SET feats = '["approveWO","approvePO"]' WHERE role = 'Company Login' AND feats IS NULL AND (',' || divs || ',' LIKE '%,PACK,%' OR ',' || divs || ',' LIKE '%,BINC,%')`);

/* ---------- Passwords & sessions ---------- */
function hashPass(pw) { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex'); }
function checkPass(pw, stored) {
  const [salt, h] = stored.split(':');
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(pw, salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const normPhone = p => (p || '').replace(/[^\d]/g, '').slice(-10) || null;
const normEmail = e => (e || '').trim().toLowerCase() || null;
const normUser = n => (n || '').trim().toLowerCase() || null;
const USER_RE = /^[a-z][a-z0-9._-]{2,29}$/;
const jsonList = v => Array.isArray(v) ? JSON.stringify(v.filter(x => typeof x === 'string' && x.length < 40).slice(0, 80)) : null;

// First run: create the Super Admin. Password comes from ADMIN_PASSWORD or is generated and printed once.
if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
  const pw = process.env.ADMIN_PASSWORD || crypto.randomBytes(6).toString('base64url');
  db.prepare('INSERT INTO users (id,name,email,phone,role,pass,allco) VALUES (?,?,?,?,?,?,1)')
    .run('U1', 'Admin', normEmail(process.env.ADMIN_EMAIL || 'admin@imperial.local'), normPhone(process.env.ADMIN_PHONE), 'Super Admin', hashPass(pw));
  console.log(`\nSuper Admin created: ${process.env.ADMIN_EMAIL || 'admin@imperial.local'}  password: ${pw}\n(change it from Admin → Users after logging in)\n`);
}

const SESSION_DAYS = 30;
function newSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(token, userId, Date.now() + SESSION_DAYS * 864e5);
  return token;
}
function cookies(req) { return Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(p => p[0])); }
function auth(req, res, next) {
  const t = cookies(req).sid;
  const row = t && db.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ? AND u.active = 1').get(t, Date.now());
  if (!row) return res.status(401).json({ error: 'Not logged in' });
  req.user = row; req.token = t; next();
}

/* ---------- Permissions ---------- */
// Which shared data keys each module may change. Everyone may write the "common" keys.
const MODULE_KEYS = {
  leads: ['leads'], inquiries: ['inquiries', 'leads'], products: ['products'],
  orders: ['orders', 'payments', 'inquiries', 'workorders'], payments: ['payments', 'orders'], invoices: ['invoices', 'workorders', 'payments'],
  workorders: ['workorders', 'orders', 'inventory', 'formulations', 'pos', 'sampleReqs'], inventory: ['inventory', 'pos'], sampling: ['sampleReqs'], clients: ['clients'],
  procurement: ['vendors', 'pos', 'market', 'inventory'], lab: ['formulations', 'samples', 'inventory', 'sampleReqs'],
  dispatch: ['workorders', 'invoices'], machines: ['machines'], team: ['tasks', 'activity'],
  attendance: ['attendance', 'leaves', 'holidays'], training: ['modules', 'tests', 'results', 'internPlans', 'learn'], market: ['countries'],
  admin: ['divisions', 'roles', 'roleView', 'roleFeats', 'divModules', 'workflows', 'templates', 'settings'],
  settings: ['workflows', 'templates', 'settings'], mail: [], records: [], scan: [], agent: [], campaigns: [], todo: [], complaints: ['complaints'], renewals: ['renewals'], planning: [], shipping: [], bills: [], payroll: [], hiring: [], reports: [], gate: [], safety: [], targets: []
};
const COMMON = ['notifs', 'log', 'tasks', 'activity', 'leaves', 'results']; // attendance: only through check-in / check-out (attendance.js) or HR
const KEYS = [...new Set([...Object.values(MODULE_KEYS).flat(), ...COMMON])];
function rolePages(role) {
  if (role === 'Super Admin') return ['*'];
  const r = db.prepare("SELECT value FROM kv WHERE key = 'roles'").get();
  return (r ? JSON.parse(r.value)[role] : null) || [];
}
// Modules the Super Admin has set to "view only" for a role: visible, but their data cannot be changed.
function viewOnly(role) {
  const r = db.prepare("SELECT value FROM kv WHERE key = 'roleView'").get();
  return (r ? JSON.parse(r.value)[role] : null) || [];
}
// Team template features until the main login has saved its own (roleFeats).
const DEFAULT_FEATS = { 'Production Head': ['approveWO', 'approvePO', 'recipes', 'codes'], 'Marketing Head': ['auditTests', 'export', 'manageTraining', 'agent', 'approveQuote', 'approveOrder', 'reorderMsg'], 'Sales Executive': ['reorderMsg'], Accounts: ['salary', 'export', 'confirmReceipt', 'checkInvoice'], HR: ['approveLeave', 'salary', 'manageTraining'], 'Lab / R&D': ['qaRelease', 'recipes', 'codes'], 'Sample Approver': ['approveSample', 'recipes', 'codes'] };
const parseList = s => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : null; } catch (e) { return null; } };
const userPages = u => u.role === 'Super Admin' ? ['*'] : (u.mods && parseList(u.mods)) || rolePages(u.role);
// Features (approvals, salaries, ...): the login's own list, else its team template's.
function userFeats(u) {
  if (u.role === 'Super Admin') return ['*'];
  if (u.feats && parseList(u.feats)) return parseList(u.feats);
  const r = db.prepare("SELECT value FROM kv WHERE key = 'roleFeats'").get();
  const map = r ? JSON.parse(r.value) : DEFAULT_FEATS;
  return map[u.role] ?? DEFAULT_FEATS[u.role] ?? []; // a team not saved yet keeps its defaults
}
const hasFeat = (u, f) => { const l = userFeats(u); return l.includes('*') || l.includes(f); };
function canWrite(user, key) {
  const ro = viewOnly(user.role);
  const pages = userPages(user).filter(p => !ro.includes(p));
  if (pages.includes('*') || COMMON.includes(key)) return true;
  return pages.some(p => (MODULE_KEYS[p] || []).includes(key));
}
/* ---------- Company lock ----------
   Records in these lists carry a company code (div). A login locked to some companies only receives their records,
   and a save from it keeps the other companies' records untouched on the server. Records with no company stay shared. */
const DIV_KEYS = ['clients', 'sampleReqs', 'leads', 'inquiries', 'products', 'orders', 'payments', 'workorders', 'inventory', 'formulations', 'samples', 'pos', 'invoices', 'machines'];
// Companies that share every list (one GST number, one production, one sales team): Imperial Chem Incorporation uses
// Imperial Agro's data. Only the People section (team, attendance, leave, training) stays separate, see below.
const CO_GROUP = { ICI: 'AGRO' }, MKT_KEYS = [];
const grp = d => CO_GROUP[d] || d;
const canSee = (divs, key, d) => divs.includes(d) || (!MKT_KEYS.includes(key) && divs.some(x => grp(x) === grp(d)));
const userDivs = u => String(u.divs || '').split(',').map(x => x.trim()).filter(Boolean);
/* People section: each person belongs to their companies (exactly, no sharing between Agro and Chem Incorporation).
   A company login sees only its own people, their attendance, leave, tasks, results and training content. */
const USER_KEYS = ['attendance', 'leaves', 'tasks', 'results'], USER_OBJ_KEYS = ['activity', 'internPlans', 'learn'], OWN_DIV_KEYS = ['modules', 'tests'];
function peopleOf(viewer) {
  const divs = userDivs(viewer); if (!divs.length) return null;
  return new Set(db.prepare('SELECT id, divs FROM users').all().filter(u => { const d = userDivs(u); return !d.length || d.some(x => divs.includes(x)); }).map(u => u.id).concat(viewer.id));
}
function scopePeople(user, key, value) {
  const divs = userDivs(user); if (!divs.length || !value) return value;
  if (USER_KEYS.includes(key) && Array.isArray(value)) { const vis = peopleOf(user); return value.filter(r => !r || !r.user || vis.has(r.user)); }
  if (USER_OBJ_KEYS.includes(key) && typeof value === 'object' && !Array.isArray(value)) { const vis = peopleOf(user); return Object.fromEntries(Object.entries(value).filter(([k]) => vis.has(k))); }
  if (OWN_DIV_KEYS.includes(key) && Array.isArray(value)) return value.filter(r => !r || !r.div || divs.includes(r.div));
  return value;
}
function mergePeople(user, key, incoming, current) {
  const divs = userDivs(user); if (!divs.length) return { value: incoming };
  if (USER_KEYS.includes(key) && Array.isArray(incoming)) {
    const vis = peopleOf(user);
    if (incoming.some(r => r && r.user && !vis.has(r.user))) return { error: 'You can only save records for people in your own company' };
    return { value: [...incoming, ...(Array.isArray(current) ? current : []).filter(r => r && r.user && !vis.has(r.user))] };
  }
  if (USER_OBJ_KEYS.includes(key) && incoming && typeof incoming === 'object') {
    const vis = peopleOf(user), hidden = Object.fromEntries(Object.entries(current || {}).filter(([k]) => !vis.has(k)));
    return { value: { ...hidden, ...Object.fromEntries(Object.entries(incoming).filter(([k]) => vis.has(k))) } };
  }
  if (OWN_DIV_KEYS.includes(key) && Array.isArray(incoming)) {
    if (incoming.some(r => r && r.div && !divs.includes(r.div))) return { error: 'You can only save training for your own company' };
    return { value: [...incoming, ...(Array.isArray(current) ? current : []).filter(r => r && r.div && !divs.includes(r.div))] };
  }
  return { value: incoming };
}
function scopeValue(user, key, value) {
  const divs = userDivs(user);
  value = scopePeople(user, key, value);
  if (!divs.length || !Array.isArray(value)) return value;
  if (key === 'divisions') return value.filter(d => divs.includes(d.id));
  if (!DIV_KEYS.includes(key)) return value;
  return value.filter(r => !r || !r.div || canSee(divs, key, r.div));
}
// Full list to store after a locked login saves its part.
function mergeScoped(user, key, incoming, current) {
  if (USER_KEYS.includes(key) || USER_OBJ_KEYS.includes(key) || OWN_DIV_KEYS.includes(key)) return mergePeople(user, key, incoming, current);
  const divs = userDivs(user);
  if (!divs.length || !DIV_KEYS.includes(key) || !Array.isArray(incoming)) return { value: incoming };
  if (incoming.some(r => r && r.div && !canSee(divs, key, r.div))) return { error: 'You can only save records for your own company' };
  const hidden = (Array.isArray(current) ? current : []).filter(r => r && r.div && !canSee(divs, key, r.div));
  return { value: [...incoming, ...hidden] };
}
/* ---------- Secret fields ----------
   Formulation recipes and internal product codes only ever leave the server for logins with the matching feature.
   A save from any other login keeps the hidden fields as they are on the server. */
const SECRET = { formulations: { feat: 'recipes', id: 'batch', fields: ['items', 'notes'] }, products: { feat: 'codes', id: 'id', fields: ['code'] } };
function stripSecret(user, key, value) {
  const s = SECRET[key];
  if (!s || !Array.isArray(value) || hasFeat(user, s.feat)) return value;
  return value.map(r => { if (!r || typeof r !== 'object') return r; const c = { ...r, secret: true }; s.fields.forEach(f => delete c[f]); return c; });
}
function restoreSecret(user, key, incoming, current) {
  const s = SECRET[key];
  if (!s || !Array.isArray(incoming) || hasFeat(user, s.feat)) return incoming;
  const old = new Map((Array.isArray(current) ? current : []).map(r => [r && r[s.id], r]));
  return incoming.map(r => { if (!r || typeof r !== 'object') return r; const c = { ...r }; delete c.secret; const o = old.get(r[s.id]); s.fields.forEach(f => { if (o && f in o) c[f] = o[f]; else delete c[f]; }); return c; });
}
const scoped = (user, key, value) => stripSecret(user, key, scopeValue(user, key, value));
const seesSalary = u => hasFeat(u, 'salary');
const publicUser = (u, viewer) => ({ id: u.id, name: u.name, email: u.email, phone: u.phone, role: u.role, divs: userDivs(u), username: u.username || '', mods: u.mods ? parseList(u.mods) : null, feats: u.feats ? parseList(u.feats) : null, allco: !!u.allco, simple: !!u.simple, lang: u.lang || 'en', intern: !!u.intern, joined: u.joined, active: !!u.active, ...(seesSalary(viewer) || viewer.id === u.id ? { salary: u.salary } : {}) });
const adminOnly = (req, res, next) => req.user.role === 'Super Admin' ? next() : res.status(403).json({ error: 'Super Admin only' });

/* ---------- App ---------- */
const app = express();
// Behind a reverse proxy (Caddy / Nginx) trust its X-Forwarded-* headers so client IPs and HTTPS are seen correctly.
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal');
app.disable('x-powered-by');
app.use(express.json({ limit: '15mb', verify: (req, res, buf) => { if (req.url.startsWith('/api/wa/webhook')) req.rawBody = buf; } })); // WhatsApp webhook signature needs the raw body
const CSP = ["default-src 'self'", "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://cdnjs.cloudflare.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", "font-src 'self' https://fonts.gstatic.com", "img-src 'self' data: blob:",
  "media-src 'self' blob:", "connect-src 'self' https://cdnjs.cloudflare.com", "worker-src 'self'", "manifest-src 'self'", "frame-src 'self' https://www.youtube-nocookie.com", "frame-ancestors 'self'", "base-uri 'self'", "form-action 'self'"].join('; ');
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff'); res.set('Referrer-Policy', 'same-origin'); res.set('X-Frame-Options', 'SAMEORIGIN');
  res.set('Content-Security-Policy', CSP);
  res.set('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self)');
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
  next();
});
// Health check for Docker / load balancers.
app.get('/healthz', (req, res) => { try { db.prepare('SELECT 1').get(); res.json({ ok: true }); } catch (e) { res.status(500).json({ ok: false }); } });

// A login that can see recipes or approve samples signing in from a new phone or computer: tell the main logins.
db.exec('CREATE TABLE IF NOT EXISTS devices (user_id TEXT, ua TEXT, first INTEGER, PRIMARY KEY (user_id, ua))');
function newDeviceCheck(u, req) {
  const ua = crypto.createHash('sha256').update(String(req.headers['user-agent'] || '')).digest('hex').slice(0, 24);
  if (db.prepare('SELECT 1 FROM devices WHERE user_id = ? AND ua = ?').get(u.id, ua)) return;
  const first = !db.prepare('SELECT 1 FROM devices WHERE user_id = ?').get(u.id);
  db.prepare('INSERT INTO devices VALUES (?,?,?)').run(u.id, ua, Date.now());
  if (!first && (hasFeat(u, 'recipes') || hasFeat(u, 'approveSample')) && u.role !== 'Super Admin')
    addNotifs(db.prepare("SELECT id FROM users WHERE role = 'Super Admin' AND active = 1 AND simple = 0").all().map(a => ({ to: a.id, text: `Security: ${u.name} signed in from a new phone or computer. This login can see formulation recipes.` })));
}
// Sign in with a username, mobile number or email.
function findLogin(raw) {
  const id = String(raw || '').trim(); if (!id) return null;
  return id.includes('@') ? db.prepare('SELECT * FROM users WHERE email = ? AND active = 1').get(normEmail(id))
    : /^[\d+\s()-]+$/.test(id) ? db.prepare('SELECT * FROM users WHERE phone = ? AND active = 1').get(normPhone(id))
    : db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(normUser(id));
}
function startSession(req, res, u) {
  newDeviceCheck(u, req);
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.set('Set-Cookie', `sid=${newSession(u.id)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure ? '; Secure' : ''}`);
}
const attempts = new Map();
app.post('/api/login', (req, res) => {
  const ip = req.ip, a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60e3) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const u = findLogin(req.body.login);
  if (!u || !checkPass(String(req.body.password || ''), u.pass)) { a.n++; attempts.set(ip, a); return res.status(401).json({ error: 'Wrong username, mobile or password' }); }
  attempts.delete(ip);
  startSession(req, res, u);
  res.json({ ok: true });
});
app.post('/api/me/lang', auth, (req, res) => { if (!['en', 'hi', 'gu'].includes(req.body.lang)) return res.status(400).json({ error: 'Unknown language' }); db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(req.body.lang, req.user.id); res.json({ ok: true }); });
app.post('/api/logout', auth, (req, res) => { db.prepare('DELETE FROM sessions WHERE token = ?').run(req.token); res.set('Set-Cookie', 'sid=; Path=/; Max-Age=0'); res.json({ ok: true }); });
app.post('/api/password', auth, (req, res) => {
  const { current, next } = req.body;
  if (!checkPass(String(current || ''), req.user.pass)) return res.status(400).json({ error: 'Current password is wrong' });
  if (String(next || '').length < 8) return res.status(400).json({ error: 'Use at least 8 characters' });
  db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(hashPass(next), req.user.id); res.json({ ok: true });
});

// Everything the app needs on load: me, users, all shared data with versions.
app.get('/api/state', auth, (req, res) => {
  const data = {}, versions = {};
  db.prepare('SELECT key, value, version FROM kv').all().forEach(r => { if (KEYS.includes(r.key)) { data[r.key] = scoped(req.user, r.key, JSON.parse(r.value)); versions[r.key] = r.version; } });
  res.json({ me: publicUser(req.user, req.user), users: (() => { const vis = peopleOf(req.user); return db.prepare('SELECT * FROM users ORDER BY name').all().filter(u => !vis || vis.has(u.id)).map(u => publicUser(u, req.user)); })(), data, versions, empty: !Object.keys(data).length });
});
// Light poll: only keys changed since the client's versions.
app.post('/api/changes', auth, (req, res) => {
  const have = req.body.versions || {}, out = {}, versions = {};
  db.prepare('SELECT key, value, version FROM kv').all().forEach(r => { if (KEYS.includes(r.key) && r.version !== have[r.key]) { out[r.key] = scoped(req.user, r.key, JSON.parse(r.value)); versions[r.key] = r.version; } });
  res.json({ data: out, versions });
});
// Save one shared key. `base` is the version the client edited; a newer server version returns 409 with the latest.
app.put('/api/data/:key', auth, (req, res) => {
  const key = req.params.key;
  if (!KEYS.includes(key)) return res.status(404).json({ error: 'Unknown data' });
  if (!canWrite(req.user, key)) return res.status(403).json({ error: 'Your role cannot change ' + key });
  if (key === 'attendance' && !(req.user.role === 'Super Admin' || hasFeat(req.user, 'approveLeave'))) return res.status(403).json({ error: 'Check in and out with the buttons on the Attendance page' });
  if ((key === 'modules' || key === 'tests') && !(req.user.role === 'Super Admin' || hasFeat(req.user, 'manageTraining'))) return res.status(403).json({ error: 'Only trainers can change courses and tests' });
  if (key === 'learn') return res.status(403).json({ error: 'Lesson progress is saved with Mark as done' });
  const cur = db.prepare('SELECT version, value FROM kv WHERE key = ?').get(key);
  if (cur && req.body.base !== undefined && req.body.base !== cur.version) return res.status(409).json({ value: scoped(req.user, key, JSON.parse(cur.value)), version: cur.version });
  const m = mergeScoped(req.user, key, req.body.value, cur && JSON.parse(cur.value));
  if (m.error) return res.status(403).json({ error: m.error });
  const value = restoreSecret(req.user, key, m.value, cur && JSON.parse(cur.value));
  const version = putKV(key, value, req.user.id);
  try { afterSave(key, cur ? JSON.parse(cur.value) : null, value, req.user); } catch (e) { console.error('afterSave', key, e); }
  res.json({ version });
});

/* Shared data helpers for server-side work (alerts, stock deduction). */
function getKV(key, def) { const r = db.prepare('SELECT value FROM kv WHERE key = ?').get(key); return r ? JSON.parse(r.value) : def; }
function putKV(key, value, by = 'server') {
  const cur = db.prepare('SELECT version FROM kv WHERE key = ?').get(key), version = (cur ? cur.version : 0) + 1;
  db.prepare('INSERT INTO kv (key,value,version,updated_at,updated_by) VALUES (?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, version=excluded.version, updated_at=excluded.updated_at, updated_by=excluded.updated_by')
    .run(key, JSON.stringify(value), version, Date.now(), by);
  return version;
}
const todayStr = () => new Date(Date.now() + 5.5 * 36e5).toISOString().slice(0, 10); // India date
function addNotifs(list) { if (!list.length) return; const n = getKV('notifs', []); list.forEach(x => n.unshift({ date: todayStr(), ...x })); putKV('notifs', n.slice(0, 2000)); }

/* Stock deduction for a production stage advanced by a login that cannot see the recipe:
   the client marks the work order, the server deducts using the full formulation. Each work order once. */
db.exec('CREATE TABLE IF NOT EXISTS deducted (wo TEXT PRIMARY KEY, at INTEGER)');
const toKg = (q, unit, density) => unit === 'L' ? q * (density || 1) : q;
function serverDeduct(wos) {
  const pending = wos.filter(w => w && w.deductPending && !db.prepare('SELECT 1 FROM deducted WHERE wo = ?').get(w.id));
  if (!pending.length) return;
  const forms = getKV('formulations', []), prods = getKV('products', []), inv = getKV('inventory', []), all = getKV('workorders', []);
  pending.forEach(w => {
    const f = forms.find(x => x.batch === w.formula), p = prods.find(x => x.id === w.productId) || {}, kg = toKg(w.qty, w.unit, p.density);
    const lots = [];
    if (f) (f.items || []).forEach(it => { const r = inv.find(x => x.code === it.code); if (r) { lots.push({ code: it.code, lot: r.serial, qty: Math.round(kg * it.pct / 100) }); r.qty = Math.max(0, Math.round(r.qty - kg * it.pct / 100)); } });
    const sw = all.find(x => x.id === w.id); if (sw) { sw.deductPending = false; sw.deducted = true; if (!(sw.lotsUsed || []).length) sw.lotsUsed = lots; }
    db.prepare('INSERT OR IGNORE INTO deducted VALUES (?,?)').run(w.id, Date.now());
  });
  putKV('inventory', inv); putKV('workorders', all);
}
let onDataChange = null;
function afterSave(key, before, after, user) {
  if (key === 'workorders' && Array.isArray(after)) serverDeduct(after);
  if (typeof onDataChange === 'function') onDataChange(key, before, after, user);
  (MSG_CTX.afterSaveHooks || []).forEach(h => Promise.resolve(h(key, before, after, user)).catch(e => console.error('hook', key, e.message)));
}

/* Recipe views are logged on the server: who opened which formulation, and when. */
db.exec('CREATE TABLE IF NOT EXISTS recipe_views (at INTEGER, user_id TEXT, name TEXT, what TEXT)');
app.post('/api/recipe-view', auth, (req, res) => {
  if (!hasFeat(req.user, 'recipes')) return res.status(403).json({ error: 'No access' });
  db.prepare('INSERT INTO recipe_views VALUES (?,?,?,?)').run(Date.now(), req.user.id, req.user.name, String(req.body.what || '').slice(0, 120));
  res.json({ ok: true });
});
app.get('/api/recipe-views', auth, (req, res) => {
  if (req.user.role !== 'Super Admin') return res.status(403).json({ error: 'Super Admin only' });
  res.json(db.prepare('SELECT * FROM recipe_views ORDER BY at DESC LIMIT 200').all());
});

/* Document numbers: each client reserves a small block so two people never get the same WO/SO/PO number. */
db.exec('CREATE TABLE IF NOT EXISTS counters (prefix TEXT PRIMARY KEY, n INTEGER NOT NULL)');
const START = { WO: 3100, SO: 2400, INQ: 500, PO: 7000, L: 1000, SMP: 300, INV: 9000, SR: 100, CL: 1000, CMP: 100 };
// Always continues after the highest number already in the data too, so seeded or imported records never clash.
const reserve = db.transaction((prefix, count) => {
  const row = db.prepare('SELECT n FROM counters WHERE prefix = ?').get(prefix);
  let max = Math.max(row ? row.n : 0, START[prefix] || 0);
  if (prefix in START) {
    const re = new RegExp('"' + prefix + '-(\\d+)"', 'g');
    db.prepare('SELECT value FROM kv').all().forEach(r => { for (const m of r.value.matchAll(re)) max = Math.max(max, +m[1]); });
  }
  db.prepare('INSERT INTO counters VALUES (?,?) ON CONFLICT(prefix) DO UPDATE SET n = excluded.n').run(prefix, max + count);
  return max + 1;
});
app.post('/api/reserve', auth, (req, res) => {
  const prefix = String(req.body.prefix || ''), count = Math.min(50, Math.max(1, +req.body.count || 10));
  // Invoice series run per company and financial year, e.g. INV-CHEM-2627, starting at 1.
  if (!(prefix in START) && !/^INV-[A-Z0-9]{2,6}-\d{4}$/.test(prefix)) return res.status(400).json({ error: 'Unknown number series' });
  res.json({ from: reserve(prefix, count), count });
});

/* Uploaded files (photos, videos, audio, PDFs) are stored on disk, not in the database. */
const UPLOADS = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });
const MIME = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'video/mp4': '.mp4', 'video/webm': '.webm', 'audio/mpeg': '.mp3', 'audio/webm': '.webm', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a', 'application/pdf': '.pdf' };
app.post('/api/upload', auth, express.raw({ type: () => true, limit: '200mb' }), (req, res) => {
  const ext = MIME[(req.headers['content-type'] || '').split(';')[0]];
  if (!ext) return res.status(400).json({ error: 'File type not allowed' });
  if (!req.body || !req.body.length) return res.status(400).json({ error: 'Empty file' });
  const name = crypto.randomBytes(16).toString('hex') + ext;
  fs.writeFileSync(path.join(UPLOADS, name), req.body);
  res.json({ url: '/files/' + name });
});
// Files are only served to signed-in staff, except dispatch photos reached through a tracking link (checked below).
app.get('/files/:name', (req, res, next) => {
  if (!/^[a-f0-9]{32}\.[a-z0-9]+$/.test(req.params.name)) return res.sendStatus(404);
  const t = cookies(req).sid;
  const okUser = t && db.prepare('SELECT 1 FROM sessions WHERE token = ? AND expires > ?').get(t, Date.now());
  const okTrack = !okUser && req.query.t && (() => {
    const r = db.prepare("SELECT value FROM kv WHERE key = 'workorders'").get();
    const w = r && JSON.parse(r.value).find(x => x.trackToken === req.query.t);
    return w && (w.photos || []).some(p => p.src === '/files/' + req.params.name);
  })();
  if (!okUser && !okTrack) return res.sendStatus(401);
  res.sendFile(path.join(UPLOADS, req.params.name), { headers: { 'Cache-Control': 'private, max-age=86400' } }, e => e && res.sendStatus(404));
});

/* Users (Super Admin) */
app.post('/api/users', auth, adminOnly, (req, res) => {
  const b = req.body, email = normEmail(b.email), phone = normPhone(b.phone), username = normUser(b.username);
  if (!b.name || !b.role || (!email && !phone && !username)) return res.status(400).json({ error: 'Name, team and a username, mobile or email are required' });
  if (username && !USER_RE.test(username)) return res.status(400).json({ error: 'Username: 3 to 30 letters or digits, starting with a letter' });
  if (String(b.password || '').length < 8) return res.status(400).json({ error: 'Password needs at least 8 characters' });
  const id = 'U' + crypto.randomBytes(4).toString('hex');
  const divs = Array.isArray(b.divs) ? b.divs.join(',') : String(b.divs || '');
  try { db.prepare('INSERT INTO users (id,name,email,phone,username,role,pass,salary,intern,joined,divs,mods,feats,allco,simple) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id, b.name, email, phone, username, b.role, hashPass(b.password), +b.salary || 0, b.intern ? 1 : 0, b.joined || new Date().toISOString().slice(0, 10), divs, jsonList(b.mods), jsonList(b.feats), b.allco ? 1 : 0, b.simple ? 1 : 0); }
  catch (e) { return res.status(400).json({ error: 'That username, email or mobile is already used' }); }
  if (['en', 'hi', 'gu'].includes(b.lang)) db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(b.lang, id);
  res.json({ id });
});
app.patch('/api/users/:id', auth, adminOnly, (req, res) => {
  const b = req.body, u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!u) return res.status(404).json({ error: 'No such user' });
  if (u.id === req.user.id && (b.role && b.role !== 'Super Admin' || b.active === false)) return res.status(400).json({ error: 'You cannot demote or deactivate yourself' });
  const username = b.username !== undefined ? normUser(b.username) : u.username;
  if (username && !USER_RE.test(username)) return res.status(400).json({ error: 'Username: 3 to 30 letters or digits, starting with a letter' });
  try {
    db.prepare('UPDATE users SET name=?, email=?, phone=?, username=?, role=?, salary=?, intern=?, active=? WHERE id=?').run(
      b.name ?? u.name, b.email !== undefined ? normEmail(b.email) : u.email, b.phone !== undefined ? normPhone(b.phone) : u.phone, username,
      b.role ?? u.role, b.salary ?? u.salary, b.intern !== undefined ? (b.intern ? 1 : 0) : u.intern, b.active !== undefined ? (b.active ? 1 : 0) : u.active, u.id);
  } catch (e) { return res.status(400).json({ error: 'That username, email or mobile is already used' }); }
  if (b.mods !== undefined) db.prepare('UPDATE users SET mods = ? WHERE id = ?').run(jsonList(b.mods), u.id);
  if (b.feats !== undefined) db.prepare('UPDATE users SET feats = ? WHERE id = ?').run(jsonList(b.feats), u.id);
  if (b.allco !== undefined) db.prepare('UPDATE users SET allco = ? WHERE id = ?').run(b.allco ? 1 : 0, u.id);
  if (b.simple !== undefined) db.prepare('UPDATE users SET simple = ? WHERE id = ?').run(b.simple ? 1 : 0, u.id);
  if (['en', 'hi', 'gu'].includes(b.lang)) db.prepare('UPDATE users SET lang = ? WHERE id = ?').run(b.lang, u.id);
  if (b.divs !== undefined) {
    if (u.id === req.user.id && (Array.isArray(b.divs) ? b.divs.length : b.divs)) return res.status(400).json({ error: 'The main login must keep access to every company' });
    db.prepare('UPDATE users SET divs = ? WHERE id = ?').run(Array.isArray(b.divs) ? b.divs.join(',') : String(b.divs || ''), u.id);
  }
  if (b.password) {
    if (String(b.password).length < 8) return res.status(400).json({ error: 'Password needs at least 8 characters' });
    db.prepare('UPDATE users SET pass = ? WHERE id = ?').run(hashPass(b.password), u.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  }
  if (b.active === false) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  res.json({ ok: true });
});

// Demo staff for the "Load demo data" option. Only works while the database has no shared data yet.
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'imperial-demo';
const QUIET = { until: 0 }; // no alerts while demo data is being loaded
app.post('/api/demo-users', auth, adminOnly, (req, res) => {
  const orders = db.prepare("SELECT value FROM kv WHERE key = 'orders'").get();
  if ((orders && JSON.parse(orders.value).length) || db.prepare('SELECT COUNT(*) n FROM users').get().n > 1) return res.status(400).json({ error: 'Demo data can only be loaded into an empty system' });
  const ins = db.prepare('INSERT OR IGNORE INTO users (id,name,email,username,role,pass,salary,intern,joined,divs,feats,allco,simple,phone,lang) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const hash = hashPass(DEMO_PASSWORD);
  QUIET.until = Date.now() + 30e3;
  (req.body.users || []).forEach(u => { const n = u.name.split(' ')[0].toLowerCase(); ins.run(u.id, u.name, n + '@imperial.demo', n, u.role, hash, +u.salary || 0, u.intern ? 1 : 0, u.joined || null, (u.divs || []).join(','), jsonList(u.feats), u.allco ? 1 : 0, u.simple ? 1 : 0, normPhone(u.phone), u.lang || 'en'); });
  res.json({ ok: true, password: DEMO_PASSWORD });
});

/* Public order tracking: only stage info, by unguessable token */
app.get('/api/track/:token', (req, res) => {
  const r = db.prepare("SELECT value FROM kv WHERE key = 'workorders'").get();
  const w = r && JSON.parse(r.value).find(x => x.trackToken && x.trackToken === req.params.token);
  if (!w) return res.status(404).json({ error: 'Link not valid' });
  const stages = w.stageNames || [];
  res.json({ order: w.order, client: w.client, product: w.productName, qty: w.qty + ' ' + w.unit, stage: w.stage, stages,
    expected: w.expected, note: w.customerNote || '', dispatched: w.stage >= stages.length - 1, photos: w.stage >= stages.length - 1 ? (w.photos || []).filter(p => p.src).map(p => p.src.startsWith('/files/') ? p.src + '?t=' + w.trackToken : p.src) : [] });
});

/* One-click "call me" / WhatsApp buttons in client mails.
   Each inquiry mail carries a private link. The visitor confirms name and number; that becomes a new lead for marketing. */
function inquiryByToken(token) {
  const r = db.prepare("SELECT value FROM kv WHERE key = 'inquiries'").get();
  return r && /^[a-f0-9]{32}$/.test(token) ? JSON.parse(r.value).find(q => q.connect && q.connect.token === token) : null;
}
const coNames = () => { const r = db.prepare("SELECT value FROM kv WHERE key = 'divisions'").get(); return r ? JSON.parse(r.value) : []; };
app.get('/api/connect/:token', (req, res) => {
  const q = inquiryByToken(req.params.token);
  if (!q) return res.status(404).json({ error: 'This link is no longer valid' });
  const co = coNames().find(d => d.id === q.connect.div);
  res.json({ company: co ? co.name : 'Imperial Group', client: q.company, person: q.person || '', email: q.email || '', wa: !!q.connect.wa });
});
const connectHits = new Map();
const clean = (v, n = 120) => String(v || '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, n);
app.post('/api/connect/:token', (req, res) => {
  const ip = req.ip, h = connectHits.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - h.t > 3600e3) { h.n = 0; h.t = Date.now(); }
  if (++h.n > 10) return res.status(429).json({ error: 'Too many requests. Please try again later.' });
  connectHits.set(ip, h);
  const q = inquiryByToken(req.params.token);
  if (!q) return res.status(404).json({ error: 'This link is no longer valid' });
  const b = req.body || {}, action = b.action === 'wa' ? 'wa' : 'call';
  const name = clean(b.name, 80), phone = clean(b.phone, 25);
  if (!name || phone.replace(/\D/g, '').length < 7) return res.status(400).json({ error: 'Please enter your name and a phone number' });
  const save = db.transaction(() => {
    const no = reserve('L', 1);
    const leads = JSON.parse((db.prepare("SELECT value FROM kv WHERE key = 'leads'").get() || { value: '[]' }).value);
    leads.unshift({ id: 'L-' + no, div: q.connect.div || q.div || '', company: q.company, person: name, phone, email: clean(b.email || q.email, 120), country: q.country || '',
      source: action === 'wa' ? 'Mail button: WhatsApp' : 'Mail button: call back', need: clean(b.note, 300) || ('About ' + q.id), when: clean(b.time, 60), status: 'New', date: new Date().toISOString().slice(0, 10), inquiry: q.id });
    const put = db.prepare("INSERT INTO kv (key,value,version,updated_at,updated_by) VALUES (?,?,1,?,'public') ON CONFLICT(key) DO UPDATE SET value=excluded.value, version=kv.version+1, updated_at=excluded.updated_at, updated_by='public'");
    put.run('leads', JSON.stringify(leads), Date.now());
    const notifs = JSON.parse((db.prepare("SELECT value FROM kv WHERE key = 'notifs'").get() || { value: '[]' }).value);
    db.prepare("SELECT id FROM users WHERE role IN ('Marketing Head','Super Admin') AND active = 1").all().forEach(u =>
      notifs.unshift({ to: u.id, text: `${name} (${q.company}) clicked "${action === 'wa' ? 'WhatsApp us' : 'Call me'}" in the ${q.id} mail. Phone ${phone}.`, date: new Date().toISOString().slice(0, 10) }));
    put.run('notifs', JSON.stringify(notifs.slice(0, 500)), Date.now());
  });
  save();
  res.json({ ok: true, wa: action === 'wa' && q.connect.wa ? 'https://wa.me/' + q.connect.wa : null });
});
app.get('/connect/:token', (req, res) => res.sendFile(path.join(__dirname, 'public', 'connect.html')));

// Scripts and styles are versioned (?v=N) so they can be cached; HTML is always revalidated.
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], setHeaders: (res, file) => res.set('Cache-Control', /\.html$/.test(file) ? 'no-cache' : 'public, max-age=604800') }));
app.get('/track/:token', (req, res) => res.sendFile(path.join(__dirname, 'public', 'track.html')));

// Clean expired sessions daily
setInterval(() => db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now()), 864e5).unref();

/* Daily database backup into DATA_DIR/backups (keeps BACKUP_KEEP days, default 14). Uploaded files live in DATA_DIR/uploads. */
const BACKUPS = path.join(DATA_DIR, 'backups'), KEEP = +process.env.BACKUP_KEEP || 14;
async function backupNow() {
  try {
    fs.mkdirSync(BACKUPS, { recursive: true });
    const file = path.join(BACKUPS, `imperial-${new Date().toISOString().slice(0, 10)}.db`);
    if (!fs.existsSync(file)) { await db.backup(file); console.log('Backup written:', file); }
    fs.readdirSync(BACKUPS).filter(f => /^imperial-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -KEEP).forEach(f => fs.unlinkSync(path.join(BACKUPS, f)));
  } catch (e) { console.error('Backup failed:', e.message); }
}
if (process.env.BACKUPS !== 'off') { setTimeout(backupNow, 60e3).unref(); setInterval(backupNow, 6 * 3600e3).unref(); }

/* Alerts, phone notifications, WhatsApp and client messages (messaging.js). */
const { T } = require('./messages');
const MSG_CTX = { app, db, auth, getKV, addNotifs, hasFeat, userPages, userDivs, canSee, todayStr, startSession, T, findLogin, QUIET, canWrite, putKV, UPLOADS, grp, DATA_DIR };
// Server-side changes by agents and approvals: save and run the same hooks as a save from the app.
MSG_CTX.saveKV = (key, value, by) => { const before = getKV(key, null); const v = putKV(key, value, by); afterSave(key, before, value, { id: by, name: by }); return v; };
MSG_CTX.reserve = reserve;
require('./wagateway')(MSG_CTX); // before messaging: WhatsApp through the linked phone
const MSG = require('./messaging')(MSG_CTX);
onDataChange = MSG.onDataChange;
require('./mailconnect')(MSG_CTX);
require('./mail')(MSG_CTX);
require('./tally')(MSG_CTX);
MSG_CTX.reserve = reserve;
require('./leadsync')(MSG_CTX);
require('./attendance')(MSG_CTX);
require('./docs')(MSG_CTX);
require('./learning')(MSG_CTX);
require('./ai')(MSG_CTX);
require('./wabot')(MSG_CTX);
require('./campaigns')(MSG_CTX);
require('./approvals')(MSG_CTX);
require('./drafts')(MSG_CTX);
require('./agents')(MSG_CTX);
require('./factory')(MSG_CTX);
require('./sales')(MSG_CTX);
require('./people-agents')(MSG_CTX);
require('./todos')(MSG_CTX);
require('./interns')(MSG_CTX);
require('./more-agents')(MSG_CTX);
require('./ops-agents')(MSG_CTX);
require('./people-owner')(MSG_CTX);
require('./round7')(MSG_CTX);

const server = app.listen(PORT, () => console.log(`Imperial ERP running on http://localhost:${PORT}`));
server.requestTimeout = 60 * 60e3; // big training videos on slow lines
server.headersTimeout = 65e3;
// Clean shutdown so the database is closed properly on restarts and deploys.
function shutdown(sig) { console.log(sig, 'received, shutting down'); server.close(() => { db.close(); process.exit(0); }); setTimeout(() => process.exit(0), 8000).unref(); }
process.on('SIGTERM', () => shutdown('SIGTERM')); process.on('SIGINT', () => shutdown('SIGINT'));
