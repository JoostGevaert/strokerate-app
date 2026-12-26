import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpeedTracker, LiveSpeed, SLOWEST, haversine, splitSeconds, avgSplitSeconds } from '../site/js/speed.js';
import { split, clock } from '../site/js/format.js';
import { replaySpeed } from '../site/js/outing.js';
import { MIN_SPEED } from '../site/js/moving.js';

const at = (m) => ({ lat: 52 + m / 111195, lon: 4.9 });  // m metres north

test('haversine: 1000 m north', () => {
  assert.ok(Math.abs(haversine(at(0), at(1000)) - 1000) < 1);
});

test('5 s average speed, distance and split', () => {
  const s = new SpeedTracker(); s.counting = true;
  for (let i = 0; i <= 60; i++) s.push({ t: i * 1000, ...at(i * 4), accuracy: 5, speed: null });
  assert.ok(Math.abs(s.speed(60000) - 4) < 0.01);
  assert.ok(Math.abs(s.distance - 240) < 1);
  assert.equal(split(splitSeconds(4)), '2:05.0');
});

test('uses the GPS speed when given', () => {
  const s = new SpeedTracker();
  for (let i = 0; i <= 10; i++) s.push({ t: i * 1000, ...at(i * 4), accuracy: 5, speed: 4.5 });
  assert.equal(s.speed(10000), 4.5);
});

test('speed is unknown after 5 s without a fix, and distance pauses', () => {
  const s = new SpeedTracker(); s.counting = true;
  for (let i = 0; i <= 10; i++) s.push({ t: i * 1000, ...at(i * 4), accuracy: 5, speed: 4 });
  assert.equal(s.speed(16000), null);
  s.push({ t: 30000, ...at(200), accuracy: 5, speed: 4 });
  assert.ok(Math.abs(s.distance - 40) < 1, `distance ${s.distance}`);
});

test('inaccurate fixes are ignored', () => {
  const s = new SpeedTracker(); s.counting = true;
  s.push({ t: 0, ...at(0), accuracy: 5, speed: 4 });
  s.push({ t: 1000, ...at(300), accuracy: 80, speed: 300 });
  s.push({ t: 2000, ...at(8), accuracy: 5, speed: 4 });
  assert.ok(Math.abs(s.distance - 8) < 1);
});

test('formats', () => {
  assert.equal(split(null), '-:--.-');
  assert.equal(split(119.96), '2:00.0');
  assert.equal(clock(3725), '1:02:05');
  assert.equal(clock(65), '1:05');
});

test('average split over the outing', () => {
  assert.equal(split(avgSplitSeconds(250, 1000)), '2:05.0');
  assert.equal(avgSplitSeconds(5, 8), null);
  assert.equal(avgSplitSeconds(0, 0), null);
});

test('the average split counts only time and distance while moving at 1.5 m/s or more', () => {
  const tr = new SpeedTracker(); tr.counting = true;
  // one fix a second going north: 60 s at 4 m/s, 120 s drifting at 0.5 m/s, 60 s at 4 m/s
  const m = 1 / 111195; // degrees of latitude per metre
  let y = 0;
  for (let t = 0; t <= 240; t++) {
    const v = t <= 60 || t > 180 ? 4 : 0.5;
    if (t) y += v;
    tr.push({ t: t * 1000, lat: 52 + y * m, lon: 5, accuracy: 3, speed: v });
  }
  // 120 s at 4 m/s, plus the one step into the rest and the one out of it (both average 2.25 m/s)
  assert.equal(tr.rowSec, 121);
  assert.ok(Math.abs(tr.distance - 540) < 1);
  assert.ok(Math.abs(tr.rowDist - 480.5) < 1);
  assert.equal(split(avgSplitSeconds(tr.rowSec, tr.rowDist)), '2:05.9', 'the rest and the drift are left out');
});

test('while rowing, the speed is the average over whole strokes', async () => {
  const { strokeSpeed } = await import('../site/js/speed.js');
  const s = new SpeedTracker();
  // the boat surges every 3 s stroke: 3.0, 4.5, 3.6 m/s, one fix a second
  const v = [3.0, 4.5, 3.6];
  for (let i = 0; i <= 30; i++) s.push({ t: i * 1000, ...at(i * 3.7), accuracy: 5, speed: v[i % 3] });
  const catches = [18500, 21500, 24500, 27500]; // 3 strokes
  for (const now of [28000, 29000, 30000]) assert.ok(Math.abs(strokeSpeed(s, catches, now) - 3.7) < 1e-9);
  // one stroke so far: the plain time average
  assert.equal(strokeSpeed(s, [27500], 30000), s.speed(30000));
  // stopped rowing more than 6 s ago: the plain time average too
  assert.equal(strokeSpeed(s, catches, 34000), s.speed(34000));
});

test('average split while rowing from a recorded gps.csv', async () => {
  const { readFileSync } = await import('node:fs');
  const { parquetOutingFiles } = await import('../site/js/parquet.js');
  const { avgSplitFromGps } = await import('../site/js/speed.js');
  const b = readFileSync(new URL('../site/public/example-outing.parquet', import.meta.url));
  const [, g] = await parquetOutingFiles({ name: 'x.parquet', arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) });
  assert.equal(split(avgSplitFromGps(await g.text())), '2:35.1', 'the same as /dash shows for it');
  assert.equal(avgSplitFromGps('t_ms,lat,lon\n'), null);
  assert.equal(avgSplitFromGps(''), null);
});

// Fixes once a second going north at speed(t) m/s, t in s; null: no fix.
function track(to, speed) {
  const out = []; let y = 0;
  for (let t = 0; t <= to; t++) { const v = speed(t); if (v === null) continue; y += v; out.push({ t: t * 1000, ...at(y), accuracy: 5, speed: v }); }
  return out;
}
// Whether the live split shows, per second, with strokes caught at these seconds.
function showing(fixes, strokes, to) {
  const tr = new SpeedTracker(), live = new LiveSpeed(tr), out = [];
  for (let t = 0; t <= to; t++) {
    for (const f of fixes) if (f.t === t * 1000) tr.push(f);
    out.push(live.at(strokes.filter((s) => s <= t).slice(-4).map((s) => s * 1000), t * 1000) !== null);
  }
  return out;
}
const seconds = (shown) => shown.flatMap((on, t) => (on ? [t] : []));

test('no split before the first stroke, however the GPS jumps', () => {
  const fx = track(20, (t) => [0, 0.9, 1.3, 1.97, 1.4][t] ?? 0); // a phone on a table while its GPS settles
  assert.deepEqual(seconds(showing(fx, [], 20)), []);
});

test('the split stays while the boat glides, and after a rest comes back with the next stroke', () => {
  const fx = track(100, (t) => (t < 30 ? 3 : t < 50 ? 0.1 : t < 60 ? 1.5 : t < 70 ? 0.1 : 3));
  const on = showing(fx, [5, 8, 11, 14, 17, 20, 75, 78, 81], 100);
  assert.equal(on.indexOf(true), 5);
  assert.ok(on.slice(5, 30).every(Boolean), 'no stroke for 10 s, still going 3 m/s');
  assert.ok(!on.slice(45, 75).some(Boolean), 'drifting at 1.5 m/s without strokes');
  assert.ok(on.slice(75).every(Boolean));
});

test('after GPS was lost the split comes back at once while rowing, else with the next stroke', () => {
  const fx = track(60, (t) => (t > 20 && t < 40 ? null : 3));
  const rowing = Array.from({ length: 20 }, (_, i) => 2 + i * 3);
  assert.equal(showing(fx, rowing, 60)[30], false);
  assert.equal(showing(fx, rowing, 60)[40], true);
  const drifting = showing(fx, [2, 5, 8, 11, 14, 50, 53], 60);
  assert.deepEqual([drifting[40], drifting[49], drifting[50]], [false, false, true]);
});

test('/dash replays the split as the app shows it', () => {
  const r = replaySpeed(track(30, () => 3), 0, 30000, 1000, [10000, 12500]);
  assert.ok(Number.isNaN(r.speed[9]));
  assert.equal(r.speed[10], 3);
});

test('no live split below the speed from which strokes count, also without motion data', () => {
  assert.equal(SLOWEST, MIN_SPEED);
  const at0 = (v, motion) => { const tr = new SpeedTracker(); for (const f of track(10, () => v)) tr.push(f); return new LiveSpeed(tr).at(motion ? [9000] : [], 10000, 6000, motion); };
  assert.equal(at0(0.9, true), null);
  assert.equal(at0(1.25, true), 1.25);
  assert.equal(at0(0.9, false), null);
  assert.equal(at0(1.25, false), 1.25);
});
