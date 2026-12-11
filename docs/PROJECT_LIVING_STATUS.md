# Dizlee Reconciliation — Living project status

**Purpose:** Single place that describes what this application is, how it is structured, what we have shipped, how Contabo is set up, and what we plan next.

**Maintenance rule (mandatory):** Whenever we change architecture, deploy something on the server, add a major feature, or change ops process, **update this document in the same change** (or immediately after). Do not leave this file stale.

| Field | Value |
|-------|--------|
| Last updated | 2026-12-11 |
| Repo | Dizlee-Reconciliation (MetaZura / team GitHub) |
| Primary authors of this log | Hussnain + Cursor agent sessions |

**Related docs (detail, not replaced by this file):**

| Doc | Role |
|-----|------|
| [`00_README_START_HERE.md`](../00_README_START_HERE.md) | Team handoff index |
| [`README.md`](../README.md) | Quick start |
| [`04_DATABASE_SCHEMA_FOR_CURSOR.md`](../04_DATABASE_SCHEMA_FOR_CURSOR.md) | ERD (may lag Prisma — see pending ERD rule) |
| [`prisma/schema.prisma`](../prisma/schema.prisma) | **Live** schema source of truth |
| [`AUTH_SESSION.md`](AUTH_SESSION.md) | Cookies, scopes, sessions |
| [`CD_CONTABO_VPS.md`](CD_CONTABO_VPS.md) | Contabo Phase-2 handbook (planned stack) |
| [`CD_VERCEL_TIDB.md`](CD_VERCEL_TIDB.md) | Vercel + TiDB CD notes |
| [`PRE_PRODUCTION_SECURITY_CHECKLIST.md`](PRE_PRODUCTION_SECURITY_CHECKLIST.md) | Security smoke list |
| [`CLIENT_REQUESTED_CHANGES.md`](CLIENT_REQUESTED_CHANGES.md) | Client before/after change log |
| [`.cursor/rules/pending-erd-sync.mdc`](../.cursor/rules/pending-erd-sync.mdc) | Schema drift to merge into ERD when asked |

---

## 1. What the product is

Multi-portal **revenue reconciliation** platform for Dizlee / Zain OpCos / Partners:

- OpCos and Partners upload monthly Excel reports (and Partner invoices).
- Dizlee runs reconciliation, alerts on mismatches, generates Revenue Share (RS) Excel, Partner RS PDFs, OpCo invoices.
- Admin configures OpCos, Partners, currencies/FX, report maps, service↔partner maps, email templates, reminder schedules, users.
- Notifications: in-app inbox + optional email (templates, outbox, cron reminders).

---

## 2. Tech stack

| Layer | Choice |
|-------|--------|
| App | Next.js App Router (TypeScript), Tailwind |
| API | Route Handlers under `app/api/*` |
| DB | MySQL 8 (local / Contabo) · TiDB optional for cloud path |
| ORM | Prisma |
| Auth | NextAuth credentials — **two cookie namespaces** (Admin vs main portals) |
| Files | Local `.uploads/` on Contabo · Vercel Blob when on Vercel |
| Process (Contabo) | PM2 + nginx + Certbot |
| CI | GitHub Actions (`.github/workflows/ci.yml`) — lint, typecheck, tests, build |
| CD today | Mostly **manual** on Contabo; Vercel path documented separately |

---

## 3. Application structure

```text
app/
  (admin)/admin/     Admin portal + login
  (auth)/            Shared login / forgot / set password
  (dizlee)/dizlee/   Dizlee (client role) portal
  (opco)/opco/       OpCo portal
  (partner)/partner/ Partner portal
  api/               REST-style route handlers (portal-prefixed)

components/          UI by portal + shared
lib/
  admin|dizlee|opco|partner|platform|auth|…
prisma/              schema, migrations, seed
tests/unit/          Vitest
.github/workflows/   CI
docs/                Ops + handoffs (this file lives here)
```

### Portals & routes

| Portal | URL path | Role claim | Session cookie scope |
|--------|----------|------------|----------------------|
| Admin | `/admin`, `/admin/login` | `admin` | Admin NextAuth (`/api/admin-auth`) |
| Dizlee | `/dizlee` | `client` | Main (`/api/auth`) |
| OpCo | `/opco` | `opco` (+ `opcoId`) | Main |
| Partner | `/partner` | `partner` (+ `partnerId`) | Main |

**Auth gate:** `middleware.ts` + `lib/auth/api-access.ts` (fail-closed API prefixes) + per-route `require*Session`.

---

## 4. Major capabilities (implemented in product)

High-level (not exhaustive):

- Admin: users, OpCos, Partners, currencies & monthly rates, service–partner maps (incl. regulatory fee %, Partner RS %), report mapping, email templates/settings, reminder schedules, audit logs, email delivery browser.
- OpCo: report upload (mapped Excel), invoices from Dizlee, notifications, partner-link / report-map requests, reupload flows.
- Partner: report upload, invoice upload (gateable), Partner RS downloads, notifications.
- Dizlee: report monitoring, reconciliation run/confirm/alert, Partner RS preview/send (retention % + **manual conversion rate** on retention modal), OpCo RS generate/export, invoices (+ attachments), reupload approve/reject, intimations/reminders/outbox, Partner invoice-upload toggle.
- Platform: FX helpers, file response safety (no inline SVG/HTML), soft-delete extension on many models, auth rate limits, cron ledger for reminder idempotency.

Client-facing change history: [`CLIENT_REQUESTED_CHANGES.md`](CLIENT_REQUESTED_CHANGES.md).

### Notifications (summary for reuse)

- Tables: `notifications`, `notification_recipients`, `notification_reads`, `notification_attachments`, `notification_templates`, `email_deliveries`.
- Channels: `SYSTEM` | `EMAIL` | `BOTH`. Inbox shows SYSTEM/BOTH only.
- Recipients: org (`OPCO`/`PARTNER`) or `USER`. Unread = missing row in `notification_reads`.
- Helpers: `lib/platform/notify-*.ts`, broadcast `lib/dizlee/notifications/intimations.ts`.
- Cron: `/api/admin/cron/submission-reminders` (+ Partner RS retention cron) with `Authorization: Bearer CRON_SECRET`.

---

## 5. Contabo server — current reality (as of 2026-12)

**Host:** Contabo VPS `vmi3548173` · public IPv4 **`173.212.230.226`**

### Two app deployments on one VPS

| Role | Branch intent | Disk path (legacy) | PM2 name | Port | Public URL |
|------|---------------|--------------------|----------|------|------------|
| **Client / production (main)** | `main` | `/var/www/Dizlee-Reconciliation-client` | `dizlee-client` | **3001** (`127.0.0.1`) | **`https://recon.dizlee.com`** (also historically `www.dizleerecon.com`) |
| **UAT / testing** | UAT / develop-style | `/var/www/Dizlee-Reconciliation` | `dizlee` | **3000** | Local/hosts style **`reconciliation.dizlee`** (self-signed); not the public client domain |

Also on box: `ir-platform-demo` (separate product, port ~3010) — ignore for Dizlee recon ops.

### nginx behaviour

- `recon.dizlee.com` → `127.0.0.1:3001` (client/main) + Let’s Encrypt.
- `www.dizleerecon.com` / `dizleerecon.com` → same client app (port 3001); was **`default_server`** so **raw IP** redirected users to the client app.
- `reconciliation.dizlee` → port 3000 (UAT), local cert under `/etc/nginx/ssl/`.

### Env notes (do not commit secrets)

- Client: `NEXTAUTH_URL="https://recon.dizlee.com"` (set during domain cutover).
- UAT had been `NEXTAUTH_URL="http://reconciliation.dizlee"` (and earlier IP experiments).
- Process manager: **PM2** (`pm2-root.service`), **not** `dizlee.systemd` (that unit was never created on this VPS).
- Firewall: UFW allows 22/80/443.
- MySQL Community Server running on the VPS.

### Domain cutover done (2026-11)

1. DNS A record: `recon.dizlee.com` → `173.212.230.226` (verified via nslookup).
2. nginx site for `recon.dizlee.com` → proxy to **3001** (main/client).
3. Certbot HTTPS.
4. Updated client `.env` `NEXTAUTH_URL`; `pm2 restart dizlee-client`.
5. Smoke: `GET https://recon.dizlee.com/api/health` → `{"status":"ok",...}`.

**Client guidance:** use **`https://recon.dizlee.com`**, not bare IP (IP may still land on client via default_server, but cookies/auth expect the canonical HTTPS origin).

### Cron on Contabo (required for this host)

Vercel `vercel.json` crons do **not** apply to Contabo. Must install system crontab (or equivalent) calling:

- `https://recon.dizlee.com/api/admin/cron/submission-reminders`
- `https://recon.dizlee.com/api/admin/cron/partner-rs-retention`

With header `Authorization: Bearer $CRON_SECRET` from the **client** `.env`.  
Verify: correct secret ≠ 401; missing/wrong → 401/503 per app rules.

*(Confirm crontab is installed on the live box before calling handover “complete” — see §8.)*

---

## 6. Local development

```bash
npm install
# .env / .env.local with DATABASE_URL, NEXTAUTH_*
npx prisma migrate dev   # or deploy
npm run seed             # local only — never on client prod
npm run dev              # http://localhost:3000
```

Auth rate limits are **disabled** in `next dev`; **enabled** in production.

---

## 7. CI / CD status

### Today

- **CI:** GitHub Actions builds/lints/tests on `main` / `develop` (and PRs).
- **Contabo deploy:** still **full project trees** on disk + PM2 `npm start` from those folders (manual git/pull/build on server historically).

### Manager direction (agreed intent)

- Do **not** keep the whole source repo as the long-term prod layout.
- **Build locally (or in GitHub Actions)** and deploy **runtime artifacts only** to Contabo.
- Prefer later: Next.js `output: 'standalone'` + release folders + `current` symlink; keep `.env` and `.uploads` in a `shared/` dir.
- **No separate build server required** — GitHub-hosted runners can build; Contabo only runs.

### Planned next ops work (track here)

- [ ] **UAT first:** artifact deploy (see §7.1) — do before touching main/client
- [ ] Artifact deploy path for **main/client** (`recon.dizlee.com`) — only after UAT proven
- [ ] Remove legacy full trees after successful cutover + backup
- [ ] GitHub Actions **deploy** workflow (SSH/rsync) for UAT + main
- [ ] Confirm Contabo **crontab** for both cron endpoints
- [ ] Optional: redirect `dizleerecon.com` → `recon.dizlee.com`
- [ ] Optional: Next `standalone` output (smaller uploads)
- [ ] Handover smoke: login all portals, upload, recon, SMTP, cron, backups

### 7.1 UAT artifact deploy (do this first — leave production alone)

**Target:** PM2 `dizlee` · port **3000** · nginx `reconciliation.dizlee`  
**Do not change:** `/var/www/Dizlee-Reconciliation-client`, PM2 `dizlee-client`, `recon.dizlee.com`

**New layout (on server):**

```text
/var/www/dizlee-uat/
  shared/.env          # moved from old tree — never overwrite from laptop casually
  shared/uploads/      # moved .uploads
  releases/<timestamp>/  # each local build lands here
  current -> releases/...  # symlink PM2 uses
```

**Local (UAT branch):** `npm ci` → `npx prisma generate` → `npm run build` → pack `.next`, `public`, `package.json`, `package-lock.json`, `prisma/`, `next.config.ts` → scp to server.

**Server:** unpack into new `releases/...` → link `.env` + `.uploads` → `npm ci --omit=dev` → `npx prisma generate` → point `current` → restart PM2 `dizlee` with cwd=`current`, `-H 127.0.0.1 -p 3000` → smoke health → **then** delete old `/var/www/Dizlee-Reconciliation` full tree (after backup).

---

## 8. Handover checklist (client Contabo)

Use before telling the client “production ready”:

- [x] Public domain HTTPS health OK (`recon.dizlee.com`)
- [ ] Portal + Admin login smoke on domain
- [ ] `CRON_SECRET` set; both crons installed and tested
- [ ] SMTP / Admin email test
- [ ] Migrations applied on **client** DB; no `db seed` on prod
- [ ] No default `Password123!` for real users
- [ ] Uploads persist under private disk; backups/snapshots agreed
- [ ] PM2 `startup` + `save` so reboot restores processes
- [ ] `certbot renew --dry-run` OK
- [ ] UAT clearly separated (hosts/VPN) from public client URL

---

## 9. Security posture (short)

**Strong:** fail-closed API ACL, dual cookies, tenant scoping OpCo/Partner, short JWT, auth rate limits, CSP/HSTS, private storage patterns, cron Bearer secret.

**Gaps to remember:** soft-delete `findUnique` edge cases; rate limits mostly on auth (not all uploads/broadcasts); Dizlee role is cross-tenant by design; MFA not implemented; prefer artifact deploy + secret hygiene for ops.

Details: [`PRE_PRODUCTION_SECURITY_CHECKLIST.md`](PRE_PRODUCTION_SECURITY_CHECKLIST.md), [`SECURITY-AUDIT.md`](../SECURITY-AUDIT.md).

---

## 10. Changelog (append-only)

### 2026-12-11
- **OpCo-only reconciliation:** Partner report optional. Schema `partner_report_id` nullable; unique per OpCo–Partner–period. Lane actions: Remind + Reconcile with OpCo. Partner upload later enables Re-run without changing stored results until re-run. Migration `20261211120000_reconciliation_optional_partner_report`.

### 2026-12-10
- Decided: **UAT first** for local-build → artifact-only Contabo deploy; production (`recon.dizlee.com`) stays full-tree until UAT is proven. Added §7.1 procedure outline.

### 2026-12-07
- Created this living status document.
- Captured Contabo dual deploy (UAT `:3000` / client `:3001`), `recon.dizlee.com` cutover, PM2+nginx layout, CI vs future artifact CD intent.

### 2026-11 (from ops sessions — summarized)
- DNS `recon.dizlee.com` → Contabo IP; nginx + Certbot; client `NEXTAUTH_URL` updated; health 200.
- Clarified IP → client default_server behaviour; UAT remains on `reconciliation.dizlee`.
- Discussed login rate limit: **15-minute** windows (10/IP, 5/email).
- Partner RS send: manual **conversion rate** on retention modal (send-only; does not change Admin FX).
- Notifications architecture documented in agent Q&A for porting to other apps.
- Direction: build artifacts locally/CI; stop treating VPS as full git workspace long-term.

---

## 11. How agents / humans should update this file

When you finish work that affects production understanding, add:

1. A short **Changelog** bullet with date.
2. Edits to the relevant section (§3–§8) if facts changed (paths, URLs, PM2 names, checklist boxes).
3. New **Planned next** items or check them off when done.

Do **not** delete historical changelog entries; strike through or note “superseded” if needed.
