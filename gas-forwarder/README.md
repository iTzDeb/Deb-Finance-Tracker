# GAS forwarder (email ingest)

`Code.gs` polls Gmail for new Kotak transaction alert emails and POSTs them to
the Vercel backend (`https://deb-finance.vercel.app/api/exec`, action `ingest`).
The backend parses, dedups by bank ref and writes the sheet. This script does
**not** write to the spreadsheet, serve the web app, or send Telegram messages.

## Replace the old project (order matters)

1. Open the Apps Script project bound to Gmail (script.google.com).
2. Paste the whole of `Code.gs` over `Code.gs`.
3. Delete `api.gs`, `import.gs`, `api_history.gs` and `untitled.gs`.
4. **Project Settings → Script properties** — add:

   | Property | Required | Default |
   | --- | --- | --- |
   | `FINANCE_APP_KEY` | yes | — (same `APP_KEY` as Vercel) |
   | `FINANCE_WEB_APP_URL` | no | `https://deb-finance.vercel.app/api/exec` |
   | `FINANCE_GMAIL_QUERY` | no | `from:(alerts@kotak.com OR no-reply@kotak.com) newer_than:7d` |
   | `FINANCE_POLL_MINUTES` | no | `10` (clamped to 5/10/15/30) |
   | `FINANCE_LABEL` | no | `FinanceForwarded` |

5. Run `cleanupLegacy()` — deletes every old trigger and the legacy properties
   `SMS_KEY`, `TG_TOKEN`, `TG_CHAT`, `GEMINI_KEY`, `GEMINI_MODEL`,
   `DEEPSEEK_KEY`. It does not touch the spreadsheet.
6. Run `setup()` — creates the `FINANCE_LABEL` label and one time-driven
   `forwardNewMail` trigger at the effective poll interval.
7. Run `forwardNewMail()` once and check `LAST_RESULT` (or **Executions**).
8. Optional, only if the Telegram bot is stale: run `repairTelegram()`.

Re-sending is safe — the backend dedups by bank ref, so a retried batch cannot
double-log a transaction. On a failed POST the script marks nothing read and
adds no label, so the same messages are retried next run (max 20 per run, in
batches of 10).

## Why the weird Telegram messages stop

The old project's `sendDigest` trigger ran at 09:00 and 19:00 and called
`api.telegram.org/sendMessage` with the Script Properties `TG_TOKEN`/`TG_CHAT` —
the same bot and chat as the new Vercel bot. That is the source of
"Finance digest … Open AppSheet." `cleanupLegacy()` deletes it (plus
`ingestGmail`, `syncRows`, `suggestOpenRows`). The new backend sends its own
notifications, so after cleanup the chat only gets Vercel messages.

## Functions

| Function | Use |
| --- | --- |
| `forwardNewMail()` | Triggered job; safe to run manually. |
| `setup()` | Re-create the single trigger after config changes. |
| `cleanupLegacy()` | One-time removal of all old triggers + old secrets. |
| `repairTelegram()` | Repoint the Telegram webhook at the Vercel backend. |
| `diagnose()` | Log URL, key presence/length, query, label, triggers, last run. |
| `previewNewMail()` | Dry run: count what would be forwarded; marks nothing. |

## Confirming it worked

- **Telegram:** after 09:00 and 19:00 there is no "Finance digest … Open
  AppSheet." message, and no old-format entries appear in the sheet.
- **Apps Script:** **Triggers** shows only `forwardNewMail`; **Executions**
  shows successful runs with `ok: forwarded=…` in `LAST_RESULT`.
- **Diagnose:** run `diagnose()`; `LAST_RESULT` must start with `ok:`.

## Troubleshooting

- `FINANCE_APP_KEY = MISSING` → add the property, then run `setup()`.
- `failed: HTTP 401 …` → the key does not match Vercel's `APP_KEY`.
- `failed: HTTP 5…` → backend down; messages stay unread and retry next run.
- No mail forwarded → run `previewNewMail()`; if it finds 0, widen
  `FINANCE_GMAIL_QUERY` (the default looks 7 days back).
- Old digest still arrives → some old trigger survived; run `cleanupLegacy()`
  again and check **Triggers**.

## Separate file in the same project: Drive dump

`dump-to-drive.gs` in this folder is a sanitised copy of the weekly
Drive backup script that lives in the same Apps Script project
(account debdas350@gmail.com). It is not part of the email forwarder:
`weeklyDumpToDrive()` runs Sundays about 3:00 am IST and saves the SQL
dump into the Drive folder **Finance Backups**; `setupDumpTrigger()`
creates that trigger. The folder id in the repo copy is a placeholder —
the real id and the `FINANCE_APP_KEY` property value stay in Apps
Script only. Full description: "Backups" in the main README.
— Muse, 28 Dec 2026
