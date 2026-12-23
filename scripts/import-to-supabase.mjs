// One-time Sheet -> finance schema import. Idempotent by ref/unique keys.
// Usage: DATABASE_URL=... node scripts/import-to-supabase.mjs [--dry-run]
// Requires SPREADSHEET_ID + GOOGLE_SERVICE_ACCOUNT env (same as Vercel).
// Muse, 23 Dec 2026.
import { readRange, TAB } from '../lib/sheet.js';
import { query, upsertTransactionRow, db } from '../lib/db.js';
import { normKey_ } from '../lib/util.js';

const dry = process.argv.includes('--dry-run');
const s = v => String(v ?? '').trim();

async function main() {
  const txns = await readRange(TAB.transactions, null, 1, 20);
  const data = txns.slice(1).filter(r => s(r[5]));
  console.log(`transactions: ${data.length} rows with ref`);
  if (!dry) for (const r of data) await upsertTransactionRow(r);

  const rules = await readRange(TAB.rules, null, 1, 7);
  const ruleRows = rules.slice(1).filter(r => s(r[0]));
  console.log(`rules: ${ruleRows.length}`);
  if (!dry) for (const r of ruleRows) {
    await query(`insert into finance.rules
      (counterparty,counterparty_key,bucket,category,property,trusted,direction,note)
      values ($1,$2,$3,$4,$5,$6,$7,$8)
      on conflict (counterparty_key,direction) do update set
        counterparty=excluded.counterparty, bucket=excluded.bucket, category=excluded.category,
        property=excluded.property, trusted=excluded.trusted, note=excluded.note, updated_at=now()`,
      [s(r[0]), normKey_(r[0]), s(r[1]), s(r[2]), s(r[3]),
       r[4] === true || s(r[4]).toUpperCase() === 'TRUE', s(r[5]).toUpperCase(), s(r[6])]);
  }

  const cats = await readRange('Categories', null, 1, 2);
  const catRows = cats.slice(1).filter(r => s(r[0]));
  console.log(`categories: ${catRows.length}`);
  if (!dry) for (const r of catRows) {
    await query(`insert into finance.categories (name,active) values ($1,$2)
      on conflict (name) do update set active=excluded.active`,
      [s(r[0]), s(r[1]).toUpperCase() !== 'FALSE']);
  }

  for (const [tab, table, cols] of [
    ['BotQuestions', 'finance.bot_questions', ['id','chat','message','question_key','payee','refs','evidence','suggestion','status','created','resolved']],
    ['BotLog', 'finance.bot_log', ['id','at','action','payload','before','after','status']],
  ]) {
    const rows = await readRange(tab, null, 1, cols.length);
    const dataRows = rows.slice(1).filter(r => s(r[0]));
    console.log(`${tab}: ${dataRows.length}`);
    if (!dry) for (const r of dataRows) {
      const vals = cols.map((_, i) => s(r[i]));
      await query(`insert into ${table} (${cols.join(',')}) values (${cols.map((_, i) => '$' + (i + 1)).join(',')})
        on conflict (id) do nothing`, vals);
    }
  }

  const state = await readRange('BotState', null, 1, 2);
  const stateRows = state.slice(1).filter(r => s(r[0]));
  console.log(`BotState: ${stateRows.length} (latest value per key wins)`);
  if (!dry) for (const r of stateRows) {
    await query(`insert into finance.bot_state (key,value) values ($1,$2)
      on conflict (key) do update set value=excluded.value, updated_at=now()`, [s(r[0]), s(r[1])]);
  }

  if (!dry) {
    const counts = await query(`select status, count(*)::int rows, sum(amount) total
      from finance.transactions group by status order by status`);
    console.log('db counts:', JSON.stringify(counts));
  }
  console.log(dry ? 'dry run only, nothing written' : 'import done');
  await db().end().catch(() => {});
}
main().catch(e => { console.error(e); process.exit(1); });
