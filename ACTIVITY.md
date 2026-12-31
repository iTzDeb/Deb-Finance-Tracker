# ACTIVITY.md — append-only trace, one line per move
Format: `YYYY-MM-DD HH:MM IST | agent | deb-finance-tracker | action | status`
Never log secrets or personal data. HANDOFF.md is the narrative summary.

2026-12-18 00:38 IST | Muse | deb-finance-tracker | security headers + iOS PWA polish (1c9facc) | done, deployed
2026-12-18 01:00 IST | Muse | deb-finance-tracker | health checks, failure-only Telegram alerts (ce85d90) | done, deployed
2026-12-18 01:20 IST | Muse | deb-finance-tracker | hybrid Q&A flag + AGENTS.md + OWNER-CONTEXT.md (6438ba0) | done, deployed
2026-12-18 01:30 IST | Muse | deb-finance-tracker | split AI flags: Q&A off, suggestions on (21b3777) | done, deployed
2026-12-18 01:41 IST | Muse | deb-finance-tracker | maintenance cron 07:00 IST, digest 09:00 IST (d3da7de) | done, deployed
2026-12-18 01:51 IST | Muse | deb-finance-tracker | automatic Telegram question texts off, BOT_ASK_ENABLED (8519cbf) | done, deployed
2026-12-18 02:00 IST | Muse | deb-finance-tracker | fix stale mom-pwa test assertions (54f4aa7) | done, CI green
2026-12-20 10:05 IST | Muse | deb-finance-tracker | Sheet heaviness + Supabase/GAS strategising | parked by Deb, no code
2026-12-20 10:24 IST | Muse | deb-finance-tracker | SMS-SBI delivery gap diagnosis from samples | parser fix design drafted, awaiting go-ahead
2026-12-20 16:56 IST | Muse | deb-finance-tracker | Global Rules migration: AGENTS.md thin pointer to deb-rules + ACTIVITY.md, tests 143/143 | pushing
2026-12-22 03:00 IST | Muse | deb-finance-tracker | BOT_ASK_ENABLED=true + redeploy, Telegram questions restored | done, deployed
2026-12-22 03:01 IST | Muse | deb-finance-tracker | enrichment briefing moved 08:15 to 15:00-16:00 IST | done
2026-12-23 17:33 IST | Muse | deb-finance-tracker | category review engine all phases, personal only, before datapoints captured | building
2026-12-23 18:05 IST | Muse | deb-finance-tracker | pending-payee alarm with add-note, live category picker | building
2026-12-23 18:06 IST | Muse | deb-finance-tracker | last import times /imports + digest stale warning | building
2026-12-23 18:08 IST | Muse | deb-finance-tracker | last import chips under Transactions heading | building
2026-12-23 18:18 IST | Muse | deb-finance-tracker | trusted note templates + backfill 215 | building
2026-12-23 18:47 IST | Muse | deb-finance-tracker | GAS legacy retired, forwarder live forwarded=3 added=0 | done
2026-12-23 18:55 IST | Muse | deb-finance-tracker | Supabase foundation schema+db.js+import script, no cutover | building
2026-12-23 19:10 IST | Muse | deb-finance-tracker | db-sheet adapter + dbImport action, no cutover | building
- 2026-12-23 Muse: Supabase cutover live. FINANCE_DB=supabase, finance schema source of truth, Sheet mirror/backup only. Import verified 1,109 txns (1 true duplicate collapsed), counts/totals exact. Identity ref+direction+account (self-transfer legs). Pending/summary/mom live-checked.
- 2026-12-23 Muse: nightly Sheet mirror (2am IST cron) + Sunday SQL dump to Telegram, zero owner input, failure-only alert.
2026-12-28 03:25 IST | Muse | deb-finance-tracker | finance backup Sunday mirror + Telegram dump, remove service-account Drive upload, GAS dumpText untouched | building
2026-12-28 04:11 IST | Muse | deb-finance-tracker | suggestions 5+6: dump checksum/counts/atomic restore/scrubbing + plain README Backups + sanitised GAS dump copy, sugg4 discussion only | building, not pushed
- 2026-12-28 Muse: retired nightly Sheet mirror, backups Drive+Telegram only, consumer map in HANDOFF.
2027-01-01 03:01 IST | Muse | deb-finance-tracker | dashboard pending-notify bridge after PENDING ingest insert, racing Telegram, flag-gated | building
