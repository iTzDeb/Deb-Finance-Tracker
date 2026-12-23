import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildEvidence, validateChangeset, categoryMetrics, otherWatch } from '../lib/category-review.js';
import { payeeHistory } from '../lib/ai.js';

const row = (over) => ({ counterparty: 'Fruit Power', bucket: 'Personal', category: 'Coffee',
  amount: 60, date: '2026-12-01', notes: '', ref: 'r1', ...over });

test('metrics count blank and Other', () => {
  const m = categoryMetrics([row({}), row({ category: '' }), row({ category: 'Other' })]);
  assert.equal(m.blank, 1); assert.equal(m.other, 1); assert.equal(m.rows, 3);
});

test('dead candidate needs no hidden note evidence (Cold coffee survives)', () => {
  const rows = [row({ category: 'Cold coffee' }),
    row({ notes: 'cold coffee' }), row({ notes: 'cold coffee' }), row({ notes: 'cold coffee' })];
  const ev = buildEvidence(rows, ['Cold coffee', 'Coffee', 'Electricity'], { today: new Date('2026-12-23') });
  assert.equal(ev.deadCandidates.find(d => d.category === 'Cold coffee'), undefined);
  assert.equal(ev.deadCandidates.find(d => d.category === 'Electricity'), undefined);
});

test('validateChangeset drops protected, marks deactivate supervised, no cap', () => {
  const ev = { categories: ['Coffee', 'Food'] };
  const items = Array.from({ length: 20 }, (_, i) => ({ type: 'create', category: 'Cat' + i, confidence: 'high' }));
  items.push({ type: 'deactivate', category: 'Food', confidence: 'low' });
  items.push({ type: 'merge', category: 'Other', from: 'Electricity', confidence: 'high' });
  const out = validateChangeset(items, ev);
  assert.equal(out.length, 21);
  assert.equal(out.find(i => i.type === 'deactivate').supervised, true);
});

test('payeeHistory summarises past categories and amounts', () => {
  const h = payeeHistory([row({})], [row({}), row({ amount: 80 }), row({ counterparty: 'Other', category: 'Fuel' })]);
  assert.equal(h[0].count, 2);
  assert.equal(h[0].categories['Personal/Coffee'], 2);
  assert.deepEqual(h[0].amountRange, [60, 80]);
});

test('otherWatch alerts past 5 percent', () => {
  assert.equal(otherWatch([row({ category: 'Other' })]).alert, true);
  assert.equal(otherWatch([row({})]).alert, false);
});

import { pendingForPayee } from '../lib/bot.js';
test('pendingForPayee finds previous open rows, excludes current', () => {
  const all = [
    { counterparty: 'Rajeev Gupta', status: 'NEEDS REVIEW', ref: 'a' },
    { counterparty: 'Rajeev Gupta', status: 'CONFIRMED', ref: 'b' },
    { counterparty: 'Rajeev Gupta', status: 'PENDING', ref: 'c' },
    { counterparty: 'Other', status: 'PENDING', ref: 'd' }
  ];
  assert.deepEqual(pendingForPayee(all, 'Rajeev Gupta', ['c']).map(t => t.ref), ['a']);
});

import { lastImports } from '../lib/imports.js';
test('lastImports reports last logged and coverage per source', () => {
  const txns = [
    { source: 'Import-Paytm', loggedAt: '2026-12-12 16:13', date: '2026-12-12' },
    { source: 'Import-Paytm', loggedAt: '2026-12-01 10:00', date: '2026-11-30' }
  ];
  const paytm = lastImports(txns, { today: new Date('2026-12-23') }).find(s => s.source === 'Import-Paytm');
  assert.equal(paytm.lastLogged, '2026-12-12 16:13');
  assert.equal(paytm.latestTxn, '2026-12-12');
  assert.equal(paytm.daysStale, 11);
});
