# OWNER-CONTEXT.md — habits, preferences and project context

Living record for any AI agent working on this project, so context does
not live only inside one chatbot's memory. **Agents: update this file
after every conversation about this project** when you learn something
durable, and sign/date your additions. Keep it project-relevant and
non-sensitive: no secrets, no account numbers, no tenant/family personal
details, no transaction data. (This repo has been public — write as if
anyone can read it.)

## How the owner works

- Always `main`, GitHub as source of truth, no leftover unpushed local
  changes, verify deployed state after every push. No branch/PR workflow.
- Fairly new to GitHub: explain git/deployment steps in plain language.
  Protecting the live app matters more than process elegance.
- Vendor independence: rotates between AI assistants (DeepSeek harness on
  laptop is most-used; also Gemini, Claude, Muse). Does not want a
  binding dependency on any one chatbot, partly because free tiers are
  limited and paid plans are pricey. Systems must be rotatable.
- Documentation is part of the work: update `HANDOFF.md`/`README.md`/
  this file with every change, signed and dated by the agent that did it.
- Pushes back on recommendations that don't fit; wants agents to disagree
  and correct plans when warranted, with concrete, fact-based reasoning.
- Casual, direct English. Short, high-signal answers preferred. Plain
  language before tables/labels. Flag verified vs unverified.
- Prefers Telegram bot commands over hand-editing the Sheet.

## Devices and users

- Owner: Android phone + iPhone 13 Pro; only iPhone user in the family.
- Owner app installed as PWA on both (Chrome web app on Android,
  Add to Home Screen on iOS, Dec 2026). No native iOS app wanted.
- Family view (`/mom`): used on Android, password-protected, read-only
  summary. Keep it Android-first and simple.

## Money-tracking preferences

- Literal tracking of actual money in/out. **No budget feature** — no
  caps, no safe-to-spend, no planning layer.
- Telegram is the notification channel (confirmations, digest, health
  alerts). No web-push, no second notification system.
- Google Sheet in Drive with version history/edit logs is considered
  sufficient backup. No automated sheet-copy backups.
- Health alerts: failure-only, via Telegram, **no pending count**.
  Silence means healthy.
- Hybrid mode (18 Dec 2026): bot free-text Q&A off by flag
  (`BOT_QA_ENABLED`), confirmations/commands/alerts stay in Telegram,
  Q&A happens with whichever assistant is at hand. Revert instructions
  in `AGENTS.md`.
- Split flags: chat Q&A off, categorisation suggestions ON (essential,
  bounded once-per-row; `AI_SUGGEST_ENABLED=false` opts out). Background
  AI spend must always be bounded and visible, never open-ended.
- Schedule: maintenance/suggestions 07:00 IST, assistant enrichment
  after it, digest/briefing 09:00 IST. Owner disliked 03:00 IST timing
  (suggestions felt a day stale).
- Suggestion enrichment: when presenting AI suggestions, the assistant
  should process them again first — check against rules/history, group
  by payee, flag duplicates/internal transfers/anomalies, add a plain
  reason and a trust-rule recommendation — then present for approval.
  Approval writes back to the Sheet/rules; nothing auto-confirms.
- No automatic Telegram question texts (instant ping/morning/import);
  manual `/ask` only. Telegram reserved for health/security + digest.
  Owner does not update instant pings religiously.
- Implementation gate: explicit "Go ahead" per feature before coding.
- Dislikes the current Telegram setup feel (details TBD — asked
  18 Dec 2026 whether it's message volume, two bots, answer quality or
  clunky commands; update this line when answered). Planned UX pass,
  phased: quiet hours → digest cleanup → batched pending card;
  consolidating the two bots is last/optional due to revert cost.

## Project facts (verified 18 Dec 2026)

- Repo `iTzDeb/Deb-Finance-Tracker`, Vercel project `deb-finance`,
  live at https://deb-finance.vercel.app, Sheet "Expense Tracker 2026"
  linked via `SPREADSHEET_ID` env.
- Capture: bank alerts, forwarded email (Apps Script forwarder),
  statement import (CSV/Excel/PDF, incl. password-protected).
- Bot: payee questions → trusted rules with `/undo`, grounded answers
  from `lib/brief.js`, DeepSeek primary / Gemini fallback, typed
  mutations with Apply/Cancel preview. Separate agent bot exists for
  owner notifications.
- Security/iOS polish landed 18 Dec 2026: security headers, PWA
  shortcuts + `?tab=` deep links, service worker v32. Health checks
  landed same day (`lib/health.js`, `/health`).
- Open items noted earlier: repo still public (owner to flip visibility
  in GitHub settings); rotate any password/token shared in chat;
  Apps Script forwarder replacement status to confirm.

## Change log for this file

- Created with habits/context above. — Muse, 18 Dec 2026
