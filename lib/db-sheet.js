// Sheet-interface adapter over finance Postgres schema.
// Same row-array contract as lib/sheet.js so callers swap by FINANCE_DB flag.
// Muse, 23 Dec 2026.
import { query, txnRowToParams, TXN_INSERT } from './db.js';
import { HEADERS, RULE_HEADERS, STAGE_HEADERS, CAT_HEADERS } from './config.js';
import { normKey_ } from './util.js';

const TABLES = {
  Transactions: { table: 'finance.transactions', headers: HEADERS,
    cols: ['logged_at','txn_date','direction','amount','counterparty','ref','source','account','status','bucket','category','property','notes','suggested_bucket','suggested_category','suggested_property','ai_confidence','ai_source','accept','hidden'],
    order: 'logged_at, id' },
  Rules: { table: 'finance.rules', headers: [...RULE_HEADERS, 'Note'],
    cols: ['counterparty','bucket','category','property','trusted','direction','note'], order: 'id' },
  Staging: { table: 'finance.staging', headers: STAGE_HEADERS,
    cols: ['batch','stamp','direction','amount','counterparty','ref','account','source'], order: 'id' },
  Categories: { table: 'finance.categories', headers: CAT_HEADERS,
    cols: ['name','active'], order: 'created_at, name' },
  BotQuestions: { table: 'finance.bot_questions',
    headers: ['Id','Chat','Message','Key','Payee','Refs','Evidence','Suggestion','Status','Created','Resolved'],
    cols: ['id','chat','message','question_key','payee','refs','evidence','suggestion','status','created','resolved'], order: 'created, id' },
  BotLog: { table: 'finance.bot_log',
    headers: ['Id','At','Action','Payload','Before','After','Status'],
    cols: ['id','at','action','payload','before','after','status'], order: 'at, id' },
  BotState: { table: 'finance.bot_state', headers: ['Key','Value'],
    cols: ['key','value'], order: 'key' },
};
const spec = tab => { const s = TABLES[tab]; if (!s) throw new Error(`unknown tab ${tab}`); return s; };
const cell = v => v instanceof Date ? v.toISOString().slice(0, 16).replace('T', ' ')
  : (v === null || v === undefined ? '' : (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(v) ? v.slice(0, 16).replace('T', ' ') : v));

export async function dbReadRange(tab, range, startCol = 1, endCol = 20) {
  const s = spec(tab);
  let startRow = 1;
  const m = String(range || '').match(/!([A-Z]+)(\d+):/);
  if (m) { startRow = Number(m[2]); startCol = m[1].split('').reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0); }
  const cols = s.cols.slice(startCol - 1, endCol);
  const rows = await query(`select ${cols.join(',')} from ${s.table} order by ${s.order}`);
  const data = rows.map(r => cols.map(c => cell(r[c])));
  if (startRow === 1) return [s.headers.slice(startCol - 1, endCol), ...data];
  return data.slice(startRow - 2);
}

async function idsAt(tab, startRow, count) {
  const s = spec(tab);
  const key = tab === 'Categories' ? 'name' : (tab === 'BotState' ? 'key' : 'id');
  const rows = await query(`select ${key} as k from ${s.table} order by ${s.order} limit $1 offset $2`,
    [count, startRow - 2]);
  return { key, keys: rows.map(r => r.k) };
}

export async function dbWriteRange(tab, startRow, startCol, values) {
  const s = spec(tab);
  if (startRow === 1) return; // header write = ensure, no-op
  for (let i = 0; i < values.length; i++) {
    const row = values[i];
    if (tab === 'Transactions' && startCol === 1) { await query(TXN_INSERT, txnRowToParams(row)); continue; }
    const { key, keys } = await idsAt(tab, startRow + i, 1);
    const cols = s.cols.slice(startCol - 1, startCol - 1 + row.length);
    const vals = row.map((v, j) => tab === 'Categories' && cols[j] === 'active'
      ? String(v).toUpperCase() !== 'FALSE' : v);
    if (keys.length) {
      await query(`update ${s.table} set ${cols.map((c, j) => `${c}=$${j + 1}`).join(',')} where ${key}=$${cols.length + 1}`,
        [...vals, keys[0]]);
    } else {
      await dbAppendRows(tab, [row]);
    }
  }
}
export async function dbWriteRanges(tab, rows) {
  for (const { row, values } of rows) await dbWriteRange(tab, row, 1, [values]);
}
export async function dbWriteBlockRaw(tab, startRow, startCol, values) {
  await dbWriteRange(tab, startRow, startCol, values);
}
export async function dbClearRange(tab, range) {
  const s = spec(tab);
  const m = String(range || '').match(/!([A-Z]+)(\d+):([A-Z]+)(\d+)/);
  if (!m) return;
  const { key, keys } = await idsAt(tab, Number(m[2]), Number(m[4]) - Number(m[2]) + 1);
  if (keys.length) await query(`delete from ${s.table} where ${key} = any($1)`, [keys]);
}
export async function dbAppendRows(tab, rows) {
  const s = spec(tab);
  for (const row of rows) {
    if (tab === 'Transactions') { await query(TXN_INSERT, txnRowToParams(row)); continue; }
    if (tab === 'Rules') {
      await query(`insert into finance.rules (counterparty,counterparty_key,bucket,category,property,trusted,direction,note)
        values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (counterparty_key,direction) do update set
        counterparty=excluded.counterparty,bucket=excluded.bucket,category=excluded.category,
        property=excluded.property,trusted=excluded.trusted,note=excluded.note,updated_at=now()`,
        [row[0], normKey_(row[0]), row[1], row[2], row[3] || '', row[4] === true || String(row[4]).toUpperCase() === 'TRUE', row[5] || '', row[6] || '']);
      continue;
    }
    if (tab === 'Categories') {
      await query(`insert into finance.categories (name,active) values ($1,$2)
        on conflict (name) do update set active=excluded.active`,
        [row[0], String(row[1]).toUpperCase() !== 'FALSE']);
      continue;
    }
    if (tab === 'BotState') {
      await query(`insert into finance.bot_state (key,value) values ($1,$2)
        on conflict (key) do update set value=excluded.value,updated_at=now()`, [row[0], String(row[1])]);
      continue;
    }
    const cols = s.cols.slice(0, row.length);
    await query(`insert into ${s.table} (${cols.join(',')}) values (${cols.map((_, i) => '$' + (i + 1)).join(',')})
      on conflict do nothing`, row.map(v => v ?? ''));
  }
  const count = (await query(`select count(*)::int c from ${s.table}`))[0].c;
  return `'${tab}'!A${count - rows.length + 2}:T${count + 1}`;
}
export async function dbEnsureTab() {}
export async function dbFormatTransactionDates() {}
