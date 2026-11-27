<p align="center"><img src="avatar.png" width="110" alt="Finance avatar"></p>

# Deb Finance Tracker — technical guide

[![tests](https://github.com/iTzDeb/Deb-Finance-Tracker/actions/workflows/test.yml/badge.svg)](https://github.com/iTzDeb/Deb-Finance-Tracker/actions/workflows/test.yml)

> Plain-English overview and how to use the app: [README.md](README.md)

A personal finance tracker for a small business: a static installable PWA
on Vercel, a small Node.js (ESM) backend in Vercel Functions, and
**Google Sheets as the database**. It replaces an older Google Apps Script web
app; the only remaining Apps Script is the Gmail forwarder.

The app ingests bank alerts (SMS/email), imports bank statements, applies
categorisation rules, asks an LLM for suggestions, and gives three daily views:
**Pending**, **Month** and **History**.

---

## Contents

- [Architecture](#architecture)
- [Repository layout](#repository-layout)
- [Data model](#data-model)
- [Request lifecycle](#request-lifecycle)
- [HTTP API](#http-api)
- [Ingest (SMS / email)](#ingest-sms--email)
- [Statement import](#statement-import)
- [Telegram bot](#telegram-bot)
- [Background jobs (cron)](#background-jobs-cron)
- [Frontend (PWA)](#frontend-pwa)
- [Deployment](#deployment)
- [Security model](#security-model)
- [Local development and tests](#local-development-and-tests)
- [Development workflow](#development-workflow)
- [Operations and troubleshooting](#operations-and-troubleshooting)
- [Known limitations and design notes](#known-limitations-and-design-notes)
- [License](#license)

---

## Architecture

```
                        ┌───────────────────────────────┐
                        │  Vercel static (PWA)          │
                        │  index.html · mom.html        │
                        │  import.html · sw.js          │
                        │  manifest.json · mom-manifest │
                        │  localStorage (cfg, pending)  │
                        │  IndexedDB (10-day history)   │
                        └───────────────┬───────────────┘
                                        │ fetch, GET ?key=…&action=…
                                        │ (JSONP callback= still accepted)
                                        ▼
┌───────────────┐   POST/GET    ┌───────────────────────┐   Sheets API v4   ┌───────────────┐
│ iOS Shortcut  │──────────────▶│  Vercel Functions     │──────────────────▶│ Google Sheets │
│ (BOI SMS)     │               │  api/exec.js          │                   │ Transactions  │
├───────────────┤               │  api/cron.js          │                   │ Rules         │
│ GAS forwarder │──────────────▶│  api/maintenance.js   │                   │ Staging       │
│ (Kotak email) │               │  api/digest.js        │                   └───────────────┘
└───────────────┘               └───────────▲───────────┘
                                            │ Authorization: Bearer $CRON_SECRET
                                  ┌─────────┴─────────┐
                                  │   Vercel Cron     │
                                  │ 21:30 / 03:30 UTC │
                                  └───────────────────┘
```

`/api/telegram` receives bot updates (questions, commands, buttons) and sends
replies through the same bot token as the digest.

**Components**

| Component | Where | What it does |
| --- | --- | --- |
| PWA shell | `index.html` | Pending / Month / History, settings, offline cache |
| Family app | `mom.html`, `mom-manifest.json` | Password-gated read-only summary, installable separately |
| Importer | `import.html` | Parses CSV/XLSX/PDF statements in the browser, stages rows, commits |
| API | `api/exec.js` | Key-authenticated JSON/JSONP endpoint for the PWA and forwarders |
| Cron | `api/cron.js`, `api/maintenance.js`, `api/digest.js` | Rule sync, AI suggestions, Telegram digest |
| Telegram bot | `api/telegram.js`, `lib/bot.js`, `lib/brief.js` | Asks about new payees, answers sheet questions, applies validated actions, undo |
| Domain logic | `lib/*.js` | Sheets client, parsers, rules, dedup, import, AI, digest, bot |
| Gmail forwarder | `gas-forwarder/Code.gs` | The only Apps Script left: forwards Kotak emails; replace the legacy project with it |
| Storage | Google Sheets | `Transactions`, `Rules`, `Staging`, `BotQuestions`, `BotLog`, `BotState` |

---

## Repository layout

| Path | Lines | Role |
| --- | --- | --- |
| `index.html` | ~1.3k | The PWA. Inline CSS/JS, no build step. Three tabs + bottom sheets |
| `import.html` | ~300 | Statement importer (CSV, Excel, PDF), same design language |
| `sw.js` | 35 | Service worker: precache shell + family view, network-first navigations |
| `manifest.json` | 30 | Owner-app PWA manifest (`id`, `scope`, icons) |
| `mom.html` | ~400 | Password-gated family view, installable as its own app |
| `mom-manifest.json` | 30 | Family-app manifest (`id`/`start_url` = `mom.html`) |
| `api/exec.js` | ~110 | HTTP entrypoint: CORS, key auth, body normalisation, JSONP |
| `api/cron.js` | ~70 | Cron handler factory + job table |
| `api/maintenance.js` | 3 | `/api/maintenance` → `sync` then `suggest` |
| `api/digest.js` | 3 | `/api/digest` → Telegram summary |
| `api/telegram.js` | ~50 | Telegram webhook: secret check, update_id dedupe, bot dispatch |
| `lib/config.js` | ~60 | Column names, buckets/categories, env secrets, AI prompt |
| `lib/sheet.js` | ~150 | Sheets REST v4 client, whole-column reads, batch writes |
| `lib/txn.js` | ~155 | Row ↔ object mapping, dedup, classify, append/update |
| `lib/rules.js` | ~65 | Rule load/upsert, `normKey_` matching |
| `lib/parse.js` | ~95 | Kotak SMS/email, BOI SMS, SBI SMS parsers |
| `lib/ingest.js` | ~70 | Forwarder endpoint: parse → classify → dedup → append |
| `lib/import.js` | ~200 | Staging, 3-pass dedup, commit/cancel |
| `lib/sync.js` | ~35 | Re-apply rules to open rows |
| `lib/ai.js` | ~85 | Suggestion prompting/validation (via `llm.js`) |
| `lib/llm.js` | ~110 | Shared LLM adapter: DeepSeek primary, Gemini fallback; chat messages + JSON mode |
| `lib/brief.js` | ~340 | Deterministic sheet brief for the model + read-only report/aggregate formatting |
| `lib/telegram.js` | ~80 | Bot API client: send/edit/answer/setWebhook |
| `lib/bot.js` | ~1.4k | Questions, rules/undo, commands, grounded conversation, webhook setup |
| `lib/notify.js` | ~40 | One-way Telegram notice helper (deploy notifications) |
| `lib/digest.js` | ~30 | Telegram monthly summary |
| `lib/dispatch.js` | ~45 | Action table shared by HTTP and cron |
| `scripts/notify-owner.mjs` | ~30 | CLI: text the owner through the dedicated agent bot (env token) |
| `gas-forwarder/Code.gs` | ~390 | The only Apps Script: Kotak email → `/api/exec?action=ingest` |
| `gas-forwarder/README.md` | ~70 | Replacement guide for the legacy Apps Script project |
| `lib/util.js` | ~135 | Dates, keys, totals, request params, secret compare |
| `test/*.test.mjs` | — | Node test runner (130 tests); includes VM tests for `import.html` and `gas-forwarder/Code.gs` |
| `.github/workflows/test.yml` | — | CI: Node 26, `npm ci`, `npm test` |

---

## Data model

Google Sheets is the source of truth. Three tabs, exact column order matters.

### `Transactions` (20 columns)

| # | Column | Notes |
| --- | --- | --- |
| A | Logged At | `YYYY-MM-DD HH:mm` in Asia/Kolkata |
| B | Date | `YYYY-MM-DD` (transaction date) |
| C | Direction | `DEBIT` or `CREDIT` |
| D | Amount | positive number |
| E | Counterparty | payee, cleaned from the narration where possible |
| F | Ref | bank/UPI reference; `NOREF-…`/`IMP-…` for generated ones |
| G | Source | `SMS-BOI`, `SMS-Kotak`, `Gmail-Kotak`, `Gmail-SBI`, `Import-<account>` |
| H | Account | `BOI`, `Kotak`, `Mother SBI current`, … |
| I | Status | `NEEDS REVIEW`, `PENDING`, `CONFIRMED` |
| J | Bucket | `Business`, `Personal`, `Internal`, `Deposit` |
| K | Category | one of the allowed categories (below) |
| L | Property | unit number, optional |
| M | Notes | free text; import `CHECK:` notes land here |
| N–P | Suggested Bucket / Category / Property | rule or AI suggestion |
| Q | AI Confidence | `high`, `medium`, `unsure` |
| R | AI Source | `Gemini`, `DeepSeek`, `Rule` |
| S | Accept | boolean (legacy) |
| T | Hidden | true = hidden from the family view only; still counts in your own totals |

**Statuses**

| Status | Meaning |
| --- | --- |
| `NEEDS REVIEW` | No usable suggestion; the user must categorise |
| `PENDING` | Has a suggestion (rule or AI) and can be confirmed |
| `CONFIRMED` | Final; counts as categorised |
| `FORGOTTEN` | Terminal "leave it": out of Pending and out of Month/History totals, still in the sheet and visible in History under its filter |

A separate `Hidden` flag (last column) hides a row from the family view only;
it still counts in your own totals and stays editable in History. Categories live in the
`Categories` tab and grow whenever you or the bot apply a new one.

**Buckets** — `Business`, `Personal`, `Internal`, `Deposit`.

**Categories** — Electricity, Plumbing, Repairs, Groceries, Rent, Staff, Chai and
snacks, Cigarettes, Fuel, Medicine, Food out, Family support, Self transfer,
Deposit refund, Tenant rent, Reimbursement, Other.

### `Rules` (6 columns)

`Counterparty`, `Bucket`, `Category`, `Property`, `Trusted`, `Direction`.

Rules are keyed by `normKey_(name)`: uppercase, titles (MR/MRS/MS/SHRI/SMT)
removed, non-letters stripped, first 9 characters. `Direction` is `CREDIT`,
`DEBIT`, or blank (both); a direction-specific rule wins for that direction.
A **trusted** rule auto-confirms matching new rows; an untrusted rule only fills
the suggestion columns. Saving a pending row upserts an untrusted rule; `bulkSave` (apply to a
payee group) upserts a trusted one. Editing an already-confirmed row preserves
the rule's existing trust flag.

### `Staging` (8 columns)

`Batch`, `Stamp`, `Direction`, `Amount`, `Counterparty`, `Ref`, `Account`,
`Source`. Only used during an import; cleared when the batch commits or is
cancelled.

### Bot tabs (created on demand by `botSetup` / the first update)

| Tab | Columns |
| --- | --- |
| `BotQuestions` | Id, Chat, Message, Key, Payee, Refs, Evidence, Suggestion, Status, Created, Resolved |
| `BotLog` | Id, At, Action, Payload, Before, After, Status |
| `BotState` | Key, Value (last update id, pause flag, asked/ignore timestamps) |

`BotQuestions` maps the bot's message id to a payee so a reply or inline button
can be resolved without conversation memory. `BotLog` is the audit trail and
the source for `/undo`.

---

## Request lifecycle

`api/exec.js` handles every PWA/forwarder call:

1. **Method** — `GET` or `POST` only (otherwise 405). `OPTIONS` returns 204 with CORS.
2. **Params** — `readRequestParams()` merges the query string with the body:
   - `GET` → query string.
   - `POST` JSON object, form-urlencoded, raw text, or a Buffer/stream (Vercel
     may hand the body over in any of these forms). A body with no `=` is
     treated as a raw SMS and exposed as `sms`.
   - The query string is merged with the body; **body values win on conflict**,
     which is why `?key=…` plus a JSON/form body both work.
3. **Auth** — `APP_KEY` must match `params.key` (constant-time compare). A
   missing `APP_KEY` is `server not configured`.
4. **Action** — `params.action`, or inferred as `ingest` when `sms`/`messages`
   is present. Only `EXEC_ACTIONS` are callable (cron-only jobs excluded).
5. **Response** — `{ ok: true, ...data }` or `{ ok: false, error }`, JSON, or
   JSONP when `callback` is a valid identifier. **`/api/exec` errors keep HTTP
   200** for legacy JSONP/Shortcut compatibility, so clients must check `ok`
   (cron endpoints do return 401/404/500). `cache-control: no-store` on every
   response. CORS is `*`.

```
GET  /api/exec?key=…&action=pending&callback=cb
GET  /api/exec?key=…&action=ingest&sms=<text>
POST /api/exec            { "key": "…", "action": "…", … }
POST /api/exec?key=…      <raw SMS text>
```

---

## HTTP API

All actions are `/api/exec` and require `key=APP_KEY`.

| Action | Params | Returns |
| --- | --- | --- |
| `pending` | — | `{ items }` — open rows, newest first |
| `summary` | `month` (`YYYY-MM`) | `{ summary }` |
| `save` | `ref`, `bucket`, `category`, `property`, `notes` | `{ updated: 1 }` |
| `bulkSave` | `payeeKey`, `bucket`, `category` | `{ updated, refs }` |
| `forget` | `ref` (any status) or `payeeKey` (open rows) | `{ updated, refs }` |
| `history` | `status`, `q`, `from`, `to`, `limit` (≤100), `offset` | `{ items, hasMore, totals, serverMs }` |
| `snapshot` | `from`, `to` | `{ items }` (all rows in range) |
| `importChunk` | `batch`, `rows` (JSON string) | `{ ok: true }` |
| `importCommit` | `batch` | `{ added, skipped, check }` |
| `importCancel` | `batch` | `{ ok: true }` |
| `ingest` | `sms` (string or array) or `messages` (array) | `{ added, parsed }` |

### Item shapes

`pending` item:

```
{ ref, stamp, date, time, direction, amount, counterparty, source, account,
  status, bucket, category, property, notes,
  sBucket, sCategory, sProperty, confidence }
```

`history` / `snapshot` item:

```
{ ref, stamp, date, direction, amount, counterparty, source, account,
  status, bucket, category, property, notes }
```

`summary`:

```
{ month,
  business: { [category]: total },   // business DEBIT by category
  personal: { [category]: total },   // personal DEBIT by category
  businessIncome, received, internal, pendingCount }
```

**Notes**

- `history` filters server-side by date/status/q, then pages; totals cover the
  whole filtered range, not just the page.
- `snapshot` is what feeds the offline cache; it rejects responses over 5,000
  rows rather than silently truncating.
- Totals **include open rows** by design (the Month/History figures are
  "everything logged", not "confirmed only") but **exclude `FORGOTTEN`**.
- `save` validates bucket/category against the allowed lists and upserts a rule
  (untrusted, or preserving the rule's existing trust). A failed rule upsert
  never turns a saved row into an error.

---

## Ingest (SMS / email)

`POST/GET /api/exec?action=ingest` (or the action inferred from `sms`).

**Accepted shapes**

```
GET  ?key=…&action=ingest&sms=<text>
GET  ?key=…&src=KOTAK_SMS&sms=<text>          (legacy forwarder)
POST { "key": "…", "sms": "<text>" }
POST { "key": "…", "sms": [{ "text": "…" }] }
POST { "key": "…", "messages": [{ "subject": "…", "body": "…" }] }
POST ?key=…   <raw SMS body>
```

**Parsers** (`lib/parse.js`), tried in order:

| Parser | Matches |
| --- | --- |
| Kotak SMS | `sent/received Rs…`, `UPI Ref:`, `from XX#### to`; 2- or 4-digit years |
| SBI SMS | only accounts ending **2175**; IMPS/NEFT/UPI |
| BOI SMS | `debited/credited`, `Rs/INR`, `UPI Ref No#`, `UPI/ref/NAME`, 2/4-digit years |

Non-transaction texts (OTP, one-time password, "don't share") are skipped.
Kotak/BOI alerts are guarded so they are never labelled SBI or BOI by mistake.

**Processing**

1. `classify()` — match the counterparty against `Rules`; trusted → `CONFIRMED`,
   otherwise `PENDING`.
2. `logTransactions()` — dedup:
   - by `Ref` against existing rows (generated `NOREF-`/`IMP-` refs excluded);
   - by `date|direction|amount` for the SBI account **and for any ref-less alert**
     (a ref-less Kotak SMS can otherwise duplicate on re-forward);
   - generate `NOREF-<12 hex>` when no ref exists.
3. Append matched rows in one Sheets call.

**iOS Shortcut (BOI)**

- Trigger: *When I receive a message* → sender contains `BOIIND` (or message
  contains `XX4245`).
- Action: *Get Contents of URL* → `https://<project>.vercel.app/api/exec`,
  method **POST**, Request Body **JSON**:
  - `key` = `APP_KEY`
  - `sms` = the **Message variable** (the coloured token, not the literal text
    `Message` — a literal sends no SMS and logs nothing).
- Or put `?key=…&action=ingest` in the URL and post the raw SMS as the body.

**Gmail forwarder (the only Apps Script left)**

`gas-forwarder/Code.gs` polls Gmail for new Kotak alert emails and POSTs
`{ key, action: "ingest", messages: [{ subject, body }] }` to `/api/exec`.
Re-sending is safe because ingest dedups by ref. It forwards at most 20 messages
per run in batches of 10, and marks a message read + labels it only after the
backend answers HTTP 200 with `{"ok":true}` — a failed run retries next time.

Configuration lives in Apps Script **Project Settings → Script properties**:
`FINANCE_APP_KEY` (required), `FINANCE_WEB_APP_URL` (default
`https://deb-finance.vercel.app/api/exec`), `FINANCE_GMAIL_QUERY`,
`FINANCE_POLL_MINUTES` (5/10/15/30, default 10) and `FINANCE_LABEL`
(default `FinanceForwarded`). Run `cleanupLegacy()` once, then `setup()`; see
`gas-forwarder/README.md`.

The legacy project must be replaced, not left beside the new backend: its
`sendDigest` trigger posts "Finance digest … Open AppSheet." into the same
Telegram chat at 09:00 and 19:00 (that is the source of the "weird bot
messages"), and `ingestGmail`/`syncRows` keep writing the old 19-column schema.
`cleanupLegacy()` deletes every old trigger and the old `SMS_KEY`/`TG_*`/
`GEMINI_*`/`DEEPSEEK_*` properties; `repairTelegram()` can repoint a stale
webhook at Vercel. See `gas-forwarder/README.md`.

---

## Statement import

The browser does the parsing; the server only stages and commits.

### Client-side (`import.html`)

1. Pick the **account** (Kotak, BOI, Mother SBI current, Paytm, Google Pay, Other).
2. Pick a **CSV, XLSX/XLS or PDF** file. Protected files ask for a password.
3. `readRows()`:
   - CSV/TXT → a small quoted-field parser (delimiter detected from the header);
   - XLSX/XLS → SheetJS, self-hosted in `vendor/xlsx.full.min.js` and loaded
     only when an Excel file is chosen. If SheetJS reports the file is
     password-protected, the file + password are posted to `/api/decrypt`
     (APP_KEY-protected; `officecrypto-tool`) and the decrypted bytes are parsed;
   - PDF → pdf.js text extraction, self-hosted in `vendor/pdf.min.js` +
     `vendor/pdf.worker.min.js` and loaded only for PDFs; lines are grouped by
     y-position. The pdf.js password option opens protected PDFs.
   - The password is per-file and used in memory only; it is never stored.
4. `fromTable()` looks for a header row containing a date column and an
   amount/debit/credit/withdraw/deposit column. Then:
   - **Date** — `YYYY-MM-DD`, `dd-mm-yyyy`, `dd/mm/yy`, `dd-Mon-yy`;
     4-digit years are matched before 2-digit ones (`01-10-2026` ≠ 2020).
   - **Time** — from a time column or anywhere in the row; defaults to `00:00`.
   - **Direction** — separate Debit/Credit columns, or `Amount` + a
     `Dr/Cr`/`Type` column (spaces around the slash are handled).
   - **Narration** — `narrationParts()` extracts payee and ref:
     | Bank | Example | Payee | Ref |
     | --- | --- | --- | --- |
     | BOI | `UPI/627498773714/DR/THANDI/YESB/…` | `THANDI` | `627498773714` |
     | Kotak | `UPI/SHALINI GHOSH/UBIN/617985807272/…` | `SHALINI GHOSH` | `617985807272` |
     | Standard | `UPI/DR/627…/NAME/…` | `NAME` | `627…` |
     | NEFT/IMPS/RTGS | `NEFT/SBIN226275322203/SBIN/ITDTAX REFUND` | `ITDTAX REFUND` | `SBIN226275322203` |
     | Kotak IMPS | `SentIMPS628600308833Kakoli Sah/…` | `Kakoli Sah` | `628600308833` |
     | Card | `PCI/0165/PAYPAL *X/…` | `PAYPAL *X` | from the ref column |
     | Charges/interest | `CHRG: …`, `SBInt.Pd:…` | full text | from the ref column |
      | Paytm | `Paid to Sindhu Dixit`, `Received from …`, `Transferred to Self, …` | `Sindhu Dixit`, `Self Transfer · <bank>` | `UPI Ref No.` column |
     | SBI | `DEP TFR UPI/CR/627…/NAME/…` | `NAME` | `627…` |
     | SBI internal | `DEP TFR SBIY…` | `SBI Transfer` | `SBIY…` |
   - **Ref priority** — the UPI ref inside the narration wins over the bank's
     ref column (Kotak's column holds `UPI-210039702734`, which SMS alerts never
     use); otherwise the ref column, otherwise none.
   - **Signed amounts** (Paytm `-240.00` / `+200.00`) set the direction; an
     unsigned amount falls back to the narration (`Received from …` → credit,
     `Paid to …` → debit). A `Dr/Cr` type column wins over the narration.
   - **Multi-sheet workbooks** (Paytm `Summary` + `Passbook Payment History`)
     pick the sheet whose name looks like transactions and has a header (else
     the largest sheet), so the Summary tab is ignored.
   - **SBI exports** start with an account/title block; `findHeaderRow` skips it
     because the real header is the first row with `Date` and `Debit/Credit`
     (Date, Details, Ref No/Cheque No, Debit, Credit, Balance).
   - **Google Pay (UPI Circle) PDFs** are parsed transaction-by-transaction:
     the "Paid by …" line sets the account (UPI Circle → Mother SBI current,
     Kotak … → Kotak, Bank Of India → BOI); "Paid to/Received from …" gives the
     counterparty and "UPI Transaction ID" the ref. The source is `Import-GPay`
     and the account dropdown is ignored for GPay.
5. Preview: count, date range, paid/received totals, first 8 rows.
6. Import sends rows in **chunks of 12** (`importChunk`), then `importCommit`.

### Server-side (`lib/import.js`)

`importCommit` loads the staged batch and the current `Transactions`, then runs
a **3-pass dedup**:

1. **Ref** — skip when the same `ref` **and direction and amount** already exist
   (a reversal books the same UPI ref as both a debit and a credit; it is kept).
2. **Same day + payee + amount** (direction-sensitive) — skip.
3. **Payee + amount within ±1 day** — skip.

Rows that collide on **amount + date under a different payee** are still added,
but with a `CHECK: matches <name> (<date>)` note and `NEEDS REVIEW`, so a human
decides. Rows appended in the same commit are added to the index, so duplicates
inside one statement are caught. Staged rows are cleared in one call per
contiguous run.

Matched rows are also **enriched in place**: a fuller counterparty and an exact
transaction time from the newer statement backfill the existing row, and
truncated payee names (`DEB ZY`) are expanded to the fullest known name
(`DEB ZYOTI DAS`) when the match is unambiguous.

After each import the sheet is re-sorted by **Logged At**, so an older statement
lands in date/time order instead of at the bottom.

The importer also refuses a transaction date that cannot be parsed or an amount
≤ 0.

---

## Telegram bot

A conversational assistant on the same bot as the digest. It asks about new
payees, turns a confirmed reply into a **trusted rule** (with `/undo`), answers
questions about the sheet, and carries out plain-English changes after an
Apply/Cancel preview. **It only talks about the transaction sheet** — off-topic
questions get a short scope reply.

**When it speaks**

- After `ingest` (SMS/email), for each new payee without a trusted rule: one
  message, up to 2 per call.
- After an import: one summary message ("N imported, M payees need a rule —
  /ask"), or up to 3 questions for small imports.
- The daily `maintenance` job asks up to 3.
- `/ask [period]` asks up to 10 for the chosen period (it bypasses the 7-day
  "already asked" window, but not open questions or ignores).

**Answering**

- Buttons: `Personal` / `Business` / `Internal` / `Ignore` /
  `Forget` / `Something else…`, plus `✅ <suggested bucket>/<category>` when a
  suggestion exists.
- Bucket → category keyboard → rule applied. The bot confirms how many open
  rows were confirmed and that `/undo` reverts it.
- `Ignore` silences that payee for 7 days.
- `Forget` marks the payee's open rows `FORGOTTEN` (out of Pending and totals,
  still in the sheet); `/undo` restores them.
- Free text: reply to the question (or just send it). The LLM sees the recent
  owner **and** bot turns, a deterministic snapshot of the sheet, and any
  pending clarification; it returns a natural reply plus an optional typed
  action list. Read-only questions are answered immediately; changes show an
  Apply/Cancel preview. Amounts such as ₹40/₹53/₹65 are the same payee; rules
  are never amount-specific.

**The conversational layer**

- `lib/brief.js` builds a small snapshot on every message: monthly totals
  (internal transfers excluded), this/last month categories and payees, open
  rows, the latest 12 transactions, and rows matching the owner's words/amounts.
  The model quotes those numbers instead of calculating them.
- For a quantitative question the model returns a `report` action (metric
  `spend|income|net|count`, group by `category|payee|month|transaction|none`,
  a period, optional category/payee/amount/ref filter, limit). The server
  computes and formats the exact total; the model never emits a number.
- Free-form answers are grounded in the same snapshot, with a system prompt
  that forbids inventing transactions and refuses off-topic requests.
- Memory: the last 8 turns (owner + bot) are stored in `BotState` under
  `conv:<chat>`; pending clarifications are also passed back in, so follow-ups
  ("no, personal not business", "and last month?", "which ones?") resolve.
- The reply is plain text (Telegram HTML-escaped), 1–4 sentences, in the
  owner's English/Hinglish mix.

**Commands**

| Command | Does |
| --- | --- |
| `/help` | command list |
| `/pending` | open count + top 5 payees |
| `/ask [period]` | send questions now |
| `/summary [period]` | business result, received, personal, internal, open |
| `/spend <category> [period]` | payments + total for a category |
| `/rules` | rules and their trusted state |
| `/forget <payee>` | mark that payee's open rows FORGOTTEN |
| `/undo` | revert the last applied bot rule |
| `/pause`, `/resume` | stop/start new questions |
| `/status` | bot state, open questions, AI provider |

Periods: `2026-11`, `2026`, `2026-10-01..2026-11-12`, `today`,
`yesterday`, `this month`, `last month`, `last 30 days` (default: the
current month).

The bot registers these with Telegram's `setMyCommands` and sets the menu
button to *commands*, so the blue **Menu** button lists them. Re-run
`?action=botSetup` after changing the list.

**Rule application and undo**

Applying a rule saves a trusted `Rules` row, sets every open transaction for
that payee to `CONFIRMED` with the chosen bucket/category/property, and writes
a `BotLog` row with the payload and the previous state. `/undo` restores the
previous rule (or clears it) and the affected rows. You can also delete the
rule directly in the sheet.

**Setup**

After deploying:

```
curl "https://<project>.vercel.app/api/exec?key=<APP_KEY>&action=botSetup&url=https://<project>.vercel.app"
```

This creates the three bot tabs, calls `setWebhook` for `/api/telegram`, and
sends a hello message. The webhook secret is derived from `APP_KEY`
(`sha256("tg:" + APP_KEY)`) unless `TG_WEBHOOK_SECRET` is set; rotating
`APP_KEY` requires re-running `botSetup`. `TG_TOKEN`/`TG_CHAT` are the same as
the digest. The endpoint only acts on `TG_CHAT` and dedupes `update_id`.

**AI** — DeepSeek is primary (`deepseek-chat`, JSON mode), Gemini the fallback
(the free tier is rate limited). The model only proposes; every action is
validated server-side, ambiguous payees are matched against the sheet, and
nothing is written until Apply. `npm run eval:bot` (with `DEEPSEEK_KEY` set)
runs the manual fixture set in `scripts/eval-bot.mjs`.

**Limits / cost** — one question per payee per 7 days, 2 per ingest, 3 for
imports, 10 per `/ask`; a fresh `/ask` is the override. Each free-text message
is one LLM call with ~2–3k tokens of sheet snapshot; buttons and commands are
deterministic and free. In a group, free-text replies need privacy mode off or
a reply to the bot's message.

---

## Family view

A password-gated, read-only monthly summary at `/mom.html` (also reachable at
**`/mom`** through a `vercel.json` rewrite). It shows the month's net, the five
summary rows, a searchable transaction list, a tap-to-detail sheet and the last
12 months. Set `MOM_PASSWORD` in Vercel, share the link, and enter the password
once — the page falls back to `sessionStorage` and offers an opt-in
**Stay signed in on this phone** checkbox (`localStorage`). **Lock** clears
both. Rows flagged **Hidden** or `FORGOTTEN` never appear there; hidden rows
still count in the owner's totals.

**Installable family app** — `mom.html` links its own `mom-manifest.json`
(id/start_url = `mom.html`, name *Family Finance*, standalone, dark/light theme
colours, 192/512/maskable icons), registers the root `sw.js`, and has an
**Install app** button wired to `beforeinstallprompt`. On Android Chrome:
open `/mom`, enter the password, tap *Install app* (or Chrome ⋮ → *Install
app*), and the home-screen icon opens the family view directly. The service
worker precaches the family shell; `Lock` remains available inside the app.

## Background jobs (cron)

Declared in `vercel.json`:

| Path | Job | Schedule (UTC) |
| --- | --- | --- |
| `/api/maintenance` | `sync` → `suggest` → `ask` (bot) | 21:30 daily (03:00 IST) |
| `/api/digest` | Telegram summary | 03:30 daily (09:00 IST) |

`/api/cron?job=sync|suggest|digest|maintenance` runs any job manually;
`maintenance` is the default if no job is given.

**Auth:** Vercel sends `Authorization: Bearer $CRON_SECRET` automatically when
`CRON_SECRET` is set. The handler also accepts `?secret=` and `x-cron-secret`:

```
curl -H "Authorization: Bearer $CRON_SECRET" \
  "https://<project>.vercel.app/api/cron?job=sync"
```

**What each job does**

- `sync` — re-applies rules to `NEEDS REVIEW`/`PENDING` rows: trusted rules
  confirm, untrusted rules fill the suggestion columns. Writes are batched.
- `suggest` — asks Gemini (fallback DeepSeek) for bucket/category/property on
  open rows without a suggestion, and stores the confidence and the provider
  that answered. Never changes status.
- `digest` — posts the current-month summary + open-row count to Telegram.
- `maintenance` — `sync`, then `suggest`, then asks the bot about up to 3
  payees; a missing AI key does not fail the sync.

Hobby allows roughly one cron run per day; the old 10-minute sync and the 19:00
digest need a paid plan.

---

## Frontend (PWA)

A single-page app with no build step (inline CSS/JS) and a bottom tab bar.

| Tab | What it shows |
| --- | --- |
| **Pending** | Open rows. Filters All/Review/Suggested, search, Rows or Group-by-payee view. Confirm with a suggestion, edit details, or apply one bucket/category to every open row for a payee (which trusts the rule). |
| **Month** | Business result hero (income − business spend), received, personal spend, category bars, month arrows. |
| **History** | Sent/received totals, business/personal split, internal transfers, type filters, search, date presets/range, infinite scroll, day/month groupings, net per day/month, detail sheet with Edit. |

**Settings** (gear) — backend URL + app key, saved in `localStorage` under
`fin_cfg`; **Check connection** calls `pending`. The app shows "Setup required"
and opens Settings when no key is stored.

**Offline / caching**

- `localStorage` — `fin_cfg` (URL + key) and `fin_cache` (last pending list,
  shown while offline or until the refresh lands).
- `IndexedDB` (`fin-cache`) — a rolling **10-day** history window, refreshed
  from `snapshot`; older ranges are paged live from `history` (40 at a time).
- Service worker (`sw.js`, cache `finance-v31`) — precaches the shell, the
  family view and both manifests; **network-first navigations** so a deploy is
  picked up without a manual cache bump; data requests are never cached
  (`/api/`, Google, `callback=` are skipped).
- **Family app** — `mom-manifest.json` + the `beforeinstallprompt` button make
  `mom.html` installable as *Family Finance*, separate from the owner app.
- **Import** links to `import.html`; the importer is a separate page.

Accessibility: skip link, `aria-live` status, focus-trapped bottom sheets with
inert background, `aria-pressed` toggles, reduced-motion support, dark mode,
`<dl>` detail lists.

---

## Deployment

### Vercel (backend)

1. Import this repo at [vercel.com/new](https://vercel.com/new), preset **Other**,
   root directory default. `api/*.js` become functions; `vercel.json` sets
   `maxDuration: 60` and the two crons.
2. Set environment variables (Project → Settings → Environment Variables):

   | Variable | Required | Purpose |
   | --- | --- | --- |
   | `APP_KEY` | yes | Shared secret the PWA/Shortcut/forwarder send as `key` |
   | `SPREADSHEET_ID` | yes | Spreadsheet id from the sheet URL |
   | `GOOGLE_SERVICE_ACCOUNT` | yes | Full service-account JSON as one string |
   | `CRON_SECRET` | recommended | Protects cron; Vercel sends it as a Bearer token |
   | `DEEPSEEK_KEY` | optional | AI primary (suggestions + bot) |
   | `GEMINI_KEY` | optional | AI fallback when DeepSeek fails |
   | `GEMINI_MODEL` | optional | Default `gemini-3.1-flash-lite` |
   | `TG_TOKEN`, `TG_CHAT` | optional | Telegram digest **and conversation bot** |
   | `MOM_PASSWORD` | optional | Password for the read-only family view |
   | `TG_WEBHOOK_SECRET` | optional | Overrides the webhook secret derived from `APP_KEY` |
   | `OWNER_CONTEXT` | optional | Extra context in the AI prompt |

   `APP_KEY`, `SPREADSHEET_ID` and `GOOGLE_SERVICE_ACCOUNT` are **sensitive** in
   Vercel: they can be set but not read back through the API.
3. Google Sheets access:
   1. Create a service account; enable the **Google Sheets API**.
   2. Create a JSON key; paste the whole JSON into `GOOGLE_SERVICE_ACCOUNT`.
   3. Share the spreadsheet with the service account email (**Editor**).
4. Point the PWA at `https://<project>.vercel.app/api/exec` (Settings), and set
   the key. Or change `DEFAULT_WEB_APP_URL` in `index.html`/`import.html`.

### Vercel (frontend)

Vercel serves the repository root as static files — no build step. `index.html`,
`mom.html`, `import.html`, `manifest.json`, `mom-manifest.json`, `sw.js` and the
icons are served from `https://<project>.vercel.app/`; the API functions live
under `/api` on the same origin. `/mom` rewrites to `/mom.html`. GitHub Pages is
not used.

### Agent → owner Telegram

A dedicated agent bot (`@debdeepseekbot`) lets this workspace text the owner
without touching the finance bot's chat. The token lives only in the agent's
environment — never in this repo or Vercel:

```bash
OWNER_BOT_TOKEN=... OWNER_CHAT_ID=... npm run notify -- "work finished: ..."
printf 'multi-line text' | OWNER_BOT_TOKEN=... OWNER_CHAT_ID=... npm run notify
```

`lib/notify.js` validates/caps the text and posts to the Telegram Bot API; the
CLI never prints the token. `TG_TOKEN`/`TG_CHAT` are accepted as a fallback so
the same helper can send through the finance bot later. A future
`/api/exec?action=notify` action can reuse the helper.

### CI

`.github/workflows/test.yml` runs on every push to `main` (and manual
dispatch): Node 26, `npm ci`, `npm test`.

---

## Security model

- **One shared key** (`APP_KEY`) guards the HTTP API. It lives in the PWA's
  `localStorage`, the iOS Shortcut, and the GAS forwarder — rotate all three
  together. The API compares it in constant time.
- The API returns **HTTP 200 even for auth/validation errors** (legacy JSONP),
  so clients must check `ok`. This is also why a misconfigured Shortcut looks
  like it "ran successfully".
- **JSONP** (`callback=`) is still accepted for old clients; the callback name
  is validated. Prefer JSON + CORS (`Access-Control-Allow-Origin: *`).
- **No secrets in the repo.** `.env` is gitignored; Vercel holds the secrets.
- The service-account key grants edit access to the sheet — treat it as a
  password; never commit it.
- The importer's heavy readers (`vendor/xlsx.full.min.js`, `vendor/pdf.min.js`, `vendor/pdf.worker.min.js`) are self-hosted and loaded on demand — no third-party script origin at runtime. The service worker caches them after first use; CSV imports need no reader at all.
- All API responses are `cache-control: no-store`.
- **Telegram webhook** — `/api/telegram` accepts only POSTs carrying
  `X-Telegram-Bot-Api-Secret-Token` (derived from `APP_KEY` unless
  `TG_WEBHOOK_SECRET` is set) and only acts on `TG_CHAT`; `update_id` is
  deduped so a Telegram retry cannot double-apply a rule.
- **Agent bot** — `@debdeepseekbot` is a separate bot used only for
  agent-to-owner notices. Its token and `OWNER_CHAT_ID` live in the agent's
  environment (`OWNER_BOT_TOKEN`), never in this repo or Vercel. The finance
  bot token cannot be used to impersonate it.
- **Apps Script key** — `FINANCE_APP_KEY` lives in Script Properties, not in
  code. `cleanupLegacy()` removes the legacy `TG_TOKEN`/`GEMINI_KEY`/
  `DEEPSEEK_KEY` copies from the old project.
- **Family password** — optional `localStorage` persistence is opt-in and
  cleared by Lock; the password is sent only in the `mom` request body.

---

## Local development and tests

```bash
npm install
npm test        # node --test, discovers test/*.test.mjs
```

- Node: `engines: 26.x`, `.nvmrc` = 26; the suite also passes on Node 22.
- Tests (130):
  - `test/util-parse.test.mjs` — amounts, dates (incl. 4-digit years), keys,
    totals, request-param merging, secret compare, SMS parsers (real BOI alert,
    Kotak credit with forwarding metadata, SBI 2175);
  - `test/api.test.mjs` — item mapping, summary, history filtering/sorting;
  - `test/import.test.mjs` — staging mapping, 3-pass dedup, reversals,
    in-batch duplicates;
  - `test/import-html.test.mjs` — loads the inline importer from `import.html`
    in a VM and checks BOI/Kotak dates, directions, payees and refs;
  - `test/actions.test.mjs` — action schema, planner, report action, pending merge;
  - `test/bot.test.mjs` — commands, periods, payee matching, chat prompt scope;
  - `test/brief.test.mjs` — sheet snapshot totals, matches, report maths;
  - `test/llm.test.mjs` — chat payload, JSON mode, provider failure;
  - `test/notify.test.mjs` — one-way Telegram notice validation/send;
  - `test/mom-pwa.test.mjs` — family manifest, install wiring, SW, `/mom` rewrite;
  - `test/gas-forwarder.test.mjs` — the shipped `Code.gs` in a GAS-global VM
    (payload, success/failure, label skip, triggers, cleanup);
  - `test/dispatch.test.mjs` — action table.
- Sheets/AI/Telegram paths need real credentials; they are exercised against
  the deployed environment. `npm run eval:bot` runs the manual live LLM fixtures
  when `DEEPSEEK_KEY` is set.

---

## Development workflow

- **One branch: `main`.** Every change goes directly to `main`; CI runs on push;
  Vercel deploys from `main`. No feature branches or pull requests.
- **GitHub is the source of truth.** The code on github.com is final; local
  clones are disposable working copies — sync before working and never leave
  uncommitted/unpushed changes behind.
- Verify the deployment (Vercel READY) after pushing.

---

## Operations and troubleshooting

| Symptom | Likely cause / fix |
| --- | --- |
| "Setup required" | No key in `localStorage`; open Settings, paste URL + `APP_KEY` |
| `unauthorized` | Key rotated or wrong; update Settings, the Shortcut and the GAS forwarder |
| Shortcut "ran" but nothing logged | Body `sms` is the literal text `Message` instead of the message variable; or the key is in the body but the URL is wrong |
| Import dates show **2020** | Old cached importer; hard-refresh the app (Cmd/Ctrl+Shift+R) so `sw.js` network-first takes over |
| Duplicate rows after import | Review rows with a `CHECK:` note; the 3-pass dedup skips exact matches, CHECK flags the ambiguous ones |
| Re-importing is safe | Yes: ref and payee/amount/date passes skip existing rows |
| Import fails mid-way | `importCancel` clears the batch; Staging holds only a batch id, re-import after fixing |
| Cron returns 401 | `CRON_SECRET` missing/mismatched; Vercel sends it as a Bearer token automatically |
| Cron returns 500 | Check function logs; AI jobs degrade gracefully if the AI key is missing |
| Stale UI after a deploy | Hard-refresh once; navigations are network-first, but the open page stays as loaded (`sw.js` v31) |
| `Could not load the default credentials` | `GOOGLE_SERVICE_ACCOUNT` missing/invalid, or the sheet is not shared with the service account |
| Sheet rows past 999 invisible | Fixed: reads use whole columns, not `A1:S1000` |
| Weird "Finance digest … Open AppSheet." bot messages | The legacy Apps Script is still running its 09:00/19:00 `sendDigest` trigger. Replace the project with `gas-forwarder/Code.gs`, run `cleanupLegacy()` then `setup()` |
| Old GAS rows/labels still changing the sheet | Legacy `syncRows`/`ingestGmail` triggers survive. Run `cleanupLegacy()`; **Triggers** must show only `forwardNewMail` |
| Bot silent | `botSetup` not run, wrong `TG_CHAT`, or the webhook secret changed; re-run the setup call and check `getWebhookInfo` |
| Bot answers as if it cannot see the sheet | The brief is built per message; check the deployed commit and Vercel function logs. A rate-limited/failed LLM shows "AI is unavailable right now" |
| Install app button missing | Page must be HTTPS, manifest must load, and the SW must be active. Hard-refresh; Chrome shows the prompt only when it considers the app installable |
| Family view asks for the password every time | Tick **Stay signed in on this phone** on the gate; `Lock` clears it |
| Bot asks nothing | `/pause`, the 7-day `asked:` window, an open question for that payee, or a trusted rule already exists; use `/ask` |
| `/undo` does nothing | only applied bot rule actions are undoable, one at a time |

**Rotating `APP_KEY`**: update Vercel → update the PWA Settings → update the iOS
Shortcut JSON → update `FINANCE_APP_KEY` in Apps Script → re-run `botSetup`
(the webhook secret is derived from `APP_KEY`).
**Rotating `CRON_SECRET`**: update Vercel only; Vercel Cron picks it up
automatically.

---

## Known limitations and design notes

- **Totals include open rows** (Month/History) — intentional: the user wants
  "everything logged", not "confirmed only".
- **Hobby cron cadence** — one daily maintenance run; instant rule re-application
  and digest timing need a paid plan.
- **10-day offline window** — History older than 10 days is fetched live; there
  is no full offline mirror.
- **Payee truncation** — bank statements truncate names (e.g. `Pratik` vs
  `Pratik Kumar`); same-amount/same-date rows under different names are flagged
  with `CHECK` instead of being silently merged.
- **One shared key** — no per-device keys or rate limiting; a leaked key needs
  rotation everywhere.
- **JSONP kept** for compatibility; the app itself uses `fetch` + CORS.
- **Query-string key** — the key appears in URLs/logs; acceptable for a personal
  single-user tool, but a header-based scheme would be stronger.
- **Forgotten rows stay in the sheet** with no category; they are excluded from
  Month/History totals but appear in History's `Forgotten` filter.
- **Bot cost / latency** — each free-text message is one LLM call (DeepSeek)
  with a ~2–4 KB sheet snapshot; buttons and commands are deterministic and
  free. A reply usually takes a few seconds (LLM + a few Sheets reads).
- **Conversation memory** — the last 8 owner+bot turns are kept in `BotState`
  under `conv:<chat>` so corrections and follow-ups survive; this is not a full
  transcript, and it is capped/truncated (400 chars per turn).
- **Bot is grounded, not omniscient** — it answers from the snapshot + reports;
  a question far outside the included window returns "I could not find that"
  rather than guessing. It refuses non-finance topics by design.
- **Legacy GAS removal is manual** — the new forwarder stops the weird digest
  only after the owner replaces the Apps Script project and runs
  `cleanupLegacy()`; the repo cannot reach Apps Script. Gmail labels are
  thread-level, so a new alert inside an already-labelled thread is skipped
  (Kotak alerts arrive as fresh threads).
- **Group privacy mode** — in a group, free text may not reach the bot unless
  privacy mode is disabled or you reply to its message.

---

## License

MIT — see [LICENSE](./LICENSE).
