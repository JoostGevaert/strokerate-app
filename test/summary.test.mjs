import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { STROKE_DETECTOR } from '../site/js/stroke-detector.js';
import { outingSummary } from '../site/js/summary.js';
import { parquetOutingFiles } from '../site/js/parquet.js';

// Every change to the stroke detector (stroke-detector.js, stroke-rate.js or moving.js) needs a new STROKE_DETECTOR version, so stroke
// counts saved in files can be traced back to the detector that made them.
// When this fails: bump STROKE_DETECTOR in site/js/stroke-detector.js, then put the new
// version and the fingerprint the failure shows here.
// A change that gives exactly the same strokes and rates (a speedup, say) may keep its
// version: add its fingerprint to that version's list.
const KNOWN = {
  '1.0': ['24357a5b19f17299', '039b8ccfa790420e' /* about 4x faster, same results */],
  '1.1': ['e724f411c144b6cc'], // axis kept through rests, short tilts at a piece's start count
  '1.2': ['664a11766b08a41a', 'a8fc3e79feb885b4' /* shorter comments */, 'b741964e908d828f' /* settings as PARAMETERS */, 'ba0e32e38c488938' /* help text */, 'e28513abd6c23ccb' /* help text */, '8e090996c2298998' /* help text */, '6e548017cf3cd85a' /* help text */, '7c132f7a44e9270e' /* files renamed */, '1eae28b45d63cb9d' /* split hidden before the first stroke, same strokes */], // strokes count only while the boat moves (moving.js)
};
test('the stroke detector has a version for its current code', () => {
  // stroke-rate.js and moving.js are part of the stroke detector: they decide which catches count and the spm in the files.
  const src = ['stroke-detector.js', 'stroke-rate.js', 'moving.js'].map((f) => readFileSync(new URL('../site/js/' + f, import.meta.url), 'utf8')).join('\n');
  const print = createHash('sha256').update(src.split('\n').filter((l) => !l.startsWith('export const STROKE_DETECTOR = ')).join('\n')).digest('hex').slice(0, 16);
  assert.ok(KNOWN[STROKE_DETECTOR]?.includes(print), 'stroke-detector.js or stroke-rate.js changed: bump STROKE_DETECTOR (now ' + STROKE_DETECTOR + ') and record ' + print + ', or, with exactly the same results, add it to the list');
});

test('the example outing summary is what /dash shows', async () => {
  const b = readFileSync(new URL('../site/public/example-outing.parquet', import.meta.url));
  const [m, g] = await parquetOutingFiles({ name: 'x.parquet', arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) });
  const s = await outingSummary({ motion: await m.text(), gps: await g.text() });
  assert.deepEqual(s, { distance_m: 11875, duration_s: 4270.1, split_s_per_500m: 155.1, strokes: 1168, rate_spm: 20.2, m_per_stroke: 10.17, stroke_detector: STROKE_DETECTOR });
});

test('the summary is kept in the full and the anonymized .parquet', async () => {
  const { anonymizedParquetFile } = await import('../site/js/anonymize.js');
  const b = readFileSync(new URL('../site/public/example-outing.parquet', import.meta.url));
  const file = { name: 'x.parquet', arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
  const info = async (f) => JSON.parse(await (await parquetOutingFiles(f))[2].text());
  const full = await info(file);
  // saved with the file by the detector of the day (1.0), and kept as it was
  assert.equal(full.summary.strokes, 1188);
  assert.equal(full.summary.stroke_detector, '1.0');
  // writing a file counts afresh, so the anonymized copy has today's numbers, the same as the outing's own
  const [m, g] = await parquetOutingFiles(file);
  const now = await outingSummary({ motion: await m.text(), gps: await g.text() });
  const anon = await info(await anonymizedParquetFile(await parquetOutingFiles(file)));
  assert.deepEqual(anon.summary, now);
});
