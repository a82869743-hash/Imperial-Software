/* Languages: English, Hindi, Gujarati. Every screen is translated as it is drawn: menus, buttons, headings,
   labels, messages and placeholders are looked up in the dictionary (lang/hi.js, lang/gu.js). What people type
   (client names, notes, product names) is never in the dictionary, so it stays as typed. Loaded last. */

const LANG_KEY = 'imperial-lang';
let LANG = 'en';
const DICT = window.I18N || {};
const curLang = () => (S && S.user && me() ? me().lang : null) || (() => { try { return localStorage.getItem(LANG_KEY); } catch (e) { return null; } })() || 'en';

function tr1(k) {
  const d = DICT[LANG];
  if (d.w[k] !== undefined) return d.w[k];
  for (const [re, fn] of d.p) { const m = k.match(re); if (m) return fn(...m.slice(1)); }
  return null;
}
// Exact phrase, a pattern, or a line made of known pieces ("Accounts · All companies", "Accounts: Leads").
function tr(t) {
  if (!DICT[LANG]) return null;
  const k = t.replace(/\s+/g, ' ').trim(); if (!k || !/[A-Za-z]/.test(k)) return null;
  let v = tr1(k);
  for (const sep of [' · ', ': ', ' / ']) {
    if (v !== null || !k.includes(sep)) continue;
    const parts = k.split(sep), r = parts.map(tr1);
    if (r.some(x => x !== null)) v = parts.map((x, i) => r[i] ?? x).join(sep);
  }
  if (v === null) return null;
  const lead = t.match(/^\s*/)[0], tail = t.match(/\s*$/)[0];
  return lead + v + tail;
}
const SKIP = 'script,style,textarea,.mbody,.notranslate,code,.mono,#crumb';
function trNode(root) {
  if (LANG === 'en' || !DICT[LANG]) return;
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n; const todo = [];
  while ((n = w.nextNode())) { const p = n.parentElement; if (!p || p.closest(SKIP)) continue; const v = tr(n.textContent); if (v !== null && v !== n.textContent) todo.push([n, v]); }
  todo.forEach(([x, v]) => { x.textContent = v; });
  (root.querySelectorAll ? root.querySelectorAll('[placeholder],[title],[aria-label]') : []).forEach(e => ['placeholder', 'title', 'aria-label'].forEach(a => { const o = e.getAttribute(a); if (o) { const v = tr(o); if (v !== null && v !== o) e.setAttribute(a, v); } }));
}
let trQueued = false;
const trObs = new MutationObserver(() => { if (trQueued) return; trQueued = true; requestAnimationFrame(() => { trQueued = false; trObs.disconnect(); trNode(document.body); document.title = tr(document.title) || document.title; observeTr(); }); });
const observeTr = () => { if (LANG !== 'en') trObs.observe(document.body, { childList: true, subtree: true, characterData: true }); };

function applyLang() {
  LANG = ['hi', 'gu'].includes(curLang()) ? curLang() : 'en';
  document.documentElement.lang = LANG === 'en' ? 'en' : LANG;
  document.body.classList.toggle('lang-in', LANG !== 'en');
  trObs.disconnect();
  if (LANG !== 'en') { trNode(document.body); observeTr(); }
}
// Switching back to English reloads, so every screen is drawn fresh in English.
setMyLang = async function (l) {
  await api('/api/me/lang', { lang: l }).catch(e => toast(e.message));
  try { localStorage.setItem(LANG_KEY, l); } catch (e) { }
  location.reload();
};
function setLoginLang(l) { try { localStorage.setItem(LANG_KEY, l); } catch (e) { } location.reload(); }

// Language picker on the sign-in screen, and in the login form for the admin.
const _showLoginI = showLogin;
showLogin = function () {
  _showLoginI();
  const f = document.querySelector('.login form');
  if (f) f.insertAdjacentHTML('afterbegin', `<div class="seg lang-seg login-lang notranslate">${LANGS.map(([k, l]) => `<button type="button" class="${curLang() === k ? 'on' : ''}" onclick="setLoginLang('${k}')">${l}</button>`).join('')}</div>`);
  applyLang();
};
const _userFormI = userForm;
userForm = function (id) {
  _userFormI(id);
  const u = id ? S.users.find(x => x.id === id) : {};
  const at = document.querySelector('#modal #uph'); if (!at) return;
  at.closest('label').insertAdjacentHTML('beforebegin', `<label>Language<select id="ulang" class="notranslate">${LANGS.map(([k, l]) => `<option value="${k}" ${(u.lang || 'en') === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`);
};
const _saveUserI = saveUser;
saveUser = async function (id) {
  const lang = val('ulang'), orig = api;
  api = (url, body, method) => orig(url, url.startsWith('/api/users') && body ? { ...body, lang } : body, method);
  try { await _saveUserI(id); } finally { api = orig; }
};
// Toasts are created after drawing; the observer translates them too.
const _goI = go;
go = function () { _goI(); if ((['hi', 'gu'].includes(curLang()) ? curLang() : 'en') !== LANG) applyLang(); else if (LANG !== 'en') trNode(document.body); };
document.addEventListener('DOMContentLoaded', applyLang);
if (document.readyState !== 'loading') applyLang();
