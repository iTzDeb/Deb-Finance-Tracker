import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Guards for the security headers and installable-PWA polish. The pages are
// inline HTML/JS with no build step and no external resources, so a strict
// self-only CSP must keep working.
const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

const headersFor = source => Object.fromEntries(
  (vercel.headers.find(h => h.source === source)?.headers || []).map(h => [h.key, h.value])
);

test('vercel sends security headers on every route', () => {
  const h = headersFor('/(.*)');
  assert.match(h['Content-Security-Policy'], /default-src 'self'/);
  assert.match(h['Content-Security-Policy'], /frame-ancestors 'none'/);
  assert.match(h['Content-Security-Policy'], /object-src 'none'/);
  assert.equal(h['X-Content-Type-Options'], 'nosniff');
  assert.equal(h['X-Frame-Options'], 'DENY');
  assert.equal(h['Referrer-Policy'], 'no-referrer');
  assert.match(h['Strict-Transport-Security'], /max-age=31536000/);
});

test('api responses are never cached', () => {
  assert.equal(headersFor('/api/(.*)')['Cache-Control'], 'no-store');
});

test('manifest offers shortcuts into each view and import', () => {
  assert.deepEqual(manifest.shortcuts.map(s => s.url),
    ['./?tab=pending', './?tab=month', './?tab=history', './import.html']);
  assert.equal(manifest.display, 'standalone');
});

test('index.html honours the shortcut tab parameter and iOS install metadata', () => {
  assert.match(html, /URLSearchParams\(location\.search\)\.get\('tab'\)/);
  assert.match(html, /<meta name="mobile-web-app-capable" content="yes">/);
  assert.match(html, /<link rel="apple-touch-icon" sizes="180x180" href="icon-180\.png/);
});
