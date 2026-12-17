import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { qaEnabled, BOT_QA_ENABLED } from '../lib/config.js';

test('BOT_QA_ENABLED only turns on for explicit true', () => {
  assert.equal(qaEnabled('true'), true);
  assert.equal(qaEnabled(' TRUE '), true);
  assert.equal(qaEnabled('false'), false);
  assert.equal(qaEnabled(''), false);
  assert.equal(qaEnabled(undefined), false);
  assert.equal(typeof BOT_QA_ENABLED, 'boolean');
});

test('free-text gate never blocks replies to pending questions', () => {
  const bot = readFileSync(new URL('../lib/bot.js', import.meta.url), 'utf8');
  assert.match(bot, /if \(!BOT_QA_ENABLED && !question\)/);
});

test('background AI suggestions are gated by AI_SUGGEST_ENABLED', () => {
  const ai = readFileSync(new URL('../lib/ai.js', import.meta.url), 'utf8');
  const bot = readFileSync(new URL('../lib/bot.js', import.meta.url), 'utf8');
  assert.match(ai, /if \(!AI_SUGGEST_ENABLED\) return \{ suggested: 0/);
  assert.match(bot, /if \(!AI_SUGGEST_ENABLED\)/);
});

test('automatic telegram questions off by default, manual /ask preserved', () => {
  const bot = readFileSync(new URL('../lib/bot.js', import.meta.url), 'utf8');
  const cfg = readFileSync(new URL('../lib/config.js', import.meta.url), 'utf8');
  assert.match(cfg, /BOT_ASK_ENABLED = envFlag/);
  assert.match(bot, /if \(!BOT_ASK_ENABLED && !options\.manual\)/);
  assert.match(bot, /manual: true/);
});
