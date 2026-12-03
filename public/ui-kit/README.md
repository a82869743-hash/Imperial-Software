# UI Kit (from the APFI ERP look, made general)

The same look and feel as the APFI software (navy sidebar, frosted top bar, light grey page,
white cards, blue-gradient buttons, pill badges), but with no APFI pages, words or logic in it.
Use it in any business app: ERP, CRM, booking, billing, inventory, service desk.

**Light theme only. No dark mode.**

```
UI Kit/
  css/tokens.css             colours, fonts, radius, shadows, sizes  ← re-brand here
  css/kit.css                every component, plain CSS, all classes start with "ui-"
  tailwind/tailwind-preset.js  Tailwind 3: bg-brand, text-ink-2, shadow-card… (reads tokens.css)
  tailwind/theme.css         the same for Tailwind 4
  react/ui.tsx               React parts: AppShell, PageHeader, Kpi, Card, Badge, Modal, Confirm, toast…
  demo.html                  every part on one page; open it in a browser
```

---

## 1. Put it in a project

**Fonts and icons** — in `index.html` `<head>`:

```html
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=Manrope:wght@600;700;800&family=JetBrains+Mono:wght@400;600;700&display=swap" rel="stylesheet" />
<link href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined:opsz,wght,FILL,GRAD@20..48,100..700,0..1,-50..200&display=swap" rel="stylesheet" />
```

**CSS** — copy the `UI Kit` folder into the project (for example `src/ui-kit/`), then load it once:

```ts
// main.tsx
import './ui-kit/css/tokens.css';
import './ui-kit/css/kit.css';
```

and put `class="ui-body"` on `<body>`.

**Tailwind (optional)** — Tailwind 3: `presets: [uiKit]` from `tailwind/tailwind-preset.js`.
Tailwind 4: import `tailwind/theme.css` after `tokens.css`. Then `bg-brand`, `text-ink-2`, `shadow-card`,
`font-headline` follow the same colours.

**React** — `import { AppShell, PageHeader, Kpi, Card, Badge, Button, Input, Modal, toast } from './ui-kit/react/ui'`.
No router or animation library needed. Give `AppShell` a `renderLink` for your router's `<Link>`.

### Moving an existing app over (pages stay the same, only the look changes)

1. Load the fonts, `tokens.css`, `kit.css`, and add `ui-body` to `<body>`.
2. Set the 6 brand colours in `tokens.css` (or keep the navy).
3. Replace the app's layout (sidebar + header) with `AppShell` (or the `ui-shell` markup from `demo.html`).
   Keep the app's own menu items, routes and roles; only feed them into `nav`.
4. Top of every page → `PageHeader` (eyebrow = section, title = page, subtitle = one plain line, actions on the right).
5. Then page by page, swap the class names (table below). Don't change what a page does, only how it looks.
6. Remove the old CSS framework / theme file once no page uses it.

| Old thing | Use |
| --- | --- |
| main button | `ui-btn ui-btn--primary` |
| other buttons | `ui-btn ui-btn--secondary` / `--ghost` / `--danger` / `--danger-soft`; small: add `ui-btn--sm` |
| text input / select / textarea | `ui-input` / `ui-select` / `ui-textarea`, with `ui-label` above inside a `ui-field` |
| form layout | `ui-form-grid` (2 columns, 1 on phones), wide field `ui-span-2`, buttons in `ui-form-actions` |
| panel / box | `ui-card` with `ui-card__head` (title + action) and `ui-card__body` |
| stat box | `ui-kpi` inside `ui-kpis` |
| table | `ui-table` inside `ui-table-wrap` inside a `ui-card` |
| status label | `ui-badge ui-badge--<tone>` |
| error / info box | `ui-alert ui-alert--error` / `--warning` / `--success` / `--info` |
| popup | `ui-modal-backdrop` > `ui-modal` |
| loading | `ui-skeleton` shapes, never a spinner over a whole page |
| "no data" | `ui-empty` with a next step button |

---

## 2. Re-brand

Only the BRAND block in `tokens.css`:

| Token | APFI value | Used for |
| --- | --- | --- |
| `--ui-brand` | `#1E3A8A` navy | primary buttons, active menu, focus ring, shadows |
| `--ui-brand-bright` | `#2563EB` | gradient end, links, hero KPI, IDs in tables |
| `--ui-brand-soft` | `#EBF0FF` | tinted KPI tiles, hover rows |
| `--ui-brand-deep` | `#0F1D3D` | top of sidebar / login panel gradient |
| `--ui-accent` / `-bright` | cyan `#06B6D4` / `#22D3EE` | the ONE sidebar call-to-action |

Pick a dark brand colour (white text must read on it). Logo: on the navy sidebar, put it on the white
44 px tile (`ui-sidebar__logo`); use a mark-only logo there and the full logo on the login screen.

---

## 3. Look rules

- **Page**: `#F0F4F8` grey background; content sits on white cards (`ui-card`, radius 16 px, very soft shadow).
- **Type**: titles and big numbers in **Manrope 800**; everything else **Inter**; codes, IDs, dates, quantities in **JetBrains Mono**.
- **Sizes**: page title 30 px · card title 18 px · body 14 px · table text 14 px / 12 px · labels 11–12 px UPPERCASE, wide letter-spacing · hints 10–11 px.
- **Colour means something**: red = late / error / delete · amber = due soon / needs a look · green = done / OK · blue = in progress / info · grey = not started / closed. Never colour just for decoration.
- **Buttons**: one primary (blue gradient) per screen area; the rest secondary (white, blue border) or ghost. Destructive = red, and always asks first.
- **Icons**: Material Symbols Outlined, 20 px in menus, 18 px in buttons. Always with a word next to it, except well-known icon buttons (menu, close, logout, notifications), which get a `title`.
- **Corners**: 8 px chips · 12 px inputs, buttons, KPI tiles · 16 px cards · 24 px modals.
- **Motion**: content fades up 12 px in 0.35 s; modals scale in; toasts slide from the right. Nothing bounces or loops (except the pulse dot on a "live" badge). Respects "reduce motion".

---

## 4. UX rules (how the APFI screens behave)

1. **Plain words.** Say what happens in everyday language: "Save order", "Send to vendor", not "Submit" or "Execute". Errors say what to do next: "Enter the GST number (15 letters)", never "Validation failed".
2. **Every page starts the same**: `PageHeader` — eyebrow (section), title, one-line subtitle, actions on the right.
3. **Dashboard first answers "what needs me today?"**: KPI row (4 tiles, one hero), then the main list (8 columns) and a "Needs attention" side panel (4 columns) with red/amber dots.
4. **Lists**: newest or most urgent first; search box + a few filters above the table; whole row clickable to open the record; ID in bold brand colour; status as a badge; numbers right-aligned in mono; long text wraps in its own column.
5. **Never a blank screen**: skeletons while loading; an empty state that says why it's empty and gives the next step ("No orders yet" + "Add first order").
6. **Forms**: labels above fields, required marked with a red *, 2 columns on desktop, 1 on phones; the primary action bottom-right; the button shows a spinner and is disabled while saving; errors under the field and a summary `ui-alert` on top.
7. **Ask before anything that can't be undone** (`Confirm`): say exactly what will happen ("Delete PO 4521 and its 6 lines? This cannot be undone.").
8. **Confirm every action**: a toast after save/send/delete ("Order saved"); red toast with the reason when it fails.
9. **Settings and integrations**: one card per thing, with a green/grey dot for connected, a plain explanation, and the help steps inside a `<details>`.
10. **Roles**: show people only the menu items they can open; a page they can't open says so plainly instead of erroring.
11. **Phones**: sidebar becomes a drawer (menu button in the top bar), tables scroll sideways inside their card, form grids drop to 1 column, tap targets at least 40 px.
12. **Print**: sidebar, top bar and buttons hide; A4 portrait; table headers repeat on each page.
13. **Dates** `04 Dec 2026`, money `₹1,25,000` (Indian grouping), quantities with units ("120 pcs").

---

## 5. Page recipes

**Dashboard** — `PageHeader` → `ui-kpis` (4 × `Kpi`, the money one `tone="hero"`) → `ui-grid`: `ui-col-8` card with a table + "View all →" in the head, `ui-col-4` card "Needs attention" as a `ui-list`.

**List page** — `PageHeader` (+ "New …" primary button) → optional `Tabs` (All / Open / Late with counts) → `ui-card` with `ui-filters`, `ui-table`, `ui-pager`.

**Record page** — `ui-crumbs` → `PageHeader` (title = record no., status badge + actions) → `ui-card` with `ui-dl` key facts → `Steps` for where it is in the flow → line-items table → `ui-timeline` history.

**Form page / modal** — `ui-card` › `ui-card__body` › `ui-form-grid` › `ui-form-actions` (Cancel ghost + Save primary). Short forms (≤ 5 fields) go in a `Modal`.

**Settings** — stacked `ui-card`s, one per area; switches (`ui-switch`) for on/off.

**Login** — `AuthLayout`: navy panel with logo, one-line promise and 2–3 pills; white card with the form.

`demo.html` shows each of these.
