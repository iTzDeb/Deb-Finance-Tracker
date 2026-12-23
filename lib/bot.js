// ==========================================
// Telegram conversation bot. It asks about new payees, turns a confirmed reply
// into a trusted rule (with /undo), and answers date-scoped commands.
// ==========================================

import { randomUUID } from 'node:crypto';

import {
  ALLOWED_BUCKETS, ALLOWED_CATEGORIES,
  TG_CHAT, TG_WEBHOOK_SECRET, DEEPSEEK_KEY, OWNER_CONTEXT,
  REVIEW, PENDING, CONFIRMED, FORGOTTEN, BOT_QA_ENABLED, AI_SUGGEST_ENABLED, BOT_ASK_ENABLED
} from './config.js';
import { ensureTab, readRange, writeRange, appendRows } from './sheet.js';
import { loadTransactions, loadTransactionRows, updateTransactionRows } from './txn.js';
import { loadRules, matchRule, saveRule, clearRule, normDirection_ } from './rules.js';
import { addCategory, loadCategories, removeCategory } from './categories.js';
import { suggestionsFor } from './suggest.js';
import { runCategoryReview } from './category-review.js';
import { lastImports, formatLastImports } from './imports.js';
import { matchPayeeRows, matchBulkRows, normalizeActions, planActions, describePlan, MUTATING, actionToIntent, mergePendingActions } from './actions.js';
export { matchPayeeRows, matchBulkRows } from './actions.js';
import { normKey_, normRef_, ymd, stampStr } from './util.js';
import { buildBrief, formatReport } from './brief.js';
import { chatJSON } from './llm.js';
import * as tg from './telegram.js';
import { runHealthCheck, formatHealth } from './health.js';

const Q_TAB = 'BotQuestions';
const L_TAB = 'BotLog';
const S_TAB = 'BotState';

// Registered with setMyCommands so Telegram shows the blue Menu button.
export const BOT_COMMANDS = [
  { command: 'pending', description: 'Open questions and suggested buckets' },
  { command: 'suggest', description: 'Suggest a category from repeated notes' },
  { command: 'categories', description: 'Category review changeset (proposal only)' },
  { command: 'imports', description: 'Last import date per source' },
  { command: 'ask', description: 'Ask about open payees now' },
  { command: 'summary', description: "This month's received, spent and pending" },
  { command: 'spend', description: 'Spend for a category this month' },
  { command: 'rules', description: 'List rules and their trusted state' },
  { command: 'forget', description: "Mark a payee's open rows FORGOTTEN" },
  { command: 'undo', description: 'Undo the last rule or forget' },
  { command: 'pause', description: 'Pause new questions' },
  { command: 'resume', description: 'Resume questions' },
  { command: 'status', description: 'Bot status and counts' },
  { command: 'health', description: 'Capture, cron, sheet and webhook health' },
  { command: 'help', description: 'How to use the bot' }
];
const Q_HEADERS = ['Id', 'Chat', 'Message', 'Key', 'Payee', 'Refs', 'Evidence', 'Suggestion', 'Status', 'Created', 'Resolved'];
const L_HEADERS = ['Id', 'At', 'Action', 'Payload', 'Before', 'After', 'Status'];
const S_HEADERS = ['Key', 'Value'];
const Q_COLS = Q_HEADERS.length;
const L_COLS = L_HEADERS.length;
const OPEN = [REVIEW, PENDING];

const pad2 = n => String(n).padStart(2, '0');
const inr = n => '₹' + (Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const esc = tg.escapeHtml;

let tabsReady = null;
async function ensureTabs() {
  if (!tabsReady) {
    tabsReady = (async () => {
      await ensureTab(Q_TAB, Q_HEADERS);
      await ensureTab(L_TAB, L_HEADERS);
      await ensureTab(S_TAB, S_HEADERS);
    })().catch(err => { tabsReady = null; throw err; });
  }
  return tabsReady;
}

function safeJson(text) {
  try { return text ? JSON.parse(text) : null; } catch (err) { return null; }
}

export function pickAllowed(value, list) {
  const v = String(value || '').trim().toLowerCase();
  return list.find(x => x.toLowerCase() === v) || '';
}

export function parseCommand(text) {
  const m = String(text || '').trim().match(/^\/([A-Za-z0-9_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (!m) return null;
  return { cmd: m[1].toLowerCase(), args: (m[2] || '').trim() };
}

export function parsePeriod(args, today = ymd(new Date())) {
  const s = String(args || '').trim().toLowerCase();
  const y = Number(today.slice(0, 4));
  const m = Number(today.slice(5, 7));
  const month = (yy, mm) => {
    const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    return { from: yy + '-' + pad2(mm) + '-01', to: yy + '-' + pad2(mm) + '-' + pad2(last), label: yy + '-' + pad2(mm) };
  };
  if (!s) return month(y, m);
  if (/^\d{4}-\d{2}$/.test(s)) {
    const parts = s.split('-').map(Number);
    return parts[1] >= 1 && parts[1] <= 12 ? month(parts[0], parts[1]) : null;
  }
  if (/^\d{4}$/.test(s)) return { from: s + '-01-01', to: s + '-12-31', label: s };
  const range = s.match(/^(\d{4}-\d{2}-\d{2})(?:\.\.|\s+)(\d{4}-\d{2}-\d{2})$/);
  if (range) {
    return range[1] <= range[2] ? { from: range[1], to: range[2], label: range[1] + ' → ' + range[2] } : null;
  }
  if (s === 'today') return { from: today, to: today, label: 'today' };
  if (s === 'yesterday') {
    const d = new Date(today + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 1);
    const key = d.toISOString().slice(0, 10);
    return { from: key, to: key, label: 'yesterday' };
  }
  if (s === 'this month') return month(y, m);
  if (s === 'last month') {
    const d = new Date(Date.UTC(y, m - 2, 1));
    return month(d.getUTCFullYear(), d.getUTCMonth() + 1);
  }
  if (s === 'last 30' || s === 'last 30 days') {
    const d = new Date(today + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - 29);
    return { from: d.toISOString().slice(0, 10), to: today, label: 'last 30 days' };
  }
  return null;
}

export function splitSpendArgs(args) {
  const s = String(args || '').trim();
  const tokens = s.split(/\s+/).filter(Boolean);
  for (const n of [3, 2, 1]) {
    if (tokens.length > n) {
      const p = parsePeriod(tokens.slice(-n).join(' '));
      if (p) return { category: tokens.slice(0, -n).join(' '), period: p };
    }
  }
  return { category: s, period: parsePeriod('') };
}

export function matchCategory(query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return '';
  const exact = ALLOWED_CATEGORIES.find(c => c.toLowerCase() === q);
  if (exact) return exact;
  const hits = ALLOWED_CATEGORIES.filter(c => c.toLowerCase().includes(q) || q.includes(c.toLowerCase()));
  return hits.length === 1 ? hits[0] : '';
}

function groupByKey(txns) {
  const groups = new Map();
  for (const t of txns) {
    const key = normKey_(t.counterparty);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  return groups;
}

function evidenceFor(txns) {
  const amounts = new Map();
  for (const t of txns) {
    const a = Number(t.amount) || 0;
    amounts.set(a, (amounts.get(a) || 0) + 1);
  }
  const entries = [...amounts.entries()].sort((a, b) => a[0] - b[0]);
  const parts = entries.slice(0, 4).map(e => inr(e[0]) + '×' + e[1]);
  const total = entries.reduce((sum, e) => sum + e[0] * e[1], 0);
  const dates = txns.map(t => t.date).sort();
  const span = dates.length ? ' (' + dates[0] + ' → ' + dates[dates.length - 1] + ')' : '';
  const more = entries.length > 4 ? ' · …' : '';
  return txns.length + ' payment' + (txns.length === 1 ? '' : 's') + span + ' · ' + parts.join(' · ') + more + ' · total ' + inr(total);
}

async function stateAll() {
  await ensureTabs();
  const rows = await readRange(S_TAB, null, 1, 2);
  const map = new Map();
  for (const row of rows.slice(1)) if (row[0]) map.set(String(row[0]), String(row[1] ?? ''));
  return map;
}
async function stateGet(key) { return (await stateAll()).get(key) || ''; }
async function stateSet(key, value) {
  const rows = await readRange(S_TAB, null, 1, 2);
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === key) {
      await writeRange(S_TAB, i + 1, 1, [[key, String(value)]]);
      return;
    }
  }
  await appendRows(S_TAB, [[key, String(value)]]);
}

function questionFromRow(row) {
  return {
    id: String(row[0] || ''), chat: String(row[1] || ''), message: String(row[2] || ''),
    key: String(row[3] || ''), payee: String(row[4] || ''),
    refs: String(row[5] || '').split(',').filter(Boolean),
    evidence: String(row[6] || ''), suggestion: safeJson(row[7]),
    status: String(row[8] || ''), created: String(row[9] || ''), resolved: String(row[10] || '')
  };
}
async function loadQuestions() {
  await ensureTabs();
  const rows = await readRange(Q_TAB, null, 1, Q_COLS);
  return rows.slice(1).filter(r => r[0]).map(questionFromRow);
}
async function findQuestion(id) {
  return (await loadQuestions()).find(q => q.id === String(id)) || null;
}
async function findQuestionByMessage(messageId) {
  return (await loadQuestions()).find(q => q.message === String(messageId) && q.status === 'open') || null;
}
async function addQuestion(q) {
  await appendRows(Q_TAB, [[
    q.id, q.chat, q.message, q.key, q.payee, q.refs.join(','), q.evidence,
    q.suggestion ? JSON.stringify(q.suggestion) : '', 'open', q.created, ''
  ]]);
}
async function setQuestionStatus(id, status) {
  const rows = await readRange(Q_TAB, null, 1, Q_COLS);
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === id) {
      const row = Array.from({ length: Q_COLS }, (_, j) => rows[i][j] ?? '');
      row[8] = status;
      row[10] = stampStr(new Date());
      await writeRange(Q_TAB, i + 1, 1, [row]);
      return;
    }
  }
}

function logFromRow(row) {
  return {
    id: String(row[0] || ''), at: String(row[1] || ''), action: String(row[2] || ''),
    payload: safeJson(row[3]) || {}, before: safeJson(row[4]), after: safeJson(row[5]),
    status: String(row[6] || '')
  };
}
async function addLog({ action, payload, before, after, status }) {
  const id = randomUUID().replace(/-/g, '').slice(0, 10);
  await appendRows(L_TAB, [[id, stampStr(new Date()), action, JSON.stringify(payload || {}),
    JSON.stringify(before ?? null), JSON.stringify(after ?? null), status]]);
  return id;
}
async function getLog(id) {
  const rows = await readRange(L_TAB, null, 1, L_COLS);
  for (let i = 1; i < rows.length; i++) if (String(rows[i][0]) === id) return logFromRow(rows[i]);
  return null;
}
async function setLog(id, patch) {
  const rows = await readRange(L_TAB, null, 1, L_COLS);
  for (let i = 1; i < rows.length; i++) {
    if (String(rows[i][0]) === id) {
      const row = Array.from({ length: L_COLS }, (_, j) => rows[i][j] ?? '');
      if (patch.before !== undefined) row[4] = JSON.stringify(patch.before);
      if (patch.after !== undefined) row[5] = JSON.stringify(patch.after);
      if (patch.status !== undefined) row[6] = patch.status;
      await writeRange(L_TAB, i + 1, 1, [row]);
      return;
    }
  }
}
async function lastAppliedLog() {
  const rows = await readRange(L_TAB, null, 1, L_COLS);
  for (let i = rows.length - 1; i >= 1; i--) {
    if (String(rows[i][6]) === 'applied') return logFromRow(rows[i]);
  }
  return null;
}

// ---------- rule apply / undo ----------
export async function applyRule({ payee, bucket, category, property = '', trusted = true, direction = '', note = '', hide = null, scope = 'open' }) {
  const bucketName = pickAllowed(bucket, ALLOWED_BUCKETS);
  const categoryName = pickAllowed(category, ALLOWED_CATEGORIES) || String(category || '').trim();
  if (!bucketName) throw new Error('invalid bucket');
  if (!categoryName) throw new Error('invalid category');
  const key = normKey_(payee);
  if (!key) throw new Error('payee required');
  const dir = normDirection_(direction);
  const prev = matchRule(await loadRules(), payee, dir);
  const rows = await loadTransactionRows();
  const targets = rows.filter(r => normKey_(r.txn.counterparty) === key && (scope === 'all' || OPEN.includes(r.txn.status)) && (!dir || r.txn.direction === dir));
  const before = {
    rule: prev ? { name: prev.name, bucket: prev.bucket, category: prev.category, property: prev.property, trusted: prev.trusted, direction: prev.direction } : null,
    rows: targets.map(r => ({ ref: r.txn.ref, status: r.txn.status, bucket: r.txn.bucket, category: r.txn.category, property: r.txn.property, notes: r.txn.notes, hidden: !!r.txn.hidden }))
  };
  // A direction-specific rule should not be shadowed by an older both-directions
  // rule for the same payee: retire the both rule so "credits only" is exact.
  if (dir && prev && !prev.direction) {
    try { await clearRule(payee, ''); } catch (err) { console.error('[bot] clear bare rule failed:', err.message); }
  }
  await saveRule(payee, bucketName, categoryName, property, trusted, dir, note || (prev && prev.note) || '');
  await addCategory(categoryName);
  for (const r of targets) {
    r.txn.bucket = bucketName;
    r.txn.category = categoryName;
    r.txn.property = property;
    if (note && !r.txn.notes) r.txn.notes = note;
    if (hide === true) r.txn.hidden = true;
    r.txn.status = CONFIRMED;
  }
  await updateTransactionRows(targets);
  return { updated: targets.length, before };
}

export async function undoLast() {
  const log = await lastAppliedLog();
  if (!log) return { undone: false, message: 'Nothing to undo.' };
  if (log.action === 'forget') {
    const rows = (log.before && log.before.rows) || [];
    if (rows.length) {
      const current = await loadTransactionRows();
      const byRef = new Map(current.map(r => [normRef_(r.txn.ref), r]));
      const updates = [];
      for (const b of rows) {
        const r = byRef.get(normRef_(b.ref));
        if (!r) continue;
        r.txn.status = b.status;
        updates.push(r);
      }
      await updateTransactionRows(updates);
    }
    await setLog(log.id, { status: 'undone' });
    return { undone: true, payee: log.payload && log.payload.payee, rows: rows.length, kind: 'forget' };
  }
  if (log.action === 'hide') {
    const rows = (log.before && log.before.rows) || [];
    if (rows.length) {
      const current = await loadTransactionRows();
      const byRef = new Map(current.map(r => [normRef_(r.txn.ref), r]));
      const updates = [];
      for (const b of rows) {
        const r = byRef.get(normRef_(b.ref));
        if (!r) continue;
        r.txn.hidden = !!b.hidden;
        updates.push(r);
      }
      await updateTransactionRows(updates);
    }
    await setLog(log.id, { status: 'undone' });
    return { undone: true, payee: ((log.payload && log.payload.payees) || []).join(', '), rows: rows.length, kind: 'hide' };
  }
  if (log.action === 'bulk') {
    const rows = (log.before && log.before.rows) || [];
    if (rows.length) {
      const current = await loadTransactionRows();
      const byRef = new Map(current.map(r => [normRef_(r.txn.ref), r]));
      const updates = [];
      for (const b of rows) {
        const r = byRef.get(normRef_(b.ref));
        if (!r) continue;
        r.txn.status = b.status;
        r.txn.bucket = b.bucket;
        r.txn.category = b.category;
        r.txn.property = b.property;
        if (b.notes !== undefined) r.txn.notes = b.notes;
        if (typeof b.hidden === 'boolean') r.txn.hidden = b.hidden;
        updates.push(r);
      }
      await updateTransactionRows(updates);
    }
    await setLog(log.id, { status: 'undone' });
    return { undone: true, payee: '', rows: rows.length, kind: 'bulk' };
  }
  if (log.action === 'actions') {
    const before = log.before || {};
    const rows = before.rows || [];
    if (rows.length) {
      const current = await loadTransactionRows();
      const byRef = new Map(current.map(r => [normRef_(r.txn.ref), r]));
      const updates = [];
      for (const b of rows) {
        const r = byRef.get(normRef_(b.ref));
        if (!r) continue;
        r.txn.status = b.status;
        r.txn.bucket = b.bucket;
        r.txn.category = b.category;
        r.txn.property = b.property;
        if (b.notes !== undefined) r.txn.notes = b.notes;
        if (typeof b.hidden === 'boolean') r.txn.hidden = b.hidden;
        updates.push(r);
      }
      await updateTransactionRows(updates);
    }
    for (const rb of (before.rules || [])) {
      const payee = rb.payee;
      const dir = rb.direction || '';
      if (rb.rule) {
        await saveRule(rb.rule.name || payee, rb.rule.bucket, rb.rule.category, rb.rule.property, rb.rule.trusted, rb.rule.direction || '');
        if (dir && dir !== (rb.rule.direction || '')) { try { await clearRule(payee, dir); } catch (err) { /* ignore */ } }
      } else {
        await clearRule(payee, dir);
      }
    }
    await setLog(log.id, { status: 'undone' });
    return { undone: true, payee: '', rows: rows.length, kind: 'actions' };
  }
  if (log.action !== 'rule') return { undone: false, message: 'The last action cannot be undone here.' };
  const payee = log.payload && log.payload.payee;
  if (!payee) return { undone: false, message: 'Undo data is incomplete.' };
  const before = log.before || {};
  const appliedDir = (log.payload && log.payload.direction) || '';
  if (before.rule) {
    const r = before.rule;
    await saveRule(r.name || payee, r.bucket, r.category, r.property, r.trusted, r.direction || '');
    if (appliedDir && appliedDir !== (r.direction || '')) {
      try { await clearRule(payee, appliedDir); } catch (err) { /* ignore */ }
    }
  } else {
    await clearRule(payee, appliedDir);
  }
  const rows = before.rows || [];
  if (rows.length) {
    const current = await loadTransactionRows();
    const byRef = new Map(current.map(r => [normRef_(r.txn.ref), r]));
    const updates = [];
    for (const b of rows) {
      const r = byRef.get(normRef_(b.ref));
      if (!r) continue;
      r.txn.status = b.status;
      r.txn.bucket = b.bucket;
      r.txn.category = b.category;
      r.txn.property = b.property;
      if (b.notes !== undefined) r.txn.notes = b.notes;
      if (typeof b.hidden === 'boolean') r.txn.hidden = b.hidden;
      updates.push(r);
    }
    await updateTransactionRows(updates);
  }
  await setLog(log.id, { status: 'undone' });
  return { undone: true, payee, rows: rows.length };
}

export async function forgetPayee(payee) {
  const key = normKey_(payee);
  if (!key) throw new Error('payee required');
  const rows = await loadTransactionRows();
  const targets = rows.filter(r => normKey_(r.txn.counterparty) === key && OPEN.includes(r.txn.status));
  const before = targets.map(r => ({ ref: r.txn.ref, status: r.txn.status }));
  for (const r of targets) r.txn.status = FORGOTTEN;
  await updateTransactionRows(targets);
  return { updated: targets.length, before };
}

// ---------- detection / questions ----------
// Pending-payee alarm (owner rule, 23 Dec 2026): a new payment from a
// payee with previous pending rows alerts immediately, previous rows
// listed, so the owner can answer fresh from memory. Add-note always
// offered; context matters, not one-tap category only.
export function pendingForPayee(allTxns, payee, excludeRefs = []) {
  const key = normKey_(payee);
  const ex = new Set(excludeRefs.map(r => normRef_(r)));
  return (allTxns || []).filter(t => normKey_(t.counterparty) === key &&
    OPEN.includes(t.status) && !ex.has(normRef_(t.ref)));
}

async function askForGroup({ key, payee, txns, suggestion, pending = [] }) {
  const id = randomUUID().replace(/-/g, '').slice(0, 8);
  const evidence = evidenceFor(txns);
  const lines = [(pending.length ? '🚨 <b>Pending payee again: ' : '🏷️ <b>') + esc(payee) + '</b>', esc(evidence)];
  if (pending.length) {
    lines.push('', '⚠️ ' + pending.length + ' previous pending payment(s):');
    for (const t of pending.slice(0, 10)) {
      lines.push('• ' + esc(t.date) + ' · ' + inr(t.amount) + (t.notes ? ' · ' + esc(t.notes) : ''));
    }
    if (pending.length > 10) lines.push('…and ' + (pending.length - 10) + ' more.');
    lines.push('Answer now while it is fresh; one reply covers the whole group.');
  }
  if (suggestion) lines.push('Suggestion: ' + esc(suggestion.bucket) + ' / ' + esc(suggestion.category));
  lines.push('', 'Which bucket?');
  const keyboard = [];
  if (suggestion && pickAllowed(suggestion.bucket, ALLOWED_BUCKETS) && String(suggestion.category || '').trim()) {
    keyboard.push([{ text: '✅ ' + suggestion.bucket + ' / ' + suggestion.category, callback_data: 'q:' + id + ':s' }]);
  }
  keyboard.push([{ text: 'Personal', callback_data: 'q:' + id + ':b:Personal' }, { text: 'Business', callback_data: 'q:' + id + ':b:Business' }]);
  keyboard.push([{ text: 'Internal', callback_data: 'q:' + id + ':b:Internal' }, { text: 'Ignore', callback_data: 'q:' + id + ':i' }]);
  keyboard.push([{ text: '📝 Add note…', callback_data: 'q:' + id + ':n' }, { text: 'Forget', callback_data: 'q:' + id + ':f' }]);
  keyboard.push([{ text: 'Something else…', callback_data: 'q:' + id + ':x' }]);
  const msg = await tg.sendMessage(lines.join('\n'), { inline_keyboard: keyboard });
  await addQuestion({ id, chat: String(TG_CHAT), message: String(msg.message_id), key, payee,
    refs: txns.slice(0, 50).map(t => t.ref), evidence, suggestion, created: stampStr(new Date()) });
}

export async function notifyTransactions(txns, options = {}) {
  if (!BOT_ASK_ENABLED && !options.manual) return { asked: 0, skipped: 'bot-ask-disabled' };
  const limit = Number(options.limit) || 2;
  const force = !!options.force;
  if (!tg.botConfigured() || !txns.length) return { asked: 0 };
  try {
    await ensureTabs();
    const state = await stateAll();
    if (state.get('paused') === '1') return { asked: 0 };
    const rules = await loadRules();
    const questions = await loadQuestions();
    const openKeys = new Set(questions.filter(q => q.status === 'open').map(q => q.key));
    const now = Date.now();
    const asked = new Map();
    const ignored = new Map();
    for (const item of state) {
      if (item[0].startsWith('asked:')) asked.set(item[0].slice(6), Number(item[1]) || 0);
      if (item[0].startsWith('ignore:')) ignored.set(item[0].slice(7), Number(item[1]) || 0);
    }
    const allTxns = (await loadTransactionRows()).map(r => r.txn);
    let count = 0;
    for (const entry of groupByKey(txns)) {
      if (count >= limit) break;
      const key = entry[0];
      const group = entry[1];
      if (rules.get(key) && rules.get(key).trusted) continue;
      const pending = pendingForPayee(allTxns, group[0].counterparty, group.map(t => t.ref));
      const alarm = pending.length > 0 && now - (Number(state.get('alarm:' + key)) || 0) >= 86400000;
      if (openKeys.has(key) && !alarm) continue;
      if (now - (ignored.get(key) || 0) < 7 * 86400000) continue;
      if (!force && !alarm && now - (asked.get(key) || 0) < 7 * 86400000) continue;
      const withSuggestion = group.find(t => t.suggestedBucket && t.suggestedCategory);
      const suggestion = withSuggestion ? { bucket: withSuggestion.suggestedBucket, category: withSuggestion.suggestedCategory } : null;
      await askForGroup({ key, payee: group[0].counterparty, txns: group, suggestion, pending: alarm ? pending : [] });
      await stateSet('asked:' + key, String(now));
      if (alarm) await stateSet('alarm:' + key, String(now));
      count++;
    }
    return { asked: count };
  } catch (err) {
    console.error('[bot] notify failed:', err.message);
    return { asked: 0, error: err.message };
  }
}

export async function notifyImport(added) {
  if (!BOT_ASK_ENABLED) return;
  if (!tg.botConfigured() || !added.length) return;
  try {
    const groups = groupByKey(added);
    const rules = await loadRules();
    let unknown = 0;
    for (const entry of groups) if (!(rules.get(entry[0]) && rules.get(entry[0]).trusted)) unknown++;
    if (added.length > 5) {
      await tg.sendMessage('📥 Imported <b>' + added.length + '</b> transactions. <b>' + unknown + '</b> payees have no trusted rule. Send /ask to review them.');
    } else {
      await notifyTransactions(added, { limit: 3 });
    }
  } catch (err) {
    console.error('[bot] import notify failed:', err.message);
  }
}

export async function askPending(options = {}) {
  const limit = Number(options.limit) || 5;
  const rows = await loadTransactionRows();
  const open = rows.map(r => r.txn).filter(t => OPEN.includes(t.status));
  return notifyTransactions(open, { limit, force: true });
}

// ---------- commands ----------
function helpText() {
  return [
    '🤖 <b>Finance bot</b>',
    '/pending — open rows and top payees',
    '/categories — category review proposal (approve in chat for now)',
    '/imports — last import date per source',
    '/ask [period] — send questions now',
    '/summary [period] — month/range totals',
    '/spend &lt;category&gt; [period] — category spend',
    '/rules — list rules',
    '/forget &lt;payee&gt; — mark open rows FORGOTTEN',
    '/undo — reverse the last applied rule, forget or hide',
    '/pause, /resume — stop/start new questions',
    '/status — bot state',
    '/health — capture/cron/sheet/webhook health',
    '',
    '',
    'Or just reply in plain English: set a bucket/category, hide payees from the family view, or add/remove categories.',
    'Periods: 2026-11 · 2026 · 2026-10-01..2026-11-12 · today · last month · last 30 days'
  ].join('\n');
}

async function cmdHelp() { return tg.sendMessage(helpText()); }

async function cmdPending() {
  const txns = (await loadTransactionRows()).map(r => r.txn);
  const open = txns.filter(t => OPEN.includes(t.status));
  const groups = [...groupByKey(open).values()]
    .map(g => ({ payee: g[0].counterparty, n: g.length, total: g.reduce((s, t) => s + (Number(t.amount) || 0), 0) }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 5);
  const lines = ['📋 <b>Open rows:</b> ' + open.length];
  for (const g of groups) lines.push('• ' + esc(g.payee) + ' — ' + g.n + ' × ' + inr(g.total));
  if (!groups.length) lines.push('Nothing waiting.');
  lines.push('', 'Use /ask to send questions.');
  return tg.sendMessage(lines.join('\n'));
}

async function cmdAsk(args) {
  const period = parsePeriod(args);
  if (!period) return tg.sendMessage('Period? e.g. /ask 2026-11 or /ask 2026-10-01..2026-11-12');
  const rows = await loadTransactionRows();
  const open = rows.map(r => r.txn).filter(t => OPEN.includes(t.status) && t.date >= period.from && t.date <= period.to);
  const res = await notifyTransactions(open, { limit: 10, force: true, manual: true });
  return tg.sendMessage(res.asked ? 'Sent ' + res.asked + ' question' + (res.asked === 1 ? '' : 's') + '.' : 'Nothing new to ask.');
}

function summaryFor(txns, period) {
  const rows = txns.filter(t => t.date >= period.from && t.date <= period.to && t.status !== FORGOTTEN);
  const biz = {};
  const per = {};
  let bizIncome = 0;
  let received = 0;
  let internal = 0;
  let pending = 0;
  for (const t of rows) {
    const amount = Number(t.amount) || 0;
    if (OPEN.includes(t.status)) pending++;
    if (t.bucket === 'Internal') { internal += amount; continue; }
    if (t.direction === 'CREDIT') {
      received += amount;
      if (t.bucket === 'Business') bizIncome += amount;
      continue;
    }
    const cat = t.category || 'Other';
    if (t.bucket === 'Business') biz[cat] = (biz[cat] || 0) + amount;
    else if (t.bucket === 'Personal') per[cat] = (per[cat] || 0) + amount;
  }
  const sum = obj => Object.values(obj).reduce((a, b) => a + b, 0);
  const bizOut = sum(biz);
  const perOut = sum(per);
  const net = bizIncome - bizOut;
  return [
    '📊 <b>' + esc(period.label) + '</b>',
    'Business result: <b>' + (net < 0 ? '−' : '') + inr(Math.abs(net)) + '</b>',
    'Income ' + inr(bizIncome) + ' · Business spend ' + inr(bizOut),
    'Received ' + inr(received) + ' · Personal ' + inr(perOut),
    'Internal ' + inr(internal) + ' · Open rows ' + pending
  ].join('\n');
}

async function cmdSummary(args) {
  const period = parsePeriod(args);
  if (!period) return tg.sendMessage('Period? e.g. /summary 2026-11 or /summary 2026-10-01..2026-11-12');
  return tg.sendMessage(summaryFor(await loadTransactions(), period));
}

async function cmdSpend(args) {
  const split = splitSpendArgs(args);
  if (!split.category) return tg.sendMessage('Usage: /spend &lt;category&gt; [period]');
  const category = matchCategory(split.category);
  if (!category) return tg.sendMessage('Category? One of: ' + ALLOWED_CATEGORIES.join(', '));
  const period = split.period;
  const txns = await loadTransactions();
  const rows = txns.filter(t => t.direction === 'DEBIT' && t.category === category && t.status !== FORGOTTEN && t.date >= period.from && t.date <= period.to);
  const total = rows.reduce((s, t) => s + (Number(t.amount) || 0), 0);
  return tg.sendMessage('💸 <b>' + esc(category) + '</b> · ' + esc(period.label) + '\n' + rows.length + ' payments · ' + inr(total));
}

async function cmdRules() {
  const list = [...(await loadRules()).values()];
  const trusted = list.filter(r => r.trusted).length;
  const lines = ['📚 <b>Rules:</b> ' + list.length + ' (' + trusted + ' trusted)'];
  for (const r of list.slice(0, 15)) {
    const dir = r.direction === 'CREDIT' ? ' · credits' : r.direction === 'DEBIT' ? ' · debits' : '';
    lines.push('• ' + esc(r.name) + ' → ' + esc(r.bucket) + ' / ' + esc(r.category) + dir + (r.trusted ? ' ✅' : ''));
  }
  if (list.length > 15) lines.push('…and ' + (list.length - 15) + ' more.');
  return tg.sendMessage(lines.join('\n'));
}

async function cmdUndo() {
  const res = await undoLast();
  if (!res.undone) return tg.sendMessage(res.message);
  if (res.kind === 'forget') return tg.sendMessage('Undone: ' + res.rows + ' forgotten row(s) restored for <b>' + esc(res.payee) + '</b>.');
  if (res.kind === 'hide') return tg.sendMessage('Undone: ' + res.rows + ' transaction(s) restored for <b>' + esc(res.payee) + '</b>.');
  if (res.kind === 'bulk') return tg.sendMessage('Undone: ' + res.rows + ' transaction(s) restored.');
  if (res.kind === 'actions') return tg.sendMessage('Undone: ' + res.rows + ' transaction(s) restored.');
  return tg.sendMessage('Undone: rule for <b>' + esc(res.payee) + '</b> reverted' + (res.rows ? ', ' + res.rows + ' row' + (res.rows === 1 ? '' : 's') + ' restored' : '') + '.');
}

async function cmdForget(args) {
  const name = String(args || '').trim();
  if (!name) return tg.sendMessage('Usage: /forget <payee>');
  const payee = await findOpenPayee(name);
  if (!payee) return tg.sendMessage('No open rows for that payee.');
  const res = await forgetPayee(payee);
  try {
    await addLog({ action: 'forget', payload: { payee }, before: { rows: res.before }, after: { updated: res.updated }, status: 'applied' });
  } catch (err) { console.error('[bot] log failed:', err.message); }
  await stateSet('ignore:' + normKey_(payee), String(Date.now()));
  return tg.sendMessage('Forgotten <b>' + esc(payee) + '</b>: ' + res.updated + ' open row(s). /undo to restore.');
}

async function cmdStatus() {
  const state = await stateAll();
  const questions = await loadQuestions();
  const open = questions.filter(q => q.status === 'open').length;
  return tg.sendMessage([
    '🤖 Bot: ' + (tg.botConfigured() ? 'on' : 'off') + ' · AI: ' + (DEEPSEEK_KEY ? 'DeepSeek (primary)' : 'Gemini'),
    'Open questions: ' + open,
    'Paused: ' + (state.get('paused') === '1' ? 'yes' : 'no'),
    'Last update: ' + (state.get('last_update_id') || '—')
  ].join('\n'));
}

export async function handleCommand(text) {
  const parsed = parseCommand(text);
  if (!parsed) return false;
  switch (parsed.cmd) {
    case 'start':
    case 'help': return cmdHelp();
    case 'pending': return cmdPending();
    case 'suggest': return cmdSuggest();
    case 'categories': return cmdCategories();
    case 'imports': return cmdImports();
    case 'ask': return cmdAsk(parsed.args);
    case 'summary': return cmdSummary(parsed.args);
    case 'spend': return cmdSpend(parsed.args);
    case 'rules': return cmdRules();
    case 'undo': return cmdUndo();
    case 'forget': return cmdForget(parsed.args);
    case 'pause':
      await stateSet('paused', '1');
      return tg.sendMessage('Paused. I will not ask about new payees until /resume.');
    case 'resume':
      await stateSet('paused', '0');
      return tg.sendMessage('Resumed.');
    case 'status': return cmdStatus();
    case 'health': {
      const h = await runHealthCheck();
      return tg.sendMessage(formatHealth(h.checks));
    }
    default: return tg.sendMessage('Unknown command. /help');
  }
}

// ---------- free text / LLM ----------
// Conversation memory: owner and assistant turns, so follow-ups ("no, personal",
// "and last month?", "which ones?") have context. Old sessions stored bare
// strings; those still load as owner turns.
async function recentTurns(chat) {
  try {
    const raw = await stateGet('conv:' + chat);
    const list = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    return list
      .map(item => (typeof item === 'string' ? { role: 'owner', text: item } : item))
      .filter(item => item && item.text)
      .slice(-8);
  } catch (err) { return []; }
}

async function rememberTurn(chat, role, text) {
  const value = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!value) return;
  const list = await recentTurns(chat);
  list.push({ role: role === 'bot' ? 'bot' : 'owner', text: value });
  try { await stateSet('conv:' + chat, JSON.stringify(list.slice(-8))); } catch (err) { /* ignore */ }
}

async function loadPending() {
  try { const raw = await stateGet('pending:' + TG_CHAT); const list = raw ? JSON.parse(raw) : []; return Array.isArray(list) ? list : []; } catch (err) { return []; }
}
async function savePending(actions) { try { await stateSet('pending:' + TG_CHAT, JSON.stringify(actions)); } catch (err) { /* ignore */ } }
async function clearPending() { try { await stateSet('pending:' + TG_CHAT, ''); } catch (err) { /* ignore */ } }

async function findOpenPayee(name) {
  const key = normKey_(name || '');
  if (!key) return null;
  const txns = (await loadTransactionRows()).map(r => r.txn);
  const open = txns.filter(t => OPEN.includes(t.status) && normKey_(t.counterparty));
  const hit = open.find(t => normKey_(t.counterparty) === key)
    || open.find(t => normKey_(t.counterparty).startsWith(key) || key.startsWith(normKey_(t.counterparty)));
  return hit ? hit.counterparty : null;
}

// Any payee, regardless of open/confirmed; also matches a raw ref string
// (e.g. "500312789665/112026") whose normKey_ is empty.
async function findPayee(name) {
  const value = String(name || '').trim();
  if (!value) return null;
  const key = normKey_(value);
  const raw = value.toUpperCase();
  const txns = (await loadTransactionRows()).map(r => r.txn);
  if (key) {
    const hit = txns.find(t => normKey_(t.counterparty) === key)
      || txns.find(t => { const k = normKey_(t.counterparty); return k && (k.startsWith(key) || key.startsWith(k)); });
    if (hit) return hit.counterparty;
  }
  const rawHit = txns.find(t => String(t.counterparty || '').toUpperCase().includes(raw)
    || String(t.ref || '').toUpperCase().includes(raw));
  return rawHit ? rawHit.counterparty : null;
}

function periodFromData(p) {
  if (p && /^\d{4}-\d{2}-\d{2}$/.test(p.from) && /^\d{4}-\d{2}-\d{2}$/.test(p.to) && p.from <= p.to) {
    return { from: p.from, to: p.to, label: p.from + ' → ' + p.to };
  }
  return parsePeriod('');
}

export const CHAT_SYSTEM = [
  'You are "Finance", the owner\'s private assistant inside Telegram. You help ONLY with the owner\'s',
  'Google Sheet of transactions (income and expenses for his PG business, family and personal spending).',
  'The DATA block below is generated from that sheet and is authoritative. Quote its numbers; never',
  'invent a transaction, payee, amount, date or category.',
  'Never answer anything outside the transaction sheet (news, weather, general knowledge, coding,',
  'other people\'s money). If asked, say briefly that you can only help with his transaction sheet and',
  'offer a data question.',
  'Never do arithmetic yourself: every total you may quote is already printed in DATA. If the number',
  'the owner asks for is not printed there, return a report action and the server will compute it.',
  'Small talk (hi, thanks, ok) is fine in one short sentence.',
  'Reply in the owner\'s own language mix (English with Hinglish words as he uses them), 1-4 short',
  'sentences, plain text: no markdown, no HTML, no bullet lists. Amounts use ₹ and Indian grouping.',
  'Never claim a change has been made: changes are proposed through actions and only happen after the',
  'owner taps Apply.'
].join(' ');

function conversationText(history) {
  if (!Array.isArray(history) || !history.length) return '(none)';
  return history
    .map(turn => (turn.role === 'bot' ? 'You: ' : 'Owner: ') + String(turn.text || '')).join('\n');
}

function pendingSummary(pending) {
  if (!Array.isArray(pending) || !pending.length) return '';
  const parts = pending.map(a => {
    const keep = {};
    for (const k of ['type', 'payee', 'payees', 'bucket', 'category', 'direction', 'note', 'text', 'match_amount', 'match_ref']) {
      if (a[k] !== undefined && a[k] !== '' && !(Array.isArray(a[k]) && !a[k].length)) keep[k] = a[k];
    }
    return JSON.stringify(keep);
  });
  return 'PENDING REQUEST awaiting fields: ' + parts.join('; ') + '\n';
}

export function buildChatPrompt({ text, question, categories, history, lastPayee, brief, today, pending }) {
  const allowed = (Array.isArray(categories) && categories.length) ? categories : ALLOWED_CATEGORIES;
  const questionContext = question
    ? 'The owner is replying to your earlier question about the payee "' + question.payee + '" (key ' + question.key + '). Evidence: ' + question.evidence + '.\n'
    : '';
  const last = lastPayee ? 'Last payee discussed: "' + lastPayee + '".\n' : '';
  return [
    'TODAY: ' + (today || '') + ' (IST). All dates in DATA are YYYY-MM-DD.',
    'DATA (snapshot of the whole sheet, generated now):',
    brief || '(no data)',
    '',
    'CONVERSATION (oldest first):',
    conversationText(history),
    questionContext + last +
    pendingSummary(pending),
    'Allowed buckets: ' + ALLOWED_BUCKETS.join(', ') + '.',
    'Known categories: ' + allowed.join(', ') + '. You may propose a new short category if none fit.',
    '',
    'Owner message: "' + String(text || '') + '"',
    '',
    'Return ONLY this JSON object (no prose outside it):',
    '{"reply":"short natural reply","actions":[]}',
    'An action is one of:',
    '{"type":"rule","payee":"","bucket":"Business|Personal|Internal|Deposit","category":"","property":"","direction":"CREDIT|DEBIT|","note":"","hide":false,"scope":"all|open"}',
    '{"type":"bulk","match_amount":"","match_ref":"","bucket":"","category":"","direction":"","note":"","hide":false}',
    '{"type":"hide"|"unhide","payees":[""]}',
    '{"type":"note","payees":[""],"text":""}',
    '{"type":"transactions","payees":[""],"category_query":"","period":{"from":"YYYY-MM-DD","to":"YYYY-MM-DD"}}',
    '{"type":"check","payee":"","match_amount":"","match_ref":"","category_query":"","bucket":"","category":""}',
    '{"type":"report","metric":"spend|income|net|count","group_by":"category|payee|month|transaction|none","period":{"from":"YYYY-MM-DD","to":"YYYY-MM-DD"},"category_query":"","payee":"","match_amount":"","match_ref":"","limit":8}',
    '{"type":"summary"|"spend"|"pending"|"rules"|"undo"|"pause"|"resume"|"help"}',
    '{"type":"add_category"|"remove_category","category":""}',
    '{"type":"clarify","reply":""}',
    '',
    'Rules:',
    '- Questions about how much / how many / top / biggest / trend / comparison = report. Pick metric and group_by; put "last month", "October", "this year" etc. in period as exact from/to dates.',
    '- Listing one payee\'s rows = transactions with payees. Checking labels = check. Never use rule/bulk/hide for a question.',
    '- Changes: rule for a named payee; bulk for an amount or reference ("all 13 rupee", "all 500312..."); hide/unhide for the family view; note for a note; add_category/remove_category for upkeep.',
    '- Direction: CREDIT for received/credits/salary/income, DEBIT for paid/spent/debited, empty for both.',
    '- Use the exact payee spelling from DATA when it appears there. If it does not, use the owner\'s spelling and let the server match.',
    '- Resolve "this", "that", "it", "them", "same" and a bare payee against CONVERSATION. A correction ("no, personal not business") overrides the previous action.',
    '- If the owner asked to hide/show a payee in the last turns and only names the payee now, return hide/unhide with that payee.',
    '- Salary or part-time teaching income is Personal, not Business. "Personal shopping" = Personal / Shopping.',
    '- If a note is asked, put it in note. If hide is asked together with categorisation, set hide=true on the rule; use the hide action only when there is no categorisation.',
    '- If the owner only gives a note ("Note - Golgappe"), leave payees empty so the server uses the last payee; never put the note text in payee.',
    '- If a field you need is missing it is fine to omit it: the server asks the owner for it.',
    '- carry out several requests in one message as several actions, in order.',
    '- Never invent amounts or dates. If the message is unrelated to the sheet, actions [] and say you only handle his transaction sheet.',
    '- reply is what the owner sees: answer questions there; for changes, say what you are about to do in one line.'
  ].join('\n');
}

async function runIntent(data, question, categories = ALLOWED_CATEGORIES, rows = null) {
  const intent = String((data && data.intent) || 'clarify').toLowerCase();
  if (intent === 'add_category') {
    const name = String(data.category || '').trim();
    if (!name) return tg.sendMessage('Which category should I add?');
    await addCategory(name);
    return tg.sendMessage('Added category <b>' + esc(name) + '</b>.');
  }
  if (intent === 'remove_category') {
    const name = String(data.category || '').trim();
    if (!name) return tg.sendMessage('Which category should I remove?');
    await removeCategory(name);
    return tg.sendMessage('Removed category <b>' + esc(name) + '</b> from the picker.');
  }
  if (intent === 'hide' || intent === 'unhide') {
    let names = (Array.isArray(data.payees) ? data.payees : [data.payee])
      .map(v => String(v || '').trim()).filter(Boolean);
    if (!names.length) {
      const last = await stateGet('lastpayee:' + TG_CHAT);
      if (last) names = [last];
    }
    if (!names.length) return tg.sendMessage('Which payee(s)? e.g. "hide Shalini Ghosh and Anandita".');
    const rows = await loadTransactionRows();
    const targets = matchPayeeRows(rows, names);
    if (!targets.length) return tg.sendMessage('No transactions matched: ' + names.map(esc).join(', '));
    const hide = intent === 'hide';
    const before = targets.map(r => ({ ref: r.txn.ref, hidden: !!r.txn.hidden }));
    for (const r of targets) r.txn.hidden = hide;
    await updateTransactionRows(targets);
    const matched = [...new Set(targets.map(r => r.txn.counterparty))];
    try {
      await addLog({ action: 'hide', payload: { payees: matched, hidden: hide }, before: { rows: before }, after: { updated: targets.length }, status: 'applied' });
    } catch (err) { console.error('[bot] log failed:', err.message); }
    return tg.sendMessage((hide ? 'Hid ' : 'Showing ') + targets.length + ' transaction(s) from <b>' + matched.map(esc).join('</b>, <b>') + '</b> ' + (hide ? 'in the family view' : 'again') + '.\nYour own totals are unchanged.' + (hide ? ' /undo to restore.' : ''));
  }
  if (intent === 'report') {
    const all = rows ? rows.map(r => r.txn) : (await loadTransactionRows()).map(r => r.txn);
    const report = formatReport(all, data, { period: periodFromData(data.period) });
    return tg.sendMessage(esc(report));
  }
  if (intent === 'transactions') {
    const names = (Array.isArray(data.payees) ? data.payees : [data.payee])
      .map(v => String(v || '').trim()).filter(Boolean);
    const cat = String(data.category_query || '').trim();
    if (!names.length && !cat) return tg.sendMessage('Which counterparty or category?');
    if (names.length) { try { await stateSet('lastpayee:' + TG_CHAT, names[0]); } catch (err) { /* ignore */ } }
    const period = data.period ? periodFromData(data.period) : null;
    const rows = await loadTransactionRows();
    const base = cat
      ? rows.filter(r => String(r.txn.category || '').toLowerCase() === cat.toLowerCase())
      : matchPayeeRows(rows, names);
    const list = base
      .filter(r => !period || (r.txn.date >= period.from && r.txn.date <= period.to))
      .map(r => r.txn)
      .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.loggedAt).localeCompare(String(a.loggedAt)));
    const label = cat ? esc(cat) + ' (category)' : names.map(esc).join(', ');
    if (!list.length) return tg.sendMessage('No transactions ' + (cat ? 'in ' + esc(cat) : 'from ' + names.map(esc).join(', ')) + (period ? ' in ' + esc(period.label) : '') + '.');
    const inSum = list.filter(t => t.direction === 'CREDIT').reduce((s, t) => s + (Number(t.amount) || 0), 0);
    const outSum = list.filter(t => t.direction === 'DEBIT').reduce((s, t) => s + (Number(t.amount) || 0), 0);
    const lines = ['📋 <b>' + label + '</b> · ' + list.length + ' transaction' + (list.length === 1 ? '' : 's') + (period ? ' · ' + esc(period.label) : '')];
    for (const t of list.slice(0, 20)) {
      const credit = t.direction === 'CREDIT';
      lines.push((credit ? '↓ +' : '↑ −') + inr(t.amount) + ' · ' + esc(t.date) + (t.category ? ' · ' + esc(t.category) : '') + (t.counterparty ? ' · ' + esc(t.counterparty) : ''));
    }
    if (list.length > 20) lines.push('…and ' + (list.length - 20) + ' more.');
    lines.push('', 'In +' + inr(inSum) + ' · Out −' + inr(outSum));
    return tg.sendMessage(lines.join('\n'));
  }
  if (intent === 'check') {
    const names = (Array.isArray(data.payees) ? data.payees : [data.payee])
      .map(v => String(v || '').trim()).filter(Boolean);
    const amount = Number(data.match_amount) || 0;
    const ref = String(data.match_ref || '').trim();
    const cat = String(data.category_query || '').trim();
    const wantBucket = pickAllowed(data.bucket, ALLOWED_BUCKETS);
    const wantCat = String(data.category || '').trim();
    const rows = await loadTransactionRows();
    let targets;
    if (names.length) targets = matchPayeeRows(rows, names).map(r => r.txn);
    else if (amount || ref) targets = matchBulkRows(rows, { amount, ref }).map(r => r.txn);
    else if (cat) targets = rows.map(r => r.txn).filter(t => String(t.category || '').toLowerCase() === cat.toLowerCase());
    else return tg.sendMessage('Tell me the payee, amount or category to check.');
    if (!targets.length) return tg.sendMessage('No transactions matched that.');
    const who = names.length ? ' from <b>' + names.map(esc).join(', ') + '</b>' : '';
    const amt = amount ? ' of ' + inr(amount) : '';
    if (!wantBucket && !wantCat) {
      const dist = new Map();
      for (const t of targets) { const k = (t.bucket || '?') + ' / ' + (t.category || '?'); dist.set(k, (dist.get(k) || 0) + 1); }
      return tg.sendMessage('🔎 <b>' + targets.length + '</b> transaction(s)' + who + amt + ':\n' + [...dist.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => n + ' × ' + esc(k)).join('\n'));
    }
    const ok = targets.filter(t => (!wantBucket || t.bucket === wantBucket) && (!wantCat || String(t.category || '').toLowerCase() === wantCat.toLowerCase()));
    const bad = targets.filter(t => !ok.includes(t));
    const head = '🔎 <b>' + targets.length + '</b> transaction(s)' + who + amt + ' → <b>' + esc(wantBucket || '?') + ' / ' + esc(wantCat || '?') + '</b>';
    if (!bad.length) return tg.sendMessage(head + '\nAll ' + targets.length + ' already match. ✅');
    const samples = bad.slice(0, 5).map(t => '• ' + esc(t.counterparty) + ' · ' + esc(t.date) + ' · ' + esc((t.bucket || '?') + ' / ' + (t.category || '?')));
    return tg.sendMessage(head + '\n<b>' + ok.length + '</b> match, <b>' + bad.length + '</b> differ' + (bad.length > 5 ? ' (showing 5)' : '') + ':\n' + samples.join('\n') + '\n\nSay "fix it" to apply to all ' + targets.length + '.');
  }
  if (intent === 'bulk') {
    const amount = Number(data.match_amount) || 0;
    const ref = String(data.match_ref || '').trim();
    const bucket = pickAllowed(data.bucket, ALLOWED_BUCKETS);
    const category = pickAllowed(data.category, categories) || String(data.category || '').trim();
    if ((!amount && !ref) || !bucket || !category) return tg.sendMessage('Tell me the amount/ref, bucket and category.');
    const rows = await loadTransactionRows();
    const targets = matchBulkRows(rows, { amount, ref });
    if (!targets.length) return tg.sendMessage('No transactions matched ' + (amount ? inr(amount) : esc(ref)) + '.');
    const note = String(data.note || '').trim();
    const hide = data.hide === true || data.hide === 'true';
    const before = targets.map(r => ({ ref: r.txn.ref, status: r.txn.status, bucket: r.txn.bucket, category: r.txn.category, property: r.txn.property, notes: r.txn.notes, hidden: !!r.txn.hidden }));
    for (const r of targets) {
      r.txn.bucket = bucket;
      r.txn.category = category;
      if (note && !r.txn.notes) r.txn.notes = note;
      if (hide) r.txn.hidden = true;
      r.txn.status = CONFIRMED;
    }
    await updateTransactionRows(targets);
    await addCategory(category);
    try { await addLog({ action: 'bulk', payload: { match_amount: amount, match_ref: ref, bucket, category, note, hide }, before: { rows: before }, after: { updated: targets.length }, status: 'applied' }); } catch (err) { console.error('[bot] log failed:', err.message); }
    return tg.sendMessage('Tagged ' + targets.length + ' transaction(s) as <b>' + esc(bucket) + ' / ' + esc(category) + '</b>' + (hide ? ' · hidden from family view' : '') + '. /undo to revert.');
  }
  if (intent === 'create_rule') {
    const payee = question ? question.payee : ((await findPayee(data.payee)) || String(data.payee || '').trim());
    if (!payee) return tg.sendMessage('I could not match that to a payee. Reply to one of my questions or name the payee.');
    const bucket = pickAllowed(data.bucket, ALLOWED_BUCKETS);
    const category = pickAllowed(data.category, categories) || String(data.category || '').trim();
    if (!bucket || !category) {
      return tg.sendMessage('I need a bucket and category.\nBuckets: ' + ALLOWED_BUCKETS.join(', ') + '\nCategories: ' + categories.join(', '));
    }
    const property = String(data.property || '').trim();
    const direction = normDirection_(data.direction);
    const note = String(data.note || '').trim();
    const hide = data.hide === true || data.hide === 'true';
    const id = await addLog({ action: 'rule', payload: { payee, bucket, category, property, trusted: true, direction, note, hide, scope: 'all' }, before: null, after: null, status: 'proposed' });
    const dirLabel = direction === 'CREDIT' ? ' · credits only' : direction === 'DEBIT' ? ' · debits only' : '';
    const extras = [];
    if (note) extras.push('note: ' + esc(note));
    if (hide) extras.push('hidden from family view');
    return tg.sendMessage('Set <b>' + esc(payee) + '</b> → ' + esc(bucket) + ' / ' + esc(category) + (property ? ' · ' + esc(property) : '') + ' (trusted' + dirLabel + ')' + (extras.length ? ' · ' + extras.join(' · ') : '') + '.\nApply to all matching transactions?', {
      inline_keyboard: [[{ text: 'Apply', callback_data: 'a:' + id + ':y' }, { text: 'Cancel', callback_data: 'a:' + id + ':n' }]]
    });
  }
  if (intent === 'summary') return tg.sendMessage(summaryFor(await loadTransactions(), periodFromData(data.period)));
  if (intent === 'spend') {
    const category = matchCategory(data.category_query || data.category || '');
    if (!category) return tg.sendMessage('Category? One of: ' + ALLOWED_CATEGORIES.join(', '));
    const period = periodFromData(data.period);
    const rows = (await loadTransactions()).filter(t => t.direction === 'DEBIT' && t.category === category && t.date >= period.from && t.date <= period.to);
    return tg.sendMessage('💸 <b>' + esc(category) + '</b> · ' + esc(period.label) + '\n' + rows.length + ' payments · ' + inr(rows.reduce((s, t) => s + (Number(t.amount) || 0), 0)));
  }
  if (intent === 'pending') return cmdPending();
  if (intent === 'rules') return cmdRules();
  if (intent === 'undo') return cmdUndo();
  if (intent === 'pause') { await stateSet('paused', '1'); return tg.sendMessage('Paused.'); }
  if (intent === 'resume') { await stateSet('paused', '0'); return tg.sendMessage('Resumed.'); }
  if (intent === 'help') return cmdHelp();
  return tg.sendMessage((data && data.reply) || 'Tell me the payee, bucket and category (e.g. "THANDI → personal, chai and snacks").');
}

async function handleFreeText(text, question) {
  try { await tg.sendChatAction('typing'); } catch (err) { /* ignore */ }
  let categories = ALLOWED_CATEGORIES;
  try { categories = await loadCategories(); } catch (err) { /* fall back to the seed list */ }
  const history = await recentTurns(TG_CHAT);
  const lastPayee = await stateGet('lastpayee:' + TG_CHAT);
  const pending = await loadPending();
  const rows = await loadTransactionRows();
  const brief = buildBrief(rows.map(r => r.txn), { message: text, categories });
  await rememberTurn(TG_CHAT, 'owner', text);
  let data;
  try {
    const messages = [
      { role: 'system', content: CHAT_SYSTEM + (OWNER_CONTEXT ? '\n\nOWNER CONTEXT (background only):\n' + OWNER_CONTEXT : '') },
      { role: 'user', content: buildChatPrompt({ text, question, categories, history, lastPayee, brief, today: ymd(new Date()), pending }) }
    ];
    data = (await chatJSON(messages, { temperature: 0.2 })).data;
  } catch (err) {
    console.error('[bot] llm failed:', err.message);
    return tg.sendMessage('AI is unavailable right now. Use the buttons, or try again later.');
  }
  const replyText = String((data && data.reply) || '').trim().slice(0, 3000);
  let actions = normalizeActions(data);
  // "Note - Golgappe" after a confirmation: the note belongs to the last payee,
  // not to a payee called "Golgappe".
  for (const a of actions) {
    if (a.type !== 'note') continue;
    const has = a.payee || (a.payees && a.payees.length);
    if (!has && lastPayee) { a.payee = lastPayee; a.payees = [lastPayee]; }
    else if (has && !String(a.text || a.note || '').trim()) {
      const known = await findPayee(a.payee);
      if (!known) { a.text = String(a.payee).trim(); a.note = a.text; a.payee = lastPayee || ''; a.payees = lastPayee ? [lastPayee] : []; }
    }
  }
  if (question) {
    for (const a of actions) {
      if ((a.type === 'rule' || a.type === 'note' || a.type === 'hide' || a.type === 'transactions') && !a.payee && !(a.payees && a.payees.length)) a.payee = question.payee;
    }
  }
  for (const a of actions) {
    if ((a.type === 'hide' || a.type === 'unhide') && !(a.payees && a.payees.length) && !a.payee) {
      const last = await stateGet('lastpayee:' + TG_CHAT);
      if (last) a.payees = [last];
    }
  }
  if (pending.length) {
    const incomingPlan = planActions(actions, rows);
    const completeNew = actions.length && actions.every(a => MUTATING.has(a.type)) && incomingPlan.every(p => !p.needs.length);
    if (completeNew) {
      await clearPending();
    } else {
      actions = mergePendingActions(pending, actions, text);
    }
  }
  // No actions means the model answered the question (or made small talk).
  if (!actions.length) {
    await clearPending();
    const answer = replyText || 'I could not find that in your sheet. Try a payee, a month or a category.';
    await rememberTurn(TG_CHAT, 'bot', answer);
    return tg.sendMessage(esc(answer));
  }
  if (actions.length === 1 && actions[0].type === 'clarify') {
    await clearPending();
    const answer = replyText || actions[0].reply || 'Could you rephrase that?';
    await rememberTurn(TG_CHAT, 'bot', answer);
    return tg.sendMessage(esc(answer));
  }
  const plan = planActions(actions, rows);
  const missing = plan.find(p => p.needs.length);
  if (missing) {
    await savePending(actions);
    const ask = 'I need the ' + missing.needs.join(' / ') + ' for ' + esc(missing.action.payee || missing.action.category || 'that') + '. Reply with it.';
    await rememberTurn(TG_CHAT, 'bot', ask.replace(/<[^>]+>/g, ''));
    return tg.sendMessage(ask);
  }
  const untouched = plan.find(p => ['bulk', 'hide', 'unhide', 'note'].includes(p.action.type) && !p.targets.length);
  if (untouched) {
    const answer = 'No transactions matched ' + esc(untouched.action.payee || untouched.action.match_ref || untouched.action.match_amount || 'that') + '.';
    await rememberTurn(TG_CHAT, 'bot', answer.replace(/<[^>]+>/g, ''));
    return tg.sendMessage(answer);
  }
  if (plan.some(p => MUTATING.has(p.action.type))) {
    await clearPending();
    const intro = replyText ? esc(replyText) + '\n\n' : '';
    const summary = plan.filter(p => p.summary).map(p => p.summary).join('; ');
    await rememberTurn(TG_CHAT, 'bot', 'I proposed: ' + summary);
    const id = await addLog({ action: 'actions', payload: { actions, questionId: question ? question.id : '' }, before: null, after: null, status: 'proposed' });
    return tg.sendMessage(intro + '<b>Here is what I will do:</b>\n' + describePlan(plan).join('\n') + '\n\nApply?', {
      inline_keyboard: [[{ text: 'Apply', callback_data: 'a:' + id + ':y' }, { text: 'Cancel', callback_data: 'a:' + id + ':n' }]]
    });
  }
  await clearPending();
  const looked = actions.map(a => a.type + (a.payee ? ' ' + a.payee : '') + (a.category_query ? ' ' + a.category_query : '') + (a.category ? ' ' + a.category : '')).join('; ');
  await rememberTurn(TG_CHAT, 'bot', 'I looked up: ' + looked);
  if (actions.length === 1) return runIntent(actionToIntent(actions[0]), question, categories, rows);
  for (const action of actions) await runIntent(actionToIntent(action), question, categories, rows);
}

// ---------- callbacks ----------
async function handleQuestionCallback(parts, msg) {
  const id = parts[1];
  const question = await findQuestion(id);
  if (!question || question.status !== 'open') return tg.editMessage(msg.message_id, 'This question expired. Use /ask.');
  const action = parts[2];
  if (action === 'n') {
    return tg.editMessage(msg.message_id, '📝 <b>' + esc(question.payee) + '</b>\nReply to this message with your note and bucket/category in your own words, e.g. "cigg near hotel, Mumbai — personal, cigarettes". Context first; I will attach the note to the whole group.');
  }
  if (action === 'b') {
    const bucket = pickAllowed(parts[3], ALLOWED_BUCKETS);
    if (!bucket) return;
    const cats = await loadCategories().catch(() => ALLOWED_CATEGORIES);
    const keyboard = [];
    for (let i = 0; i < cats.length; i += 3) {
      keyboard.push(cats.slice(i, i + 3).map((c, j) => ({
        text: c, callback_data: 'q:' + id + ':c:' + bucket + ':' + (i + j)
      })));
    }
    return tg.editMessage(msg.message_id, '🏷️ <b>' + esc(question.payee) + '</b>\n' + esc(question.evidence) + '\n\nBucket: <b>' + esc(bucket) + '</b>. Choose a category:', { inline_keyboard: keyboard });
  }
  if (action === 'c') {
    const bucket = pickAllowed(parts[3], ALLOWED_BUCKETS);
    const cats = await loadCategories().catch(() => ALLOWED_CATEGORIES);
    const category = cats[Number(parts[4])];
    if (!bucket || !category) return;
    return applyFromQuestion(question, bucket, category, msg);
  }
  if (action === 's') {
    const s = question.suggestion;
    const bucket = s && pickAllowed(s.bucket, ALLOWED_BUCKETS);
    const category = s && String(s.category || '').trim();
    if (!bucket || !category) return tg.editMessage(msg.message_id, 'Suggestion missing. Pick a bucket.');
    return applyFromQuestion(question, bucket, category, msg);
  }
  if (action === 'i') {
    await stateSet('ignore:' + question.key, String(Date.now()));
    await setQuestionStatus(question.id, 'ignored');
    return tg.editMessage(msg.message_id, 'Ignored <b>' + esc(question.payee) + '</b> for 7 days.');
  }
  if (action === 'f') {
    const res = await forgetPayee(question.payee);
    try {
      await addLog({ action: 'forget', payload: { payee: question.payee }, before: { rows: res.before }, after: { updated: res.updated }, status: 'applied' });
    } catch (err) { console.error('[bot] log failed:', err.message); }
    await stateSet('ignore:' + question.key, String(Date.now()));
    await setQuestionStatus(question.id, 'forgotten');
    return tg.editMessage(msg.message_id, 'Forgotten <b>' + esc(question.payee) + '</b>: ' + res.updated + ' open row(s) marked FORGOTTEN. /undo to restore.');
  }
  if (action === 'x') {
    return tg.editMessage(msg.message_id, '🏷️ <b>' + esc(question.payee) + '</b>\nReply to this message with the bucket and category, e.g. "personal, chai and snacks".');
  }
}

async function applyFromQuestion(question, bucket, category, msg) {
  const res = await applyRule({ payee: question.payee, bucket, category, trusted: true });
  try {
    await addLog({ action: 'rule', payload: { payee: question.payee, bucket, category, property: '', trusted: true }, before: res.before, after: { updated: res.updated }, status: 'applied' });
  } catch (err) { console.error('[bot] log failed:', err.message); }
  await setQuestionStatus(question.id, 'applied');
  return tg.editMessage(msg.message_id, '✅ <b>' + esc(question.payee) + '</b> → ' + esc(bucket) + ' / ' + esc(category) + ' (trusted).\n' + res.updated + ' open row(s) confirmed. /undo to revert.');
}

async function applyActions(actions, logId) {
  const rows = await loadTransactionRows();
  const plan = planActions(actions, rows);
  const beforeMap = new Map();
  const beforeRules = [];
  const touch = r => {
    const k = normRef_(r.txn.ref);
    if (!beforeMap.has(k)) beforeMap.set(k, { ref: r.txn.ref, status: r.txn.status, bucket: r.txn.bucket, category: r.txn.category, property: r.txn.property, notes: r.txn.notes, hidden: !!r.txn.hidden });
  };
  let updated = 0;
  for (const p of plan) {
    const a = p.action;
    if (a.type === 'rule') {
      const payee = p.targets.length ? String(p.targets[0].txn.counterparty || a.payee || '').trim() : String(a.payee || '').trim();
      const bucket = pickAllowed(a.bucket, ALLOWED_BUCKETS);
      const category = String(a.category || '').trim();
      const dir = normDirection_(a.direction);
      if (!normKey_(payee)) {
        for (const r of p.targets) {
          touch(r);
          r.txn.bucket = bucket;
          r.txn.category = category;
          if (a.note) r.txn.notes = String(a.note).trim();
          if (a.hide === true) r.txn.hidden = true;
          r.txn.status = CONFIRMED;
        }
        await updateTransactionRows(p.targets);
        if (category) await addCategory(category);
        updated += p.targets.length;
        continue;
      }
      const res = await applyRule({ payee, bucket, category, property: a.property || '', trusted: true, direction: dir, note: a.note || '', hide: a.hide === true ? true : null, scope: a.scope === 'open' ? 'open' : 'all' });
      updated += res.updated;
      for (const b of (res.before.rows || [])) {
        const k = normRef_(b.ref);
        if (!beforeMap.has(k)) beforeMap.set(k, b);
      }
      beforeRules.push({ payee: (res.before.rule && res.before.rule.name) || payee, direction: dir, rule: res.before.rule || null });
    } else if (a.type === 'bulk') {
      const targets = p.targets;
      if (!targets.length) continue;
      const bucket = pickAllowed(a.bucket, ALLOWED_BUCKETS);
      const category = String(a.category || '').trim();
      for (const r of targets) {
        touch(r);
        r.txn.bucket = bucket;
        r.txn.category = category;
        if (a.note) r.txn.notes = String(a.note).trim();
        if (a.hide === true) r.txn.hidden = true;
        r.txn.status = CONFIRMED;
      }
      await updateTransactionRows(targets);
      if (category) await addCategory(category);
      updated += targets.length;
    } else if (a.type === 'hide' || a.type === 'unhide') {
      const targets = p.targets;
      for (const r of targets) { touch(r); r.txn.hidden = a.type === 'hide'; }
      if (targets.length) await updateTransactionRows(targets);
      updated += targets.length;
    } else if (a.type === 'note') {
      const text = String(a.text || a.note || '').trim();
      for (const r of p.targets) { touch(r); if (text) r.txn.notes = text; }
      if (p.targets.length) await updateTransactionRows(p.targets);
      updated += p.targets.length;
    } else if (a.type === 'add_category') {
      const name = String(a.category || '').trim();
      if (name) await addCategory(name);
    } else if (a.type === 'remove_category') {
      const name = String(a.category || '').trim();
      if (name) await removeCategory(name);
    }
  }
  const before = { rows: [...beforeMap.values()], rules: beforeRules };
  await setLog(logId, { status: 'applied', before, after: { updated } });
  return { updated, before };
}

async function handleApplyCallback(parts, msg) {
  const log = await getLog(parts[1]);
  if (!log || log.status !== 'proposed') return tg.editMessage(msg.message_id, 'This action expired.');
  if (parts[2] !== 'y') {
    await setLog(log.id, { status: 'cancelled' });
    return tg.editMessage(msg.message_id, 'Cancelled.');
  }
  if (log.action === 'actions') {
    const res = await applyActions(log.payload.actions, log.id);
    if (log.payload && log.payload.questionId) {
      try { await setQuestionStatus(log.payload.questionId, 'applied'); } catch (err) { /* ignore */ }
    }
    return tg.editMessage(msg.message_id, '✅ Done — ' + res.updated + ' transaction(s) updated.\n/undo to revert.');
  }
  const res = await applyRule(log.payload);
  await setLog(log.id, { status: 'applied', before: res.before, after: { updated: res.updated } });
  const dirLabel = log.payload.direction === 'CREDIT' ? ' · credits only' : log.payload.direction === 'DEBIT' ? ' · debits only' : '';
  return tg.editMessage(msg.message_id, '✅ Applied <b>' + esc(log.payload.payee) + '</b> → ' + esc(log.payload.bucket) + ' / ' + esc(log.payload.category) + dirLabel + '.\n' + res.updated + ' transaction(s) updated. /undo to revert.');
}

async function cmdCategories() {
  const { metrics, items } = await runCategoryReview();
  const lines = ['🗂 <b>Category review</b> (proposal only, approve in chat)',
    `Blank ${metrics.blank} (${metrics.blankPct}%) · Other ${metrics.other} (${metrics.otherPct}%)`, ''];
  for (const it of items) {
    lines.push(`• [${esc(it.confidence)}] ${esc(it.type)} → <b>${esc(it.category)}</b>` +
      (it.from ? ` from ${esc(it.from)}` : '') + (it.supervised ? ' ⚠️ supervised' : '') +
      (it.reason ? `\n  ${esc(it.reason)}` : ''));
  }
  if (!items.length) lines.push('No changes proposed.');
  return tg.sendMessage(lines.join('\n').slice(0, 3900));
}

async function cmdImports() {
  const txns = await loadTransactions();
  return tg.sendMessage('📥 <b>Last imports</b>\n' + esc(formatLastImports(lastImports(txns))));
}

async function cmdSuggest(quiet = false) {
  if (!AI_SUGGEST_ENABLED) {
    if (!quiet) return tg.sendMessage('AI suggestions are off (AI_SUGGEST_ENABLED=false). Rules and manual categories still work.');
    return;
  }
  try {
    const rows = (await loadTransactionRows()).map(r => r.txn);
    const cats = await loadCategories();
    const list = await suggestionsFor(rows, cats);
    const fresh = [];
    for (const s of list) {
      const seen = await stateGet('suggested:' + s.key);
      if (!seen || Date.now() - Number(seen) > 7 * 86400000) fresh.push(s);
    }
    if (!fresh.length) { if (!quiet) tg.sendMessage('No category suggestions right now.'); return; }
    const s = fresh[0];
    const id = Date.now().toString(36);
    await stateSet('suggestion:' + id, JSON.stringify(s));
    await stateSet('suggested:' + s.key, String(Date.now()));
    const lines = ['💡 <b>' + esc(s.category) + '</b>'];
    if (s.kind === 'merchant') lines.push('Payee <b>' + esc(s.payee) + '</b> · ' + s.count + ' transactions' + (s.current ? ' · currently ' + esc(s.current) : ''));
    else lines.push('Note “' + esc(s.token) + '” · ' + s.count + ' transactions');
    if (s.notes && s.notes.length) lines.push('Notes: ' + s.notes.slice(0, 3).map(esc).join(' · '));
    if (s.reason) lines.push(esc(s.reason));
    lines.push('', 'Create <b>' + esc(s.category) + '</b> and move them?');
    return tg.sendMessage(lines.join('\n'), { inline_keyboard: [[{ text: 'Create & move', callback_data: 'sug:' + id + ':y' }, { text: 'No', callback_data: 'sug:' + id + ':n' }]] });
  } catch (err) {
    console.error('[bot] suggest failed:', err.message);
    return tg.sendMessage('Could not build a suggestion right now.');
  }
}

// Fired after an import: sends at most one fresh suggestion, silently if none.
export async function notifySuggest() {
  try { await cmdSuggest(true); } catch (err) { console.error('[bot] notifySuggest failed:', err.message); }
}

async function handleSuggestCallback(parts, msg) {
  const id = parts[1];
  const raw = await stateGet('suggestion:' + id);
  if (!raw) return tg.editMessage(msg.message_id, 'This suggestion expired.');
  const s = JSON.parse(raw);
  if (parts[2] !== 'y') { await stateSet('suggestion:' + id, ''); return tg.editMessage(msg.message_id, 'No — kept as is.'); }
  if (s.kind === 'merchant') {
    const res = await applyRule({ payee: s.payee, bucket: s.bucket || 'Personal', category: s.category, trusted: true, scope: 'all' });
    try { await addLog({ action: 'rule', payload: { payee: s.payee, bucket: s.bucket || 'Personal', category: s.category, trusted: true, scope: 'all' }, before: res.before, after: { updated: res.updated }, status: 'applied' }); } catch (err) { /* ignore */ }
    await stateSet('suggestion:' + id, '');
    return tg.editMessage(msg.message_id, '✅ Created <b>' + esc(s.category) + '</b> · ' + res.updated + ' transaction(s) moved. /undo to revert.');
  }
  const rows = await loadTransactionRows();
  const token = String(s.token || '').toLowerCase();
  const targets = rows.filter(r => String(r.txn.notes || '').toLowerCase().includes(token));
  const before = targets.map(r => ({ ref: r.txn.ref, status: r.txn.status, bucket: r.txn.bucket, category: r.txn.category, notes: r.txn.notes }));
  for (const r of targets) { r.txn.bucket = s.bucket || 'Personal'; r.txn.category = s.category; r.txn.status = CONFIRMED; }
  if (targets.length) await updateTransactionRows(targets);
  await addCategory(s.category);
  try { await addLog({ action: 'bulk', payload: { note_token: token, bucket: s.bucket || 'Personal', category: s.category }, before: { rows: before }, after: { updated: targets.length }, status: 'applied' }); } catch (err) { /* ignore */ }
  await stateSet('suggestion:' + id, '');
  return tg.editMessage(msg.message_id, '✅ Created <b>' + esc(s.category) + '</b> · ' + targets.length + ' transaction(s) moved. /undo to revert.');
}

async function handleCallback(cq) {
  if (!cq.message || !isOwnerChat(cq.message.chat && cq.message.chat.id)) return;
  try { await tg.answerCallback(cq.id); } catch (err) { /* ignore */ }
  const parts = String(cq.data || '').split(':');
  if (parts[0] === 'q') return handleQuestionCallback(parts, cq.message);
  if (parts[0] === 'a') return handleApplyCallback(parts, cq.message);
  if (parts[0] === 'sug') return handleSuggestCallback(parts, cq.message);
}

// ---------- entry points ----------
// Only the configured owner chat may talk to the bot. Everything (messages,
// callbacks, edited messages, channel posts) is checked before ensureTabs.
export function isOwnerChat(chatId, owner = TG_CHAT) {
  return chatId !== null && chatId !== undefined && String(chatId) === String(owner || '');
}

export async function handleUpdate(update) {
  if (!tg.botConfigured() || !update) return;
  const chatId = (update.callback_query && update.callback_query.message && update.callback_query.message.chat && update.callback_query.message.chat.id)
    || (update.message && update.message.chat && update.message.chat.id)
    || (update.edited_message && update.edited_message.chat && update.edited_message.chat.id)
    || (update.channel_post && update.channel_post.chat && update.channel_post.chat.id)
    || (update.my_chat_member && update.my_chat_member.chat && update.my_chat_member.chat.id);
  if (!isOwnerChat(chatId)) return;
  await ensureTabs();
  const last = Number(await stateGet('last_update_id')) || 0;
  if (update.update_id && update.update_id <= last) return;
  if (update.update_id) await stateSet('last_update_id', String(update.update_id));
  try {
    if (update.callback_query) return await handleCallback(update.callback_query);
    const msg = update.message;
    if (!msg || !isOwnerChat(msg.chat && msg.chat.id)) return;
    const text = String(msg.text || '').trim();
    if (!text) return;
    if (text.startsWith('/')) return await handleCommand(text);
    const question = await findQuestionByMessage(msg.reply_to_message && msg.reply_to_message.message_id);
    // Deterministic suggestion reply, no Q&A needed: "move them to TCR category"
    // replied to a suggestion message naming the payee.
    const moveMatch = text.match(/move (?:them |it )?to (.+?)(?: category)?$/i);
    const replyText = String((msg.reply_to_message && msg.reply_to_message.text) || '');
    const payeeMatch = replyText.match(/Payee (.+?) ·/);
    if (moveMatch && payeeMatch) {
      const category = moveMatch[1].trim().replace(/ category$/i, '');
      const payee = payeeMatch[1].trim();
      await addCategory(category);
      const res = await applyRule({ payee, bucket: 'Personal', category, trusted: true });
      return tg.sendMessage('✅ <b>' + esc(payee) + '</b> → Personal / ' + esc(category) + ' (trusted).\n' + res.updated + ' row(s) moved. /undo to revert.');
    }
    // Hybrid flag: free-text Q&A off unless BOT_QA_ENABLED=true. Replies to
    // a pending question still work, so confirmations are never blocked.
    if (!BOT_QA_ENABLED && !question) {
      return tg.sendMessage('Chat Q&A is off right now. Use /pending, /summary, /health or /help — or reply to a question above.');
    }
    return await handleFreeText(text, question);
  } catch (err) {
    console.error('[bot] update failed:', err.message);
    try { await tg.sendMessage('Something went wrong. Try again, or use /help.'); } catch (e) { /* ignore */ }
  }
}

export async function setupWebhook(url) {
  if (!TG_WEBHOOK_SECRET) throw new Error('APP_KEY is required to derive the webhook secret');
  if (!tg.botConfigured()) throw new Error('TG_TOKEN/TG_CHAT are not configured');
  if (!/^https?:\/\//i.test(String(url || ''))) throw new Error('url must start with https://');
  await ensureTabs();
  const endpoint = String(url).replace(/\/+$/, '') + '/api/telegram';
  await tg.setWebhook(endpoint, TG_WEBHOOK_SECRET);
  let commands = [];
  try {
    await tg.setMyCommands(BOT_COMMANDS);
    await tg.setChatMenuButton({ type: 'commands' });
    commands = await tg.getMyCommands();
  } catch (err) { console.error('[bot] command menu failed:', err.message); }
  const info = await tg.webhookInfo();
  try { await tg.sendMessage('🤖 Finance bot connected. Send /help.'); } catch (err) { console.error('[bot] hello failed:', err.message); }
  return { endpoint, info, commands: (commands || []).map(c => c.command) };
}
