# Handoff — 18 Dec 2026 (latest first)

## 1 Jan 2027 — Dashboard pending-notify bridge (Muse)

Deb go: finance bridge Telegram+app latency proof. New
`lib/pending-notify.js`, wired in `lib/ingest.js` only: immediately
after `logTransactions` inserts, rows that landed PENDING (never
trusted auto-CONFIRMED) fire a POST to the dashboard
`/api/finance/pending-notify` endpoint, started before/in parallel
with the Telegram ask (`notifyTransactions`) so app + Telegram race.
Fire-and-forget: never throws, 5s timeout, failure logged as
status/reason only (no key/payee/amount/ref); capture and Telegram
cannot break if the dashboard is down. Refs deduped in-batch
(ref+direction); dashboard re-verifies still-open and dedupes exact
events server-side. Cap 20 matches the endpoint. Statement-import
inserts are NOT wired (SMS/email capture only).
Env (finance Vercel project, values set by Deb, never in repo):
`PENDING_NOTIFY_ENABLED=true` to enable (default off; rollback =
blank/false + redeploy), `PENDING_NOTIFY_KEY` = same value as the
dashboard project's `FINANCE_CAPTURE_TOKEN` (sent in POST body),
`PENDING_NOTIFY_URL` optional (defaults to the dashboard
pending-notify endpoint). Until Deb sets ENABLED+KEY and redeploys,
this is inert. — Muse, 1 Jan 2027

## 23 Dec 2026 — Supabase caller swap + import action (Muse)

Quota corrected to 75%, build continued. lib/db-sheet.js adapter
implements sheet row-array contract over finance Postgres;
lib/sheet.js dispatches by FINANCE_DB (sheet default, supabase
adapter). lib/migrate.js dbImport action (key-protected, sheet
mode only, dry=1 supported) imports Sheet->DB idempotently and
returns sheet vs DB counts. Schema run by owner, DATABASE_URL +
FINANCE_DB=sheet set in Vercel. Tests 152/152. NOT cut over.
Next: dbImport dry, dbImport real, verify counts match, flip
FINANCE_DB=supabase, live checks. — Muse, 23 Dec 2026


## 23 Dec 2026 — Supabase migration foundation (Muse)

Owner go-ahead 23 Dec 2026, build till quota 88% then stop+record.
Done: db/schema.sql (finance schema, 7 tables, 3 views, RLS deny-all,
idempotent), lib/db.js (plain pg SQL, FINANCE_DB flag default sheet,
txn mapping + queries), scripts/import-to-supabase.mjs (idempotent
Sheet->DB import, --dry-run), pg dependency, db tests. Tests 152/152.
NOT done: schema not yet run in Supabase, import not run, callers not
swapped, no cutover. Sheet remains source of truth. Next: Deb runs
schema.sql, sets DATABASE_URL, dry-run import, dual-read verify,
caller swap behind FINANCE_DB flag, cutover flip. — Muse, 23 Dec 2026


## 23 Dec 2026 — GAS legacy retired, forwarder live (Muse)

Owner go-ahead 23 Dec 2026. Legacy GAS project (5 files, 1,351
lines) replaced with gas-forwarder/Code.gs only. cleanupLegacy
deleted 5 triggers (syncRows 10m, ingestGmail hourly,
suggestOpenRows 23:00, sendDigest 09:00+19:00) and legacy
properties TG_TOKEN/TG_CHAT/GEMINI_KEY/DEEPSEEK_KEY. setup
created single forwardNewMail trigger every 10m, label
FinanceForwarded. First run: forwarded=3 added=0 (deduped).
Email ingest now Kotak alerts to Vercel only; no GAS Sheet
writes, sync, suggestions or digest. — Muse, 23 Dec 2026


## 23 Dec 2026 — Trusted note templates + backfill (Muse)

Owner go-ahead 23 Dec 2026, backfill included. Rules tab column
G Note: trusted rule auto-confirm copies note template when row
note empty, manual notes never overwritten. Telegram note replies
save as template. Seeded 16 rules; backfilled 215 empty notes
(chai 45, cigg 96, cold coffee 35, from maa 39). Beyond Bakes
deliberately no note. — Muse, 23 Dec 2026


## 23 Dec 2026 — Suggestion reply + TCR category (Muse)

Owner replied "move them to TCR category" to a Stationery
suggestion; bot Q&A off blocked it. Sudesh Kumar Singh 7 rows
moved to new TCR category, rule updated. Bot now parses
deterministic "move to X category" replies to suggestion
messages without Q&A. — Muse, 23 Dec 2026


## 23 Dec 2026 — Last imports in UI (Muse)

Owner correction 23 Dec 2026: homepage, under Transactions
heading. Pending API returns imports; chips show Paytm, Google
Pay, Kotak, BOI, mother SBI coverage dates, amber when >30d
stale. Service worker cache finance-v33. — Muse, 23 Dec 2026


## 23 Dec 2026 — Last import times (Muse)

Owner request 23 Dec 2026. `lib/imports.js` derives per-source
last logged date + coverage end from Transactions (no extra
state). Telegram `/imports` lists Paytm, Google Pay, Kotak, BOI,
mother SBI, email and SMS sources; digest warns when an import
source is >30 days stale. — Muse, 23 Dec 2026


## 23 Dec 2026 — Pending-payee alarm (Muse)

Owner go-ahead 23 Dec 2026. New payment from a payee with previous
pending rows: immediate Telegram alarm bypassing 7-day question
cooldown, previous pending rows listed with dates/amounts/notes,
max one alarm per payee per 24h. Every question carries an
"Add note" option; owner replies in own words, note + category
attach to whole group. Category picker now uses live Categories
tab. SMS names: Kotak 100%, BOI 93%, mother SBI 0% (parser gap).
Revert: BOT_ASK_ENABLED=false silences questions/alarms.
— Muse, 23 Dec 2026


## 23 Dec 2026 — Category review engine, all phases (Muse)

Owner go-ahead 23 Dec 2026: full plan, all phases, recategorisation
run right after. Personal bucket only; Business/Deposit out of scope
(separate conversation). Approval in chat for now, Telegram
`/categories` proposal workflow kept for later.

- Phase 0: AI suggester reads live Categories tab (was hardcoded
  17), prompt/validator contradiction removed, payee history
  (past categories + amount range) in prompt.
- Phase 1: `lib/category-review.js` evidence pack (metrics, repeated
  payees/tokens in blank/Other, dead candidates with hidden-evidence
  check) + LLM changeset, no item cap, grouped by confidence.
- Phase 2: apply approved items only; deactivate needs explicit
  per-category approval (supervised), snapshot returned for undo;
  rules saved for approved payees.
- Phase 3: digest warns when blank/Other >5% personal rows.
- Protected: Electricity, Plumbing, Staff, Rent, Tenant rent,
  Deposit refund, Repairs, Groceries, Security Return.
- Revert: `AI_SUGGEST_ENABLED=false` stops AI calls; review engine
  is proposal-only until items are approved; categories deactivate,
  never delete. — Muse, 23 Dec 2026


## 22 Dec 2026 — Telegram questions restored, enrichment moved (Muse)

- Deb asked to bring back instant Telegram payment questions:
  `BOT_ASK_ENABLED=true` set in Vercel Production env + redeploy
  (deployment READY, live 200). No code change. Automatic question
  texts (instant ingest, morning, import) are on again; manual
  `/ask` unchanged.
- Muse enrichment briefing stays with Muse (WhatsApp) but moved
  08:15 IST → 15:00-16:00 IST window, Deb's natural time. It now
  covers only rows still open after Telegram confirmations.
- Revert either independently: `BOT_ASK_ENABLED=false` + redeploy
  silences Telegram questions; enrichment schedule is Muse-side.
  — Muse, 22 Dec 2026


## 20 Dec 2026 — Global Rules migration (Muse)

- `AGENTS.md` slimmed to a thin pointer to `iTzDeb/deb-rules`
  (`RULES.md` v1.0.0 + `projects/deb-finance-tracker.md`): version-check,
  read core+project once per session, HANDOFF every session.
- New `ACTIVITY.md`: append-only one-line-per-move trace with brief
  backfill from 18 Dec 2026. HANDOFF remains the narrative.
- No code, behaviour, flag or schedule changes. Green-lit by Deb
  20 Dec 2026. — Muse


## What changed 18 Dec 2026 — Muse

- **Security headers** (`vercel.json`): strict self-only CSP,
  frame-ancestors none, nosniff, no-referrer, Permissions-Policy, HSTS;
  `Cache-Control: no-store` on `/api/*`. Pages load no external resources.
- **PWA polish** (owner app only; family view untouched): manifest
  shortcuts Pending/Month/History/Import, `?tab=` deep-linking in
  `index.html`, mobile-web-app-capable, sized apple-touch-icon,
  service worker cache `finance-v32`.
- **Health checks** (`lib/health.js`): heartbeats in `BotState` from
  ingest + maintenance/digest cron; failure-only Telegram alerts
  (state-change only, no pending count); `/health` bot command.
  Thresholds: cron 36h, ingest 72h.
- **Hybrid flag**: bot free-text Q&A off by default
  (`BOT_QA_ENABLED`, `lib/config.js`); confirmations/commands/digest/
  health unchanged; replies to pending questions still work.
  Revert = set `BOT_QA_ENABLED=true` in Vercel + redeploy. Full
  instructions in `AGENTS.md`.
- **Split flags**: Q&A off (`BOT_QA_ENABLED`), categorisation
  suggestions ON by default (`AI_SUGGEST_ENABLED`, opt-out with
  `=false`) — essential bounded job, once per open row. An assistant
  may enrich suggestions before presenting them (see OWNER-CONTEXT).
  — Muse, 18 Dec 2026
- **Cron retimed 18 Dec 2026**: maintenance 07:00 IST (`30 1 * * *` UTC,
  was 03:00 IST) so suggestions are fresh; digest stays 09:00 IST.
  Assistant enrichment check runs between them. — Muse
- **Telegram question texts off** (`BOT_ASK_ENABLED`, default off):
  no instant ingest ping/morning/import questions; manual `/ask`,
  digest and health alerts unchanged. Assistant enriched batch is
  the morning review. Owner rule: explicit "Go ahead" before any
  implementation. — Muse, 18 Dec 2026
- **Docs**: new `AGENTS.md` (standing rules + revert/rollback playbook,
  vendor-neutral) and `OWNER-CONTEXT.md` (living habits/context record;
  update after every project conversation, signed/dated).
- **Workflow confirmed by owner**: always `main`, tests before push,
  verify Vercel production READY + live site after push, docs updated
  and signed with every change. No budgets, no web-push, no sheet-copy
  backups, no binding dependency on any one AI vendor.
- **Still open**: repo visibility public → private (owner, GitHub
  settings); rotate password/token shared in chat; confirm Apps Script
  forwarder replacement status (see 27 Nov section); Telegram UX pass
  phased next (quiet hours → digest → batched card).

— Muse, 18 Dec 2026

---
Read this first next session; then only the files the task touches.

## Live

- App: **https://deb-finance.vercel.app/** — Vercel is the only host; GitHub Pages is disabled.
- Family view: **https://deb-finance.vercel.app/mom** (rewrite to `mom.html`); password is the Vercel `MOM_PASSWORD`.
- Latest deploy: `4c038c9` on `main` (README/TECHNICAL/HANDOFF/docs commit follows). Vercel is **READY**, GitHub Actions `tests` is green, and the live `/mom` serves the same bytes as the repo (`mom.html` sha256 `702d19ca…`, `mom-manifest.json` sha256 `ea2698df…`).
- Sheet id is in Vercel env `SPREADSHEET_ID` (title *Expense Tracker 2026*).
- Agent bot: **@debdeepseekbot** — separate from the finance bot, used only for agent → owner texts. Token/chat live in the agent environment (`OWNER_BOT_TOKEN`, `OWNER_CHAT_ID`), never in the repo. The token was shared in chat on 27 Nov; rotate it.

## What changed 27 Nov

### 1. Installable family app (mom)

- `mom-manifest.json` — separate manifest: id/start_url `mom.html`, name *Family Finance*, `display: standalone`, paper/dark theme colours, 192/512/maskable icons.
- `mom.html` — manifest + apple meta + `apple-touch-icon`; registers `sw.js`; **Install app** button wired to `beforeinstallprompt`; dismissible Chrome fallback hint; opt-in **Stay signed in on this phone** (`localStorage`, Lock clears both stores). Password/API body unchanged.
- `sw.js` — cache `finance-v31`, precaches `mom.html` + `mom-manifest.json`.
- `vercel.json` — rewrites `/mom` → `/mom.html`; functions/crons unchanged.
- Verified in Chromium 390×844: `Page.getAppManifest` and `Page.getInstallabilityErrors` both clean, SW active at `/`, cache v31, install button/hint/login/lock/auto-login scenarios pass (fetch stubbed). Real Android install still to be tested on mom's phone.

### 2. Weird Telegram messages — root cause and replacement

- The old Apps Script project is still deployed and running `setupTriggers()`:
  - `sendDigest` **09:00 and 19:00** posts *"Finance digest … Open AppSheet."* to the same bot chat via `TG_TOKEN`/`TG_CHAT` — this is the weird-message source;
  - `ingestGmail` (hourly) and `syncRows` (10 min) keep writing the old 19-column schema;
  - `suggestOpenRows` (23:00) writes old AI suggestion columns.
- `gas-forwarder/Code.gs` is now **forwarder-only** (390 lines): Gmail search → `/api/exec {action:'ingest'}` in batches of 10/20 per run; marks read + labels only on HTTP 200 + `{ok:true}`; retries on failure; config from Script Properties; **no Telegram send, no sheet writes, no doGet/doPost**.
- Functions: `forwardNewMail`, `setup`, `cleanupLegacy` (deletes ALL triggers + legacy props), `previewNewMail`, `repairTelegram` (repoints webhook to Vercel), `diagnose`.
- `gas-forwarder/README.md` + 12 VM tests (`test/gas-forwarder.test.mjs`) cover payload, failure retry, label skip, trigger cleanup.
- **Manual step still pending** (repo cannot reach Apps Script): paste `Code.gs`, delete `api.gs`/`import.gs`/`api_history.gs`/`untitled.gs`, add `FINANCE_APP_KEY`, run `cleanupLegacy()` → `setup()` → `forwardNewMail()` once. Until then the 09:00/19:00 digest keeps arriving.

### 3. Conversational bot (sheet-only)

- **Grounding** — `lib/brief.js` builds a deterministic snapshot per message: monthly totals (internal excluded), this/last month categories/payees/income, open rows, last 12 transactions, and rows matching the owner's words/amounts. The model quotes numbers instead of calculating.
- **New `report` action** — `{metric: spend|income|net|count, group_by: category|payee|month|transaction|none, period, category_query, payee, match_amount, match_ref, limit}`; server computes and formats exact totals ("how much on chai last month?", "who did I pay the most?", "biggest payments").
- **Scope guard** — system prompt limits the assistant to the transaction sheet; off-topic questions get a short refusal. Plain text, 1–4 sentences, Hinglish-friendly.
- **Conversation memory** — last 8 owner+bot turns in `BotState` `conv:<chat>` (old string-array format migrates); pending clarifications are passed back, so corrections/follow-ups resolve.
- **LLM** — `lib/llm.js` now takes a chat array (system + history) with DeepSeek primary (`deepseek-chat`, JSON mode) and Gemini fallback; `askJSON` unchanged for suggestions.
- **Mutations unchanged and safe** — typed actions, server validation, Apply/Cancel preview, `/undo`.
- Tests: `brief` (7), `llm` (3), report action/planner, prompt scope; total suite **130 pass**. Manual live eval: `DEEPSEEK_KEY=… npm run eval:bot` (12 mutation + report fixtures).

### 4. Docs / notification pipeline

- README: conversational assistant, family app install steps.
- TECHNICAL: GAS cause + replacement, conversational layer, family app, `/mom`, tests, limitations.
- Agent notice pipeline: `lib/notify.js` + `scripts/notify-owner.mjs`; `npm run notify -- "text"` or stdin, using `OWNER_BOT_TOKEN`/`OWNER_CHAT_ID` (env only). Separate bot = agent messages never mix with finance questions.
- `npm test` runs 130 tests on Node 22 (CI uses Node 26).

## Verified / not verified

- **Verified:** `npm test` 130/130; GitHub Actions `tests` on `4c038c9` success; Vercel deployment `dpl_GEpyVmVwFKvSRHNMwYxRW8twsnCq` READY; live `https://deb-finance.vercel.app/mom` 200 with the same `mom.html`/`mom-manifest.json` hashes as the repo, manifest 0 errors, service worker active at `/`; Playwright installability check reports only the incognito-only restriction (expected in a test context); GAS script executed in a VM with mocked Gmail/Script/UrlFetch.
- **Not verified yet:** real Android install/standalone launch on mom's phone; live conversational answers (needs `DEEPSEEK_KEY` or Telegram testing); real GAS run (needs Apps Script editor); installability on a non-incognito Chrome profile.
- **Risk:** if the old GAS project is not replaced, weird digest messages and old-schema row writes continue — the only remaining blocker for the user's stated complaint.

## Open / next

1. **GAS:** run the 6-step replacement in `gas-forwarder/README.md`; confirm **Triggers** lists only `forwardNewMail`; run `previewNewMail()` then `forwardNewMail()`; check `LAST_RESULT`.
2. **Mom:** send `https://deb-finance.vercel.app/mom`; enter password, tick *Stay signed in*, install. Confirm the home-screen icon opens the family view at the last month.
3. **Bot:** live-test phrasing: totals, top payees, "biggest payment", follow-ups ("and last month?"), mutations with Apply/Cancel, off-topic refusal.
4. **Security:** rotate the agent bot token shared in chat; rotate `APP_KEY` only with the full checklist (PWA, Shortcut, GAS `FINANCE_APP_KEY`, `botSetup`).
5. Optional: add `/api/exec?action=notify` using `lib/notify.js` if agents need to message from the deployed runtime.

## Cost / workflow notes

- Resuming this chat reuses the session; this file + README are the cheap path.
- Fast checks: `npm test`; `node --check` on changed JS; `leak_guard` before any push.
- Never commit secrets: `APP_KEY`, `GOOGLE_SERVICE_ACCOUNT`, `TG_TOKEN`, `MOM_PASSWORD`, `CRON_SECRET`, agent bot token live only in env/Script Properties.
- Bot cost: one DeepSeek call per free-text message (~2–4 KB brief); buttons/commands are free.
- Sheets API reads still dominate latency: a free-text turn reads transactions once plus a few `BotState` cells.


## Supabase cutover (Muse, 23 Dec 2026)
- FINANCE_DB=supabase in Vercel production. finance schema (same Supabase project as dashboard) is source of truth; Google Sheet is mirror/backup only.
- Import verified: 1,109 transactions, 197 rules, 29 categories, 223 BotQuestions, 83 BotLog, 242 BotState. Confirmed 815, Needs Review 282, Pending 12, totals exact vs Sheet.
- Transaction identity is ref+direction+account. Same UPI ref appears on both legs of self-transfers; ref alone is NOT unique. One true duplicate (Ainul Hasan Rs1,000 SMS-BOI) collapsed, named row kept.
- Rollback: FINANCE_DB=sheet + redeploy, but writes after cutover exist only in DB and need reconciliation back.
- Pending: nightly Sheet mirror export, weekly pg_dump discipline, APP_KEY rotation (exposed in screenshot 23 Dec), dashboard Money reads finance schema after stable period.


## Finance backup fix (Muse, 28 Dec 2026)
- Deb go-ahead 27 Dec 2026: "Go ahead, fix it in the 28 Dec batch"; clone processing approved 28 Dec 2026.
- Sunday 02:00 IST backup now runs Sheet mirror, then `sendDumpTelegram()` SQL dump. Removed broken service-account `uploadDumpDrive()`, `dumpDrive` dispatch/action, Drive folder/auth imports. Service accounts have no personal Drive storage quota, which caused the 27 Dec failure.
- GAS `dumpText` action untouched; separate Sunday 03:00 IST Apps Script Drive dump running as Deb remains the Drive copy.
- Revert: `git revert <this commit>` restores the old Drive attempt, but that path is known-broken; prefer fixing forward.
— Muse, 28 Dec 2026

## Finance suggestions 5+6 (Muse, 28 Dec 2026)
- Deb go 28 Dec 2026 04:08 IST: "go for suggestion 2,5,6. keep the readme plain and descriptive. need more discussion on suggestion 4." This entry covers 5+6 only; not pushed yet (parent coordinates Agent Fuel, push, CI, Vercel).
- Suggestion 5, dump hardening (`lib/backup.js`, `test/backup.test.mjs`): dump is now a verified full snapshot. Header carries per-table row counts, excluded-transient counts, sha256 of the body (everything after `-- END HEADER`), schema reference (`db/schema.sql` first; dump is data only), restore + pre/post verify steps. Body is one transaction: truncate all 7 tables restart identity cascade, inserts in PK order with `overriding system value` on identity tables (plain inserts of backed-up ids would have been rejected), sequence reset, commit. Re-running a file is idempotent; any error rolls back. `buildSqlDump`/`verifySqlDump` are pure and unit-tested; generation self-verifies checksum + insert count before sending. Telegram caption now lists total + per-table rows, size and sha256; filename uses the IST date (was UTC, i.e. Saturday for the Sunday 02:00 IST run). `dumpText` shape unchanged, so the GAS Drive copy gets the hardened file with no GAS change.
- Scrubbing review: no secret is stored in `bot_state` by this codebase (tokens are env-only), but dumps are unencrypted and contain transactions, bot questions and bot_log before/after snapshots — treat as sensitive. Transient rows are now excluded and counted in the header: all `staging` rows (import scratch) and `bot_state` keys `conv:`, `pending:`, `suggestion:`, `health:`, `last_update_id` (stale chat/proposed actions/heartbeats/update cursor). Durable state (`paused`, `ignore:`/`asked:`/`alarm:`/`suggested:`) is kept. Sheet mirror still copies every tab unchanged — see suggestion 4 below.
- Suggestion 6, plain README: new "Backups" section in `README.md` (mirror 02:00 IST nightly, Telegram dump Sunday 02:00 IST, Drive dump Sunday ~03:00 IST, failure alert vs success proof per copy, restore summary, unencrypted warning). Drive copy documented as Apps Script project under debdas350@gmail.com, `weeklyDumpToDrive()`/`setupDumpTrigger()`, source `dumpText` from Supabase finance schema, **Finance Backups** folder, `finance-dump-YYYY-MM-DD.sql` IST naming, no alert of its own, retention unset (script never deletes; files accumulate), dashboard backup is a separate project/folder. Sanitised script copy added at `gas-forwarder/dump-to-drive.gs` (folder id replaced with a placeholder; only property name `FINANCE_APP_KEY`, no values). It is a separate file in the forwarder's project, not part of the email forwarder; `gas-forwarder/README.md` title/pointer corrected. Live GAS untouched.
- Suggestion 4 (mirror temp-write): discussion only, no code. Current mirror clears each Sheet tab then rewrites it, so a mid-run failure can leave the mirror incomplete until the next night; the database is unaffected. Options to discuss: write to temp tabs then swap/rename, write-then-verify-then-clear-tail, or accept the window because the mirror is not the source of truth and the failure alert already fires. Needs Deb's call on cost/complexity vs the one-night stale-mirror risk.
- Revert: `git revert <this commit>` restores the inserts-only dump and removes the README section; backups keep running either way, only restore safety/documentation regress.
— Muse, 28 Dec 2026


## Sheets retired as backup + consumer map (Muse, 28 Dec 2026)
- Deb: "retire sheets. it was just an initial setup. go ahead for drive + telegram backup". Nightly Sheet mirror removed from runBackup; backup cron now Saturdays 20:30 UTC = Sundays 02:00 IST, Telegram SQL dump only. Drive copy remains GAS weeklyDumpToDrive Sundays ~03:00 IST via dumpText. Sheet tabs will go stale; never read Sheet as current finance data.
- Finance data consumers: finance PWA/bot/cron read finance schema via FINANCE_DB dispatch; GAS Kotak forwarder writes via /api/exec ingest, GAS dump reads dumpText; Muse enrichment reads pending API; mom view reads API. Dashboard Money still reads Google Sheet (stale after mirror retirement) until dashboard-side absorption switches it to finance schema read-only. That switch is the remaining Sheet consumer.
- Absorption read-path needs (dashboard side): read-only finance schema access, transactions/rules/categories aggregates, identity ref+direction+account, no writes from dashboard.
