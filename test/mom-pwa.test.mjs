import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Static guards for the installable family view: mom.html is inline HTML/JS
// with no build step, so the page, manifest, service worker and Vercel config
// are checked as text/bytes instead of through a browser.
const html = readFileSync(new URL('../mom.html', import.meta.url), 'utf8');
const manifest = JSON.parse(readFileSync(new URL('../mom-manifest.json', import.meta.url), 'utf8'));
const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));

const pngSize = path => {
  const b = readFileSync(new URL(path, import.meta.url));
  assert.equal(b.subarray(1, 4).toString(), 'PNG', path + ' is not a PNG');
  return b.readUInt32BE(16) + 'x' + b.readUInt32BE(20);
};

test('mom.html links the family manifest and apple install metadata', () => {
  assert.match(html, /<link rel="manifest" href="mom-manifest\.json">/);
  assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes">/);
  assert.match(html, /<meta name="apple-mobile-web-app-status-bar-style" content="[^"]+">/);
  assert.match(html, /<meta name="apple-mobile-web-app-title" content="[^"]+">/);
  assert.match(html, /<link rel="apple-touch-icon" href="icon-180\.png[^"]*">/);
  assert.match(html, /<link rel="icon" type="image\/png" href="favicon\.png">/);
});

test('mom.html registers the root service worker exactly once', () => {
  const registrations = html.match(/navigator\.serviceWorker\.register\('sw\.js'\)/g) || [];
  assert.equal(registrations.length, 1);
  assert.match(html, /if \('serviceWorker' in navigator\) navigator\.serviceWorker\.register\('sw\.js'\)/);
});

test('mom.html has the header install button wired to beforeinstallprompt', () => {
  assert.match(html, /<button class="lock" id="install" type="button" hidden aria-label="Install app">/);
  assert.match(html, /beforeinstallprompt/);
  assert.match(html, /matchMedia\('\(display-mode: standalone\)'\)/);
  assert.match(html, /navigator\.standalone/);
  assert.match(html, /installEvent\.prompt\(\)/);
  assert.match(html, /addEventListener\('appinstalled'/);
  const click = html.match(/\$\('#install'\)\.addEventListener\('click', \(\) => \{([\s\S]*?)\n\}\);/)[1];
  assert.match(click, /\$\('#install'\)\.hidden = true;/);
});

test('mom.html shows a dismissible install hint only when not standalone', () => {
  assert.match(html, /<p class="hint" id="hint" hidden>/);
  assert.match(html, /Chrome ⋮ → Install app \/ Add to Home screen/);
  assert.match(html, /id="hint-x"/);
  assert.match(html, /if \(!standalone\(\) && !hintDismissed\) \$\('#hint'\)\.hidden = false;/);
  assert.match(html, /\$\('#hint-x'\)\.addEventListener\('click'/);
  assert.match(html, /localStorage\.setItem\('mom_install_hint'/);
});

test('mom.html gate offers opt-in stay-signed-in and Lock clears both stores', () => {
  assert.match(html, /<input id="stay" type="checkbox">/);
  assert.match(html, /Stay signed in on this phone/);
  const remember = html.match(/function remember\(\) \{([\s\S]*?)\n\}/)[1];
  assert.match(remember, /sessionStorage\.setItem\('mom_pw', pw\);/);
  assert.match(remember, /if \(\$\('#stay'\)\.checked\) localStorage\.setItem\('mom_pw_persist', pw\);/);
  assert.match(remember, /else localStorage\.removeItem\('mom_pw_persist'\);/);
  const lock = html.match(/function lock\(\) \{([\s\S]*?)\n\}/)[1];
  assert.match(lock, /sessionStorage\.removeItem\('mom_pw'\);/);
  assert.match(lock, /localStorage\.removeItem\('mom_pw_persist'\);/);
  assert.match(lock, /\$\('#stay'\)\.checked = false;/);
  // localStorage wins on load, sessionStorage is the fallback
  assert.match(html, /localStorage\.getItem\('mom_pw_persist'\) \|\| sessionStorage\.getItem\('mom_pw'\)/);
});

test('mom.html keeps the password gate API contract unchanged', () => {
  assert.match(html, /const body = \{ action: 'mom', password \};/);
  assert.match(html, /fetch\('api\/exec', \{ method: 'POST', headers: \{ 'content-type': 'application\/json' \}, body: JSON\.stringify\(body\) \}\)/);
});

test('mom-manifest.json describes the standalone family app', () => {
  assert.equal(manifest.id, './mom.html');
  assert.equal(manifest.name, 'Family Finance');
  assert.equal(manifest.short_name, 'Family');
  assert.equal(manifest.scope, './');
  assert.equal(manifest.start_url, './mom.html');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#f5f2e9');
  assert.equal(manifest.theme_color, '#14654c');
  assert.ok(typeof manifest.description === 'string' && manifest.description.length > 10);
  const start = new URL(manifest.start_url, 'https://example.test/');
  const scope = new URL(manifest.scope, 'https://example.test/');
  assert.ok(start.href.startsWith(scope.href), 'start_url must be inside scope');
});

test('mom-manifest.json declares the three required icon purposes', () => {
  assert.deepEqual(manifest.icons, [
    { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }
  ]);
  for (const icon of manifest.icons) {
    assert.equal(pngSize('../' + icon.src), icon.sizes, icon.src);
  }
  assert.equal(pngSize('../icon-180.png'), '180x180');
});

test('sw.js bumps the cache and precaches the family view', () => {
  assert.match(sw, /const CACHE = 'finance-v33';/);
  for (const path of ['./mom.html', './mom-manifest.json']) {
    assert.ok(sw.includes("'" + path + "'"), path + ' missing from precache');
  }
  for (const path of ['./', './index.html', './import.html', './manifest.json', './favicon.png', './icon-180.png', './icon-192.png', './icon-512.png', './icon-maskable-512.png']) {
    assert.ok(sw.includes("'" + path + "'"), path + ' dropped from precache');
  }
  assert.match(sw, /self\.addEventListener\('install'/);
  assert.match(sw, /self\.addEventListener\('activate'/);
  assert.match(sw, /self\.addEventListener\('fetch'/);
  assert.match(sw, /path\.startsWith\('\/api\/'\)/);
});

test('vercel.json adds the /mom rewrite without dropping functions or crons', () => {
  assert.deepEqual(vercel.functions, { 'api/*.js': { maxDuration: 60 } });
  assert.deepEqual(vercel.crons, [
    { path: '/api/maintenance', schedule: '30 1 * * *' },
    { path: '/api/digest', schedule: '30 3 * * *' },
    { path: '/api/backup', schedule: '30 20 * * *' }
  ]);
  assert.deepEqual(vercel.rewrites, [{ source: '/mom', destination: '/mom.html' }]);
});
