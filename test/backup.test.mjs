import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EXEC_ACTIONS } from '../lib/dispatch.js';

const backup = readFileSync(new URL('../lib/backup.js', import.meta.url), 'utf8');
const dispatch = readFileSync(new URL('../lib/dispatch.js', import.meta.url), 'utf8');

test('Sunday backup mirrors to Sheet and sends SQL dump to Telegram', () => {
  assert.match(backup, /const mirror = await mirrorToSheet\(\)/);
  assert.match(backup, /istDay === 0 \? await sendDumpTelegram\(\)/);
});

test('broken service-account Drive upload path is removed', () => {
  assert.doesNotMatch(backup, /uploadDumpDrive|BACKUP_DRIVE_FOLDER_ID|drive\.file|GoogleAuth/);
  assert.doesNotMatch(dispatch, /uploadDumpDrive|dumpDrive/);
  assert.equal(EXEC_ACTIONS.has('dumpDrive'), false);
});

test('GAS dumpText action remains available', () => {
  assert.match(dispatch, /dumpText: async \(\) => \(\{ sql: await sqlDump\(\) \}\)/);
  assert.equal(EXEC_ACTIONS.has('dumpText'), true);
});

// --- Dump hardening, 28 Dec 2026 (Muse) ---
import { buildSqlDump, verifySqlDump, isTransientStateKey } from '../lib/backup.js';

const sample = () => buildSqlDump({
  transactions: [{ id: '7', ref: "a'b", amount: '10.50', accept: true, notes: 'x' }],
  rules: [],
  categories: [{ name: 'Chai', active: true }],
  bot_questions: [],
  bot_log: [{ id: 'l1', action: 'rule', payload: '{"payee":"x"}' }],
  bot_state: [
    { key: 'conv:123', value: 'chat history' },
    { key: 'pending:123', value: '[]' },
    { key: 'health:ingest_at', value: '1' },
    { key: 'last_update_id', value: '99' },
    { key: 'paused', value: '1' },
    { key: 'ignore:chai', value: '1' }
  ],
  staging: [{ id: 1, batch: 'b1' }]
}, new Date('2026-12-28T00:00:00Z'));

test('dump is an atomic, idempotent truncate-restore with identity override', () => {
  const { sql } = sample();
  assert.match(sql, /\nbegin;\n/);
  assert.match(sql, /truncate finance\.transactions, finance\.rules, finance\.categories, finance\.bot_questions, finance\.bot_log, finance\.bot_state, finance\.staging restart identity cascade;/);
  assert.match(sql, /insert into finance\.transactions \(id,ref,amount,accept,notes\) overriding system value values \('7','a''b','10\.50',true,'x'\);/);
  assert.doesNotMatch(sql, /insert into finance\.categories \([^)]*\) overriding/);
  assert.match(sql, /setval\(pg_get_serial_sequence\('finance\.transactions', 'id'\)/);
  assert.match(sql, /\ncommit;\n$/);
  assert.match(sql, /db\/schema\.sql/);
  assert.match(sql, /ON_ERROR_STOP=1/);
});

test('dump header carries row counts and a verifiable body checksum', () => {
  const dump = sample();
  assert.deepEqual(dump.counts, { transactions: 1, rules: 0, categories: 1,
    bot_questions: 0, bot_log: 1, bot_state: 2, staging: 0 });
  assert.equal(dump.totalRows, 5);
  assert.match(dump.sql, /-- Row counts: transactions=1 rules=0 categories=1 bot_questions=0 bot_log=1 bot_state=2 staging=0 \(total 5\)/);
  assert.match(dump.sql, new RegExp('-- sha256\\(body\\): ' + dump.sha256));
  const verified = verifySqlDump(dump.sql);
  assert.equal(verified.sha256, dump.sha256);
  assert.equal(verified.totalRows, 5);
  assert.throws(() => verifySqlDump(dump.sql.replace('Chai', 'Xhai')), /sha256 mismatch/);
  assert.throws(() => verifySqlDump('select 1;'), /END HEADER/);
});

test('transient bot_state and staging rows are scrubbed, durable state kept', () => {
  const dump = sample();
  assert.doesNotMatch(dump.sql, /chat history|'conv:123'|'pending:123'|'health:ingest_at'|'last_update_id','99'/);
  assert.doesNotMatch(dump.sql, /insert into finance\.staging/);
  assert.match(dump.sql, /'paused','1'/);
  assert.match(dump.sql, /'ignore:chai','1'/);
  assert.deepEqual(dump.excluded, { bot_state: 4, staging: 1 });
  for (const k of ['conv:1', 'pending:1', 'suggestion:x', 'health:alert_state', 'last_update_id'])
    assert.equal(isTransientStateKey(k), true, k);
  for (const k of ['paused', 'ignore:x', 'asked:x', 'alarm:x', 'suggested:x'])
    assert.equal(isTransientStateKey(k), false, k);
});

test('Telegram caption source carries counts and checksum; IST filename', () => {
  assert.match(backup, /sha256\(body\) ' \+ dump\.sha256/);
  assert.match(backup, /dump\.totalRows \+ ' rows/);
  assert.match(backup, /Date\.now\(\) \+ 5\.5 \* 3600e3\)\.toISOString\(\)\.slice\(0, 10\)/);
  assert.match(backup, /order by \$\{order\}/);
});
