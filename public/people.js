/* People section per company. Team, attendance, leave and training show only the people of the company picked in
   the top bar (people with no company, like group HR, show everywhere). Imperial Agro and Imperial Chem Incorporation
   share everything else, but each has its own staff and trainees. The server does the same for company logins. */

const inPeople = u => S.division === 'all' || !(u.divs || []).length || u.divs.includes(S.division);
const PEOPLE_USER_KEYS = ['attendance', 'leaves', 'tasks', 'results'], PEOPLE_DIV_KEYS = ['modules', 'tests'];
// Draw a page with only this company's people in view, then put the full lists back.
function withPeople(fn) {
  return function (...a) {
    if (!S || S.division === 'all' || !Array.isArray(S.users)) return fn.apply(this, a);
    const saved = { users: S.users }, ids = new Set(S.users.filter(inPeople).map(u => u.id));
    S.users = S.users.filter(inPeople);
    PEOPLE_USER_KEYS.forEach(k => { if (Array.isArray(S[k])) { saved[k] = S[k]; S[k] = S[k].filter(r => !r || !r.user || ids.has(r.user)); } });
    PEOPLE_DIV_KEYS.forEach(k => { if (Array.isArray(S[k])) { saved[k] = S[k]; S[k] = S[k].filter(r => !r || !r.div || r.div === S.division); } });
    try { return fn.apply(this, a); } finally { Object.assign(S, saved); }
  };
}
['team', 'attendance', 'training'].forEach(p => { if (PAGES[p]) PAGES[p] = withPeople(PAGES[p]); });
hrDash = withPeople(hrDash);
staffDash = withPeople(staffDash);
