import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  notifyDashboardPending, pendingNotifyRows, startPendingNotify,
  PENDING_NOTIFY_DEFAULT_URL, PENDING_NOTIFY_MAX
} from '../lib/pending-notify.js';

const pending = (over = {}) => ({
  status: 'PENDING', counterparty: 'Chai Stall', amount: 20,
  direction: 'DEBIT', ref: 'REF1', ...over
});
const quiet = { log() {}, error() {} };
const okFetch = (capture) => async (url, options) => {
  capture.url = url;
  capture.options = options;
  capture.body = JSON.parse(options.body);
  return { ok: true, status: 200, json: async () => ({ ok: true }) };
};

test('pendingNotifyRows keeps only PENDING rows with counterparty and ref', () => {
  const rows = pendingNotifyRows([
    pending(),
    pending({ status: 'CONFIRMED', ref: 'REF2' }),
    pending({ status: 'NEEDS REVIEW', ref: 'REF3' }),
    pending({ counterparty: '', ref: 'REF4' }),
    pending({ ref: '' }),
    null
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ref, 'REF1');
});

test('pendingNotifyRows dedupes ref+direction and caps at the endpoint limit', () => {
  const rows = pendingNotifyRows([
    pending(), pending(), // exact replay
    pending({ direction: 'CREDIT' }), // self-transfer other leg: kept
    ...Array.from({ length: 30 }, (_, i) => pending({ ref: 'R' + i }))
  ]);
  assert.equal(rows.length, PENDING_NOTIFY_MAX);
  assert.equal(rows.filter(r => r.ref === 'REF1').length, 2);
});

test('disabled or missing key never calls the dashboard', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; throw new Error('must not be called'); };
  assert.equal((await notifyDashboardPending([pending()], {
    env: {}, fetchImpl, logger: quiet
  })).reason, 'disabled');
  assert.equal((await notifyDashboardPending([pending()], {
    env: { PENDING_NOTIFY_ENABLED: 'true' }, fetchImpl, logger: quiet
  })).reason, 'key-missing');
  assert.equal((await notifyDashboardPending([pending({ status: 'CONFIRMED' })], {
    env: { PENDING_NOTIFY_ENABLED: 'true', PENDING_NOTIFY_KEY: 'k' },
    fetchImpl, logger: quiet
  })).reason, 'no-pending-rows');
  assert.equal(calls, 0);
});

test('posts key in body (never URL) with the endpoint transaction shape', async () => {
  const capture = {};
  const result = await notifyDashboardPending(
    [pending({ suggestedBucket: 'Personal', suggestedCategory: 'Chai and snacks' })],
    {
      env: { PENDING_NOTIFY_ENABLED: 'true', PENDING_NOTIFY_KEY: 'sekret' },
      fetchImpl: okFetch(capture), logger: quiet
    });
  assert.deepEqual(result, { sent: true, status: 200, reason: undefined, rows: 1 });
  assert.equal(capture.url, PENDING_NOTIFY_DEFAULT_URL);
  assert.ok(!capture.url.includes('sekret'));
  assert.equal(capture.options.method, 'POST');
  assert.equal(capture.body.key, 'sekret');
  assert.deepEqual(capture.body.transactions, [{
    counterparty: 'Chai Stall', amount: 20, direction: 'DEBIT', ref: 'REF1',
    sBucket: 'Personal', sCategory: 'Chai and snacks'
  }]);
});

test('PENDING_NOTIFY_URL overrides the default endpoint', async () => {
  const capture = {};
  await notifyDashboardPending([pending()], {
    env: {
      PENDING_NOTIFY_ENABLED: 'true', PENDING_NOTIFY_KEY: 'k',
      PENDING_NOTIFY_URL: 'https://example.test/pending-notify'
    },
    fetchImpl: okFetch(capture), logger: quiet
  });
  assert.equal(capture.url, 'https://example.test/pending-notify');
});

test('HTTP failure and fetch rejection never throw (capture/Telegram safe)', async () => {
  const env = { PENDING_NOTIFY_ENABLED: 'true', PENDING_NOTIFY_KEY: 'k' };
  const unauthorized = await notifyDashboardPending([pending()], {
    env, logger: quiet,
    fetchImpl: async () => ({
      ok: false, status: 401, json: async () => ({ ok: false, error: 'unauthorized' })
    })
  });
  assert.deepEqual(unauthorized,
    { sent: false, status: 401, reason: 'unauthorized', rows: 1 });
  const down = await startPendingNotify([pending()], {
    env, logger: quiet,
    fetchImpl: async () => { throw new Error('dashboard down'); }
  });
  assert.equal(down.sent, false);
  assert.equal(down.reason, 'fetch-failed');
});

test('logs never carry key, payee, amount or ref', async () => {
  const lines = [];
  const logger = { log: (m) => lines.push(m), error: (m) => lines.push(m) };
  await notifyDashboardPending([pending({ amount: 37 })], {
    env: { PENDING_NOTIFY_ENABLED: 'true', PENDING_NOTIFY_KEY: 'sekret' },
    fetchImpl: okFetch({}), logger
  });
  assert.equal(lines.length, 1);
  for (const secret of ['sekret', 'Chai Stall', 'REF1', '37']) {
    assert.ok(!lines[0].includes(secret), 'log leaked ' + secret);
  }
});

test('ingest starts pending-notify after insert, before the Telegram ask', () => {
  const src = readFileSync(new URL('../lib/ingest.js', import.meta.url), 'utf8');
  const insert = src.indexOf('await logTransactions');
  const bridge = src.indexOf('startPendingNotify(added)');
  const telegram = src.indexOf('await notifyTransactions(added)');
  assert.ok(insert > -1 && bridge > insert && telegram > bridge);
});
