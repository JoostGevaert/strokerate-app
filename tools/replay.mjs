// Replay a recorded outing through the stroke detector.
//
//   node tools/replay.mjs strokerate-<start>.parquet > strokes.csv
//
// Reads a saved outing .parquet, or a motion.csv (from an older zip or a test
// fixture, gzipped or not), and writes one row per counted stroke: seconds from the start and the
// rate the display would show. Pass --no-linear to ignore the browser's
// gravity-free acceleration, as on phones that don't give it.
// Handy with DuckDB: SELECT round(t_s / 60) AS minute, count(*) AS strokes,
// round(median(rate_spm), 1) AS rate FROM 'strokes.csv' GROUP BY ALL ORDER BY 1;
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { StrokeDetector } from '../site/js/stroke-detector.js';
import { parquetOutingFiles } from '../site/js/parquet.js';

const file = process.argv.find((a, i) => i > 1 && !a.startsWith('--'));
if (!file) { console.error('usage: node tools/replay.mjs outing.parquet|motion.csv [--no-linear]'); process.exit(1); }
const linear = !process.argv.includes('--no-linear');
let raw = readFileSync(file);
if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
let text = raw.toString();
if (/\.parquet$/i.test(file)) {
  const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  text = await (await parquetOutingFiles({ name: file, arrayBuffer: async () => ab }))[0].text();
}
const [head, ...lines] = text.trim().split('\n');
const col = Object.fromEntries(head.split(',').map((h, i) => [h, i]));

const d = new StrokeDetector();
let t0 = null;
const out = ['t_s,rate_spm'];
for (const line of lines) {
  const c = line.split(',');
  const t = +c[col.t_ms];
  if (t0 === null) t0 = t;
  if (c[col.gx] === '') continue;
  const s = { t, ax: +c[col.gx], ay: +c[col.gy], az: +c[col.gz] };
  if (linear && c[col.ax] !== '') Object.assign(s, { lx: +c[col.ax], ly: +c[col.ay], lz: +c[col.az] });
  const hit = d.push(s);
  if (hit !== null) for (const h of d.added) out.push(`${((h - t0) / 1000).toFixed(2)},${h === hit ? d.rate(t)?.toFixed(1) ?? '' : ''}`);
}
console.log(out.join('\n'));
console.error(`${d.count} strokes`);
