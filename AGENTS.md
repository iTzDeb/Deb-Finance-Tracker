# AGENTS.md — instructions for any AI agent working on this repo

This file is vendor-neutral on purpose. The owner rotates between AI
assistants/chatbots and does not want a binding dependency on any one of
them. Whoever you are — Muse, Claude, DeepSeek, Gemini, Codex, a human —
these rules apply. The repo is the source of truth, not any agent's memory.

## Owner's standing rules

1. **Always `main`.** No branch/PR workflow. Small, single-purpose commits
   directly to `main`. GitHub is the source of truth; leave no unpushed
   local changes behind.
2. **Tests before push.** Run `npm test` (or at minimum the tests covering
   what you touched) locally before pushing. Do not push failing code.
3. **Verify the deployed state after every push.** Check the Vercel
   production deployment for your commit reaches READY, load
   https://deb-finance.vercel.app, and check runtime errors. Report what
   you verified, not just what you pushed. If it breaks, revert the commit
   or roll back the Vercel deployment immediately, then fix.
4. **Update the docs with every change.** `HANDOFF.md` always; `README.md`
   when user-facing behaviour changes; `OWNER-CONTEXT.md` when you learn
   something durable about the owner's habits/preferences for this project.
   **Sign and date what you add** (e.g. "— Muse, 18 Dec 2026") so the
   next agent can tell who changed what and why.
5. **No secrets in the repo or chat.** `APP_KEY`, `GOOGLE_SERVICE_ACCOUNT`,
   `TG_TOKEN`, `MOM_PASSWORD`, `CRON_SECRET`, bot tokens live only in
   Vercel env / Apps Script properties. Never commit, print or ask for
   them in chat. If the owner shares one, tell them to rotate it.
6. **Family view is Android-first.** `/mom` is used on an Android phone.
   The owner is the family's only iPhone user (iPhone 13 Pro) and also
   uses an Android phone. Do not break `mom.html`/`mom-manifest.json`
   when doing iOS polish for the owner app.
7. **Literal tracking, no budgets.** The owner tracks actual money in/out.
   Do not add budget caps, safe-to-spend, or planning features.
8. **Telegram is the notification channel.** Push/alerts go through the
   Telegram bot. Do not add web-push or a second notification system.
   The Google Sheet in Drive (version history/edit logs) is the backup;
   do not add automated sheet-copy backups.
9. **Vendor independence.** No agent-specific code, formats or services in
   this repo. Standard interfaces only: GitHub, Google Sheets API, Vercel,
   Telegram Bot API. LLM providers stay env-swappable (`lib/llm.js`:
   DeepSeek primary, Gemini fallback).
10. **Explain git/deployment steps plainly.** The owner is fairly new to
    GitHub. Prioritise not breaking the live app over cleverness.

## Current architecture (short version)

- Static PWA (`index.html` owner app, `mom.html` family view,
  `import.html` statement import) + Vercel Functions (`api/`) + `lib/`.
- Data: Google Sheet "Expense Tracker 2026" via Sheets API
  (`SPREADSHEET_ID` env, `lib/sheet.js`).
- Capture: bank alerts / forwarded email (Apps Script forwarder in
  `gas-forwarder/`, manually pasted by owner) and statement import.
- Telegram bot (`lib/bot.js`): payee questions → trusted rules,
  commands, digest, health alerts. See hybrid flag below.
- Health: `lib/health.js` — heartbeats in `BotState`, failure-only
  Telegram alerts, `/health` command. No pending counts in alerts.
- Deeper docs: `README.md`, `TECHNICAL.md`, `DESIGN.md`, `HANDOFF.md`,
  `OWNER-CONTEXT.md`.

## Hybrid flag: bot Q&A off (18 Dec 2026)

Free-text conversational Q&A in the Telegram bot is **off by default**
(`BOT_QA_ENABLED` env unset/false, see `lib/config.js`). Confirmations
(including replies to pending questions), commands (`/pending`,
`/summary`, `/health`, …), digest and health alerts all keep working.
Q&A happens outside the bot, with whichever assistant the owner is using.

### Reverting the hybrid flag (restore full bot Q&A)

No code change needed. Any agent/owner can do this in minutes:

1. Vercel dashboard → project `deb-finance` → Settings → Environment
   Variables → add/set `BOT_QA_ENABLED` = `true` (Production).
2. Redeploy production (Deployments → latest → Redeploy), or push any
   commit to `main`.
3. Verify: deployment READY, then send the bot a free-text question
   (e.g. "how much did I spend on chai last month?") and confirm it
   answers. Also send `/health` and confirm all checks pass.
4. Update `HANDOFF.md` with a signed, dated note that Q&A was restored.

Background AI suggestions are separately gated: `AI_SUGGEST_ENABLED`
(default ON — essential, bounded once-per-row job) controls the daily
maintenance-cron suggestions and the `/suggest` command. Set it to
`false` only to stop all suggestion LLM spend. Split-flag design:
Q&A off, suggestions on.

Automatic Telegram question texts are off by default
(`BOT_ASK_ENABLED`, 18 Dec 2026): no instant ingest ping, morning
button questions or import questions. Manual `/ask` always works;
health/security alerts and the digest are separate. To restore the
Telegram workflow and disconnect any assistant enrichment layer, set
`BOT_ASK_ENABLED=true` and redeploy.

Implementation gate (owner rule): strategise/discuss first; never write
or push code, or trigger approval requests, until the owner gives an
explicit "Go ahead" for that specific feature. Choosing a direction
is not a go-ahead.

To re-enable hybrid mode later, set `BOT_QA_ENABLED=false` (or delete
the variable) and redeploy. Leave `AI_SUGGEST_ENABLED` unset/on unless
the owner explicitly wants suggestion spend stopped. Nothing else changes: rules, `BotState`,
conversation memory and the webhook are untouched by the flag.

Do **not** delete bot Q&A code to "clean up" — the flag is the mechanism,
deletion makes reverting hectic.

## If something breaks after your push

1. Vercel → Deployments → previous READY production deployment → Promote/
   Rollback. Live app is restored in seconds.
2. `git revert <your commit>` on `main`, push, verify deployment READY.
3. Tell the owner plainly what broke, what you rolled back, and what the
   fix will be. Update `HANDOFF.md` (signed, dated).

— Muse, 18 Dec 2026
