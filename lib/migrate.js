// Server-side Sheet -> finance Postgres import + verification.
// Key-protected via /api/exec. Runs only while FINANCE_DB=sheet.
// Muse, 23 Dec 2026.
import { readRange, TAB } from './sheet.js';
import { query, txnRowToParams, useDb } from './db.js';
import { normKey_ } from './util.js';
const s = v => String(v ?? '').trim();


async function batch(table, cols, rows, conflict) {
  const seen = new Map();
  for (const r of rows) seen.set(conflict.key(r), r);
  const uniq = [...seen.values()];
  for (let i = 0; i < uniq.length; i += 100) {
    const chunk = uniq.slice(i, i + 100);
    const vals = chunk.map((_, j) => '(' + cols.map((_, k) => '$' + (j * cols.length + k + 1)).join(',') + ')').join(',');
    await query(`insert into ${table} (${cols.join(',')}) values ${vals} ${conflict.sql}`, chunk.flat());
  }
}

export async function handleDbImport({ dry } = {}) {
  if (useDb()) throw new Error('FINANCE_DB already supabase; import runs in sheet mode');
  const dryRun = String(dry) === '1' || dry === true;
  const out = { dryRun };
  const rawTxns = (await readRange(TAB.transactions, null, 1, 20)).slice(1).filter(r => s(r[5]));
  const byRef = new Map();
  for (const r of rawTxns) { const k = s(r[5])+'|'+s(r[2])+'|'+s(r[7]);
    const prev = byRef.get(k);
    if (!prev || (!s(prev[4]) && s(r[4]))) byRef.set(k, r); }
  const txns = [...byRef.values()]; out.duplicateRefs = rawTxns.length - txns.length;
  out.transactions = txns.length;
  if (!dryRun) {
    const cols = '(ref,logged_at,txn_date,direction,amount,counterparty,counterparty_key,source,account,status,bucket,category,property,notes,suggested_bucket,suggested_category,suggested_property,ai_confidence,ai_source,accept,hidden)';
    for (let i = 0; i < txns.length; i += 100) {
      const chunk = txns.slice(i, i + 100).map(txnRowToParams);
      const vals = chunk.map((_, j) => '(' + Array.from({length:21},(_,k)=>'$'+(j*21+k+1)).join(',') + ')').join(',');
      await query(`insert into finance.transactions ${cols} values ${vals}
        on conflict (ref, direction, account) do update set status=excluded.status,bucket=excluded.bucket,
        category=excluded.category,property=excluded.property,notes=excluded.notes,
        suggested_bucket=excluded.suggested_bucket,suggested_category=excluded.suggested_category,
        suggested_property=excluded.suggested_property,ai_confidence=excluded.ai_confidence,
        ai_source=excluded.ai_source,accept=excluded.accept,hidden=excluded.hidden,
        counterparty=excluded.counterparty,counterparty_key=excluded.counterparty_key,updated_at=now()`,
        chunk.flat());
    }
  }
  const rules = (await readRange(TAB.rules, null, 1, 7)).slice(1).filter(r => s(r[0]));
  out.rules = rules.length;
  if (!dryRun) await batch('finance.rules',
    ['counterparty','counterparty_key','bucket','category','property','trusted','direction','note'],
    rules.map(r => [s(r[0]), normKey_(r[0]), s(r[1]), s(r[2]), s(r[3]),
      r[4] === true || s(r[4]).toUpperCase() === 'TRUE', s(r[5]).toUpperCase(), s(r[6])]),
    { key: r => r[1] + '|' + r[6], sql: `on conflict (counterparty_key,direction) do update set
      counterparty=excluded.counterparty,bucket=excluded.bucket,category=excluded.category,
      property=excluded.property,trusted=excluded.trusted,note=excluded.note,updated_at=now()` });
  const cats = (await readRange('Categories', null, 1, 2)).slice(1).filter(r => s(r[0]));
  out.categories = cats.length;
  if (!dryRun) await batch('finance.categories', ['name','active'],
    cats.map(r => [s(r[0]), s(r[1]).toUpperCase() !== 'FALSE']),
    { key: r => r[0], sql: 'on conflict (name) do update set active=excluded.active' });
  for (const [tab, table, cols] of [
    ['BotQuestions', 'finance.bot_questions', ['id','chat','message','question_key','payee','refs','evidence','suggestion','status','created','resolved']],
    ['BotLog', 'finance.bot_log', ['id','at','action','payload','before','after','status']]]) {
    const rows = (await readRange(tab, null, 1, cols.length)).slice(1).filter(r => s(r[0]));
    out[tab] = rows.length;
    if (!dryRun) await batch(table, cols, rows.map(r => cols.map((_, i) => s(r[i]))),
      { key: r => r[0], sql: 'on conflict (id) do nothing' });
  }
  const state = (await readRange('BotState', null, 1, 2)).slice(1).filter(r => s(r[0]));
  out.BotState = state.length;
  if (!dryRun) await batch('finance.bot_state', ['key','value'],
    state.map(r => [s(r[0]), s(r[1])]),
    { key: r => r[0], sql: 'on conflict (key) do update set value=excluded.value,updated_at=now()' });
  if (!dryRun) out.dbCounts = await query(
    `select status, count(*)::int rows, sum(amount)::float total
     from finance.transactions group by status order by status`);
  // Sheet-side totals for comparison
  const by = {};
  for (const r of txns) { const k = s(r[8]).toUpperCase(); by[k] = by[k] || { rows: 0, total: 0 };
    by[k].rows++; by[k].total += Number(r[3]) || 0; }
  out.sheetCounts = by;
  return out;
}
