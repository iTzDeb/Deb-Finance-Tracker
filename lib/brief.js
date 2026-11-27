// ==========================================
// Sheet brief + read-only reports for the conversational layer.
//
// The model never reads Sheets itself. `buildBrief` turns the whole sheet into
// a small deterministic snapshot that fits in one prompt, so the assistant can
// quote exact totals instead of inventing or computing them. `formatReport`
// answers quantitative questions (totals, top payees/categories, trends,
// biggest payments) from the same data without any model arithmetic.
// ==========================================

import { FORGOTTEN } from './config.js';
import { normKey_, ymd } from './util.js';

const REVIEW = 'NEEDS REVIEW';
const PENDING = 'PENDING';
const OPEN = new Set([REVIEW, PENDING]);

const MAX_MONTHS = 24;
const MAX_CATEGORIES = 8;
const MAX_PAYEES = 8;
const MAX_INCOME = 5;
const MAX_OPEN = 10;
const MAX_RECENT = 12;
const MAX_MATCHES = 18;

const num = v => Number(v) || 0;
const monthOf = d => {
  const m = String(d || '').slice(0, 7);
  return /^\d{4}-\d{2}$/.test(m) ? m : '';
};
const mmdd = d => {
  const s = String(d || '');
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(5, 10) : s;
};
const money = n => '₹' + num(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const signedMoney = n => (num(n) < 0 ? '−' : '+') + money(Math.abs(num(n)));
export { money, signedMoney };

function directionOf(t) {
  return String(t.direction || '').toUpperCase();
}

function isInternal(t) {
  return String(t.bucket || '').toLowerCase() === 'internal';
}

function monthTotals(txns) {
  const map = new Map();
  for (const t of txns) {
    if (t.status === FORGOTTEN) continue;
    const month = monthOf(t.date);
    if (!month) continue;
    if (!map.has(month)) {
      map.set(month, { month, in: 0, out: 0, businessIn: 0, businessOut: 0, personalOut: 0, open: 0 });
    }
    const row = map.get(month);
    const amount = num(t.amount);
    if (OPEN.has(String(t.status || '').toUpperCase())) row.open++;
    if (isInternal(t)) continue;
    if (directionOf(t) === 'CREDIT') {
      row.in += amount;
      if (String(t.bucket || '') === 'Business') row.businessIn += amount;
    } else if (directionOf(t) === 'DEBIT') {
      row.out += amount;
      if (String(t.bucket || '') === 'Business') row.businessOut += amount;
      else if (String(t.bucket || '') === 'Personal') row.personalOut += amount;
    }
  }
  return [...map.values()].sort((a, b) => a.month.localeCompare(b.month)).slice(-MAX_MONTHS);
}

function group(txns, keyOf, valueOf, limit) {
  const map = new Map();
  for (const t of txns) {
    const key = keyOf(t);
    if (!key) continue;
    const row = map.get(key) || { key, value: 0, n: 0 };
    row.value += valueOf(t);
    row.n++;
    map.set(key, row);
  }
  return [...map.values()].sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, limit);
}

function monthDebits(txns, month) {
  return txns.filter(t => monthOf(t.date) === month && directionOf(t) === 'DEBIT' && !isInternal(t) && t.status !== FORGOTTEN);
}

function monthCredits(txns, month) {
  return txns.filter(t => monthOf(t.date) === month && directionOf(t) === 'CREDIT' && !isInternal(t) && t.status !== FORGOTTEN);
}

const catLabel = t => String(t.category || '').trim() || 'Uncategorised';
const payeeLabel = t => String(t.counterparty || '').trim() || '(no counterparty)';

const STOP = new Set([
  'the', 'and', 'for', 'from', 'with', 'this', 'that', 'those', 'these', 'what', 'when', 'where',
  'which', 'how', 'much', 'many', 'did', 'does', 'pay', 'paid', 'payment', 'payments',
  'transaction', 'transactions', 'spent', 'spend', 'received', 'receive', 'revenue', 'money',
  'month', 'last', 'today', 'yesterday', 'week', 'month', 'year', 'all', 'any', 'show', 'list',
  'tell', 'me', 'my', 'mine', 'is', 'are', 'was', 'were', 'to', 'of', 'in', 'on', 'at', 'a', 'an',
  'it', 'them', 'they', 'their', 'there', 'here', 'please', 'can', 'could', 'you', 'your',
  'about', 'give', 'get', 'have', 'has', 'had', 'do', 'purpose', 'category', 'categories',
  'bucket', 'buckets', 'note', 'notes', 'sum', 'total', 'totals', 'income', 'expense',
  'expenses', 'business', 'personal', 'internal', 'deposit', 'open', 'pending', 'review'
]);

// Words and amounts worth looking up in the sheet ("thandi", "october", "2600").
function lookups(message) {
  const out = [];
  const seen = new Set();
  for (const raw of String(message || '').toLowerCase().split(/[^a-z0-9@./]+/)) {
    const token = raw.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
    if (!token || seen.has(token)) continue;
    if (/^\d+(\.\d+)?$/.test(token)) {
      if (token.length < 2) continue;
      seen.add(token);
      out.push({ kind: 'amount', value: num(token), text: token });
      continue;
    }
    if (token.length < 4 || STOP.has(token)) continue;
    seen.add(token);
    out.push({ kind: 'word', value: token, text: token });
  }
  return out.slice(0, 8);
}

function matchesFor(txns, message) {
  const tokens = lookups(message);
  if (!tokens.length) return null;
  const hit = t => tokens.some(tok => {
    if (tok.kind === 'amount') {
      return Math.abs(num(t.amount) - tok.value) < 0.005
        || String(t.ref || '').includes(tok.text);
    }
    const hay = [t.counterparty, t.category, t.notes, t.ref, t.property, t.bucket]
      .map(v => String(v || '')).join(' ').toLowerCase();
    return hay.includes(tok.value);
  });
  const rows = txns.filter(t => t.status !== FORGOTTEN && hit(t));
  if (!rows.length) return { tokens, rows: [] };
  const sorted = rows.slice().sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return {
    tokens,
    rows: sorted.slice(0, MAX_MATCHES).reverse(), // oldest -> newest, latest kept
    total: rows.length
  };
}

function openRows(txns) {
  return txns
    .filter(t => OPEN.has(String(t.status || '').toUpperCase()) && (t.counterparty || t.ref))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)))
    .slice(0, MAX_OPEN);
}

function recentRows(txns) {
  return txns
    .filter(t => t.counterparty || t.ref)
    .sort((a, b) => (String(a.date) + ' ' + String(a.loggedAt || ''))
      .localeCompare(String(b.date) + ' ' + String(b.loggedAt || '')))
    .slice(-MAX_RECENT);
}

function rowLine(t) {
  const dir = directionOf(t) === 'CREDIT' ? 'CREDIT' : 'DEBIT';
  const state = String(t.status || '').toUpperCase() || '?';
  return `${mmdd(t.date)} · ${dir} ${money(t.amount)} · ${payeeLabel(t)} · ${catLabel(t)}/${String(t.bucket || '—')} · ${state}`;
}

function totalLine(rows) {
  let credit = 0;
  let debit = 0;
  for (const t of rows) {
    if (directionOf(t) === 'CREDIT') credit += num(t.amount);
    else debit += num(t.amount);
  }
  return `in ${money(credit)} · out ${money(debit)} · n ${rows.length}`;
}

// Deterministic snapshot for the LLM: whole-sheet monthly totals, this and last
// month's categories/payees, open rows, recent rows, and rows matching the
// owner's words. Capped so the prompt stays small.
export function buildBrief(txns, { now = new Date(), message = '', categories = [] } = {}) {
  const rows = (Array.isArray(txns) ? txns : []).filter(t => t && (t.counterparty || t.ref || t.amount));
  const totals = monthTotals(rows);
  const dates = rows.map(t => String(t.date || '')).filter(d => /^\d{4}-\d{2}-\d{2}/.test(d)).sort();
  const today = ymd(now);
  const thisMonth = today.slice(0, 7);
  const prevMonth = totals.length && totals[totals.length - 1].month < thisMonth
    ? totals[totals.length - 1].month
    : (() => {
        const d = new Date(Number(thisMonth.slice(0, 4)), Number(thisMonth.slice(5, 7)) - 2, 1);
        return ymd(d).slice(0, 7);
      })();
  const lines = [];

  lines.push(`SHEET ${rows.length} rows · ${dates[0] || '?'}..${dates[dates.length - 1] || '?'} · today ${today} (IST)`);
  if (Array.isArray(categories) && categories.length) {
    lines.push('CATEGORIES available: ' + categories.slice(0, 40).join(', '));
  }

  lines.push('MONTHS (oldest first; in/out exclude Internal):');
  if (!totals.length) lines.push('(no dated transactions)');
  for (const m of totals) {
    lines.push(`${m.month}: in ${money(m.in)} out ${money(m.out)} net ${signedMoney(m.in - m.out)} · business in ${money(m.businessIn)} out ${money(m.businessOut)} · personal out ${money(m.personalOut)} · open ${m.open}`);
  }

  for (const month of [prevMonth, thisMonth]) {
    const label = month === thisMonth ? 'this month' : 'last month';
    const cats = group(monthDebits(rows, month), catLabel, t => num(t.amount), MAX_CATEGORIES);
    lines.push(`CATEGORIES ${label} (${month}, debits): ` + (cats.length
      ? cats.map(c => `${c.key} ${money(c.value)} (${c.n})`).join('; ')
      : '(none)'));
  }

  const debits = group(monthDebits(rows, thisMonth), payeeLabel, t => num(t.amount), MAX_PAYEES);
  lines.push(`TOP PAYEES this month (debits): ` + (debits.length
    ? debits.map(c => `${c.key} ${money(c.value)} (${c.n})`).join('; ')
    : '(none)'));

  const credits = group(monthCredits(rows, thisMonth), payeeLabel, t => num(t.amount), MAX_INCOME);
  lines.push(`INCOME this month (credits): ` + (credits.length
    ? credits.map(c => `${c.key} ${money(c.value)} (${c.n})`).join('; ')
    : '(none)'));

  const open = openRows(rows);
  lines.push(`OPEN ROWS (${open.length} shown): ` + (open.length
    ? open.map(t => `${mmdd(t.date)} ${directionOf(t)} ${money(t.amount)} ${payeeLabel(t)} [${String(t.status || '')}]`).join('; ')
    : '(none)'));

  const recent = recentRows(rows);
  lines.push('RECENT (oldest -> newest):');
  for (const t of recent) lines.push('  ' + rowLine(t));

  const hit = matchesFor(rows, message);
  if (hit && hit.rows.length) {
    lines.push(`MATCHES for ${hit.tokens.map(t => '"' + t.text + '"').join(', ')} (${hit.rows.length} of ${hit.total} shown):`);
    for (const t of hit.rows) lines.push('  ' + rowLine(t));
  } else if (hit) {
    lines.push(`MATCHES for ${hit.tokens.map(t => '"' + t.text + '"').join(', ')}: none`);
  }

  return lines.join('\n');
}

// ---------- read-only reports ----------

const METRICS = {
  spend: 'Spend',
  income: 'Income',
  net: 'Net',
  count: 'Transactions'
};

const GROUPS = new Set(['category', 'payee', 'month', 'transaction', 'none']);

function reportValue(t, metric) {
  if (metric === 'net') return directionOf(t) === 'CREDIT' ? num(t.amount) : -num(t.amount);
  return num(t.amount);
}

function reportKey(t, group) {
  if (group === 'category') return catLabel(t);
  if (group === 'payee') return payeeLabel(t);
  if (group === 'month') return monthOf(t.date) || 'undated';
  return '';
}

// Pure: rows + a `report` action + a resolved period -> plain text. The bot
// escapes it for Telegram. Never invents numbers; no rows means no totals.
export function formatReport(txns, action = {}, { period, today = new Date() } = {}) {
  const metric = METRICS[String(action.metric || 'spend').toLowerCase()] ? String(action.metric || 'spend').toLowerCase() : 'spend';
  const group = GROUPS.has(String(action.group_by || '').toLowerCase()) ? String(action.group_by).toLowerCase() : 'category';
  const limit = Math.max(1, Math.min(20, Number(action.limit) || (group === 'transaction' ? 6 : 8)));
  const category = String(action.category_query || '').trim();
  const payee = String(action.payee || '').trim();
  const amount = Number(action.match_amount) || 0;
  const ref = String(action.match_ref || '').trim().toUpperCase();
  const range = period || (() => {
    const month = ymd(today).slice(0, 7);
    return { from: month + '-01', to: month + '-31', label: month };
  })();

  const rows = (Array.isArray(txns) ? txns : []).filter(t => {
    if (!t || t.status === FORGOTTEN || isInternal(t)) return false;
    const date = String(t.date || '');
    if (!date) return false;
    if (range.from && date < range.from) return false;
    if (range.to && date > range.to) return false;
    if (metric === 'spend' && directionOf(t) !== 'DEBIT') return false;
    if (metric === 'income' && directionOf(t) !== 'CREDIT') return false;
    if (category && !String(t.category || '').toLowerCase().includes(category.toLowerCase())) return false;
    if (payee) {
      const key = normKey_(t.counterparty);
      const want = normKey_(payee);
      if (!want || !(key === want || key.startsWith(want) || want.startsWith(key))) return false;
    }
    if (amount && Math.abs(num(t.amount) - amount) > 0.005) return false;
    if (ref && !String(t.ref || '').toUpperCase().includes(ref)) return false;
    return true;
  });

  const scope = [range.label, category ? 'category ' + category : '', payee ? 'payee ' + payee : '',
    amount ? 'amount ' + money(amount) : '', ref ? 'ref ' + ref : ''].filter(Boolean).join(' · ');
  const head = `${METRICS[metric]} · ${scope}`;
  if (!rows.length) return `${head}\nNo matching transactions.`;

  if (group === 'none') {
    if (metric === 'count') return `${head}\n${rows.length} transaction(s).`;
    const total = rows.reduce((sum, t) => sum + reportValue(t, metric), 0);
    return `${head}\n${metric === 'net' ? signedMoney(total) : money(total)} across ${rows.length} payment${rows.length === 1 ? '' : 's'}.`;
  }

  if (group === 'transaction') {
    const top = rows.slice().sort((a, b) => Math.abs(reportValue(b, metric)) - Math.abs(reportValue(a, metric))).slice(0, limit);
    const total = rows.reduce((sum, t) => sum + reportValue(t, metric), 0);
    const lines = [`${head} · biggest ${top.length} of ${rows.length}`];
    for (const t of top) {
      lines.push(`${mmdd(t.date)} · ${directionOf(t)} ${money(t.amount)} · ${payeeLabel(t)} · ${catLabel(t)}/${String(t.bucket || '—')} · ${String(t.status || '')}`);
    }
    if (metric !== 'count') lines.push(`Total (all ${rows.length}): ${metric === 'net' ? signedMoney(total) : money(total)}`);
    return lines.join('\n');
  }

  const grouped = new Map();
  for (const t of rows) {
    const key = reportKey(t, group) || '(none)';
    const row = grouped.get(key) || { key, value: 0, n: 0 };
    row.value += metric === 'count' ? 1 : reportValue(t, metric);
    if (metric !== 'count') row.n++;
    grouped.set(key, row);
  }
  const list = [...grouped.values()].sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, limit);
  const total = metric === 'count' ? rows.length : rows.reduce((sum, t) => sum + reportValue(t, metric), 0);
  const lines = [head + ` · ${rows.length} payment${rows.length === 1 ? '' : 's'}`];
  for (const item of list) {
    lines.push(metric === 'count'
      ? `${item.key} — ${item.value}`
      : `${item.key} — ${metric === 'net' ? signedMoney(item.value) : money(item.value)} (${item.n})`);
  }
  if (list.length < grouped.size) lines.push(`…and ${grouped.size - list.length} more`);
  lines.push(metric === 'count' ? `Total ${total}` : `Total ${metric === 'net' ? signedMoney(total) : money(total)}`);
  return lines.join('\n');
}
