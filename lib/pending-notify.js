// ==========================================
// Dashboard pending-notify bridge (Muse, 1 Jan 2027).
//
// After SMS/email capture inserts rows that stay PENDING, ask the
// dashboard (POST /api/finance/pending-notify) to fire its instant
// Finance classify push, so app + Telegram race and Deb can compare
// arrival/latency. Capture and the Telegram ask path are untouched:
// this call is fire-and-forget, never throws, and any failure is
// logged as status/reason only (never key, payee, amount or ref).
//
// Env (Vercel, finance project; names only, values set by Deb):
//   PENDING_NOTIFY_ENABLED  "true" to enable; anything else = off
//                           (rollback: blank/false, no code change).
//   PENDING_NOTIFY_URL      optional; defaults to the dashboard
//                           pending-notify endpoint below.
//   PENDING_NOTIFY_KEY      same value as the dashboard project's
//                           FINANCE_CAPTURE_TOKEN. Sent in the POST
//                           body, never in the URL or logs.
//
// The dashboard re-verifies each row is still open server-side and
// dedupes exact events, so a retry/replay cannot double-buzz; refs
// are also deduped within the batch here. Cap 20 matches the endpoint.
// ==========================================

export const PENDING_NOTIFY_DEFAULT_URL =
  'https://deb-2027-dashboard.vercel.app/api/finance/pending-notify';
export const PENDING_NOTIFY_MAX = 20;

// Only rows inserted as PENDING with a counterparty and ref qualify;
// trusted auto-CONFIRMED rows never notify. Deduped by ref+direction
// (a self-transfer can share one ref across its two legs).
export function pendingNotifyRows(txns) {
  const seen = new Set();
  const rows = [];
  for (const t of txns || []) {
    if (!t || String(t.status || '').toUpperCase() !== 'PENDING') continue;
    const counterparty = String(t.counterparty || t.payee || '').trim();
    const ref = String(t.ref || '').trim();
    if (!counterparty || !ref) continue;
    const direction = String(t.direction || '').toUpperCase() === 'CREDIT'
      ? 'CREDIT' : 'DEBIT';
    const dedupeKey = ref + '|' + direction;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    rows.push({
      counterparty,
      amount: Number(t.amount) || 0,
      direction,
      ref,
      sBucket: t.suggestedBucket || t.sBucket || undefined,
      sCategory: t.suggestedCategory || t.sCategory || undefined
    });
    if (rows.length >= PENDING_NOTIFY_MAX) break;
  }
  return rows;
}

// Never throws. Returns { sent, reason?, status?, rows } for tests/logs.
export async function notifyDashboardPending(txns, {
  env = process.env,
  fetchImpl = fetch,
  logger = console,
  timeoutMs = 5000
} = {}) {
  try {
    if (String(env.PENDING_NOTIFY_ENABLED || '').trim().toLowerCase() !== 'true') {
      return { sent: false, reason: 'disabled', rows: 0 };
    }
    const rows = pendingNotifyRows(txns);
    if (!rows.length) return { sent: false, reason: 'no-pending-rows', rows: 0 };
    const key = String(env.PENDING_NOTIFY_KEY || '').trim();
    if (!key) {
      logger.error('[pending-notify] PENDING_NOTIFY_KEY missing, skipped');
      return { sent: false, reason: 'key-missing', rows: rows.length };
    }
    const url = String(env.PENDING_NOTIFY_URL || '').trim() ||
      PENDING_NOTIFY_DEFAULT_URL;
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, transactions: rows }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    let reason = '';
    try {
      const body = await res.json();
      reason = String((body && (body.reason || body.error)) || '').slice(0, 80);
    } catch (err) { /* non-JSON body: status only */ }
    logger.log('[pending-notify] HTTP ' + res.status +
      (reason ? ' ' + reason : '') + ' rows=' + rows.length);
    return { sent: !!res.ok, status: res.status, reason: reason || undefined, rows: rows.length };
  } catch (err) {
    logger.error('[pending-notify] failed: ' +
      String((err && err.message) || err).slice(0, 200));
    return { sent: false, reason: 'fetch-failed', rows: 0 };
  }
}

// Fire-and-forget starter: begins the call immediately (so the push
// races the Telegram ask instead of waiting behind it) and returns a
// promise that always resolves. The caller may await it after the
// Telegram path so the serverless function is not frozen mid-call;
// the bounded timeout caps that wait and it can never throw.
export function startPendingNotify(txns, options = {}) {
  return notifyDashboardPending(txns, options).catch(() => ({ sent: false, reason: 'fetch-failed', rows: 0 }));
}
