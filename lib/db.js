// Postgres data layer for finance schema (Supabase or any Postgres).
// Plain SQL via pg, no Supabase-specific APIs: pg_dump exit stays open.
// Not wired into callers yet; FINANCE_DB flag gates cutover. Muse, 23 Dec 2026.
import pg from 'pg';
import { normKey_ } from './util.js';

export const FINANCE_DB = String(process.env.FINANCE_DB || 'sheet').toLowerCase();
export const useDb = () => FINANCE_DB === 'supabase';

let pool = null;
export function db() {
  if (!pool) {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL not set');
    pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3, ssl: { rejectUnauthorized: false } });
  }
  return pool;
}
export async function query(text, params = []) {
  const res = await db().query(text, params);
  return res.rows;
}

// Sheet row (20 cols) -> transactions insert params. Pure, unit-tested.
export function txnRowToParams(r) {
  const s = v => String(v ?? '').trim();
  const serial = v => new Date(Date.UTC(1899, 11, 30) + Number(v) * 86400000);
  const logged = r[0] instanceof Date ? r[0]
    : (typeof r[0] === 'number' ? serial(r[0]) : (s(r[0]) && !isNaN(Date.parse(s(r[0]))) ? new Date(s(r[0])) : new Date()));
  const date = r[1] instanceof Date ? r[1].toISOString().slice(0, 10)
    : (typeof r[1] === 'number' ? serial(r[1]).toISOString().slice(0, 10) : s(r[1]).slice(0, 10));
  return [s(r[5]), logged, date, s(r[2]).toUpperCase(), Number(r[3]) || 0,
    s(r[4]), normKey_(r[4]), s(r[6]), s(r[7]), s(r[8]).toUpperCase() || 'NEEDS REVIEW',
    s(r[9]) || null, s(r[10]) || null, s(r[11]) || null, s(r[12]),
    s(r[13]) || null, s(r[14]) || null, s(r[15]) || null, s(r[16]) || null, s(r[17]) || null,
    r[18] === true || s(r[18]).toUpperCase() === 'TRUE',
    r[19] === true || s(r[19]).toUpperCase() === 'TRUE'];
}

export const TXN_INSERT = `insert into finance.transactions
  (ref, logged_at, txn_date, direction, amount, counterparty, counterparty_key,
   source, account, status, bucket, category, property, notes,
   suggested_bucket, suggested_category, suggested_property, ai_confidence, ai_source,
   accept, hidden)
  values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
  on conflict (ref, direction, account) do update set
    status=excluded.status, bucket=excluded.bucket, category=excluded.category,
    property=excluded.property, notes=excluded.notes,
    suggested_bucket=excluded.suggested_bucket, suggested_category=excluded.suggested_category,
    suggested_property=excluded.suggested_property, ai_confidence=excluded.ai_confidence,
    ai_source=excluded.ai_source, accept=excluded.accept, hidden=excluded.hidden,
    counterparty=excluded.counterparty, counterparty_key=excluded.counterparty_key,
    updated_at=now()`;

export async function upsertTransactionRow(row) { await query(TXN_INSERT, txnRowToParams(row)); }

export async function pendingTransactions(limit = 150) {
  return query('select * from finance.pending limit $1', [limit]);
}
export async function payeeHistory(key) {
  return query('select * from finance.payee_history where counterparty_key=$1 order by rows desc', [key]);
}
export async function loadRulesDb() {
  return query('select * from finance.rules');
}
export async function loadCategoriesDb() {
  const rows = await query('select name from finance.categories where active order by name');
  return rows.map(r => r.name);
}
export async function getState(key) {
  const rows = await query('select value from finance.bot_state where key=$1', [key]);
  return rows[0]?.value ?? null;
}
export async function setState(key, value) {
  await query(`insert into finance.bot_state (key,value) values ($1,$2)
    on conflict (key) do update set value=excluded.value, updated_at=now()`, [key, String(value)]);
}
export async function counts() {
  const rows = await query(`select status, count(*)::int as rows, sum(amount) as total
    from finance.transactions group by status order by status`);
  return rows;
}
