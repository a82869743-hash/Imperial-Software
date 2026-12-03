# Deploying Imperial ERP

The app is one Node.js server with a SQLite database. Everything it stores (database, uploaded photos and files,
daily backups) lives in one data folder. In production it runs in Docker behind Caddy, which gets and renews the
HTTPS certificate on its own.

## What you need

- A Linux server (VPS or office machine) with **2 GB RAM, 1–2 vCPU, 40 GB disk**. Ubuntu 22.04 or 24.04 is a good default.
  Any provider works: DigitalOcean, AWS Lightsail, Hetzner, a Hostinger VPS, or a machine in the office.
- A domain or subdomain for the app, e.g. `erp.imperialagro.in`.
- Ports **80** and **443** open to the internet. Caddy uses port 80 to prove you own the domain.

## Option A: Docker (recommended)

1. **Point the domain at the server.** In your DNS, add an `A` record for `erp.imperialagro.in` with the server's IP address.
2. **Install Docker** on the server:
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
3. **Copy the app to the server**, e.g. into `/opt/imperial`, using `git clone` or by uploading the folder.
4. **Create the settings file:**
   ```bash
   cd /opt/imperial
   cp .env.example .env
   nano .env
   ```
   Set `DOMAIN`, `ADMIN_EMAIL` and a long `ADMIN_PASSWORD`. The admin details are used only on the very first start.
5. **Start it:**
   ```bash
   docker compose up -d --build
   ```
6. Open `https://erp.imperialagro.in`. It can take up to a minute the first time while the certificate is issued.
   Sign in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`, then choose **Start empty**.

### Updating to a new version

```bash
cd /opt/imperial
git pull
docker compose up -d --build
```

Data is kept in the `erp-data` Docker volume, so updates and restarts never touch it.

### Checking that it runs

```bash
docker compose ps
docker compose logs -f erp
```

`https://your-domain/healthz` returns `{"ok":true}` when the app and database are healthy.

## Option B: without Docker

For a server where Docker isn't wanted. Needs Node.js 22 or newer.

```bash
sudo useradd --system --home /opt/imperial-erp imperial
sudo mkdir -p /opt/imperial-erp /var/lib/imperial-erp
# copy the app into /opt/imperial-erp, then:
cd /opt/imperial-erp && sudo npm ci --omit=dev
sudo cp .env.example .env && sudo nano .env        # set ADMIN_EMAIL / ADMIN_PASSWORD
sudo chown -R imperial:imperial /opt/imperial-erp /var/lib/imperial-erp
sudo cp deploy/imperial-erp.service /etc/systemd/system/
sudo systemctl enable --now imperial-erp
```

The app then listens on port 3000. Put Caddy or Nginx in front of it for HTTPS. With Caddy, the
`deploy/Caddyfile` works as is if you change `erp:3000` to `localhost:3000`.

## Connecting WhatsApp, Outlook and Tally

Everything works in **test mode** without these: WhatsApp messages and mails wait in **Admin → WhatsApp and mail outbox**,
and sign-in codes show there too. Add each connection when its account is ready, in `.env`, then `docker compose up -d`.

### WhatsApp Business (alerts, sign-in codes, e-invoices, sample dockets)
1. In Meta Business Manager, verify the business and add a phone number to the WhatsApp Business (Cloud) API.
   An Indian provider such as Interakt, AiSensy or Gupshup can do this for you.
2. Get three message templates approved: `imperial_alert` (utility, body `{{1}}`), `imperial_otp` (authentication)
   and `imperial_document` (utility, document header, body `{{1}}`).
3. Set `WA_TOKEN` (a permanent access token) and `WA_PHONE_ID`, and set `PUBLIC_URL` to the CRM address.
4. Each person's mobile number goes in **Admin → Users**. Alerts follow their modules, features and companies.

### Mailboxes with email and password (easiest)
In the CRM, **Mail → Mailboxes → Connect a mailbox**: type the email address and its password, and click Connect. The
mail server is found by itself (Gmail, Google Workspace, Outlook.com, Microsoft 365, Zoho, GoDaddy, Hostinger, Titan,
Yahoo, Rediff, or the company's own server from its mail records); the login is tested before anything is saved. Staff
can connect their own work mailbox from the Mail page. New mail comes in every 3 minutes (PDF attachments are read for
the agents) and replies go out from that mailbox, threaded, with a copy in Sent.
- **Gmail / Google Workspace, Yahoo, Outlook.com**: use an **App Password** (needs 2-step verification on the account).
- **Microsoft 365**: password sign-in for mail apps is often turned off; the IT admin can allow IMAP and
  "Authenticated SMTP" for the mailbox, or use the admin keys below for all mailboxes.
- **Zoho**: turn on IMAP access in Zoho Mail settings.
- Passwords are stored encrypted (AES-256-GCM). The key is in `/data/mail.key`, made on first start; keep it with the
  backups, or set `MAIL_SECRET` yourself. If the key is lost, mailboxes have to be connected again.
- The server needs outbound access to the mail servers (ports 993 and 465 or 587).

### Outlook mail (Microsoft 365 admin keys)
1. In Microsoft Entra ID (Azure), register an app with the application permissions **Mail.Read** and **Mail.Send**
   and grant admin consent. Limit it to the company mailboxes with an application access policy.
2. Set `MS_TENANT_ID`, `MS_CLIENT_ID` and `MS_CLIENT_SECRET`.
3. In the CRM, **Mail → Mailboxes**: add each mailbox, its company, whether it is that company's default, and who may use it.

### Tally
1. Set a long random `TALLY_KEY` in `.env`.
2. On the Tally computer, follow `tally-connector/README.md` (Node.js, `connector.env`, `run.bat`).
3. In the CRM, **Invoices → Tally settings**: ledger and company names exactly as in Tally. Before the first sync,
   use **Mark all waiting as already in Tally** for invoices that were entered by hand.

### IndiaMART and TradeIndia leads
Paid seller accounts only. IndiaMART: Lead Manager → CRM API key → `INDIAMART_KEY`. TradeIndia: My Inquiry API →
`TRADEINDIA_USERID`, `TRADEINDIA_PROFILEID`, `TRADEINDIA_KEY`. The server checks every 10 minutes; **Leads → Fetch** checks now.

### Attendance (location, selfie, face)
Needs HTTPS: phones block camera and location on plain http. HR sets each company's location in **Attendance → settings**,
and registers each person's face once (with consent). Logins that may check in at any company location get the feature
"Check in at any company location" in **Admin → Users**. The face check (face-api.js, MIT licence) runs on the phone and
is compared on the server; photos stay on the server.

### Uploads
Training uploads go up to 1 GB per file (`UPLOAD_MAX_MB`, default 1024). The Caddy setup allows 1100 MB per request.
Make sure the server disk has room; files are kept in the data folder with the backups.

### Follow-up agent (Groq)
Put the Groq key in `.env` as `GROQ_API_KEY` (free tier, console.groq.com → API Keys) and restart. The agent writes
WhatsApp and mail follow-ups for new leads, quotations, payments, samples and dispatches, and drafts replies when a
client writes. Settings are in **Follow-up Agent → Settings** (main login and Marketing Head): on/off, "Ask first" or
"Auto", office hours, working days, cadence per type, tone, channels.
- Only CRM facts go to Groq (names, client-facing product names, quantities, amounts, dates). Recipes, formulations,
  raw materials and internal codes never do, and each text is checked before sending; anything with a number not in
  the CRM or a secret word is replaced by the standard text.
- WhatsApp: follow-ups outside the 24-hour window need an approved **utility** template `imperial_followup` with body
  `{{1}}` (`WA_TPL_FOLLOWUP`). Inside the window (the client wrote in the last 24 hours) plain text is sent.
- Client replies: in Meta → WhatsApp → Configuration set the webhook to `https://<your address>/api/wa/webhook`, the
  verify token to `WA_VERIFY_TOKEN`, subscribe to `messages`, and set `WA_APP_SECRET`. A reply stops that client's
  follow-ups and a reply is drafted for the owner; "STOP" puts the number on the do-not-message list.
- Mail replies are seen from the synced Outlook mailboxes.

### WhatsApp by QR, reply bot and campaigns
Leave `WA_TOKEN` empty to use the company phone itself: **AI Automation → WhatsApp → Link WhatsApp**, then on the phone
WhatsApp → Linked devices → Link a device → scan the QR (main login or Marketing Head). The phone stays the main device;
the link is saved in `/data/wa-auth` and reconnects after restarts. The server needs outbound access to `web.whatsapp.com`.
- **Anti-ban** (same as the GK AutoHerb, O3 and GOC gateways): Baileys 7 with `baileys-antiban` (warm-up of a new
  number over 3 days, rate limiter, ban-risk score with auto-pause of campaigns, ban recovery, WhatsApp's "reachout
  timelock", delivery tracking), reconnects that wait longer each time (5 s → 5 min), warnings for disconnect storms,
  repeated QR re-links and restart loops, "typing…" before each message, a check that the number is on WhatsApp, and
  no campaign messages between 9 pm and 9 am. The ban risk and connection health show on the WhatsApp tab; at high risk
  campaigns pause by themselves and the owners are told. State is kept in `/data/wa-antiban.json` and `/data/wa-health.json`.
- **Reply bot** (`wabot.js`): replies only to clients and real leads, silent for friends and family, quiet for the rest
  of the day once someone types in that chat on the phone. Switch and "Never reply to" list on the same page.
- **Limits** (`wagateway.js`): replies 1.2–2.5 s apart, max 40 a day per number; marketing 3 min apart per number,
  5 a day per number, 1 campaign message a day per number, 30 an hour; campaigns 45–120 s apart with 5–12 minute breaks.
- **Campaigns**: Sales & CRM → Marketing Campaigns.
- Linking a phone this way is not the official WhatsApp Business API. WhatsApp can block numbers that send a lot of
  unwanted messages, so keep campaigns to people who know you, and keep the "Reply STOP" line on.

### Agents and approvals (phase 1)
- **Approvals** (`approvals.js`): every item that needs an OK pops up on the approver's dashboard and goes to their
  WhatsApp. They reply `A12` to approve or `R12 reason` to reject (from the WhatsApp number on their login), or
  `pending` for the list. Reminder after 4 office hours, Daddy and Kaka after 24 hours.
- **Who approves**: quotations and new sales orders: Marketing Head (`approveQuote`, `approveOrder`); payments received:
  Accounts (`confirmReceipt`); campaigns from sales executives: Marketing Head; plus the existing work order, PO,
  vendor, QA, sample and leave approvals.
- **Order agent** reads client POs from WhatsApp and work mail and drafts the sales order for confirmation.
- **Payments agent** reads client WhatsApp messages and screenshots, bank alert mails, bank SMS (`PAY_SMS_KEY`) and
  uploaded statements (Payments → Money received → Upload bank statement).
- **Owner brief**: Gujarati WhatsApp at 8:30 to the owner logins (Daddy, Kaka) with a WhatsApp number on their login.
- **Control Center**: AI Automation → Control Center: switches, emergency stop, brief settings, activity log.

### Agents (phases 2–4)
- **Production agent**: stock check when a work order is approved (shortages only to people who may see recipes),
  late stage / late order nudges, QC hold when a reading is outside the product's QC specs (Products → QC specs).
- **Procurement agent**: low stock and shortages → PO draft from the best approved vendor (Production Head approves),
  vendor asked for the dispatch date after 2 days, reminded when late; vendor WhatsApp replies go onto the PO.
- **Dispatch and invoice agent**: invoice draft when the invoice gate is clear → Accounts checks (`checkInvoice`) →
  numbered invoice; on dispatch the invoice and COA go to the client; e-way bill reminder over ₹50,000.
- **Lead and inquiry agent**: scores new leads hot/warm/cold and assigns them in turn to sales executives; RFQ mails and
  WhatsApp rate requests with a quantity become inquiries with a quotation draft for the Marketing Head; complaint
  mails go to the Marketing Head and the owners.
- **People agent**: HR list at 11:00 (late, no check-out, not checked in), welcome for new joiners, Monday test
  reminders for interns. **Machine agent**: service tasks 3 days ahead, missed services escalated.
- Each one can be switched off in AI Automation → Control Center; the emergency stop stops all of them.

### Phone app and notifications
The CRM can be installed from the browser (Android: menu → Install app; iPhone: Share → Add to Home Screen).
Each person turns on phone notifications in **My account**. HTTPS is required, which the Docker setup provides.

## Backups

- **Automatic:** a copy of the database is written every day to `backups/` inside the data folder.
  The last 14 days are kept; change this with `BACKUP_KEEP` in `.env`.
- **Off the server (do this):** copy the backups and uploaded files somewhere else every night, so a lost server
  doesn't lose data:
  ```bash
  crontab -e
  # add:
  0 2 * * * /opt/imperial/deploy/backup-offsite.sh /opt/imperial-backups
  ```
  Then sync `/opt/imperial-backups` to Google Drive or similar, for example with `rclone`.

### Restoring a backup

```bash
docker compose stop erp
docker compose cp ./imperial-2026-11-27.db erp:/data/imperial.db
docker compose start erp
```

## Security notes

- Sign-in sessions use secure, HTTP-only cookies over HTTPS. After 10 wrong passwords an address is locked for 15 minutes.
- Each company login only ever receives its own company's data. The server enforces this.
- The client-facing pages (`/track/…` for order tracking, `/connect/…` for the call and WhatsApp buttons) open
  only with a private random link. The connect page is limited to 10 requests per hour from each address.
- Don't choose **Load demo data** on the live system. Demo staff share one known password.

## Before going live

- [ ] `.env` has a long `ADMIN_PASSWORD`; the admin changes it after the first sign-in (account menu).
- [ ] Settings → Company & GST: GSTIN, PAN, address and bank details for each company.
- [ ] Settings → WhatsApp & email: the numbers and addresses the mail buttons should connect to.
- [ ] Admin → Users: create the company logins (tick one company under Company access) and the team logins.
- [ ] Attendance → settings: office and plant locations with radius, and shift times.
- [ ] Off-server backup cron job is set up.
- [ ] Test on a phone: selfie check-in, location, dispatch photo upload, training audio recording.
- [ ] Admin → Users: mobile number and language for every login; Daddy and Kaka with Simple owner view.
- [ ] Clients → Import from Excel: bring in the existing client list.
- [ ] WhatsApp, Outlook and Tally connected, or knowingly left in test mode.
