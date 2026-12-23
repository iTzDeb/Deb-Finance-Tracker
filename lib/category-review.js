// ==========================================
// Category review engine (23 Dec 2026, owner-approved plan).
// Personal bucket only for now; Business/Deposit are out of scope and are
// never touched. Deterministic evidence first, LLM proposes a changeset,
// owner approves in chat (Telegram approval later), approved items apply
// with a snapshot for undo. Dead-category deactivation is supervised:
// it only applies when the owner explicitly approves that item.
// ==========================================

import { askJSON } from './llm.js';
import { loadCategories, addCategory, removeCategory } from './categories.js';
import { loadTransactionRows, updateTransactionRows } from './txn.js';
import { saveRule } from './rules.js';

export const PROTECTED_CATEGORIES = new Set([
  'electricity', 'plumbing', 'staff', 'rent', 'tenant rent', 'deposit refund',
  'repairs', 'groceries', 'security return'
]);
const STOP = new Set(['the', 'and', 'for', 'from', 'with', 'this', 'that', 'paid', 'pay',
  'to', 'of', 'by', 'at', 'on', 'in', 'a', 'an', 'my', 'me', 'is', 'was', 'via', 'upi',
  'deb', 'payment', 'transfer', 'sent', 'received', 'cash', 'card', 'bank', 'account']);
const personal = t => !t.bucket || t.bucket === 'Personal';

export function categoryMetrics(txns) {
  const cats = new Map();
  let notes = 0, blank = 0, other = 0;
  for (const t of txns) {
    const c = t.category || '(blank)';
    if (!cats.has(c)) cats.set(c, { rows: 0, amount: 0, lastUsed: '' });
    const m = cats.get(c);
    m.rows++; m.amount += Number(t.amount) || 0;
    if ((t.date || '') > m.lastUsed) m.lastUsed = t.date;
    if (t.notes) notes++;
    if (!t.category) blank++;
    if (t.category === 'Other') other++;
  }
  return {
    rows: txns.length, notes, blank, other,
    blankPct: txns.length ? +(100 * blank / txns.length).toFixed(1) : 0,
    otherPct: txns.length ? +(100 * other / txns.length).toFixed(1) : 0,
    categories: Object.fromEntries([...cats].map(([k, v]) =>
      [k, { rows: v.rows, amount: +v.amount.toFixed(2), lastUsed: v.lastUsed }]))
  };
}

// Evidence pack: category stats, repeated payees and note tokens in
// blank/Other, split signals inside existing categories, dead candidates
// with hidden-evidence checks (the Cold coffee lesson: a category with
// 1 row can still be alive in notes/payees).
export function buildEvidence(txns, categories, { today = new Date() } = {}) {
  const rows = txns.filter(personal);
  const metrics = categoryMetrics(rows);
  const payees = new Map(), tokens = new Map();
  for (const t of rows) {
    const weak = !t.category || t.category === 'Other';
    if (weak && t.counterparty) {
      const k = t.counterparty.toLowerCase();
      if (!payees.has(k)) payees.set(k, { payee: t.counterparty, count: 0, amount: 0, notes: [], refs: [] });
      const p = payees.get(k); p.count++; p.amount += Number(t.amount) || 0;
      if (t.notes) p.notes.push(t.notes);
      if (t.ref) p.refs.push(t.ref);
    }
    if (t.notes) {
      for (const tok of new Set(t.notes.toLowerCase().split(/[^a-z0-9]+/))) {
        if (tok.length < 3 || STOP.has(tok)) continue;
        if (!tokens.has(tok)) tokens.set(tok, { token: tok, count: 0, categories: {}, notes: [], refs: [] });
        const c = tokens.get(tok); c.count++;
        c.categories[t.category || '(blank)'] = (c.categories[t.category || '(blank)'] || 0) + 1;
        c.notes.push(t.notes);
        if (t.ref) c.refs.push(t.ref);
      }
    }
  }
  const cutoff = new Date(today.getTime() - 90 * 86400000).toISOString().slice(0, 10);
  const dead = [];
  for (const cat of categories) {
    if (PROTECTED_CATEGORIES.has(cat.toLowerCase())) continue;
    const m = metrics.categories[cat];
    const hidden = tokens.get(cat.toLowerCase().split(' ')[0]);
    const hiddenEvidence = hidden && hidden.count >= 3 ? hidden.count : 0;
    if ((!m || m.lastUsed < cutoff) && !hiddenEvidence) {
      dead.push({ category: cat, rows: m?.rows || 0, lastUsed: m?.lastUsed || '', hiddenEvidence });
    }
  }
  return {
    metrics, categories,
    repeatedPayees: [...payees.values()].filter(p => p.count >= 3)
      .sort((a, b) => b.count - a.count)
      .map(p => ({ ...p, amount: +p.amount.toFixed(2), notes: p.notes.slice(0, 4), refs: p.refs.slice(0, 50) })),
    noteTokens: [...tokens.values()].filter(c => c.count >= 3)
      .sort((a, b) => b.count - a.count).slice(0, 40)
      .map(c => ({ ...c, notes: c.notes.slice(0, 4), refs: c.refs.slice(0, 50) })),
    deadCandidates: dead
  };
}

export async function proposeChangeset(evidence) {
  const prompt = 'You are the category review engine for one owner\'s personal finance tracker. ' +
    'Personal bucket only. From the evidence, propose a changeset: create categories that reflect real repeated spending, ' +
    'split categories hiding two patterns, merge near-duplicates, recategorise blank/Other rows, and flag dead categories. ' +
    'New category needs >=3 rows or >=1000 total. Never propose touching protected/business categories: ' +
    [...PROTECTED_CATEGORIES].join(', ') + '. Dead-category items are proposals only; owner supervises each one. ' +
    'No item cap; group by confidence high/medium/low, strongest first.\n' +
    'Existing categories: ' + evidence.categories.join(', ') + '\nEvidence:\n' +
    JSON.stringify({ metrics: evidence.metrics, repeatedPayees: evidence.repeatedPayees,
      noteTokens: evidence.noteTokens, deadCandidates: evidence.deadCandidates }) + '\n\n' +
    'Return JSON {"items":[{"id":"c1","type":"create|split|merge|recategorise|deactivate|rule",' +
    '"category":"target category","from":"source category or empty","payees":["..."],"refs":["..."],' +
    '"confidence":"high|medium|low","reason":"one line with evidence"}]}';
  const data = (await askJSON(prompt)).data;
  return validateChangeset(Array.isArray(data.items) ? data.items : [], evidence);
}

export function validateChangeset(items, evidence) {
  const cats = new Set(evidence.categories.map(c => c.toLowerCase()));
  const out = [];
  for (const [i, s] of items.entries()) {
    const type = ['create', 'split', 'merge', 'recategorise', 'deactivate', 'rule'].includes(s.type) ? s.type : null;
    const category = String(s.category || '').trim();
    if (!type || !category) continue;
    if (PROTECTED_CATEGORIES.has(category.toLowerCase()) ||
        PROTECTED_CATEGORIES.has(String(s.from || '').toLowerCase())) continue;
    if (type === 'deactivate' && !cats.has(category.toLowerCase())) continue;
    out.push({
      id: String(s.id || `c${i + 1}`), type, category,
      from: String(s.from || '').trim(),
      payees: Array.isArray(s.payees) ? s.payees.map(String) : [],
      refs: Array.isArray(s.refs) ? s.refs.map(String) : [],
      confidence: ['high', 'medium', 'low'].includes(s.confidence) ? s.confidence : 'low',
      reason: String(s.reason || ''),
      supervised: type === 'deactivate'
    });
  }
  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.confidence] - rank[b.confidence]);
}

// Applies owner-approved items only. `approved` is a Set of item ids;
// deactivate items additionally need their id in `approvedDead`
// (explicit per-category supervision). Returns a snapshot for undo.
export async function applyChangeset(items, { approved, approvedDead = new Set() } = {}) {
  const rows = await loadTransactionRows();
  const byRef = new Map(rows.map(r => [r.txn.ref, r]));
  const snapshot = [], updates = new Map();
  let applied = 0, skipped = 0;
  for (const item of items) {
    if (!approved.has(item.id)) { skipped++; continue; }
    if (item.type === 'deactivate') {
      if (!approvedDead.has(item.id)) { skipped++; continue; }
      await removeCategory(item.category); applied++; continue;
    }
    await addCategory(item.category);
    const payeeSet = new Set(item.payees.map(p => p.toLowerCase()));
    for (const { row, txn } of rows) {
      if (!personal(txn)) continue;
      const hit = item.refs.includes(txn.ref) ||
        (payeeSet.size && payeeSet.has(String(txn.counterparty || '').toLowerCase()) &&
          (!item.from || txn.category === item.from || !txn.category || txn.category === 'Other'));
      if (!hit || txn.category === item.category) continue;
      if (!updates.has(row)) snapshot.push({ row, ref: txn.ref, bucket: txn.bucket, category: txn.category, status: txn.status });
      txn.bucket = txn.bucket || 'Personal';
      txn.category = item.category;
      if (txn.status === 'NEEDS REVIEW' || txn.status === 'PENDING') txn.status = 'CONFIRMED';
      updates.set(row, { row, txn });
    }
    for (const payee of item.payees) {
      await saveRule(payee, 'Personal', item.category, '', true).catch(() => {});
    }
    applied++;
  }
  await updateTransactionRows([...updates.values()]);
  return { applied, skipped, rowsChanged: updates.size, snapshot };
}

export async function runCategoryReview() {
  const [rows, categories] = await Promise.all([loadTransactionRows(), loadCategories()]);
  const evidence = buildEvidence(rows.map(r => r.txn), categories);
  const items = await proposeChangeset(evidence);
  return { metrics: evidence.metrics, items };
}

// Phase 3 watch: Other/blank share for the digest.
export function otherWatch(txns) {
  const m = categoryMetrics(txns.filter(personal));
  return { blank: m.blank, other: m.other, blankPct: m.blankPct, otherPct: m.otherPct,
    alert: m.otherPct > 5 || m.blankPct > 5 };
}
