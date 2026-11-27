import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildBrief, formatReport } from '../lib/brief.js';

const txn = (ref, date, direction, amount, counterparty, category, bucket, status = 'CONFIRMED') => ({
  ref, date, direction, amount, counterparty, category, bucket, status,
  hidden: false, notes: '', loggedAt: date + ' 10:00'
});

const rows = [
  txn('a', '2026-10-03', 'DEBIT', 1200, 'THANDI COFFEE WALA', 'Chai and snacks', 'Personal'),
  txn('b', '2026-10-10', 'CREDIT', 50000, 'TCR', 'Salary', 'Personal'),
  txn('c', '2026-10-15', 'DEBIT', 18000, 'Landlord 39', 'Rent', 'Business'),
  txn('d', '2026-11-02', 'DEBIT', 13, 'THANDI COFFEE WALA', 'Chai and snacks', 'Personal'),
  txn('e', '2026-11-03', 'DEBIT', 2600, 'Rohit Agarwal', 'Shopping', 'Personal', 'NEEDS REVIEW'),
  txn('f', '2026-11-04', 'CREDIT', 25000, 'TCR', 'Salary', 'Personal'),
  txn('g', '2026-11-05', 'DEBIT', 5000, 'KAKOLI SAHA', 'Self transfer', 'Internal'),
  txn('h', '2026-11-06', 'DEBIT', 700, 'BESCOM', 'Electricity', 'Business', 'PENDING'),
  txn('i', '2026-11-07', 'DEBIT', 300, 'BESCOM', 'Electricity', 'Business', 'FORGOTTEN')
];

const now = new Date('2026-11-27T12:00:00+05:30');
const november = { from: '2026-11-01', to: '2026-11-30', label: '2026-11' };

test('buildBrief prints exact monthly totals, excluding internal and forgotten rows', () => {
  const brief = buildBrief(rows, { now, message: 'thandi 13', categories: ['Chai and snacks'] });
  assert.match(brief, /SHEET 9 rows/);
  assert.match(brief, /2026-10: in ₹50,000 out ₹19,200 net \+₹30,800/);
  // November: debit 13 + 2600 + 700 = 3,313; the internal 5,000 and forgotten 300 are out.
  assert.match(brief, /2026-11: in ₹25,000 out ₹3,313 net \+₹21,687/);
  assert.match(brief, /open 2/);
  assert.match(brief, /personal out ₹1,200/);
  assert.match(brief, /business in ₹0 out ₹18,000/);
  assert.ok(!brief.includes('NaN'));
});

test('buildBrief includes this month categories, top payees, open rows and matches', () => {
  const brief = buildBrief(rows, { now, message: 'thandi 13', categories: ['Chai and snacks'] });
  assert.match(brief, /CATEGORIES this month \(2026-11, debits\): Shopping ₹2,600/);
  assert.match(brief, /TOP PAYEES this month \(debits\).*Rohit Agarwal ₹2,600/);
  assert.match(brief, /INCOME this month \(credits\): TCR ₹25,000/);
  assert.match(brief, /OPEN ROWS \(2 shown\).*Rohit Agarwal \[NEEDS REVIEW\]/);
  assert.match(brief, /MATCHES for "thandi", "13"/);
  assert.match(brief, /THANDI COFFEE WALA/);
  assert.ok(brief.length < 8000);
});

test('buildBrief is safe with no rows and no message', () => {
  const brief = buildBrief([], { now });
  assert.match(brief, /SHEET 0 rows/);
  assert.match(brief, /\(no dated transactions\)/);
  assert.ok(!brief.includes('undefined'));
});

test('formatReport totals a filtered category and lists groups', () => {
  const report = formatReport(rows, { metric: 'spend', group_by: 'category' }, { period: november, today: now });
  assert.match(report, /^Spend · 2026-11 · 3 payments/);
  assert.match(report, /Shopping — ₹2,600 \(1\)/);
  assert.match(report, /Chai and snacks — ₹13 \(1\)/);
  assert.match(report, /Electricity — ₹700 \(1\)/);
  assert.match(report, /Total ₹3,313/);
});

test('formatReport filters by payee without the model doing arithmetic', () => {
  const report = formatReport(rows, { metric: 'spend', group_by: 'none', payee: 'thandi' }, { period: november, today: now });
  assert.match(report, /Payee · payee thandi|Spend · 2026-11 · payee thandi/);
  assert.match(report, /₹13 across 1 payment/);
});

test('formatReport transaction grouping shows the biggest payments', () => {
  const report = formatReport(rows, { metric: 'spend', group_by: 'transaction', limit: 2 }, { period: november, today: now });
  assert.match(report, /biggest 2 of 3/);
  assert.match(report, /Rohit Agarwal/);
  assert.match(report, /Total \(all 3\): ₹3,313/);
});

test('formatReport handles income, month grouping and empty results', () => {
  const income = formatReport(rows, { metric: 'income', group_by: 'payee' }, { period: november, today: now });
  assert.match(income, /Income · 2026-11/);
  assert.match(income, /TCR — ₹25,000 \(1\)/);
  const monthly = formatReport(rows, { metric: 'net', group_by: 'month' }, { period: { from: '2026-10-01', to: '2026-11-30', label: '2026-10-01 → 2026-11-30' }, today: now });
  assert.match(monthly, /2026-10 — \+₹30,800/);
  assert.match(monthly, /2026-11 — \+₹21,687/);
  const none = formatReport(rows, { metric: 'spend', group_by: 'category', category_query: 'fuel' }, { period: november, today: now });
  assert.match(none, /No matching transactions/);
});
