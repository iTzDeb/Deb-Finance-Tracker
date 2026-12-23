// ==========================================
// AI suggestions (DeepSeek primary, Gemini fallback). Suggestions only — never
// confirmed. Ports the GAS suggestOpenRows logic.
// ==========================================

import { ALLOWED_BUCKETS, ALLOWED_CATEGORIES, suggestPrompt, REVIEW, PENDING, AI_SUGGEST_ENABLED } from './config.js';
import { loadCategories } from './categories.js';
import { loadTransactionRows, updateTransactionRows } from './txn.js';
import { normBucket_, normCategory_ } from './util.js';
import { askJSON } from './llm.js';

const OPEN = [REVIEW, PENDING];

// Returns a Map<id, suggestion> plus the provider that answered.
export function payeeHistory(items, all) {
  const byPayee = new Map();
  for (const t of all || []) {
    if (!t.counterparty || !t.category) continue;
    const k = t.counterparty.toLowerCase();
    if (!byPayee.has(k)) byPayee.set(k, { count: 0, categories: {}, amounts: [] });
    const h = byPayee.get(k); h.count++;
    const key = `${t.bucket || '?'}/${t.category}`;
    h.categories[key] = (h.categories[key] || 0) + 1;
    if (Number.isFinite(Number(t.amount))) h.amounts.push(Number(t.amount));
  }
  return items.map(t => {
    const h = byPayee.get(String(t.counterparty || '').toLowerCase());
    if (!h) return null;
    return { count: h.count, categories: h.categories,
      amountRange: h.amounts.length ? [Math.min(...h.amounts), Math.max(...h.amounts)] : [] };
  });
}

export async function suggest(items, { categories, all } = {}) {
  const cats = (categories && categories.length) ? categories : ALLOWED_CATEGORIES;
  const history = payeeHistory(items, all || []);
  const prompt = suggestPrompt(cats) + JSON.stringify(items.map((t, i) => ({
    id: t.ref || String(i), counterparty: t.counterparty, amount: t.amount,
    direction: t.direction, notes: t.notes, history: history[i]
  })));
  const { data, source } = await askJSON(prompt);
  const out = new Map();
  for (const s of data?.items || []) {
    if (!s || s.id == null) continue;
    out.set(String(s.id), {
      bucket: ALLOWED_BUCKETS.includes(s.bucket) ? s.bucket : '',
      category: cats.find(c => c.toLowerCase() === String(s.category || '').toLowerCase()) || 'Other',
      property: String(s.property || '').trim(),
      confidence: ['high', 'medium', 'unsure'].includes(s.confidence) ? s.confidence : 'unsure'
    });
  }
  return { suggestions: out, source };
}

// Fills Suggested Bucket/Category/Property + confidence for open rows that
// still lack a suggestion. Never changes status or confirmed fields.
export async function suggestOpenRows() {
  if (!AI_SUGGEST_ENABLED) return { suggested: 0, skipped: 'ai-suggest-disabled' };
  const rows = await loadTransactionRows();
  const open = rows.filter(r => OPEN.includes(r.txn.status) && !r.txn.suggestedBucket);
  if (!open.length) return { suggested: 0 };
  const categories = await loadCategories().catch(() => ALLOWED_CATEGORIES);
  const { suggestions, source } = await suggest(open.map(r => r.txn), { categories, all: rows.map(r => r.txn) });
  let applied = 0;
  const updates = [];
  for (const { row, txn } of open) {
    const s = suggestions.get(txn.ref);
    if (!s) continue;
    txn.suggestedBucket = normBucket_(s.bucket);
    txn.suggestedCategory = normCategory_(s.category);
    txn.suggestedProperty = s.property;
    txn.aiConfidence = s.confidence;
    txn.aiSource = source;
    updates.push({ row, txn });
    applied++;
  }
  await updateTransactionRows(updates);
  return { suggested: applied };
}
