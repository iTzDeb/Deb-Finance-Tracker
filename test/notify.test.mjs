import { test } from 'node:test';
import assert from 'node:assert/strict';

import { cleanNotice, sendTelegramNotice, NOTICE_MAX } from '../lib/notify.js';

test('cleanNotice trims, normalises newlines and caps length', () => {
  assert.equal(cleanNotice('  hi\r\nthere  '), 'hi\nthere');
  assert.equal(cleanNotice(null), '');
  assert.equal(cleanNotice('x'.repeat(NOTICE_MAX + 50)).length, NOTICE_MAX);
});

test('sendTelegramNotice skips without text or telegram config', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: true, status: 200, json: async () => ({ ok: true }) }; };
  assert.deepEqual(await sendTelegramNotice({ token: 't', chat: 'c', text: '', fetchImpl }), { sent: false, reason: 'empty' });
  assert.deepEqual(await sendTelegramNotice({ token: '', chat: 'c', text: 'hi', fetchImpl }), { sent: false, reason: 'telegram-not-configured' });
  assert.equal(calls, 0);
});

test('sendTelegramNotice posts plain text to the bot without leaking the token', async () => {
  let request = null;
  const fetchImpl = async (url, options) => {
    request = { url, body: JSON.parse(options.body) };
    return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 42 } }) };
  };
  const result = await sendTelegramNotice({ token: '123:abc', chat: '499900380', text: 'done ✅', fetchImpl });
  assert.deepEqual(result, { sent: true, messageId: 42 });
  assert.match(request.url, /api\.telegram\.org\/bot123:abc\/sendMessage/);
  assert.equal(request.body.chat_id, '499900380');
  assert.equal(request.body.text, 'done ✅');
  assert.equal(request.body.disable_web_page_preview, true);
});

test('sendTelegramNotice rejects a failed send so the caller can log it', async () => {
  const fetchImpl = async () => ({ ok: false, status: 400, json: async () => ({ ok: false, description: 'bad chat' }) });
  await assert.rejects(() => sendTelegramNotice({ token: 't', chat: 'c', text: 'hi', fetchImpl }), /bad chat/);
});
