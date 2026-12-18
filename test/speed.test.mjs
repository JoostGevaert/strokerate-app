import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SpeedTracker, haversine, splitSeconds, avgSplitSeconds } from '../site/js/speed.js';
import { split, clock } from '../site/js/format.js';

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
