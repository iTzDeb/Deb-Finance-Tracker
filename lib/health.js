// ==========================================
// Health checks: capture/cron/sheet/webhook freshness, reported to the
// owner on Telegram only when something breaks (and when it recovers),
// plus on demand via the bot's /health command. No pending counts, no
// routine "all ok" messages.
//
// Heartbeats are timestamps in BotState, written by the ingest endpoint
// and the cron jobs. Thresholds are generous: a quiet day with no bank
// alerts must not false-alarm, so ingest only warns after 72h.
// ==========================================

// IO dependencies are loaded lazily so the pure evaluation logic above can
// be unit-tested without the Sheets/Telegram stack installed.
async function sheetIo() { return import('./sheet.js'); }
async function tgIo() { return import('./telegram.js'); }

const S_TAB = 'BotState';
const HOUR = 3600000;

export const HEALTH_THRESHOLDS_H = { maintenance: 36, digest: 36, ingest: 72 };

const LABELS = {
  sheet: 'Google Sheet',
  maintenance: 'Maintenance cron',
  digest: 'Digest cron',
  ingest: 'Bank-alert ingest',
  webhook: 'Telegram webhook'
};

function ageText(now, at) {
  if (!at) return 'never recorded';
  const h = (now - at) / HOUR;
  if (h < 1) return Math.max(1, Math.round(h * 60)) + 'm ago';
  if (h < 48) return Math.round(h) + 'h ago';
  return Math.round(h / 24) + 'd ago';
}

// Pure evaluation, unit-tested. `state` is a Map of BotState key -> value,
// `webhook` is Telegram getWebhookInfo output (or null when unavailable).
export function evaluateHealth({ now = Date.now(), state = new Map(), webhook = null, sheetOk = true, sheetMs = null } = {}) {
  const checks = [];
  checks.push({
    key: 'sheet', label: LABELS.sheet, ok: !!sheetOk,
    detail: sheetOk ? 'reachable' + (sheetMs != null ? ' (' + sheetMs + ' ms)' : '') : 'unreachable'
  });
  for (const key of ['maintenance', 'digest', 'ingest']) {
    const at = Number(state.get('health:' + key + '_at')) || 0;
    const limit = HEALTH_THRESHOLDS_H[key];
    // No heartbeat yet (fresh deploy) is not a failure; it starts counting
    // from the first recorded run.
    const ok = !at || (now - at) <= limit * HOUR;
    checks.push({
      key, label: LABELS[key], ok,
      detail: at ? 'last ' + ageText(now, at) + (ok ? '' : ' (limit ' + limit + 'h)') : 'no heartbeat yet'
    });
  }
  if (webhook) {
    const pending = Number(webhook.pending_update_count) || 0;
    const lastErrorAt = Number(webhook.last_error_date) ? Number(webhook.last_error_date) * 1000 : 0;
    const recentError = lastErrorAt && (now - lastErrorAt) < 24 * HOUR;
    const ok = pending <= 20 && !recentError;
    checks.push({
      key: 'webhook', label: LABELS.webhook, ok,
      detail: ok ? 'ok' : (recentError ? 'error ' + ageText(now, lastErrorAt) + ': ' + String(webhook.last_error_message || '').slice(0, 80)
        : pending + ' updates queued')
    });
  }
  return checks;
}

export function formatHealth(checks) {
  const bad = checks.filter(c => !c.ok);
  const lines = [bad.length ? '⚠️ <b>Finance health: ' + bad.length + ' problem' + (bad.length === 1 ? '' : 's') + '</b>'
    : '✅ <b>Finance health: all good</b>'];
  for (const c of checks) lines.push((c.ok ? '• ' : '✗ ') + c.label + ' — ' + c.detail);
  return lines.join('\n');
}

// Decide whether an alert should be sent: only on ok->fail, fail->different
// fail set, or fail->recovered. Returns the new state string to persist.
export function alertTransition(prevState, checks) {
  const bad = checks.filter(c => !c.ok).map(c => c.key).sort();
  const next = bad.length ? 'fail:' + bad.join(',') : 'ok';
  const prev = prevState || 'ok';
  if (next === prev) return { state: next, message: null };
  if (!bad.length) return { state: next, message: '✅ <b>Finance health recovered</b>\n' + formatHealth(checks) };
  return { state: next, message: formatHealth(checks) };
}

// ---------- BotState IO ----------
async function stateAll() {
  const { ensureTab, readRange } = await sheetIo();
  await ensureTab(S_TAB, ['Key', 'Value']);
  const rows = await readRange(S_TAB, null, 1, 2);
  const map = new Map();
  for (const row of rows.slice(1)) if (row[0]) map.set(String(row[0]), String(row[1] ?? ''));
  return map;
}

async function stateSet(key, value) {
  const { readRange, writeRange, appendRows } = await sheetIo();
  const rows = await readRange(S_TAB, null, 1, 2);
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === key) {
      await writeRange(S_TAB, i + 1, 1, [[key, String(value)]]);
      return;
    }
  }
  await appendRows(S_TAB, [[key, String(value)]]);
}

export async function recordHeartbeat(name, now = Date.now()) {
  await stateSet('health:' + name + '_at', String(now));
}

// Run all checks. With alert=true, sends a Telegram message only on a
// state transition. Never throws: health reporting must not break cron.
export async function runHealthCheck({ alert = false } = {}) {
  const started = Date.now();
  let state = new Map();
  let sheetOk = true;
  try { state = await stateAll(); }
  catch { sheetOk = false; }
  const sheetMs = Date.now() - started;
  let webhook = null;
  const tg = await tgIo();
  if (tg.botConfigured()) {
    try { webhook = await tg.webhookInfo(); } catch { webhook = null; }
  }
  const checks = evaluateHealth({ now: Date.now(), state, webhook, sheetOk, sheetMs });
  const result = { ok: checks.every(c => c.ok), checks };
  if (alert && sheetOk && tg.botConfigured()) {
    try {
      const { state: next, message } = alertTransition(state.get('health:alert_state') || 'ok', checks);
      if (message) await tg.sendMessage(message);
      if (next !== (state.get('health:alert_state') || 'ok')) await stateSet('health:alert_state', next);
      result.alerted = !!message;
    } catch (err) {
      result.alertError = err.message;
    }
  }
  return result;
}
