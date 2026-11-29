/* Logins by module and feature. Each login starts from a team template (Marketing, Production, Accounts, ...),
   and the admin ticks extra or fewer modules, features and companies for that one login.
   The person then picks one company at a time from the top bar. Loaded after roles.js. */

// Modules a login can be given. Admin stays with the Super Admin; the dashboard is always on.
const MOD_GROUPS = () => NAV.map(([g, items]) => [g, items.map(i => i[0]).filter(p => p !== 'dashboard' && p !== 'admin')]).filter(g => g[1].length);
const allMods = () => MOD_GROUPS().flatMap(g => g[1]);
const sameSet = (a, b) => a.length === b.length && a.every(x => b.includes(x));

function accessLine(u) {
  const cos = (u.divs || []).length ? u.divs.map(coShort).join(', ') : 'All companies';
  const custom = u.role !== 'Super Admin' && (u.mods || u.feats);
  return `${esc(u.role)}${custom ? ' <span class="pill grey">Own access</span>' : ''} · ${esc(cos)}${u.allco ? ' · combined view' : ''}
    <div>${esc([u.username, u.phone, u.email].filter(Boolean).join(' · '))}</div>`;
}

userForm = function (id) {
  const u = id ? S.users.find(x => x.id === id) : { name: '', username: '', email: '', phone: '', role: 'Sales Executive', salary: 0, intern: false, active: true, divs: [], mods: null, feats: null, allco: false };
  const box = (cls, v, label, sub = '') => `<label class="chk acc-c"><input type="checkbox" class="${cls}" value="${v}"> <span>${label}${sub ? `<small>${sub}</small>` : ''}</span></label>`;
  modal(id ? 'Edit login' : 'New login', `<div class="form">
    <div class="full acc-h"><i data-lucide="user-round"></i><b>Person</b></div>
    <label>Full name<input id="un" value="${esc(u.name)}"></label>
    <label>Username<input id="uu" value="${esc(u.username || '')}" autocapitalize="off" placeholder="e.g. nirav"></label>
    <label>Mobile number<input id="uph" inputmode="tel" value="${esc(u.phone || '')}" placeholder="For sign-in and WhatsApp"></label>
    <label>Email<input id="ue" type="email" value="${esc(u.email || '')}"></label>
    <label>Monthly salary ₹<input id="us" type="number" value="${u.salary || 0}"></label>
    <label>${id ? 'New password (leave blank to keep)' : 'Password'}<input id="upw" type="text" placeholder="At least 8 characters"></label>
    <label class="chk"><input type="checkbox" id="ui" ${u.intern ? 'checked' : ''}> Intern / trainee</label>
    ${id ? `<label class="chk"><input type="checkbox" id="ua" ${u.active ? 'checked' : ''}> Active (can sign in)</label>` : ''}

    <div class="full acc-h"><i data-lucide="users-round"></i><b>Team</b><span>Fills in the modules and features below. Change any tick after.</span></div>
    <label class="chk full"><input type="checkbox" id="usimple" ${u.simple ? 'checked' : ''}> Simple owner view: opens to four big numbers (orders, payments received, pending, dispatched)</label>
    <label class="full">Team template<select id="ur" onchange="tplPick(this.value)">${Object.keys(S.roles).map(r => `<option ${r === u.role ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>

    <div class="full acc-h"><i data-lucide="layout-grid"></i><b>Modules</b><span>What this login can open</span></div>
    <div class="full acc-grid" id="umods">${MOD_GROUPS().map(([g, ps]) => `<div><div class="acc-g">${esc(g)}</div>${ps.map(p => box('umod', p, esc(TITLES[p] || p))).join('')}</div>`).join('')}</div>

    <div class="full acc-h"><i data-lucide="key-round"></i><b>Features</b><span>Approvals and other actions inside the modules</span></div>
    <div class="full acc-grid f">${FEATURES.map(([k, label, mod]) => box('ufeat', k, esc(label), esc(TITLES[mod] || ''))).join('')}</div>

    <div class="full acc-h"><i data-lucide="building-2"></i><b>Companies</b><span>Leave all unticked for every company</span></div>
    <div class="full acc-grid">${S.divisions.map(d => box('udiv', d.id, esc(d.name))).join('')}</div>
    <label class="chk full"><input type="checkbox" id="uallco" ${u.allco ? 'checked' : ''}> Can also see all its companies combined (otherwise one company at a time)</label>
    <p class="muted small full" id="usa" hidden>Super Admin has every module and feature.</p></div>`,
    `<button class="btn" onclick="closeModal()">Cancel</button><button class="btn p" onclick="saveUser('${id || ''}')">Save</button>`);
  tplPick(u.role, u);
  document.querySelectorAll('#modal .udiv').forEach(c => c.checked = (u.divs || []).includes(c.value));
  if (window.lucide) lucide.createIcons();
};

// Tick the template's modules and features (or the login's own lists when editing).
function tplPick(role, u) {
  const sa = role === 'Super Admin';
  const mods = sa ? allMods() : (u && u.role === role && u.mods) || S.roles[role] || [];
  const feats = sa ? FEATURES.map(f => f[0]) : (u && u.role === role && u.feats) || tplFeats(role);
  document.querySelectorAll('#modal .umod').forEach(c => { c.checked = mods.includes(c.value); c.disabled = sa; });
  document.querySelectorAll('#modal .ufeat').forEach(c => { c.checked = feats.includes(c.value); c.disabled = sa; });
  $('#usa').hidden = !sa;
}

saveUser = async function (id) {
  const role = val('ur'), sa = role === 'Super Admin', ticked = cls => [...document.querySelectorAll(`#modal .${cls}:checked`)].map(c => c.value);
  const mods = ticked('umod'), feats = ticked('ufeat');
  const tplMods = (S.roles[role] || []).filter(p => allMods().includes(p));
  const b = { name: val('un').trim(), username: val('uu').trim(), role, email: val('ue'), phone: val('uph'), salary: +val('us'), intern: val('ui'), divs: ticked('udiv'), allco: val('uallco'), simple: val('usimple'),
    // Store the login's own lists only when they differ from its template, so template changes still reach it.
    mods: sa || sameSet(mods, tplMods) ? null : ['dashboard', ...mods],
    feats: sa || sameSet(feats, tplFeats(role)) ? null : feats };
  if (!b.name) return toast('Enter the name');
  if (!b.username && !b.phone && !b.email) return toast('Give a username, mobile number or email to sign in with');
  if (val('upw')) b.password = val('upw');
  if (id) b.active = val('ua');
  try {
    await api(id ? '/api/users/' + id : '/api/users', b, id ? 'PATCH' : 'POST');
    S.users = (await api('/api/state')).users; closeModal(); toast('Login saved'); rerender();
  } catch (e) { toast(e.message); }
};

/* Admin page: default features for each team template. */
function toggleTplFeat(role, f, on) {
  S.roleFeats = S.roleFeats || { ...DEFAULT_FEATS };
  const cur = tplFeats(role).filter(x => x !== f);
  S.roleFeats[role] = on ? [...cur, f] : cur;
  logA(`Team template ${role}: ${on ? 'added' : 'removed'} "${FEATURES.find(x => x[0] === f)[1]}"`);
  save(); rerender();
}
const _adminPage = PAGES.admin;
PAGES.admin = () => {
  const roles = Object.keys(S.roles).filter(r => r !== 'Super Admin');
  const card = `<div class="card" style="margin-top:16px"><h3>Team template features</h3><p class="muted small" style="margin:-4px 0 10px">What each team can approve or see by default. A login with its own features keeps those.</p>
    <div class="tw"><table class="tbl"><tr><th>Feature</th>${roles.map(r => `<th style="font-size:10px">${esc(r)}</th>`).join('')}</tr>
    ${FEATURES.map(([k, label, mod]) => `<tr><td>${esc(label)}<div class="muted small">${esc(TITLES[mod] || '')}</div></td>${roles.map(r => `<td><input type="checkbox" aria-label="${esc(r)}: ${esc(label)}" ${tplFeats(r).includes(k) ? 'checked' : ''} onchange="toggleTplFeat('${esc(r)}','${k}',this.checked)"></td>`).join('')}</tr>`).join('')}</table></div></div>`;
  return _adminPage().replace('<div class="card" style="margin-top:16px"><h3>Audit log</h3>', card + '<div class="card" style="margin-top:16px"><h3>Audit log</h3>');
};
