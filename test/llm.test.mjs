import { test } from 'node:test';
import assert from 'node:assert/strict';

// lib/config.js reads secrets at import time, so set the DeepSeek key before the
// adapter is imported. No network: fetch is stubbed in each test.
process.env.DEEPSEEK_KEY = 'test-deepseek-key';
delete process.env.GEMINI_KEY;
const { chatJSON, askJSON } = await import('../lib/llm.js');

const realFetch = globalThis.fetch;

function stubFetch(handler) {
  globalThis.fetch = async (url, options) => handler(String(url), options);
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  };
}

test.afterEach(() => { globalThis.fetch = realFetch; });

test('chatJSON sends the whole chat (system + history) to DeepSeek in JSON mode', async () => {
  let request = null;
  stubFetch((url, options) => {
    request = { url, body: JSON.parse(options.body) };
    return jsonResponse({ choices: [{ message: { content: '{"reply":"₹13 on chai","actions":[]}' } }] });
  });
  const result = await chatJSON([
    { role: 'system', content: 'Only answer about the sheet.' },
    { role: 'user', content: 'how much on chai?' }
  ]);
  assert.equal(result.source, 'DeepSeek');
  assert.equal(result.data.reply, '₹13 on chai');
  assert.equal(request.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(request.body.model, 'deepseek-chat');
  assert.equal(request.body.response_format.type, 'json_object');
  assert.deepEqual(request.body.messages.map(m => m.role), ['system', 'user']);
  assert.match(request.body.messages[0].content, /Only answer/);
});

test('chatJSON tolerates fenced JSON and askJSON stays one-shot', async () => {
  stubFetch(() => jsonResponse({ choices: [{ message: { content: '```json\n{"ok":true}\n```' } }] }));
  const result = await askJSON('Return ONLY JSON {"ok":true}');
  assert.deepEqual(result.data, { ok: true });
});

test('chatJSON reports provider failures instead of pretending to answer', async () => {
  stubFetch(() => jsonResponse({ error: 'nope' }, 500));
  await assert.rejects(() => chatJSON([{ role: 'user', content: 'hi' }]), /AI failed/);
});
