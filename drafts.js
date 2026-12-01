/* Drafts the agents make for a person to approve (AI test, intern certificate, price change, reorder message, ...).
   Each kind becomes an approval: dashboard popup, bell, WhatsApp "A12 / R12 reason", reminders and escalation all
   come from approvals.js. Loaded right after approvals.js. */
module.exports = function drafts(ctx) {
  const { db } = ctx;
  db.exec(`CREATE TABLE IF NOT EXISTS agent_drafts (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, ref TEXT, div TEXT, title TEXT, sub TEXT, data TEXT,
    status TEXT, created INTEGER, decided INTEGER, by TEXT, reason TEXT, UNIQUE(kind, ref))`);
  const row = r => r && { ...r, id: String(r.id), data: JSON.parse(r.data || '{}') };
  const get = id => row(db.prepare('SELECT * FROM agent_drafts WHERE id = ?').get(+id));
  const setData = (id, data) => db.prepare('UPDATE agent_drafts SET data = ? WHERE id = ?').run(JSON.stringify(data), +id);
  const kinds = {};
  function kind(name, k) {
    kinds[name] = k;
    ctx.approvals.K[name] = {
      label: k.label, feat: k.feat, key: k.key || 'leads', link: r => (typeof k.link === 'function' ? k.link(get(r.id) || {}) : k.link) || '/#approvals',
      items: () => db.prepare("SELECT * FROM agent_drafts WHERE kind = ? AND status = 'pending'").all(name).map(row),
      title: d => d.title, sub: d => d.sub,
      approve: async (ref, u) => {
        const d = get(ref); if (!d || d.status !== 'pending') return false;
        const r = await k.approve(d, u); if (r === false) return false;
        db.prepare("UPDATE agent_drafts SET status = 'approved', decided = ?, by = ? WHERE id = ?").run(Date.now(), u.name, d.id); return true;
      },
      reject: async (ref, u, why) => {
        const d = get(ref); if (!d) return false;
        db.prepare("UPDATE agent_drafts SET status = 'rejected', decided = ?, by = ?, reason = ? WHERE id = ?").run(Date.now(), u.name, why, d.id);
        if (k.reject) await k.reject(d, u, why); return true;
      }
    };
  }
  // ref is unique per kind: the same thing is never drafted twice (a rejected one stays rejected).
  function add(name, ref, { div = '', title, sub = '', data = {} }) {
    const r = db.prepare("INSERT OR IGNORE INTO agent_drafts (kind,ref,div,title,sub,data,status,created) VALUES (?,?,?,?,?,?,'pending',?)").run(name, String(ref), div, String(title).slice(0, 200), String(sub).slice(0, 600), JSON.stringify(data), Date.now());
    if (r.changes) setTimeout(() => ctx.approvals.sync(), 200);
    return r.changes ? r.lastInsertRowid : null;
  }
  const exists = (name, ref) => !!db.prepare('SELECT 1 FROM agent_drafts WHERE kind = ? AND ref = ?').get(name, String(ref));
  const list = (name, status) => db.prepare(`SELECT * FROM agent_drafts WHERE kind = ?${status ? ' AND status = ?' : ''} ORDER BY id DESC LIMIT 200`).all(...(status ? [name, status] : [name])).map(row);
  ctx.drafts = { kind, add, get, setData, exists, list };
  return ctx.drafts;
};
