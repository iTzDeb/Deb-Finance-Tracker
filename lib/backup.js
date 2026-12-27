// Nightly Sheet mirror + weekly SQL dump to Telegram. Zero owner input.
// Muse, 23 Dec 2026. Dump hardening (checksum, row counts, atomic
// truncate-restore, transient-state scrubbing): Muse, 28 Dec 2026.
import { createHash } from 'node:crypto';
import { dbReadRange } from './db-sheet.js';
import { mirrorWriteBlock, mirrorClear, colLetter } from './sheet.js';
import { query, useDb } from './db.js';
import { TG_TOKEN, TG_CHAT } from './config.js';
import { sendTelegramNotice } from './notify.js';

const TABS = [['Transactions',20],['Rules',7],['Categories',2],
  ['BotQuestions',11],['BotLog',7],['BotState',2],['Staging',8]];

export async function mirrorToSheet() {
  if (!useDb()) return { skipped: 'sheet mode' };
  const out = {};
  for (const [tab, ncol] of TABS) {
    const rows = await dbReadRange(tab, null, 1, ncol);
    await mirrorClear(tab, `'${tab}'!A1:${colLetter(ncol)}5000`);
    for (let i = 0; i < rows.length; i += 500)
      await mirrorWriteBlock(tab, i + 1, 1, rows.slice(i, i + 500));
    out[tab] = rows.length - 1;
  }
  return out;
}

// Tables in the dump, in restore order, each read in primary-key order so
// two dumps of the same data differ only in the header timestamp.
export const DUMP_TABLES = [
  ['transactions', 'id'], ['rules', 'id'], ['categories', 'name'],
  ['bot_questions', 'id'], ['bot_log', 'id'], ['bot_state', 'key'],
  ['staging', 'id']
];

// Transient bot_state that must not come back on a restore: conversation
// history and proposed-but-unapplied actions are stale (and personal)
// after a restore, health heartbeats would instantly look broken, and a
// rewound last_update_id can reprocess old Telegram updates. Durable
// state (paused, ignore:/asked:/alarm:/suggested: cooldowns) is kept.
// No secret is stored in bot_state by this codebase (tokens live in env),
// but the dump is still unencrypted and must be treated as sensitive:
// transactions, bot_questions and bot_log before/after snapshots are in it.
const TRANSIENT_STATE = /^(conv:|pending:|suggestion:|health:|last_update_id$)/;
export const isTransientStateKey = key => TRANSIENT_STATE.test(String(key || ''));

// staging is in-flight import scratch, not source-of-truth data; restoring
// a stale batch could let an old import be committed by mistake. Its rows
// are counted in the header as excluded, never written to the dump.
const ROWS_EXCLUDED = new Set(['staging']);

const esc = v => {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new Error('dump: non-finite number');
    return String(v);
  }
  if (typeof v === 'bigint') return String(v);
  const text = v instanceof Date ? v.toISOString()
    : typeof v === 'object' ? JSON.stringify(v) : String(v);
  return "'" + text.replace(/'/g, "''") + "'";
};

const IDENT = /^[a-z_][a-z0-9_]*$/;

// Pure builder (unit-tested): rowsByTable is { table: [row, ...] }.
// Returns { sql, counts, excluded, totalRows, bytes, sha256 } where
// sha256 covers the dump body only (everything after the END HEADER line),
// so anyone can verify a downloaded file without trusting the caption.
export function buildSqlDump(rowsByTable, generatedAt = new Date()) {
  const counts = {};
  const excluded = {};
  let inserts = 0;
  let body = 'begin;\n'
    + '-- Full-snapshot restore: this replaces the contents of every table\n'
    + '-- below, atomically. Re-running the same file is safe (idempotent).\n'
    + 'truncate ' + DUMP_TABLES.map(([t]) => 'finance.' + t).join(', ')
    + ' restart identity cascade;\n';
  for (const [table] of DUMP_TABLES) {
    const all = rowsByTable[table] || [];
    const rows = table === 'bot_state'
      ? all.filter(r => !isTransientStateKey(r.key)) : all;
    if (ROWS_EXCLUDED.has(table)) {
      counts[table] = 0;
      excluded[table] = all.length;
      body += `\n-- finance.${table}: rows excluded (transient import staging, ${all.length} in source)\n`;
      continue;
    }
    if (table === 'bot_state') excluded[table] = all.length - rows.length;
    counts[table] = rows.length;
    body += `\n-- finance.${table} (${rows.length} rows)\n`;
    for (const r of rows) {
      const cols = Object.keys(r);
      for (const c of cols)
        if (!IDENT.test(c)) throw new Error(`dump: unsafe column name ${table}.${c}`);
      // OVERRIDING SYSTEM VALUE: transactions/rules/staging ids are
      // GENERATED ALWAYS identity, so a plain insert of the backed-up id
      // would be rejected. Other tables have no identity column.
      const overriding = ['transactions', 'rules', 'staging'].includes(table)
        ? ' overriding system value' : '';
      body += `insert into finance.${table} (${cols.join(',')})${overriding}`
        + ` values (${cols.map(c => esc(r[c])).join(',')});\n`;
      inserts++;
    }
  }
  // Identity sequences must continue past the restored ids.
  for (const table of ['transactions', 'rules', 'staging'])
    body += `select setval(pg_get_serial_sequence('finance.${table}', 'id'),`
      + ` coalesce((select max(id) from finance.${table}), 1),`
      + ` (select count(*) > 0 from finance.${table}));\n`;
  body += 'commit;\n';

  const totalRows = Object.values(counts).reduce((a, b) => a + b, 0);
  if (inserts !== totalRows)
    throw new Error(`dump: generated ${inserts} inserts for ${totalRows} rows`);
  const sha256 = createHash('sha256').update(body, 'utf8').digest('hex');
  const countLine = DUMP_TABLES.map(([t]) => `${t}=${counts[t]}`).join(' ');
  const excludedLine = Object.entries(excluded)
    .map(([t, n]) => `${t}=${n}`).join(' ') || 'none';
  const header = [
    '-- Deb Finance SQL dump (full snapshot, unencrypted - treat as sensitive)',
    '-- Generated: ' + generatedAt.toISOString(),
    '-- Schema: run db/schema.sql from the finance repo first on an empty',
    '--   database; this file carries data only, no table definitions.',
    '-- Restore (destructive full replace - take a fresh dump first, and',
    '--   try it on a scratch database before touching the live one):',
    '--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f <this file>',
    '--   Everything runs in one transaction: any error rolls the whole',
    '--   restore back, leaving the target untouched. Re-running the same',
    '--   file afterwards is safe and lands on the same state.',
    '-- Verify before restoring: the sha256 below covers the body only',
    '--   (every line after the END HEADER line):',
    "--   sed '1,/^-- END HEADER$/d' <this file> | sha256sum",
    '-- Verify after restoring: row counts must match the counts line:',
    '--   select \'transactions\', count(*) from finance.transactions',
    '--   union all select \'rules\', count(*) from finance.rules',
    '--   union all select \'categories\', count(*) from finance.categories',
    '--   union all select \'bot_questions\', count(*) from finance.bot_questions',
    '--   union all select \'bot_log\', count(*) from finance.bot_log',
    '--   union all select \'bot_state\', count(*) from finance.bot_state',
    '--   union all select \'staging\', count(*) from finance.staging;',
    '-- Row counts: ' + countLine + ` (total ${totalRows})`,
    '-- Excluded transient rows: ' + excludedLine
      + ' (staging scratch; bot_state conv:/pending:/suggestion:/health:/last_update_id)',
    '-- sha256(body): ' + sha256,
    '-- END HEADER',
    ''
  ].join('\n');
  const sql = header + body;
  // Self-check the exact bytes being sent, not just the parts.
  const check = verifySqlDump(sql);
  if (check.sha256 !== sha256 || check.totalRows !== totalRows)
    throw new Error('dump: self-verification failed');
  return { sql, counts, excluded, totalRows, sha256,
    bytes: Buffer.byteLength(sql, 'utf8') };
}

// Parse a dump file back: recompute the body checksum and read the header
// row counts. Throws on a malformed header or a checksum mismatch.
export function verifySqlDump(sql) {
  const marker = '-- END HEADER\n';
  const at = String(sql).indexOf(marker);
  if (at < 0) throw new Error('dump: END HEADER line missing');
  const header = sql.slice(0, at);
  const body = sql.slice(at + marker.length);
  const sha = (header.match(/^-- sha256\(body\): ([0-9a-f]{64})$/m) || [])[1];
  if (!sha) throw new Error('dump: sha256 header missing');
  const actual = createHash('sha256').update(body, 'utf8').digest('hex');
  if (actual !== sha) throw new Error('dump: sha256 mismatch (file corrupt or edited)');
  const counts = {};
  const line = (header.match(/^-- Row counts: (.+)$/m) || [])[1] || '';
  for (const [, table, n] of line.matchAll(/(\w+)=(\d+)/g)) counts[table] = Number(n);
  for (const [table] of DUMP_TABLES)
    if (!(table in counts)) throw new Error('dump: row count missing for ' + table);
  const totalRows = Object.values(counts).reduce((a, b) => a + b, 0);
  return { sha256: sha, counts, totalRows };
}

export async function sqlDumpWithMeta() {
  const rowsByTable = {};
  for (const [table, order] of DUMP_TABLES)
    rowsByTable[table] = await query(`select * from finance.${table} order by ${order}`);
  return buildSqlDump(rowsByTable);
}

// String form kept for the GAS dumpText action (Drive copy) - unchanged shape.
export async function sqlDump() {
  return (await sqlDumpWithMeta()).sql;
}

export async function sendDumpTelegram() {
  const dump = await sqlDumpWithMeta();
  // IST date: the Sunday 02:00 IST run is still Saturday in UTC, and the
  // Drive copy already names its file by the IST date.
  const istDate = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
  const name = 'finance-dump-' + istDate + '.sql';
  const countText = DUMP_TABLES.map(([t]) => `${t} ${dump.counts[t]}`).join(', ');
  const caption = 'Weekly finance SQL dump — ' + dump.totalRows + ' rows ('
    + countText + '), ' + Math.round(dump.bytes / 1024) + ' KB\n'
    + 'sha256(body) ' + dump.sha256 + '\n'
    + 'Restore + verify steps are in the file header. Unencrypted: keep private.';
  const form = new FormData();
  form.append('chat_id', TG_CHAT);
  form.append('caption', caption);
  form.append('document', new Blob([dump.sql], { type: 'text/plain' }), name);
  const res = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendDocument`,
    { method: 'POST', body: form });
  if (!res.ok) throw new Error('telegram dump ' + res.status);
  return { bytes: dump.bytes, rows: dump.totalRows, counts: dump.counts,
    sha256: dump.sha256, name };
}

export async function runBackup() {
  try {
    const mirror = await mirrorToSheet();
    const istDay = new Date(Date.now() + 5.5*3600e3).getUTCDay();
    const dump = istDay === 0 ? await sendDumpTelegram() : { skipped: 'not Sunday IST' };
    return { mirror, dump };
  } catch (err) {
    await sendTelegramNotice({ token: TG_TOKEN, chat: TG_CHAT,
      text: '⚠️ Finance backup failed: ' + err.message }).catch(() => {});
    throw err;
  }
}
