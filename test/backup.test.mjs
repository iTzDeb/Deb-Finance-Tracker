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
