import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anonymize, anonymityProblems, anonymizedParquetFile, openDataProblems } from '../site/js/anonymize.js';
import { outingParquet, parquetOutingFiles } from '../site/js/parquet.js';
import { parquetMetadata } from '../site/vendor/hyparquet/hyparquet.js';
import { readFiles } from '../site/dash/outing.js';

const T0 = Date.parse('2026-12-16T10:00:00Z');
const MOTION_HEAD = 't_ms,interval_ms,ax,ay,az,gx,gy,gz,rot_alpha,rot_beta,rot_gamma';
const GPS_HEAD = 't_ms,recv_ms,lat,lon,accuracy_m,altitude_m,altitude_accuracy_m,speed_mps,heading_deg';
const motion = MOTION_HEAD + '\n' + Array.from({ length: 900 }, (_, i) => `${(T0 + i * 16.7).toFixed(1)},16.7,0.1,0.2,0.3,-4.3,7.2,6.1,1,2,3`).join('\n') + '\n';
// a curved track at 60° N, with the GPS clock 16 minutes ahead of the phone's
const track = Array.from({ length: 15 }, (_, i) => [60 + 0.001 * Math.sin(i / 3), 10 + 0.003 * i]);
const gps = GPS_HEAD + '\n' + track.map(([lat, lon], i) => `${T0 + 960000 + i * 1000},${T0 + i * 1000 + 5},${lat},${lon},4,12.5,3,3.9,45`).join('\n') + '\n';
const meta = { id: '2026-12-16T10:00:00.000Z', startedAt: '2026-12-16T10:00:00.000Z', ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)', strokes: 7, distance_m: 300, motion: 900 };

const R = 6371008.8, rad = Math.PI / 180;
const dist = (a, b) => {
  const dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const rows = (text) => text.trim().split('\n').slice(1).map((l) => l.split(','));

test('the track starts at Null Island with its shape and size kept', () => {
  const g = rows(anonymize({ motion, gps, meta }).gps);
  const pos = g.map((r) => [+r[2], +r[3]]);
  assert.deepEqual(pos[0], [0, 0]);
  for (let i = 1; i < pos.length; i++) {
    const before = dist(track[i - 1], track[i]), after = dist(pos[i - 1], pos[i]);
    assert.ok(Math.abs(after - before) / before < 0.002, `leg ${i}: ${before} m became ${after} m`);
  }
  assert.ok(Math.abs(dist(pos[0], pos[14]) - dist(track[0], track[14])) < 1);
  assert.ok(g.every((r) => r[5] === '' && r[6] === ''), 'altitude is dropped');
});

test('times start at 1 Jan 1970 and the GPS clock lines up with the motion clock', () => {
  const a = anonymize({ motion, gps, meta });
  assert.equal(+rows(a.motion)[0][0], 0);
  const g = rows(a.gps);
  assert.equal(+g[0][1], 5);   // recv_ms
  assert.equal(+g[0][0], 5);   // fix time: the 960 s offset is removed
  assert.equal(+g[3][0], 3005);
});

test('outing info keeps only start, end, distance, moving time and the phone type', () => {
  const { meta: m } = anonymize({ motion, gps, meta });
  assert.deepEqual(m, { id: 'anonymized', startedAt: '1970-01-01T00:00:00.000Z', endedAt: new Date(Math.round(899 * 16.7)).toISOString(), ua: 'iOS', source: 'anonymized', distance_m: 300, moving_s: 14 });
});

test('anonymityProblems passes an anonymized file and names what is wrong with a full one', () => {
  assert.deepEqual(anonymityProblems(parquetMetadata(outingParquet(anonymize({ motion, gps, meta })))), []);
  const bad = anonymityProblems(parquetMetadata(outingParquet({ motion, gps, meta })));
  for (const p of ['not marked anonymized', 'time is not near 1 Jan 1970', 'gps_fix_time is not near 1 Jan 1970', 'lat is not near Null Island', 'lon is not near Null Island', 'altitude_m is not empty', 'geo bbox is not near Null Island', 'outing info names the phone']) {
    assert.ok(bad.includes(p), p + ' in ' + bad.join('; '));
  }
});

test('the anonymized .parquet opens in the dashboard like any outing', async () => {
  const files = [{ name: 'x-motion.csv', text: async () => motion }, { name: 'x-gps.csv', text: async () => gps }, { name: 'x-outing.json', text: async () => JSON.stringify(meta) }];
  const f = await anonymizedParquetFile(files);
  assert.match(f.name, /_anonymized_outing\.parquet$/);
  const sess = await readFiles(await parquetOutingFiles(f));
  assert.equal(sess.motion.n, 900);
  assert.equal(sess.gps.length, 15);
  assert.equal(sess.meta.id, 'anonymized');
  assert.equal(sess.motion.t[0], 0);
});

test('the boat is kept when it is a known one, and the check refuses unknown boats', async () => {
  assert.equal(anonymize({ motion, gps, meta: { ...meta, boat: '4x+' } }).meta.boat, '4x+');
  assert.equal(anonymize({ motion, gps, meta: { ...meta, boat: 'yacht' } }).meta.boat, undefined);
  const file = await anonymizedParquetFile([
    { name: 'a-motion.csv', text: async () => motion }, { name: 'a-gps.csv', text: async () => gps },
    { name: 'a-outing.json', text: async () => JSON.stringify({ ...meta, boat: '1x' }) },
  ]);
  const md = parquetMetadata(await file.arrayBuffer());
  assert.deepEqual(anonymityProblems(md), []);
  const kv = md.key_value_metadata.find((x) => x.key === 'strokerate');
  const info = JSON.parse(kv.value);
  assert.equal(info.outing.boat, '1x');
  info.outing.boat = 'yacht'; kv.value = JSON.stringify(info);
  assert.ok(anonymityProblems(md).includes('unknown boat'));
});

test('open data takes rowing, not jetty taps or car rides', () => {
  const ok = { distance_m: 8000, sec: 3600, moving_s: 2400, strokes: 700 };
  assert.deepEqual(openDataProblems(ok), []);
  assert.deepEqual(openDataProblems({ ...ok, distance_m: 300 }), ['shorter than 500 m']);
  assert.deepEqual(openDataProblems({ ...ok, sec: 120 }), ['shorter than 3 minutes']);
  assert.deepEqual(openDataProblems({ ...ok, strokes: 5 }), ['fewer than 20 strokes']);
  // 30 km in an hour with 40 minutes moving: 12.5 m/s, a car
  assert.deepEqual(openDataProblems({ ...ok, distance_m: 30000 }), ['faster on average than any rowing boat']);
  // a long rest doesn't hide it: the average counts only the time moving
  assert.deepEqual(openDataProblems({ distance_m: 20000, sec: 7200, moving_s: 2000, strokes: 100 }), ['faster on average than any rowing boat']);
  // the Worker passes the boat; open data needs one
  assert.deepEqual(openDataProblems({ ...ok, boat: null }), ['no boat class']);
  assert.deepEqual(openDataProblems({ ...ok, boat: '1x' }), []);
});
