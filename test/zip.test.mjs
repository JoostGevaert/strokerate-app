import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zip, unzip, crc32 } from '../site/js/zip.js';

test('crc32 matches the known check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('zip holds the files and unzips to the same bytes', async () => {
  const rows = Array.from({ length: 50000 }, (_, i) => `${i},16.7,0.01,-0.02,9.81,0.1,0.2,0.3,1,2,3`);
  const csv = new File(['t_ms,ax\n', rows.join('\n'), '\n'], 'motion.csv');
  const json = new File(['{"a":1}\n'], 'session.json');
  const out = await zip([csv, json]);
  assert.ok(out.size < csv.size / 2, 'compressed');
  const dir = mkdtempSync(join(tmpdir(), 'zip-'));
  writeFileSync(join(dir, 'a.zip'), Buffer.from(await out.arrayBuffer()));
  try { execFileSync('unzip', ['-q', join(dir, 'a.zip'), '-d', dir]); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
  assert.equal(readFileSync(join(dir, 'motion.csv'), 'utf8'), await csv.text());
  assert.equal(readFileSync(join(dir, 'session.json'), 'utf8'), '{"a":1}\n');
});

test('unzip reads back what zip wrote', async () => {
  const csv = new File(['t_ms,ax\n', Array.from({ length: 2000 }, (_, i) => `${i},0.1`).join('\n')], 'motion.csv');
  const tiny = new File(['{}'], 'session.json'); // too small to compress: stored
  const files = await unzip(await zip([csv, tiny]));
  assert.deepEqual(files.map((f) => f.name), ['motion.csv', 'session.json']);
  assert.equal(await files[0].blob.text(), await csv.text());
  assert.equal(await files[1].blob.text(), '{}');
});

test('unzip rejects a file that is not a zip', async () => {
  await assert.rejects(unzip(new Blob(['hello, this is not a zip file at all'])), /Not a zip/);
});
