import test from 'node:test';
import assert from 'node:assert/strict';
import { txnRowToParams, TXN_INSERT } from '../lib/db.js';

test('txnRowToParams maps 20-col sheet row', () => {
  const p = txnRowToParams([46379.4167, 46379, 'DEBIT', 60, 'Fruit Power', 'REF1',
    'SMS-Kotak', 'Kotak', 'CONFIRMED', 'Personal', 'Cold coffee', '', 'cold coffee',
    '', '', '', '', '', false, false]);
  assert.equal(p[0], 'REF1');
  assert.equal(p[2], '2026-12-23');
  assert.equal(p[4], 60);
  assert.equal(p[9], 'CONFIRMED');
  assert.equal(p[11], 'Cold coffee');
  assert.equal(p[13], 'cold coffee');
  assert.equal(p.length, 21);
});
test('insert is idempotent by ref', () => {
  assert.match(TXN_INSERT, /on conflict \(ref, direction, account\) do update/);
});
