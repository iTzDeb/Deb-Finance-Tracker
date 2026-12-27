<p align="center"><img src="avatar.png" width="110" alt="Finance avatar"></p>

# Deb Finance Tracker

> **Turn bank noise into a calm, clear picture of your money.**

A private, installable finance tracker that brings every payment into one place,
sorts it with rules and AI suggestions, and shows what came in, what went out,
and what is left — without a spreadsheet full of tabs.

## Highlights

| Feature | What it does |
| --- | --- |
| **One inbox for money** | Bank alerts, forwarded emails and statement files (CSV, Excel, PDF) arrive in one queue — password-protected files included, and statements that mix accounts are split row by row. |
| **Smart categorisation** | Rules and AI suggestions learn your categories. When a merchant keeps landing under a generic category, or the same note repeats, it asks *"create this category?"* — never a silent change. |
| **Three calm views** | Pending, Month and History — each with a single job. |
| **Duplicate protection** | Reference, date and amount matching stops the same payment landing twice. |
| **Conversational Telegram assistant** | Text it like a person — "how much did I spend on chai last month?", "who did I pay the most this month?", or "all the ₹13 ones are cigarettes". Answers are grounded in your sheet (no invented numbers), follow-ups remember the conversation, changes are previewed, and every change undoes in one tap. It only talks about your transactions. |
| **Health alerts** | Capture, cron, sheet and webhook freshness are checked automatically; Telegram only messages you when something breaks (and when it recovers). Send `/health` anytime. |
| **Shareable summary** | A password-protected, read-only page for the people who need the headline, not the keyboard. |
| **Installable family app** | Mom opens **https://deb-finance.vercel.app/mom** once in Chrome, taps *Install app*, and gets a home-screen icon that opens the family view directly. Optional *Stay signed in on this phone*. |
| **Offline-ready PWA** | Install both pages on a phone; the shell opens instantly. |
| **Your data, your sheet** | Stored in your own Google Sheet — no vendor lock-in. |
| **Private by default** | Single-owner access key, secret webhook and an allow-listed Telegram chat. |

## How it works

1. **Capture** — bank alerts, forwarded emails and statement files land in one place.
2. **Confirm** — Pending asks only for the bucket and category it does not know; one tap.
3. **Understand** — Month and History show money in, money out, what is left, and where it went.
4. **Share (optional)** — a password-protected summary for family or a partner.

## Family app (mom's phone)

1. Open **https://deb-finance.vercel.app/mom** in Chrome on her phone.
2. Enter the family password once, tick **Stay signed in on this phone**, and tap **View**.
3. Tap **Install app** in the header (or Chrome's ⋮ → *Install app*). The home-screen
   icon opens the family view directly, with no WhatsApp link to hunt.

There is a second manifest (`mom-manifest.json`) so the installed app is named
*Family Finance* and starts at the family view, not the owner app. Locking the
page clears the saved password.

## Statement import

Drop in a CSV, Excel or PDF from a bank, wallet or payment app. Protected files
ask for the password once; the preview shows every row before anything is
written. A statement that mixes accounts (a wallet's own account plus a shared
one) is split to the right account automatically, duplicates are skipped, and a
richer source completes truncated counterparty names and exact times — without
counting the payment twice. Categories suggested from repeated notes are always
confirmed by you first.

## The three views

| View | What it is for |
| --- | --- |
| **Pending** | New payments that need a decision — nothing else. |
| **Month** | In, out, business vs personal, and what is left. |
| **History** | Every transaction, searchable, editable, colour-coded. |

## Built for calm

- Fast, single-purpose screens.
- Plain language, not accounting jargon.
- Green for money in, red for money out.
- Notes, categories, and a hide-from-shared-view flag when you need them.
- Questions are read-only — asking "is this all correct?" never changes a row.
- Nothing is deleted silently; every action can be undone.

## Design

The interface runs two documented engines. **Classic Ledger** is warm paper,
forest ink, one emerald accent, Instrument Serif titles. **Cyber Command** is an
obsidian HUD with neo-emerald glow, mono micro-labels, and the same accounting
logic. First visit opens Cyber Command; the header toggle flips to Classic and
remembers the choice (saved as `deb_fin_theme`). The Family view always stays in
the calm paper engine. Tokens, components and do/don'ts
live in **[DESIGN.md](DESIGN.md)**. The fonts are self-hosted in `fonts/` (SIL
OFL) so the PWA keeps its look offline.

## Under the hood

A static PWA, a small serverless API, Supabase as the database, Telegram for the conversational layer and weekly SQL
dump, and an AI model that only *suggests* — the server validates every
change. A separate Apps Script running as the owner saves the weekly Drive
copy. — Muse, 28 Dec 2026

## Backups

The database (Supabase, `finance` schema) is the source of truth. Two
automatic copies are made from it; none of them needs any manual step.

| Copy | When | Where it lands |
| --- | --- | --- |
| SQL dump to Telegram | Sundays, about 2:00 am IST | A `finance-dump-YYYY-MM-DD.sql` file (IST date) in the owner's Telegram chat. The caption lists the row count per table, the file size and a SHA-256 checksum. |
| SQL dump to Google Drive | Sundays, about 3:00 am IST | The same kind of file, named `finance-dump-YYYY-MM-DD.sql` (IST date), in the Drive folder **Finance Backups**. |

If the Sunday Telegram dump fails, the server sends
a "Finance backup failed" Telegram message. A Sunday with the dump file
in Telegram and no failure message is the success proof for that copy.
The old nightly Google Sheet mirror was retired on 28 Dec 2026 (Sheets
was the initial setup only); the Sheet is no longer a backup destination
and its tabs will go stale. Do not read it as current data.
The Drive copy has no alert of its own: its success proof is a new dated
file in **Finance Backups** (the Apps Script execution log also records
`saved finance-dump-...`), and a failure only shows up in the Apps Script
**Executions** list. The Telegram dump arriving does not by itself prove
the Drive copy landed; check the folder.

### The Drive copy (Apps Script)

The Drive copy is made by a Google Apps Script project owned by
**debdas350@gmail.com** — check that account is the signed-in one before
editing anything in Apps Script. It is a separate file
(`dump-to-drive.gs`, copy in `gas-forwarder/`) inside the same project as
the Kotak email forwarder (`Code.gs`); the two do different jobs and
neither replaces the other.

- `weeklyDumpToDrive()` is the job the trigger runs. It asks this app's
  server for the dump text (the `dumpText` action, which reads the
  Supabase `finance` schema) and saves the reply as a new file in
  **Finance Backups**. It runs as the account owner, which is why the
  file counts against the owner's Drive storage.
- `setupDumpTrigger()` is run once by hand. It removes any existing
  `weeklyDumpToDrive` trigger and creates one: Sundays at about 3:00 am
  IST (`Asia/Kolkata`). Apps Script time triggers can fire a little
  after the nominal hour, so judge it by the file in the folder, not by
  the exact minute.
- The only Script Property it reads is `FINANCE_APP_KEY` (the same key
  the forwarder uses). Property values are never written in this repo.
  The repo copy of the script also has a placeholder where the live
  script holds the **Finance Backups** folder id; that id stays in Apps
  Script only.
- Retention: the script never deletes or rotates old dumps, and no
  retention limit has been set. Files accumulate in **Finance Backups**
  until they are cleaned up by hand. How many to keep is still an open
  decision, not a setting that exists today.

The dashboard has its own separate Apps Script backup project and its own
Drive folder. It is not this script: fixing or re-running one does not
fix the other, and the two should not be merged or confused when
checking whether a backup landed.

### Restoring from a dump

A dump file is a full snapshot of the data only — it contains no table
definitions. The header at the top of every dump file carries the exact
steps, the row count per table, and a SHA-256 checksum of the file body
so a downloaded copy can be verified before use. In short: create the
tables first with `db/schema.sql` on an empty database, verify the
checksum, then run the file with `psql` and `ON_ERROR_STOP=1`. The
restore replaces the contents of every table inside one transaction, so
an error rolls everything back and re-running the same file is safe. It
is still destructive: take a fresh dump before restoring over a live
database, and try the file on a scratch database first. Transient state
(import staging rows, bot conversation/pending/health state) is left out
of dumps on purpose, so a restore does not resurrect stale bot actions.
Dump files are unencrypted and contain the full transaction history —
keep them private. — Muse, 28 Dec 2026

## Privacy & security

- One owner key protects the app API.
- The Telegram webhook is secret-protected and only the configured chat is allowed.
- No third-party analytics.
- Your transactions live in your own Supabase database, with weekly SQL dumps to Drive and Telegram.

## For AI agents

Standing rules, the hybrid Q&A flag and its revert playbook, and the owner's habits/context live in **[AGENTS.md](AGENTS.md)** and **[OWNER-CONTEXT.md](OWNER-CONTEXT.md)** — vendor-neutral, so any assistant can pick this project up. — Muse, 18 Dec 2026

## Technical guide

Setup, architecture, the sheet layout, the API and deployment live in
**[TECHNICAL.md](TECHNICAL.md)**.

## License

MIT — see [LICENSE](./LICENSE).
