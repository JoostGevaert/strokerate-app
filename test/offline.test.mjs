import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

// The app has to start with no network after a single visit, so the service worker's
// SHELL list needs every module the app imports, also the ones it loads later.
const site = new URL('../site/', import.meta.url);
// Only needed right after publishing, which needs the network anyway.
const ONLINE_ONLY = ['js/link-preview.js', 'js/png.js'];

function imports(file, seen = new Set()) {
  if (seen.has(file)) return seen;
  seen.add(file);
  const src = readFileSync(new URL(file, site), 'utf8');
  for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\bnew URL\(\s*)['"](\.[^'"]+\.js)['"]/g)) {
    imports(new URL(m[1], new URL(file, site)).href.slice(site.href.length), seen);
  }
  return seen;
}

const list = readFileSync(new URL('sw.js', site), 'utf8').match(/const SHELL = \[([\s\S]*?)\];/)[1];
const shell = [...list.matchAll(/'([^']+)'/g)].map((m) => m[1]);

test('the offline file list has every script and stylesheet the app needs', () => {
  const html = readFileSync(new URL('index.html', site), 'utf8');
  const tags = [...html.matchAll(/(?:<script[^>]* src|<link rel="stylesheet" href)="(?!https:)([^"]+)"/g)].map((m) => m[1]);
  assert.ok(tags.includes('js/app.js') && tags.includes('app.css'));
  const missing = [...new Set(tags.flatMap((f) => (f.endsWith('.js') ? [...imports(f)] : [f])))].filter((f) => !shell.includes(f) && !ONLINE_ONLY.includes(f));
  assert.deepEqual(missing, []);
});

test('every file in the offline file list exists', () => {
  assert.deepEqual(shell.filter((f) => !existsSync(new URL(f, site))), []); // one 404 and nothing is cached
});
