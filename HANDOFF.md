# BBS_bargh — Complete Agent Handoff Document

> **Last updated:** 2026-12-30  
> **Status:** Production, running 24/7 on **Cloudflare Worker + D1** (bot/API/dashboard) and **ArvanCloud VPS `day-menu`** (scheduled fetchers).  
> **Windows laptop runner:** Intentionally stopped and disabled (`Stopped` / `Disabled` / GitHub `offline`).

Read this file first before inspecting the repo. **Never print, log, or commit secret values.**

---

## 1. Architecture Overview

```mermaid
flowchart LR
  TG["Telegram Users / Admin"] -->|Webhook POST /telegram| W["Cloudflare Worker<br/>bbs-bargh-bot"]
  ADM["Admin Browser"] -->|GET /dashboard<br/>Bearer SYNC_SECRET| W
  W <--> D1["Cloudflare D1<br/>bbs-bargh-db"]
  W -->|Optional, default off| PY["Parsyar Worker API"]

  subgraph VPS["ArvanCloud VPS: day-menu (95.38.235.200, Ubuntu 24.04)"]
    CM["cron :17 every hour<br/>run_maztozi.sh"] --> KN["khamooshi_notify.py"]
    CB["cron 00:30,06:00,12:00,18:00 Tehran<br/>run_bargheman.sh"] --> BS["bargheman_special_fetch.py"]
  end

  KN -->|POST /api/outages| MZ["khamooshi.maztozi.ir<br/>(14 Mazandaran cities)"]
  KN -->|Chunked UTF-8 POST /sync| W
  BS -->|GetBills / AddBill / PlannedBlackoutsReport| BG["uiapi2.saapa.ir<br/>(Bargheman, all 31 provinces)"]
  BS -->|POST /special/sync| W
```

---

## 2. Live Infrastructure & Accounts

### Cloudflare Worker & D1
- **Worker name:** `bbs-bargh-bot`
- **Live URL:** `https://bbs-bargh-bot.sajadkazemi1380.workers.dev`
- **Dashboard URL:** `https://bbs-bargh-bot.sajadkazemi1380.workers.dev/dashboard`
- **D1 database:** `bbs-bargh-db` (`9ae7a024-69f7-4d11-b436-6ccda122082d`), migrations in `worker/migrations/` (`0001`–`0023`).
- **CRITICAL ACCOUNT WARNING:**
  - `bbs-bargh-bot` belongs to Cloudflare account **`a31b1eb5018e51074845df0f1d9d8a76`** (`sajadkazemi1380`).
  - Local `wrangler` CLI is logged in to a **different** account (`sajjad.kazemi.edu@gmail.com` / `29dab81db949743646b76d7b213a054b`, used for `parsyar`).
  - Running `npx wrangler secret put` locally without switching accounts fails with `Authentication error [code: 10000]`.
  - Deploys run cleanly via GitHub Actions (`deploy-worker.yml`) using repo secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
- **Worker Crons (`worker/wrangler.jsonc`):**
  - `0 */3 * * *`: `runScheduledCityNotifications` + `checkAndNotifyStaleSync` (dead-man switch: alerts admin if no city synced in > 6h, deduped 24h via `provider_health` key `maztozi_sync`).
  - `7,22,37,52 * * * *`: `runScheduledPersonalReminders`, `runScheduledSpecialReminders`, `notifyAdminWaitingManualOperations`.
  - `20 0 1 * *`: `runDatabaseMaintenance` (all 19 D1 cleanup `DELETE` statements live here only).

### ArvanCloud VPS (24/7 Fetcher Host)
- **Server name:** `day-menu` (ID `6ae662bd-77b4-4be7-ad1f-bd660639402b`)
- **Region / Plan:** Forough (`ir-thr-fr1`, Iran IP), Ubuntu 24.04, 2 vCPU / 2 GB RAM / 25 GB SSD, `eco-small4` (~467,280 Rials/day pay-as-you-go — shared with the existing `day-menu` app; do NOT touch `day-menu` services!).
- **SSH access (from Windows PC):** `ssh -i "$env:USERPROFILE\.ssh\ar-day-menu-privatekey.pem" root@95.38.235.200`
- **Isolated fetcher path:** `/opt/bbs-bargh-fetcher/`
  - Scripts: `khamooshi_config.py`, `khamooshi_notify.py`, `bargheman_special_fetch.py`
  - Python libs: `/opt/bbs-bargh-fetcher/.libs` (`requests`, `jdatetime`, `tzdata`, `truststore` — installed via `--target` to avoid system/apt interference)
  - Secrets: `/opt/bbs-bargh-fetcher/.env` (`chmod 600`)
  - Wrappers (with `flock`): `run_maztozi.sh`, `run_bargheman.sh`
  - Logs: `/var/log/bbs-bargh/maztozi.log`, `/var/log/bbs-bargh/bargheman.log`
- **TLS fix already applied on VPS:** Installed official **Certum DV TLS G2 R39 CA** intermediate certificate at `/usr/local/share/ca-certificates/certum-dv-tls-g2-r39.crt` (`update-ca-certificates`) because `khamooshi.maztozi.ir` serves an incomplete cert chain. Strict TLS verification remains ON.
- **Active crontab (`root`):**
  ```cron
  17 * * * * /opt/bbs-bargh-fetcher/run_maztozi.sh
  0 21 * * * /opt/bbs-bargh-fetcher/run_bargheman.sh
  30 2,8,14 * * * /opt/bbs-bargh-fetcher/run_bargheman.sh
  ```
  *(UTC `21:00, 02:30, 08:30, 14:30` = Tehran `00:30, 06:00, 12:00, 18:00`.)*

### GitHub Repository & Workflows (`sajjadka21/BBS_bargh`)
| Workflow | File | State | Purpose |
|---|---|---|---|
| Deploy Cloudflare Worker | `.github/workflows/deploy-worker.yml` | `active` | Auto-runs `typecheck`, D1 migrations, and `wrangler deploy` on push to `main` touching `worker/**` |
| Manual Bot Operations | `.github/workflows/manual-operations.yml` | `active` | Admin-triggered ops (`fetch_all`, `fetch_cities`, `fetch_special`, `discover_pending`, `discover_all`, `fetch`) — requires self-hosted runner if dispatched |
| Scheduled Bot Maintenance | `.github/workflows/scheduled-maintenance.yml` | `disabled_manually` | Replaced by Arvan VPS cron |
| Fetch Bargheman special outages | `.github/workflows/bargheman-special.yml` | `disabled_manually` | Replaced by Arvan VPS cron |

- **Windows self-hosted runner (`SAJJAD`):** Service `actions.runner.sajjadka21-BBS_bargh.SAJJAD` is `Stopped` / `Disabled` (`offline` on GitHub).

---

## 3. Repository Map (Active Files Only)

Ignore untracked legacy archives in repo root (`*.zip`, `.backup/`, `provider_probe*`, `BBS_bargh_special_service/`, `apply_*.py`, `powerbot-parsyar-integration-audit.txt`).

### Worker (`worker/src/`)
- `index.ts` — HTTP router (`/health`, `/dashboard`, `/admin/overview`, `/admin/dispatch-operation`, `/admin/special-request-sharing`, `/admin/parsyar-power-sync`, `/sync`, `/special/*`, `/telegram`, etc.) + cron handler + `checkAndNotifyStaleSync`.
- `dashboard.ts` — Single-page RTL Persian admin web dashboard (`GET /dashboard`). Zero external CDN dependencies. Auth via `SYNC_SECRET` stored only in browser `sessionStorage`. Uses `data-*` attributes (no nested quote escaping in `onclick`).
- `database.ts` — D1 queries. `cleanupStatements` was removed from all sync paths (only runs in monthly `runDatabaseMaintenance`). `searchCityOutages` uses `listCityOutagesForIdentity` (no `LIMIT 500`).
- `sync.ts` — Maztozi delta merge & activation logic. Same-date fetches merge cleanly via upsert (safe for chunked uploads).
- `special-outages.ts` — Bargheman bill sync + `publishAnonymousRegionOutages` + `setSpecialRequestAnonymousSharing`.
- `special-requests.ts` — Encrypted bill IDs + `share_region_anonymously` flag (migration `0023`).
- `regions.ts` — `region_catalog` tracking real provider distribution companies (`co_code_title`), provinces, and counties.
- `parsyar-power.ts` — Optional integration forwarding matching city outages to `parsyar`. Uses `listCityOutagesForIdentity`. Safe defaults: `PARSYAR_POWER_ENABLED=false`, `PARSYAR_POWER_DRY_RUN=true`.
- `telegram.ts` — Main Telegram bot logic (~280 KB; free-text province/county entry allows all 31 provinces in "قبض من").
- `manual-operations.ts`, `service-passwords.ts`, `cities.ts`, `provinces.ts`, `config.ts`, `persian.ts`, `snapshot-policy.ts`, `support.ts`, `types.ts`.
- `worker/scripts/check-telegram-callbacks.mjs` — Static audit run via `npm run check:callbacks`.
- `worker/migrations/0023_anonymous_region_sharing.sql` — Latest applied migration (`share_region_anonymously` column).

### Python Fetchers & Tooling (Repo Root)
- `khamooshi_notify.py` — Fetches 14 Mazandaran cities from `khamooshi.maztozi.ir` and POSTs to Worker `/sync`:
  - Sends **compact UTF-8 JSON** (`ensure_ascii=False`, 2.5× smaller).
  - **Chunks** large cities into max `20` rows / `30` observations per POST (fixes `RemoteDisconnected` on large cities `amol`, `babol`, `sari` from Iran VPS).
  - Uses `(connect=10, read=25/35)` timeouts, `Connection: close`, fresh `Session` per retry.
  - Sticky `direct` ↔ `proxy-env` fallback (`_PREFERRED_SYNC_TRUST_ENV`).
  - Fast-fail circuit breaker after 2 consecutive Maztozi connect timeouts.
- `khamooshi_config.py` — Fallback list of 6 Mazandaran cities (dynamic list fetched from Worker `/fetch-config`).
- `bargheman_special_fetch.py` — Fetches active "قبض من" bills across all 31 provinces via `uiapi2.saapa.ir` (auto-registers via `AddBill`, extracts `co_code_title`). Has `truststore`, `(10, 45)` timeout, `Connection: close`, and sticky `direct` ↔ `proxy-env` fallback.
- `bargheman_bootstrap.py` + `run_bargheman_bootstrap.ps1` + `renew_bargheman_token.cmd` — Pure-ASCII Windows launcher. Captures Bargheman OTP session in Chrome, saves to GitHub secrets, **and automatically pushes to Arvan VPS `/opt/bbs-bargh-fetcher/.env`, runs a live test, and ensures the 4×/day cron is active.**
- `pdf_outage_ingest.py` + `requirements-pdf-ocr.txt` — Lightweight multi-province ingestion (`xlsx` → `pdf-text` → `pytesseract` `fas+eng` OCR). Auto-detects `C:\Program Files\Tesseract-OCR\tesseract.exe` and `%LOCALAPPDATA%\tesseract\tessdata`. Includes 5 public no-login/no-CAPTCHA portal URLs for `--discover`.
- `discover_maztozi_sources.py` — Playwright/Chrome county code discovery (only runs on Windows PC if needed).
- `set_vps_secrets.ps1` — Hidden-input PowerShell helper to write `WORKER_SYNC_SECRET` to Arvan VPS `.env`, test Maztozi, and enable hourly cron.
- `deploy_arvan_cron.sh` — Isolated Ubuntu installer (LF line endings).
- Docs: `ARVAN_VPS_SETUP_FA.md`, `MULTI_PROVINCE_EXPANSION_FA.md`.

---

## 4. Secrets Inventory (Names & Locations Only)

- **Cloudflare Worker (`bbs-bargh-bot` in account `a31b1eb5018e51074845df0f1d9d8a76`):**
  - `SYNC_SECRET` (must match `WORKER_SYNC_SECRET` everywhere)
  - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `ADMIN_TELEGRAM_USER_ID`, `SERVICE_PASSWORD_PEPPER`, `PERSONALIZATION_PASSWORD`
  - Optional: `PARSYAR_POWER_ENABLED`, `PARSYAR_POWER_DRY_RUN`, `PARSYAR_POWER_SECRET`, `PARSYAR_POWER_ENDPOINT`, `PARSYAR_POWER_CITY_KEY`, `PARSYAR_POWER_MATCH_MODE`, `PARSYAR_POWER_MATCH_VALUE`
- **GitHub Actions Secrets (`sajjadka21/BBS_bargh`):**
  - `WORKER_SYNC_URL`, `WORKER_SYNC_SECRET`, `BARGHEMAN_AUTHORIZATION`, `BARGHEMAN_PLANNED_TEMPLATE`, `BARGHEMAN_POWER_TEMPLATE`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`
- **Arvan VPS (`/opt/bbs-bargh-fetcher/.env`, `chmod 600`):**
  - `WORKER_SYNC_URL`, `WORKER_SYNC_SECRET`, `FETCH_SOURCE="arvan-vps-cron"`, `AUTO_DISCOVER_MAZTOZI_SOURCES="0"`, `BARGHEMAN_AUTHORIZATION`, `BARGHEMAN_PLANNED_TEMPLATE`

---

## 5. Runbooks (Copy-Paste Commands)

### Verify Worker & All 14 Cities
```powershell
curl https://bbs-bargh-bot.sajadkazemi1380.workers.dev/health
```

### Check Arvan VPS Logs & Cron
```powershell
ssh -i "$env:USERPROFILE\.ssh\ar-day-menu-privatekey.pem" root@95.38.235.200 "crontab -l | grep bbs-bargh; echo '---MAZTOZI---'; tail -n 15 /var/log/bbs-bargh/maztozi.log; echo '---BARGHEMAN---'; tail -n 20 /var/log/bbs-bargh/bargheman.log"
```

### Update Fetcher Scripts on Arvan VPS After Editing Python Files
```powershell
scp -i "$env:USERPROFILE\.ssh\ar-day-menu-privatekey.pem" d:\project\BBS_bargh\khamooshi_notify.py d:\project\BBS_bargh\bargheman_special_fetch.py root@95.38.235.200:/opt/bbs-bargh-fetcher/
```

### Validate Changes Before Pushing
```powershell
npm --prefix d:\project\BBS_bargh\worker run typecheck
npm --prefix d:\project\BBS_bargh\worker run check:callbacks
python -m py_compile d:\project\BBS_bargh\khamooshi_notify.py d:\project\BBS_bargh\bargheman_special_fetch.py d:\project\BBS_bargh\bargheman_bootstrap.py d:\project\BBS_bargh\pdf_outage_ingest.py
```

### Renew Bargheman JWT (Before `2027-06-30`)
Double-click `d:\project\BBS_bargh\renew_bargheman_token.cmd` — updates GitHub secrets **and** Arvan VPS `.env`, runs a live test, and ensures the 4×/day cron is installed.

### Rotate `SYNC_SECRET`
1. Update `SYNC_SECRET` in Cloudflare Dashboard (`sajadkazemi1380` → `bbs-bargh-bot` → Settings → Variables and Secrets) and Deploy.
2. Run `gh secret set WORKER_SYNC_SECRET -R sajjadka21/BBS_bargh`.
3. Run `powershell -ExecutionPolicy Bypass -File "d:\project\BBS_bargh\set_vps_secrets.ps1"`.

### Parse a Public PDF / Excel / Image Outage Notice
```powershell
python d:\project\BBS_bargh\pdf_outage_ingest.py --file notice.pdf --city-key chalus          # dry-run
python d:\project\BBS_bargh\pdf_outage_ingest.py --file notice.pdf --city-key chalus --post   # live sync
python d:\project\BBS_bargh\pdf_outage_ingest.py --discover                                   # scan 5 public portals
```

---

## 6. Key Findings & Known Caveats

- **Other Iranian provinces:** Most provincial portals do NOT expose a public city-level JSON API like `maztozi.ir`. Portals behind login (`khamooshi.tvedc.ir`) or CAPTCHA (`khamooshi.edch.ir`) are intentionally NOT bypassed. Nationwide coverage works via **Bargheman ("قبض من")** + anonymous region sharing (`share_region_anonymously`) + `pdf_outage_ingest.py`.
- **Bargheman JWT expiry:** Valid until **`2027-06-30T09:29:49Z`** (6 months from 2026-12-30).
- **Arvan wallet:** Shared with `day-menu` (`~467,280 Rials/day`). As of 2026-12-30 balance was `2,171,947 Rials` (~4.6 days remaining) — needs topping up to keep `day-menu` online.
- **Suggested future cleanups:**
  1. Split `worker/src/telegram.ts` (~280 KB) into smaller modules.
  2. Archive/clean untracked legacy `.zip` and `.backup/` files in repo root.
  3. Add user-facing toggle in Telegram for `share_region_anonymously` (currently admin-toggled in `/dashboard`).
  4. Consider replacing `actions/checkout@v4` with newer major version to silence Node.js 20 deprecation warnings.

---

## 7. Recent Session Commits (`origin/main`)

| Commit | Summary |
|---|---|
| `084ff96` | Restore `fetch_special` & `bargheman-special.yml`; harden `khamooshi_notify.py` retries, timeouts, circuit breaker |
| `8490c89` | Sticky `proxy-env` mode during sync run |
| `fc610ea` | Deploy `parsyar-power`, remove `cleanupStatements` from sync paths, remove `LIMIT 500`, add 6h stale-sync dead-man switch, harden Bargheman retries |
| `7bc9b3e` | Add `pdf_outage_ingest.py`, `requirements-pdf-ocr.txt`, `MULTI_PROVINCE_EXPANSION_FA.md` |
| `9f45915` | Auto-detect Windows Tesseract path and user-local Persian `tessdata` |
| `c29df30` | Register 5 verified public provincial notice portals and filter theme assets |
| `34568ac` | Add RTL admin web dashboard (`/dashboard`), anonymous region sharing (`0023`), and one-click JWT renewal |
| `f8926d8` | Fix unescaped quote `SyntaxError` in dashboard JS (`data-*` attributes) |
| `25767ce` | Add isolated Arvan VPS cron installer (`deploy_arvan_cron.sh`) and setup guide |
| `7307924` | Add hidden-input `set_vps_secrets.ps1` |
| `60c7ba4` | Compact UTF-8 JSON payloads in `post_snapshot` (2.5× smaller) |
| `d4b584b` | Chunk large city sync payloads (20 rows / 30 obs) for reliable Arvan VPS uploads (14/14 in ~26s) |
| `f8a66e5` | Auto-sync Bargheman JWT and enable 4×/day cron on Arvan VPS during bootstrap |
| `7eaf229` | Use pure ASCII + CRLF in `renew_bargheman_token.cmd` for Windows `cmd.exe` |
