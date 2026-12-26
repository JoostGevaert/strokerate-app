// Share > strokerate.app (Android): the manifest's share_target must post to the
// address sw.js catches, with the field name it reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const manifest = JSON.parse(readFileSync(new URL('../site/manifest.webmanifest', import.meta.url)));
const sw = readFileSync(new URL('../site/sw.js', import.meta.url), 'utf8');

test('share_target posts files where the service worker takes them', () => {
  const st = manifest.share_target;
  assert.equal(st.method, 'POST');
  assert.equal(st.enctype, 'multipart/form-data');
  assert.match(sw, new RegExp(`SHARE_ACTION = '${st.action.replace(/[?]/g, '\\?')}'`));
  const [files] = st.params.files;
  assert.match(sw, new RegExp(`getAll\\('${files.name}'\\)`));
  // Android doesn't know .parquet, so it shares such files as octet-stream
  assert.ok(files.accept.includes('application/octet-stream'));
});
