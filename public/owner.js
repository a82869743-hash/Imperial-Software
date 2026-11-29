/* Owner view (Daddy, Kaka): Super Admin logins marked "simple" open to four big numbers and nothing else.
   Tapping a number opens a plain list. The full system stays one tap away. Loaded after access.js. */

let fullView = false;
const ownerView = () => !!(S && S.user && me() && me().simple && !fullView);
const monthKey = () => today().slice(0, 7);
const monthName = (m = monthKey()) => new Date(m + '-01T00:00:00').toLocaleString('en-IN', { month: 'long', year: 'numeric' });

function ownerNumbers() {
  const m = monthKey(), orders = S.orders.filter(inDiv), pays = S.payments.filter(inDiv), wos = S.workorders.filter(inDiv);
  const monthOrders = orders.filter(o => (o.date || '').startsWith(m));
  const got = pays.filter(p => p.status === 'Received' && (p.paidOn || p.due || '').startsWith(m));
  const pend = pays.filter(p => p.status === 'Pending' || p.status === 'Paused till approval');
  const late = pend.filter(p => p.due && p.due < today());
  const sent = wos.filter(w => (w.dispatchedOn || '').startsWith(m)), ready = wos.filter(w => (flowOf(w)[w.stage] || {}).kind === 'ship');
  const sum = (l, f) => l.reduce((a, x) => a + f(x), 0), pay = p => toINR(p.amount, p.currency);
  return { monthOrders, got, pend, late, sent, ready,
    orderVal: sum(monthOrders, o => toINR(orderTotal(o), o.currency)), gotVal: sum(got, pay), pendVal: sum(pend, pay), lateVal: sum(late, pay) };
}

function ownerDash() {
  const n = ownerNumbers(), waiting = approvalsFor().filter(a => a.mine).length;
  const months = [...Array(6)].map((_, i) => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 5 + i); return d.toISOString().slice(0, 7); });
  const vals = months.map(mo => S.orders.filter(inDiv).filter(o => (o.date || '').startsWith(mo)).reduce((a, o) => a + toINR(orderTotal(o), o.currency), 0));
  const max = Math.max(1, ...vals);
  const tile = (key, tone, label, big, sub, extra = '') => `<button class="own-t ${tone}" onclick="ownerList('${key}')"><span class="k">${label}</span><span class="v">${big}</span><span class="s">${sub}</span>${extra}<i data-lucide="chevron-right" class="go"></i></button>`;
  return `<div class="own">
    <div class="own-h"><div><h1>Namaste, ${esc(me().name.split(' ')[0])}</h1><p>${monthName()} · ${S.division === 'all' ? 'All companies' : esc(coName(S.division))}</p></div></div>
    ${waiting ? `<a class="own-ap" href="#approvals"><i data-lucide="stamp"></i><span><b>${waiting}</b> ${waiting === 1 ? 'item needs' : 'items need'} your approval</span><i data-lucide="chevron-right"></i></a>` : ''}
    <div class="own-g">
      ${tile('orders', '', 'Orders this month', n.monthOrders.length, `${inrShort(n.orderVal)} in value`,
        `<span class="own-bars" aria-label="Order value, last 6 months">${vals.map((v, i) => `<i style="height:${Math.max(6, v / max * 100)}%" title="${monthName(months[i])}: ${inrShort(v)}"></i>`).join('')}</span>`)}
      ${tile('got', 'ok', 'Payments received', inrShort(n.gotVal), `${n.got.length} payment${n.got.length === 1 ? '' : 's'} this month`)}
      ${tile('pend', n.lateVal ? 'warn' : '', 'Payments pending', inrShort(n.pendVal), n.lateVal ? `<b>${inrShort(n.lateVal)}</b> of it overdue` : 'Nothing overdue')}
      ${tile('sent', '', 'Dispatched', n.sent.length, `${n.ready.length} ready to go`)}
    </div>
    <button class="btn own-full" onclick="fullView=true;rerender()"><i data-lucide="layout-grid"></i> Open the full system</button>
  </div>`;
}

function ownerList(key) {
  const n = ownerNumbers(), row = (a, b, c, tone = '') => `<div class="own-r"><div><b>${a}</b><span>${b}</span></div><span class="amt ${tone}">${c}</span></div>`;
  const pay = p => money(p.amount, p.currency);
  const lists = {
    orders: ['Orders this month', n.monthOrders.map(o => row(esc(o.client), `${o.id} · ${esc(prod(o.productId).name || '')} · ${esc(o.status || '')}`, inrShort(toINR(orderTotal(o), o.currency))))],
    got: ['Payments received', n.got.map(p => row(esc(p.client), `${p.order} · ${esc(p.label || '')} · ${p.paidOn || p.due || ''}`, pay(p), 'ok'))],
    pend: ['Payments pending', [...n.pend].sort((a, b) => (a.due || '').localeCompare(b.due || '')).map(p => row(esc(p.client), `${p.order} · due ${p.due || '—'}${p.due && p.due < today() ? ' · <em>overdue</em>' : ''}`, pay(p), p.due && p.due < today() ? 'warn' : ''))],
    sent: ['Dispatched this month', n.sent.map(w => row(esc(w.client), `${w.id} · ${w.dispatchedOn}`, `${w.qty} ${w.unit}`)).concat(n.ready.map(w => row(esc(w.client), `${w.id} · ready to go`, `${w.qty} ${w.unit}`)))]
  };
  const [title, rows] = lists[key];
  modal(title, `<div class="own-l">${rows.join('') || '<p class="muted">Nothing here yet.</p>'}</div>`);
}

const _dashOwner = PAGES.dashboard;
PAGES.dashboard = () => ownerView() ? ownerDash() : _dashOwner();

// Simple menu for the owner view; a way back from the full system.
const _navOwner = renderNav;
renderNav = function () {
  _navOwner();
  document.body.classList.toggle('owner', ownerView());
  if (!me().simple) return;
  const nav = $('#nav');
  if (ownerView()) {
    const n = approvalsFor().filter(a => a.mine).length;
    nav.innerHTML = `<a href="#dashboard" class="${S.route === 'dashboard' ? 'on' : ''}"><i data-lucide="layout-dashboard"></i>Overview</a>
      <a href="#approvals" class="${S.route === 'approvals' ? 'on' : ''}"><i data-lucide="stamp"></i>Approvals${n ? `<span class="cnt">${n}</span>` : ''}</a>
      <a href="javascript:void 0" onclick="fullView=true;rerender()"><i data-lucide="layout-grid"></i>Full system</a>`;
  } else nav.insertAdjacentHTML('afterbegin', `<a href="javascript:void 0" onclick="fullView=false;location.hash='dashboard';rerender()"><i data-lucide="sparkles"></i>Simple view</a>`);
};
