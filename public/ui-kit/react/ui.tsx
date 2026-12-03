/**
 * UI Kit — React parts (React 18+, no other dependency; works with any router).
 * Needs css/tokens.css + css/kit.css loaded once, and <body class="ui-body">.
 *
 *   import { AppShell, PageHeader, Kpi, Card, Badge, Modal, toast, Toasts } from './ui-kit/react/ui';
 */
import { useEffect, useRef, useState, type ReactNode, type ButtonHTMLAttributes, type InputHTMLAttributes, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function Icon({ name, className, size }: { name: string; className?: string; size?: number }) {
  return <span className={cx('ui-icon', className)} style={size ? { fontSize: size } : undefined} aria-hidden="true">{name}</span>;
}

// ─────────────────────────────────────────── shell

export interface NavItem { label: string; icon: string; href: string; active?: boolean; count?: number }
export interface NavGroup { label: string; items: NavItem[] }
export interface ShellProps {
  brand: { name: string; sub?: string; tag?: string; logo?: string };
  nav: NavGroup[];
  user: { name: string; role: string };
  onLogout?: () => void;
  cta?: { label: string; icon: string; onClick: () => void };
  /** your router's link, e.g. (item, cls, children) => <NavLink to={item.href} className={...}>{children}</NavLink> */
  renderLink?: (item: NavItem, className: string, children: ReactNode) => ReactNode;
  search?: { placeholder?: string; onSubmit: (q: string) => void };
  topRight?: ReactNode;
  showDate?: boolean;
  children: ReactNode;
}

/** Navy sidebar (260px; a drawer under 1024px) + frosted top bar + content area. */
export function AppShell({ brand, nav, user, onLogout, cta, renderLink, search, topRight, showDate = true, children }: ShellProps) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const today = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  const link = (item: NavItem) => {
    const cls = cx('ui-nav-link', item.active && 'is-active');
    const inner = (<><Icon name={item.icon} /><span>{item.label}</span>{!!item.count && <span className="ui-nav-link__count">{item.count}</span>}</>);
    return renderLink ? <div key={item.href} onClick={() => setOpen(false)}>{renderLink(item, cls, inner)}</div>
      : <a key={item.href} href={item.href} className={cls} aria-current={item.active ? 'page' : undefined} onClick={() => setOpen(false)}>{inner}</a>;
  };
  return (
    <div className="ui-shell">
      <aside className={cx('ui-sidebar', open && 'is-open')}>
        <div className="ui-sidebar__brand">
          <div className="ui-sidebar__logo">{brand.logo ? <img src={brand.logo} alt="" /> : brand.name[0]}</div>
          <div style={{ minWidth: 0 }}>
            <p className="ui-sidebar__name">{brand.name}</p>
            {brand.sub && <p className="ui-sidebar__sub">{brand.sub}</p>}
            {brand.tag && <p className="ui-sidebar__tag">{brand.tag}</p>}
          </div>
        </div>
        <nav className="ui-sidebar__nav">
          {nav.map((g) => (
            <div key={g.label}>
              <p className="ui-sidebar__group">{g.label}</p>
              {g.items.map(link)}
            </div>
          ))}
        </nav>
        {cta && <div className="ui-sidebar__cta"><button className="ui-btn" style={{ color: '#fff' }} onClick={cta.onClick}><Icon name={cta.icon} />{cta.label}</button></div>}
        <div className="ui-sidebar__user">
          <div className="ui-sidebar__avatar">{user.name[0]?.toUpperCase()}</div>
          <div style={{ minWidth: 0 }}>
            <p className="ui-sidebar__user-name">{user.name}</p>
            <p className="ui-sidebar__user-role">{user.role}</p>
          </div>
          {onLogout && <button className="ui-sidebar__icon-btn" title="Log out" onClick={onLogout}><Icon name="logout" size={18} /></button>}
        </div>
      </aside>
      <div className={cx('ui-sidebar-backdrop', open && 'is-open')} onClick={() => setOpen(false)} />
      <div className="ui-main">
        <header className="ui-topbar">
          <div className="ui-topbar__left">
            <button className="ui-icon-btn ui-menu-btn" title="Menu" onClick={() => setOpen(true)}><Icon name="menu" /></button>
            {search && (
              <form className="ui-search" role="search" onSubmit={(e) => { e.preventDefault(); if (q.trim()) search.onSubmit(q.trim()); }}>
                <Icon name="search" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={search.placeholder ?? 'Search…'} />
              </form>
            )}
          </div>
          <div className="ui-topbar__right">
            {showDate && <span className="ui-date-pill"><Icon name="calendar_today" />{today}</span>}
            {topRight}
            {onLogout && <button className="ui-icon-btn ui-icon-btn--danger" title="Log out" onClick={onLogout}><Icon name="logout" /></button>}
          </div>
        </header>
        <main className="ui-content">{children}</main>
      </div>
      <Toasts />
    </div>
  );
}

/** Login / set-password screens: brand panel on the left, white card on the right. */
export function AuthLayout({ logo, eyebrow, headline, pills, footnote, watermarkIcon = 'dashboard', title, subtitle, children }: {
  logo?: string; eyebrow?: string; headline: ReactNode; pills?: string[]; footnote?: string; watermarkIcon?: string;
  title: string; subtitle: string; children: ReactNode;
}) {
  return (
    <div className="ui-auth">
      <div className="ui-auth__brand">
        <Icon name={watermarkIcon} className="ui-auth__watermark" />
        {logo ? <div className="ui-auth__logo"><img src={logo} alt="" /></div> : <span />}
        <div>
          {eyebrow && <p className="ui-sidebar__group" style={{ padding: 0 }}>{eyebrow}</p>}
          <h2 className="ui-auth__headline">{headline}</h2>
          {pills && <div className="ui-auth__pills">{pills.map((p) => <span key={p}>{p}</span>)}</div>}
        </div>
        <p className="ui-sidebar__group" style={{ padding: 0, margin: 0 }}>{footnote}</p>
      </div>
      <div className="ui-auth__form">
        <div className="ui-auth__card">
          <h1>{title}</h1>
          <p>{subtitle}</p>
          {children}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────── page parts

export function PageHeader({ eyebrow, title, subtitle, actions }: { eyebrow?: string; title: string; subtitle?: string; actions?: ReactNode }) {
  return (
    <div className="ui-page-header">
      <div>
        {eyebrow && <p className="ui-eyebrow">{eyebrow}</p>}
        <h1 className="ui-page-header__title">{title}</h1>
        {subtitle && <p className="ui-page-header__sub">{subtitle}</p>}
      </div>
      {actions && <div className="ui-page-header__actions">{actions}</div>}
    </div>
  );
}

export function Card({ title, subtitle, action, footer, children, padded = false, className }: {
  title?: string; subtitle?: string; action?: ReactNode; footer?: ReactNode; children: ReactNode; padded?: boolean; className?: string;
}) {
  return (
    <section className={cx('ui-card', className)}>
      {(title || action) && (
        <div className="ui-card__head">
          <div>{title && <h3 className="ui-card__title">{title}</h3>}{subtitle && <p className="ui-card__sub">{subtitle}</p>}</div>
          {action}
        </div>
      )}
      {padded ? <div className="ui-card__body">{children}</div> : children}
      {footer && <div className="ui-card__foot">{footer}</div>}
    </section>
  );
}

export function Kpi({ label, value, icon, note, tone, onClick }: {
  label: string; value: ReactNode; icon?: string; note?: string; tone?: 'amber' | 'green' | 'red' | 'white' | 'hero'; onClick?: () => void;
}) {
  const cls = cx('ui-kpi', tone && `ui-kpi--${tone}`);
  const body = (<><div><p className="ui-kpi__label">{label}</p><p className="ui-kpi__value">{value}</p>{note && <p className="ui-kpi__note">{note}</p>}</div>{icon && <div className="ui-kpi__icon"><Icon name={icon} /></div>}</>);
  return onClick ? <button type="button" className={cls} style={{ border: 0, textAlign: 'left', cursor: 'pointer' }} onClick={onClick}>{body}</button> : <div className={cls}>{body}</div>;
}

export type BadgeTone = 'gray' | 'blue' | 'emerald' | 'amber' | 'orange' | 'red' | 'violet' | 'cyan' | 'indigo';
/** Map each status of your app to a tone once (e.g. { draft: 'gray', open: 'blue', done: 'emerald', late: 'red' }). */
export function Badge({ label, tone = 'gray', pulse, size }: { label: string; tone?: BadgeTone; pulse?: boolean; size?: 'sm' }) {
  return <span className={cx('ui-badge', `ui-badge--${tone}`, pulse && 'ui-badge--pulse', size === 'sm' && 'ui-badge--sm')}>{label}</span>;
}

export function TrafficLight({ on, size, label }: { on: 'red' | 'yellow' | 'green' | 'none'; size?: 'sm'; label?: string }) {
  return (
    <span className="ui-row" style={{ gap: 8 }} role="img" aria-label={`${on} light${label ? `: ${label}` : ''}`}>
      <span className={cx('ui-light', size === 'sm' && 'ui-light--sm')} data-on={on}><i /><i /><i /></span>
      {label && <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ui-text-2)' }}>{label}</span>}
    </span>
  );
}

export function Progress({ done, total, unit = '' }: { done: number; total: number; unit?: string }) {
  const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return (
    <div>
      <div className={cx('ui-progress', pct >= 100 ? 'ui-progress--green' : pct > 0 && 'ui-progress--amber')}><span style={{ ['--value' as string]: `${pct}%` }} /></div>
      <p className="ui-progress__text">{done}/{total}{unit && ` ${unit}`}</p>
    </div>
  );
}

export function Empty({ icon = 'inbox', title, text, action, good }: { icon?: string; title: string; text?: string; action?: ReactNode; good?: boolean }) {
  return (
    <div className={cx('ui-empty', good && 'ui-empty--good')}>
      <Icon name={good ? 'verified' : icon} />
      <p className="ui-empty__title">{title}</p>
      {text && <p className="ui-empty__text">{text}</p>}
      {action}
    </div>
  );
}

export function Alert({ tone = 'error', children }: { tone?: 'error' | 'warning' | 'success' | 'info'; children: ReactNode }) {
  const icon = { error: 'error', warning: 'warning', success: 'check_circle', info: 'info' }[tone];
  return <div role={tone === 'error' ? 'alert' : 'status'} className={`ui-alert ui-alert--${tone}`}><Icon name={icon} /><span>{children}</span></div>;
}

export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: string; count?: number; icon?: string }[] }) {
  return (
    <div className="ui-tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={t.value === value} className={cx('ui-tab', t.value === value && 'is-active')} onClick={() => onChange(t.value)}>
          {t.icon && <Icon name={t.icon} size={16} />}{t.label}{t.count !== undefined && <span className="ui-tab__count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Steps({ steps, current }: { steps: string[]; current: number }) {
  return (
    <div className="ui-steps">
      {steps.map((s, i) => (
        <div key={s} className={cx('ui-step', i < current && 'is-done', i === current && 'is-current')}>
          <span className="ui-step__circle">{i < current ? <Icon name="check" size={18} /> : i + 1}</span>{s}
        </div>
      ))}
    </div>
  );
}

export function Skeleton({ kind = 'text', width, height }: { kind?: 'text' | 'kpi' | 'row'; width?: number | string; height?: number }) {
  return <div className={`ui-skeleton ui-skeleton--${kind}`} style={{ width, height }} />;
}

// ─────────────────────────────────────────── buttons & fields

type BtnVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-soft' | 'success';
export function Button({ variant = 'primary', size, icon, loading, block, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: BtnVariant; size?: 'sm'; icon?: string; loading?: boolean; block?: boolean;
}) {
  return (
    <button className={cx('ui-btn', `ui-btn--${variant}`, size === 'sm' && 'ui-btn--sm', block && 'ui-btn--block', className)} disabled={loading || rest.disabled} {...rest}>
      {loading ? <span className="ui-spinner" /> : icon && <Icon name={icon} />}{children}
    </button>
  );
}

function Field({ label, hint, error, required, id, children }: { label?: string; hint?: string; error?: string | null; required?: boolean; id?: string; children: ReactNode }) {
  return (
    <div className="ui-field">
      {label && <label className="ui-label" htmlFor={id}>{label}{required && <span className="ui-req"> *</span>}</label>}
      {children}
      {error ? <p className="ui-error-text">{error}</p> : hint && <p className="ui-hint">{hint}</p>}
    </div>
  );
}
type FieldProps = { label?: string; hint?: string; error?: string | null };
export function Input({ label, hint, error, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & FieldProps) {
  return <Field label={label} hint={hint} error={error} required={rest.required} id={rest.id}><input className={cx('ui-input', error && 'is-invalid', className)} {...rest} /></Field>;
}
export function Select({ label, hint, error, className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & FieldProps) {
  return <Field label={label} hint={hint} error={error} required={rest.required} id={rest.id}><select className={cx('ui-select', error && 'is-invalid', className)} {...rest}>{children}</select></Field>;
}
export function Textarea({ label, hint, error, className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & FieldProps) {
  return <Field label={label} hint={hint} error={error} required={rest.required} id={rest.id}><textarea className={cx('ui-textarea', error && 'is-invalid', className)} {...rest} /></Field>;
}

// ─────────────────────────────────────────── overlays

export function Modal({ title, onClose, children, size }: { title: string; onClose: () => void; children: ReactNode; size?: 'wide' | 'narrow' }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    document.body.style.overflow = 'hidden';
    ref.current?.querySelector<HTMLElement>('input, select, textarea, button:not(.ui-modal__close)')?.focus();
    return () => { window.removeEventListener('keydown', key); document.body.style.overflow = ''; };
  }, [onClose]);
  return (
    <div className="ui-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className={cx('ui-modal', size && `ui-modal--${size}`)} role="dialog" aria-modal="true" aria-label={title}>
        <div className="ui-modal__head">
          <h2 className="ui-modal__title">{title}</h2>
          <button className="ui-modal__close" onClick={onClose} title="Close"><Icon name="close" size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Ask before anything that cannot be undone. */
export function Confirm({ title, text, confirmLabel = 'Yes, go ahead', danger, onConfirm, onClose }: {
  title: string; text: ReactNode; confirmLabel?: string; danger?: boolean; onConfirm: () => void | Promise<void>; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose} size="narrow">
      <p className="ui-muted" style={{ marginTop: 0 }}>{text}</p>
      <div className="ui-form-actions">
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button variant={danger ? 'danger' : 'primary'} loading={busy} onClick={async () => { setBusy(true); try { await onConfirm(); onClose(); } finally { setBusy(false); } }}>{confirmLabel}</Button>
      </div>
    </Modal>
  );
}

type ToastType = 'success' | 'error' | 'info' | 'warning';
let push: ((m: string, t: ToastType) => void) | null = null;
/** toast('Saved') · toast('Could not save', 'error') — needs <Toasts /> once (AppShell has it). */
export function toast(message: string, type: ToastType = 'success') { push?.(message, type); }
export function Toasts() {
  const [list, setList] = useState<{ id: number; message: string; type: ToastType }[]>([]);
  useEffect(() => {
    let n = 0;
    push = (message, type) => {
      const id = ++n;
      setList((l) => [...l, { id, message, type }]);
      setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), 3500);
    };
    return () => { push = null; };
  }, []);
  const icon = { success: 'check_circle', error: 'error', info: 'info', warning: 'warning' };
  return (
    <div className="ui-toasts" aria-live="polite">
      {list.map((t) => <div key={t.id} className={`ui-toast ui-toast--${t.type}`}><Icon name={icon[t.type]} />{t.message}</div>)}
    </div>
  );
}
