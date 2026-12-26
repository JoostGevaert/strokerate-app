// Strokes count only while the boat moves (site/js/moving.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MovingGate, keepMoving, HOLD } from '../site/js/moving.js';
import { SpeedTracker } from '../site/js/speed.js';

// GPS fixes once a second going east at speed(t) m/s, t in s.
function fixes(from, to, speed) {
  const out = []; let lon = 4.5;
  for (let t = from; t <= to; t++) {
    const v = speed(t);
    out.push({ t: t * 1000, lat: 52, lon, accuracy: 4, speed: v });
    lon += v / (6371008.8 * Math.cos(52 * Math.PI / 180)) * 180 / Math.PI;
  }
  return out;
}
// The strokes that count, fed live: strokes (s) found 1 s after their catch, fixes as they come.
function live(strokes, fx) {
  const tracker = new SpeedTracker(), gate = new MovingGate(tracker);
  const ev = [...fx.map((f) => ({ t: f.t, f })), ...strokes.map((s) => ({ t: s * 1000 + 1000, s: s * 1000 }))].sort((a, b) => a.t - b.t || (a.f ? -1 : 1));
  const counted = [];
  for (const e of ev) {
    if (e.f) { tracker.push(e.f); counted.push(...gate.check(e.t)); } else counted.push(...gate.stroke(e.s, e.t));
  }
  return counted.map((t) => t / 1000);
}
const run = (strokes) => ({ strokes: Float64Array.from(strokes, (s) => s * 1000), found: Float64Array.from(strokes, (s) => s * 1000 + 1000), rates: new Float32Array(strokes.length), maxGap: 6, rateStrokes: 3 });

test('turning the boat: strokes while it hardly moves don\'t count', () => {
  const fx = fixes(0, 60, () => 0.4);
  assert.deepEqual(live([10, 14, 18, 22], fx), []);
  assert.equal(keepMoving(run([10, 14, 18, 22]), fx).strokes.length, 0);
});

test('a piece from standstill: its first strokes count once the boat gets going', () => {
  const fx = fixes(0, 60, (t) => (t < 22 ? 0.2 : 3));
  const strokes = [20, 22.5, 25, 27.5, 30];
  assert.deepEqual(live(strokes, fx), strokes);
  assert.deepEqual([...keepMoving(run(strokes), fx).strokes].map((t) => t / 1000), strokes);
});

test(`a stroke that waits more than ${HOLD / 1000} s for the boat to move is dropped`, () => {
  const fx = fixes(0, 60, (t) => (t < 30 ? 0.2 : 3));
  assert.deepEqual(live([20, 31, 33.5], fx), [31, 33.5]);
});

test('without GPS strokes count as they come', () => {
  assert.deepEqual(live([10, 12.5, 15], []), [10, 12.5, 15]);
  const fx = fixes(0, 5, () => 0.2); // the last fix is long gone by the strokes
  assert.deepEqual(live([20, 22.5, 25], fx), [20, 22.5, 25]);
});

test('the rate is worked out from the strokes that count', () => {
  const fx = fixes(0, 60, (t) => (t < 20 ? 0.2 : 3));
  const k = keepMoving(run([5, 9, 13, 21, 24, 27]), fx);
  assert.deepEqual([...k.strokes].map((t) => t / 1000), [21, 24, 27]);
  assert.equal(Math.round(k.rates[2]), 20);
});
