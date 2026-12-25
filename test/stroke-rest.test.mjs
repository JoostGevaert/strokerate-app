// The catch detector after a rest, on two excerpts of the 20 Dec 2026 eight
// (see test/fixtures/README.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { StrokeDetector } from '../site/js/stroke-detector.js';

const dir = new URL('./fixtures/', import.meta.url);

// Catch times (s) the detector counts on an excerpt.
function catches(name, { linear = true } = {}) {
  const lines = gunzipSync(readFileSync(new URL(name + '.csv.gz', dir))).toString().trim().split('\n').slice(1);
  const d = new StrokeDetector();
  const out = [];
  for (const l of lines) {
    const [t, lx, ly, lz, ax, ay, az] = l.split(',').map(Number);
    const hit = d.push(linear ? { t, ax, ay, az, lx, ly, lz } : { t, ax, ay, az });
    if (hit !== null) out.push(...d.added.map((c) => c / 1000));
  }
  return out;
}
const between = (cs, a, b) => cs.filter((c) => c >= a && c < b);

test('after a 100 s rest the strokes count from the first one, not after the direction is voted again', () => {
  // rowing until 37 s, drifting, then 35 strokes from 138 s to 240 s
  const cs = catches('2026-12-20-rest-then-row');
  const after = between(cs, 100, 240);
  assert.ok(after[0] < 141, `first stroke after the rest at ${after[0]?.toFixed(1)} s`);
  assert.ok(after.length >= 33, `${after.length} strokes after the rest`);
});

test('the first strokes of a piece count, though they pitch the boat (and the phone) briefly', () => {
  // rowing until 46 s, a 105 s rest, then the piece starts with a catch at about 152.5 s
  const cs = catches('2026-12-20-piece-start');
  const after = between(cs, 100, 180);
  assert.ok(after[0] < 154, `first stroke of the piece at ${after[0]?.toFixed(1)} s`);
  assert.ok(after.length >= 8, `${after.length} strokes in the piece's first 28 s`);
});
