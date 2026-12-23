// Last import / capture times per source (owner request, 23 Dec 2026).
// Derived from Transactions: last logged row per source = last import,
// latest transaction date = coverage end. No extra state to drift.

export const IMPORT_SOURCES = [
  ['Import-Paytm', 'Paytm'],
  ['Import-GPay', 'Google Pay'],
  ['Import-Kotak', 'Kotak statement'],
  ['Import-BOI', 'Bank of India statement'],
  ['Import-Mother SBI current', 'SBI statement (mother)'],
  ['Gmail-SBI', 'SBI email'],
  ['Gmail-Kotak', 'Kotak email'],
  ['SMS-BOI', 'BOI SMS'],
  ['SMS-Kotak', 'Kotak SMS'],
  ['SMS-SBI', 'SBI SMS (mother)']
];

export function lastImports(txns, { today = new Date() } = {}) {
  const bySource = new Map();
  for (const t of txns || []) {
    if (!t.source) continue;
    if (!bySource.has(t.source)) bySource.set(t.source, { rows: 0, lastLogged: '', latestTxn: '' });
    const s = bySource.get(t.source);
    s.rows++;
    if ((t.loggedAt || '') > s.lastLogged) s.lastLogged = t.loggedAt;
    if ((t.date || '') > s.latestTxn) s.latestTxn = t.date;
  }
  const todayStr = today.toISOString().slice(0, 10);
  return IMPORT_SOURCES.map(([source, label]) => {
    const s = bySource.get(source) || { rows: 0, lastLogged: '', latestTxn: '' };
    const daysStale = s.latestTxn
      ? Math.round((Date.parse(todayStr) - Date.parse(s.latestTxn)) / 86400000) : null;
    return { source, label, ...s, daysStale };
  });
}

export function formatLastImports(list) {
  return list.map(s => s.rows
    ? `${s.label}: last ${s.lastLogged.slice(0, 10)}, covers to ${s.latestTxn} (${s.rows} rows${s.daysStale > 14 ? `, ⚠️ ${s.daysStale}d stale` : ''})`
    : `${s.label}: never`).join('\n');
}
