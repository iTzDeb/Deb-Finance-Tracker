# AGENTS.md — instructions for any AI agent working on this repo

## Global rules pointer (20 Dec 2026)

Deb's standing rules live in the **deb-rules** repo
(`iTzDeb/deb-rules`): core `RULES.md` (v1.0.0 at adoption) plus
`projects/deb-finance-tracker.md`. This file is a thin pointer so rules
never go stale in per-project copies.

Reading protocol, once per session:
1. Version-check deb-rules `RULES.md` (version stamp / hash). If
   unchanged since you last read it this session, do not re-read.
2. Read core `RULES.md` + `projects/deb-finance-tracker.md` once.
3. Read this repo's `HANDOFF.md` every session before acting; update it
   (signed, dated) after every change.
4. Append one line per move to `ACTIVITY.md`:
   `YYYY-MM-DD HH:MM IST | agent | deb-finance-tracker | action | status`
   Never log secrets or personal data there.

If deb-rules is unreachable, the essentials still apply: explicit
"Go ahead" before implementing, always `main`, full `npm test` before
push, verify CI + Vercel deployment separately after push, no secrets
in repo/chat, vendor independence, sign/date doc changes.

## Project specifics (not in deb-rules)

- Family view is Android-first: `/mom` is used on an Android phone; the
  owner is the family's only iPhone user and also uses Android. Do not
  break `mom.html`/`mom-manifest.json` when doing iOS polish.
- Explain git/deployment steps plainly; prioritise not breaking the
  live app.

## Current architecture (short version)

- Static PWA (`index.html` owner app, `mom.html` family view,
  `import.html` statement import) + Vercel Functions (`api/`) + `lib/`.
- Data: Google Sheet "Expense Tracker 2026" via Sheets API
  (`SPREADSHEET_ID` env, `lib/sheet.js`).
- Capture: SMS forwarders (Android app + iOS Shortcut) point at Vercel
  `/api/exec`; email only goes through the Apps Script forwarder in
  `gas-forwarder/` (manually pasted by owner; replacement pending).
- Telegram bot (`lib/bot.js`): commands, digest, health alerts.
  Automatic question texts off — see flags below.
- Health: `lib/health.js` — heartbeats in `BotState`, failure-only
  Telegram alerts, `/health` command. No pending counts in alerts.
- Schedule: maintenance/suggestions 07:00 IST, digest 09:00 IST.
- Deeper docs: `README.md`, `TECHNICAL.md`, `DESIGN.md`, `HANDOFF.md`,
  `OWNER-CONTEXT.md`, `ACTIVITY.md`.

## Flags and revert paths

- `BOT_QA_ENABLED` (default off): Telegram free-text Q&A off;
  confirmations, commands, digest, health keep working. Restore:
  set `BOT_QA_ENABLED=true` in Vercel env + redeploy, verify with a
  free-text bot question and `/health`, note it in `HANDOFF.md`.
  Do not delete bot Q&A code — the flag is the revert mechanism.
- `AI_SUGGEST_ENABLED` (default on): essential categorisation
  suggestions, once per open row. Set `false` only to stop all
  suggestion LLM spend.
- `BOT_ASK_ENABLED` (default off): no automatic Telegram question
  texts (instant ingest ping, morning/import questions). Manual
  `/ask` always works. Set `true` + redeploy to restore the Telegram
  workflow and disconnect any assistant enrichment layer.

## If something breaks after your push

1. Vercel → Deployments → previous READY production deployment →
   Promote/Rollback.
2. `git revert <your commit>` on `main`, push, verify deployment READY
   and CI green.
3. Tell the owner plainly what broke and what you rolled back.
   Update `HANDOFF.md` and `ACTIVITY.md` (signed, dated).

— Muse, 20 Dec 2026 (Global Rules migration, green-lit by Deb)
