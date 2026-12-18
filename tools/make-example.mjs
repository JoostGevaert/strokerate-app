// Turns a saved outing .parquet into the public example outing.
//
//   node tools/make-example.mjs strokerate-<start>.parquet site/public/example-outing.parquet [--crop-m 300]
//
// What it changes, so the example doesn't tell when or exactly where it was rowed:
// - Times start at 0: every timestamp is shifted so the first motion sample is
//   1970-01-01T00:00:00Z (Unix time 0), which reads as 0:00.0 from the start.
//   The GPS fix times (gps_fix_time) are moved onto the same clock as `time`,
//   which also removes any offset between the phone's clock and the GPS.
// - --crop-m N drops the GPS fixes within N metres of where the outing started
//   or ended (usually the club's landing stage). The motion data stays, so the
//   rate still shows there; split and speed show -- as when GPS is lost.
// - Outing info keeps only what the dashboard needs: id "example", start and
//   end on the new clock, strokes, distance, and the phone's OS (no full user agent).
// The output is written with the app's own writer, so it is the same format as the app's Save.
import { readFileSync, writeFileSync } from 'node:fs';
import { parquetOutingFiles, outingParquet } from '../site/js/parquet.js';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(name); return i < 0 ? dflt : args.splice(i, 2)[1]; };
const cropM = +opt('--crop-m', 0);
const [src, dst] = args;
if (!src || !dst) { console.error('usage: node tools/make-example.mjs in.parquet out.parquet [--crop-m metres]'); process.exit(1); }

const raw = readFileSync(src);
const ab = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
const files = await parquetOutingFiles({ name: src, arrayBuffer: async () => ab });
const [motionText, gpsText, metaText] = await Promise.all(files.map((f) => f.text()));
const meta = JSON.parse(metaText);

const table = (text) => { const [head, ...lines] = text.trim().split('\n'); return { head: head.split(','), rows: lines.map((l) => l.split(',')) }; };
const motion = table(motionText), gps = table(gpsText);
const mi = Object.fromEntries(motion.head.map((h, i) => [h, i]));
const gi = Object.fromEntries(gps.head.map((h, i) => [h, i]));

const t0 = [...motion.rows.map((r) => +r[mi.t_ms]), ...gps.rows.map((r) => +r[gi.recv_ms])].filter(Number.isFinite).reduce((a, b) => Math.min(a, b), Infinity);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
// GPS fix time minus arrival time on the phone's clock: ~0 normally, ~973 s on 16 Dec 2026
const fixOffset = median(gps.rows.map((r) => +r[gi.t_ms] - +r[gi.recv_ms]).filter(Number.isFinite));

const R = 6371008.8, rad = Math.PI / 180;
const dist = (a, b) => {
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const pos = (r) => [+r[gi.lat], +r[gi.lon]];
const fixes = gps.rows.filter((r) => r[gi.lat] !== '' && r[gi.lon] !== '');
const ends = fixes.length ? [pos(fixes[0]), pos(fixes[fixes.length - 1])] : [];

const ms = (x) => (x === '' ? '' : (+x).toFixed(1));
for (const r of motion.rows) r[mi.t_ms] = ms(+r[mi.t_ms] - t0);
let cropped = 0;
const gpsOut = [];
for (const r of gps.rows) {
  if (cropM > 0 && r[gi.lat] !== '' && ends.some((e) => dist(e, pos(r)) < cropM)) { cropped++; continue; }
  r[gi.t_ms] = (+r[gi.t_ms] - fixOffset - t0).toFixed(0);
  r[gi.recv_ms] = (+r[gi.recv_ms] - t0).toFixed(0);
  gpsOut.push(r);
}

const lastT = [...motion.rows.map((r) => +r[mi.t_ms]), ...gpsOut.map((r) => +r[gi.recv_ms])].filter(Number.isFinite).reduce((a, b) => Math.max(a, b), 0);
const phone = (meta.ua || '').match(/Android [\d.]+|iPhone OS [\d_]+/);
const exampleMeta = {
  id: 'example',
  startedAt: new Date(0).toISOString(),
  endedAt: new Date(Math.round(lastT)).toISOString(),
  ua: phone ? phone[0] : '',
  source: 'example',
  boat: '1x', // joost rowed it in a single
  strokes: meta.strokes,
  distance_m: meta.distance_m,
};
const csv = (t, rows) => [t.head.join(','), ...rows.map((r) => r.join(','))].join('\n') + '\n';
const buf = outingParquet({ motion: csv(motion, motion.rows), gps: csv(gps, gpsOut), meta: exampleMeta });
writeFileSync(dst, new Uint8Array(buf));
console.error(`${dst}: ${motion.rows.length} motion samples, ${gpsOut.length} GPS fixes (${cropped} cropped within ${cropM} m), ` +
  `GPS fix offset ${(fixOffset / 1000).toFixed(1)} s, ${(buf.byteLength / 1e6).toFixed(2)} MB`);
