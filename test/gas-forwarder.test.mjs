// Exercises the real shipped GAS file (gas-forwarder/Code.gs) inside a
// node:vm context with stubbed Apps Script globals. No copy of the logic here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const CODE_FILE = fileURLToPath(new URL('../gas-forwarder/Code.gs', import.meta.url));
const CODE = readFileSync(CODE_FILE, 'utf8');
const FIXTURE_KEY = 'fixture-app-key-123';
const DEFAULT_URL = 'https://deb-finance.vercel.app/api/exec';

function makeLabel(name) {
  return { getName: () => name };
}

function makeResponse(code, body) {
  return { getResponseCode: () => code, getContentText: () => body };
}

function makeMessage(thread, subject, body) {
  const message = {
    _read: false,
    getSubject: () => subject,
    getPlainBody: () => body,
    isUnread: () => !message._read,
    markRead: () => { message._read = true; },
    getThread: () => thread
  };
  return message;
}

function mailThread(subject, body, labelNames = []) {
  const thread = {
    _labels: labelNames.map(makeLabel),
    getLabels() { return thread._labels; },
    addLabel(label) { thread._labels.push(label); },
    getMessages() { return thread.messages; },
    hasLabel(name) { return thread._labels.some(label => label.getName() === name); }
  };
  thread.messages = [makeMessage(thread, subject, body)];
  return thread;
}

// Builds a fresh vm context, runs the shipped Code.gs, returns the context and
// the recorded GAS state for assertions.
function loadCode(options = {}) {
  const state = {
    properties: Object.assign({}, options.properties),
    threads: options.threads || [],
    triggers: (options.triggers || []).map(handler => ({ getHandlerFunction: () => handler })),
    responses: (options.responses || []).slice(),
    defaultResponse: options.defaultResponse || makeResponse(200, '{"ok":true}'),
    fetchCalls: [],
    logs: [],
    labels: [],
    createdLabels: [],
    searchQueries: [],
    deletedTriggers: [],
    createdTriggers: [],
    everyMinutes: []
  };

  const scriptProperties = {
    getProperty(name) {
      return Object.prototype.hasOwnProperty.call(state.properties, name)
        ? String(state.properties[name])
        : null;
    },
    setProperty(name, value) { state.properties[name] = String(value); },
    deleteProperty(name) { delete state.properties[name]; },
    getProperties() { return Object.assign({}, state.properties); }
  };

  const context = vm.createContext({
    PropertiesService: { getScriptProperties: () => scriptProperties },
    GmailApp: {
      search(query, start, max) {
        state.searchQueries.push({ query, start, max });
        return state.threads;
      },
      getUserLabelByName(name) {
        return state.labels.find(label => label.getName() === name) || null;
      },
      createLabel(name) {
        const label = makeLabel(name);
        state.labels.push(label);
        state.createdLabels.push(name);
        return label;
      }
    },
    ScriptApp: {
      getProjectTriggers: () => state.triggers.slice(),
      deleteTrigger(trigger) {
        state.deletedTriggers.push(trigger);
        state.triggers = state.triggers.filter(t => t !== trigger);
      },
      newTrigger(handler) {
        return {
          timeBased() {
            const timed = {
              everyMinutes(minutes) {
                state.everyMinutes.push(minutes);
                return timed;
              },
              create() {
                const trigger = { getHandlerFunction: () => handler };
                state.createdTriggers.push(trigger);
                state.triggers.push(trigger);
                return trigger;
              }
            };
            return timed;
          }
        };
      }
    },
    UrlFetchApp: {
      fetch(url, params) {
        state.fetchCalls.push({ url, params });
        return state.responses.length ? state.responses.shift() : state.defaultResponse;
      }
    },
    Logger: {
      log(message) { state.logs.push(String(message)); }
    }
  });

  vm.runInContext(CODE, context, { filename: CODE_FILE });
  return { context, state };
}

test('forwardNewMail posts {key, action, messages} as JSON and only marks/labels on {ok:true}', () => {
  const thread = mailThread('Kotak Bank - Debit alert', 'Amount: INR 500.00 Ref 123');
  const { context, state } = loadCode({
    properties: { FINANCE_APP_KEY: FIXTURE_KEY },
    threads: [thread],
    responses: [makeResponse(200, '{"ok":true,"added":1,"parsed":1}')]
  });

  context.forwardNewMail();

  assert.equal(state.fetchCalls.length, 1);
  const call = state.fetchCalls[0];
  assert.equal(call.url, DEFAULT_URL);
  assert.equal(call.params.method, 'post');
  assert.equal(call.params.contentType, 'application/json');
  assert.equal(call.params.muteHttpExceptions, true);

  const payload = JSON.parse(call.params.payload);
  assert.deepEqual(Object.keys(payload).sort(), ['action', 'key', 'messages']);
  assert.equal(payload.key, FIXTURE_KEY);
  assert.equal(payload.action, 'ingest');
  assert.deepEqual(payload.messages, [{
    subject: 'Kotak Bank - Debit alert',
    body: 'Amount: INR 500.00 Ref 123'
  }]);

  assert.equal(state.searchQueries.length, 1);
  assert.equal(state.searchQueries[0].query,
    'from:(alerts@kotak.com OR no-reply@kotak.com) newer_than:7d');

  assert.equal(thread.messages[0]._read, true);
  assert.equal(thread.hasLabel('FinanceForwarded'), true);
  assert.deepEqual(state.createdLabels, ['FinanceForwarded']);
  assert.equal(state.properties.LAST_RUN.length > 0, true);
  assert.equal(state.properties.LAST_RESULT, 'ok: forwarded=1 added=1');
  assert.equal(state.logs.join('\n').includes(FIXTURE_KEY), false);
});

test('no mark or label on HTTP 500, and the failure body is logged truncated', () => {
  const thread = mailThread('Kotak Bank - Debit alert', 'Amount: INR 500.00');
  const loud = 'x'.repeat(400);
  const { context, state } = loadCode({
    properties: { FINANCE_APP_KEY: FIXTURE_KEY },
    threads: [thread],
    responses: [makeResponse(500, 'upstream exploded ' + loud)]
  });

  context.forwardNewMail();

  assert.equal(state.fetchCalls.length, 1);
  assert.equal(thread.messages[0]._read, false);
  assert.equal(thread.hasLabel('FinanceForwarded'), false);
  assert.match(state.properties.LAST_RESULT, /^failed after forwarded=0: HTTP 500 /);
  assert.equal(state.properties.LAST_RESULT.length < 400, true);

  const logs = state.logs.join('\n');
  assert.match(logs, /HTTP 500/);
  assert.equal(logs.includes(FIXTURE_KEY), false);
  assert.equal(logs.includes(loud), false);
});

test('no mark or label when the backend answers HTTP 200 with {ok:false}', () => {
  const thread = mailThread('Kotak Bank - Debit alert', 'Amount: INR 500.00');
  const { context, state } = loadCode({
    properties: { FINANCE_APP_KEY: FIXTURE_KEY },
    threads: [thread],
    responses: [makeResponse(200, '{"ok":false,"error":"unauthorized"}')]
  });

  context.forwardNewMail();

  assert.equal(state.fetchCalls.length, 1);
  assert.equal(thread.messages[0]._read, false);
  assert.equal(thread.hasLabel('FinanceForwarded'), false);
  assert.match(state.properties.LAST_RESULT, /unauthorized/);
  assert.equal(state.logs.join('\n').includes(FIXTURE_KEY), false);
});

test('messages whose thread already carries FINANCE_LABEL are skipped', () => {
  const alreadyDone = mailThread('Old alert', 'old body', ['FinanceForwarded']);
  const fresh = mailThread('New alert', 'new body');
  const { context, state } = loadCode({
    properties: { FINANCE_APP_KEY: FIXTURE_KEY },
    threads: [alreadyDone, fresh],
    responses: [makeResponse(200, '{"ok":true,"added":1}')]
  });

  context.forwardNewMail();

  assert.equal(state.fetchCalls.length, 1);
  const payload = JSON.parse(state.fetchCalls[0].params.payload);
  assert.equal(payload.messages.length, 1);
  assert.equal(payload.messages[0].subject, 'New alert');

  assert.equal(alreadyDone.messages[0]._read, false);
  assert.equal(alreadyDone.hasLabel('FinanceForwarded'), true);
  assert.equal(fresh.messages[0]._read, true);
  assert.equal(fresh.hasLabel('FinanceForwarded'), true);
});

test('forwards at most 20 messages per run in batches of at most 10', () => {
  const threads = Array.from({ length: 25 }, (_, i) => mailThread('Alert ' + i, 'Body ' + i));
  const { context, state } = loadCode({
    properties: { FINANCE_APP_KEY: FIXTURE_KEY },
    threads,
    responses: [
      makeResponse(200, '{"ok":true,"added":10}'),
      makeResponse(200, '{"ok":true,"added":10}'),
      makeResponse(200, '{"ok":true,"added":5}')
    ]
  });

  context.forwardNewMail();

  assert.equal(state.fetchCalls.length, 2);
  const batchSizes = state.fetchCalls.map(call => JSON.parse(call.params.payload).messages.length);
  assert.deepEqual(batchSizes, [10, 10]);
  assert.equal(threads.filter(t => t.messages[0]._read).length, 20);
  assert.equal(threads.filter(t => t.hasLabel('FinanceForwarded')).length, 20);
});

test('setup deletes only forwardNewMail triggers and creates one clamped interval', () => {
  const cases = [
    [undefined, 10],
    ['2', 5],
    ['7', 5],
    ['13', 15],
    ['45', 30],
    ['nonsense', 10]
  ];

  for (const [configured, expected] of cases) {
    const properties = { FINANCE_APP_KEY: FIXTURE_KEY };
    if (configured !== undefined) properties.FINANCE_POLL_MINUTES = configured;

    const { context, state } = loadCode({
      properties,
      triggers: ['forwardNewMail', 'sendDigest', 'syncRows']
    });

    assert.equal(context.setup(), true, 'setup should succeed for ' + configured);
    assert.deepEqual(state.everyMinutes, [expected], 'poll minutes for ' + configured);
    assert.equal(state.createdTriggers.length, 1);
    assert.equal(state.deletedTriggers.length, 1);
    assert.equal(state.deletedTriggers[0].getHandlerFunction(), 'forwardNewMail');
    assert.deepEqual(
      state.triggers.map(t => t.getHandlerFunction()).sort(),
      ['forwardNewMail', 'sendDigest', 'syncRows']
    );
    assert.deepEqual(state.createdLabels, ['FinanceForwarded']);
    assert.equal(state.logs.join('\n').includes(FIXTURE_KEY), false);
  }
});

test('setup refuses to create a trigger without FINANCE_APP_KEY', () => {
  const { context, state } = loadCode({ triggers: ['forwardNewMail', 'sendDigest'] });

  assert.equal(context.setup(), false);
  assert.equal(state.createdTriggers.length, 0);
  assert.equal(state.deletedTriggers.length, 0);
  assert.deepEqual(state.everyMinutes, []);
  assert.match(state.logs.join('\n'), /FINANCE_APP_KEY is not set/);
});

test('cleanupLegacy deletes every trigger, removes legacy properties, keeps FINANCE_*', () => {
  const properties = {
    FINANCE_APP_KEY: FIXTURE_KEY,
    FINANCE_WEB_APP_URL: 'https://example.test/api/exec',
    OTHER_SETTING: 'keep-me',
    SMS_KEY: 'legacy-value-sms',
    TG_TOKEN: 'legacy-value-tg-token',
    TG_CHAT: 'legacy-value-tg-chat',
    GEMINI_KEY: 'legacy-value-gemini',
    GEMINI_MODEL: 'legacy-value-model',
    DEEPSEEK_KEY: 'legacy-value-deepseek'
  };
  const legacyValues = ['legacy-value-sms', 'legacy-value-tg-token', 'legacy-value-tg-chat',
    'legacy-value-gemini', 'legacy-value-model', 'legacy-value-deepseek'];
  const { context, state } = loadCode({
    properties,
    triggers: ['ingestGmail', 'syncRows', 'suggestOpenRows', 'sendDigest']
  });

  context.cleanupLegacy();

  assert.equal(state.deletedTriggers.length, 4);
  assert.equal(state.triggers.length, 0);
  assert.deepEqual(Object.keys(state.properties).sort(),
    ['FINANCE_APP_KEY', 'FINANCE_WEB_APP_URL', 'OTHER_SETTING']);

  const logs = state.logs.join('\n');
  for (const handler of ['ingestGmail', 'syncRows', 'suggestOpenRows', 'sendDigest']) {
    assert.equal(logs.includes(handler), true, 'log should name ' + handler);
  }
  assert.match(logs, /Run setup\(\) next/);
  assert.equal(logs.includes(FIXTURE_KEY), false);
  for (const value of legacyValues) {
    assert.equal(logs.includes(value), false, 'property values must not be logged');
  }
});

test('diagnose logs config and state without exposing the key', () => {
  const { context, state } = loadCode({
    properties: {
      FINANCE_APP_KEY: FIXTURE_KEY,
      FINANCE_POLL_MINUTES: '13',
      LAST_RUN: '2026-01-01T00:00:00.000Z',
      LAST_RESULT: 'ok: forwarded=2 added=2'
    },
    triggers: ['forwardNewMail']
  });

  context.diagnose();

  const logs = state.logs.join('\n');
  assert.equal(logs.includes(FIXTURE_KEY), false);
  assert.equal(logs.includes(FIXTURE_KEY.length + ' chars'), true);
  assert.ok(logs.includes('LAST_RUN = 2026-01-01T00:00:00.000Z'));
  assert.ok(logs.includes('LAST_RESULT = ok: forwarded=2 added=2'));
  assert.ok(logs.includes('triggers = 1'));
  assert.ok(logs.includes('handler = forwardNewMail'));
});

test('previewNewMail counts candidates without posting, marking or labelling', () => {
  const thread = mailThread('Kotak Bank - Debit alert', 'Amount: INR 500.00');
  const { context, state } = loadCode({
    properties: { FINANCE_APP_KEY: FIXTURE_KEY },
    threads: [thread]
  });

  context.previewNewMail();

  assert.equal(state.fetchCalls.length, 0);
  assert.equal(thread.messages[0]._read, false);
  assert.equal(thread.hasLabel('FinanceForwarded'), false);
  assert.deepEqual(state.createdLabels, []);
  assert.match(state.logs.join('\n'), /1 message\(s\) would be forwarded/);
});

test('repairTelegram GETs botSetup at the origin without logging the key', () => {
  const { context, state } = loadCode({
    properties: { FINANCE_APP_KEY: FIXTURE_KEY, FINANCE_WEB_APP_URL: DEFAULT_URL },
    responses: [makeResponse(200,
      '{"ok":true,"endpoint":"https://deb-finance.vercel.app/api/telegram"}')]
  });

  context.repairTelegram();

  assert.equal(state.fetchCalls.length, 1);
  const call = state.fetchCalls[0];
  assert.equal(call.params.method, 'get');
  assert.equal(call.params.muteHttpExceptions, true);

  const url = new URL(call.url);
  assert.equal(url.origin + url.pathname, 'https://deb-finance.vercel.app/api/exec');
  assert.equal(url.searchParams.get('key'), FIXTURE_KEY);
  assert.equal(url.searchParams.get('action'), 'botSetup');
  assert.equal(url.searchParams.get('url'), 'https://deb-finance.vercel.app');

  const logs = state.logs.join('\n');
  assert.equal(logs.includes(FIXTURE_KEY), false);
  assert.ok(logs.includes('HTTP 200'));
  assert.ok(logs.includes('endpoint'));
});

test('forwardNewMail without FINANCE_APP_KEY posts nothing and records the skip', () => {
  const thread = mailThread('Kotak Bank - Debit alert', 'Amount: INR 500.00');
  const { context, state } = loadCode({ threads: [thread] });

  context.forwardNewMail();

  assert.equal(state.fetchCalls.length, 0);
  assert.equal(thread.messages[0]._read, false);
  assert.equal(thread.hasLabel('FinanceForwarded'), false);
  assert.match(state.properties.LAST_RESULT, /FINANCE_APP_KEY/);
});
