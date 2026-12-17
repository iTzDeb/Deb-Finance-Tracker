import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateHealth, formatHealth, alertTransition } from '../lib/health.js';

const H = 3600000;
const now = Date.parse('2026-12-18T10:00:00Z');
const fresh = new Map([
  ['health:maintenance_at', String(now - 2 * H)],
  ['health:digest_at', String(now - 1 * H)],
  ['health:ingest_at', String(now - 3 * H)]
]);

test('fresh heartbeats and a clean webhook are all ok', () => {
  const checks = evaluateHealth({ now, state: fresh, webhook: { pending_update_count: 0 }, sheetOk: true, sheetMs: 120 });
  assert.equal(checks.every(c => c.ok), true);
  assert.match(formatHealth(checks), /all good/);
});

test('stale ingest and missed cron fail, quiet day does not', () => {
  const state = new Map(fresh);
  state.set('health:ingest_at', String(now - 80 * H));
  state.set('health:maintenance_at', String(now - 40 * H));
  const checks = evaluateHealth({ now, state, sheetOk: true });
  assert.equal(checks.find(c => c.key === 'ingest').ok, false);
  assert.equal(checks.find(c => c.key === 'maintenance').ok, false);
  assert.equal(checks.find(c => c.key === 'digest').ok, true);
});

test('missing heartbeats on a fresh deploy are not failures', () => {
  const checks = evaluateHealth({ now, state: new Map(), sheetOk: true });
  assert.equal(checks.every(c => c.ok), true);
});

test('recent webhook error fails the webhook check', () => {
  const checks = evaluateHealth({ now, state: fresh, sheetOk: true,
    webhook: { pending_update_count: 0, last_error_date: (now - H) / 1000, last_error_message: 'timeout' } });
  assert.equal(checks.find(c => c.key === 'webhook').ok, false);
});

test('alerts fire only on transitions', () => {
  const bad = evaluateHealth({ now, state: new Map([['health:ingest_at', String(now - 90 * H)]]), sheetOk: true });
  const good = evaluateHealth({ now, state: fresh, sheetOk: true });
  assert.equal(alertTransition('ok', good).message, null);
  const first = alertTransition('ok', bad);
  assert.match(first.message, /problem/);
  assert.equal(alertTransition(first.state, bad).message, null);
  assert.match(alertTransition(first.state, good).message, /recovered/);
});
