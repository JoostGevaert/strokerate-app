// The catch detector on real recordings (see test/fixtures/README.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { CatchDetector, DEFAULTS } from '../site/js/stroke-catch.js';
import { StrokeDetector } from '../site/js/stroke.js';
import { parseMotion, runDetector, strokePhases, matchStrokes } from '../site/dash/session.js';

const dir = new URL('./fixtures/', import.meta.url);
const refRate = (ref, t) => ref.rate.reduce((best, r) => (Math.abs(r[0] - t) < Math.abs(best[0] - t) ? r : best))[1];

for (const name of ['2026-12-16-rate24', '2026-12-16-rate18']) {
  const text = gunzipSync(readFileSync(new URL(name + '.csv.gz', dir))).toString();
  const ref = JSON.parse(readFileSync(new URL(name + '.json', dir), 'utf8'));
  const m = parseMotion(text);
  const scored = (run) => [...run.strokes].filter((t) => t / 1000 >= ref.from_s && t / 1000 < ref.to_s);

  for (const linear of [true, false]) {
    const run = runDetector(CatchDetector, m, DEFAULTS, { linear });
    const label = linear ? '' : ' (without gravity-free acceleration)';

    test(`${name}${label}: catch count within 3% of the strokes rowed`, () => {
      const n = scored(run).length;
      assert.ok(Math.abs(n - ref.strokes_pos) <= Math.ceil(ref.strokes_pos * 0.03), `counted ${n}, rowed ${ref.strokes_pos}`);
    });

    test(`${name}${label}: shown rate within 1.5 spm for 90% of strokes`, () => {
      const at = [...run.strokes].map((t, i) => [t / 1000, run.rates[i]]).filter(([t]) => t >= ref.from_s && t < ref.to_s);
      const bad = at.filter(([t, r]) => !Number.isFinite(r) || Math.abs(r - refRate(ref, t)) > 1.5);
      assert.ok(bad.length <= at.length * 0.1, `${bad.length} of ${at.length} off`);
    });
  }

  // The point of this detector: it always counts at the same moment. The
  // offline stroke phases (worked out with hindsight) give the catch.
  test(`${name}: the count lands on the catch, and the forward direction never flips`, () => {
    const run = runDetector(CatchDetector, m, DEFAULTS);
    const { phases } = strokePhases(m, runDetector(StrokeDetector, m));
    const catches = phases.map((p) => p.catch);
    const mine = scored(run);
    const { both } = matchStrokes(mine, catches, 350);
    assert.ok(both >= mine.length * 0.9, `${both} of ${mine.length} at the catch`);
    const first = run.sign.findIndex((s, i) => i > 0 && run.strokes.length && m.t[i] >= run.strokes[0]);
    assert.ok(run.sign.slice(first).every((s) => s === run.sign[first]), 'forward direction flipped');
  });
}

test('catch detector: a clean synthetic stroke pattern', () => {
  // 24 spm: a sharp dip at the catch, a push 0.8 s later, a slow recovery
  const T = 2500, hz = 60, out = [];
  const d = new CatchDetector();
  for (let i = 0; i < 60 * hz; i++) {
    const t = i * 1000 / hz, ph = (t % T) / 1000;
    const acc = -4 * Math.exp(-(((ph - 0.1) / 0.12) ** 2)) + 2.5 * Math.exp(-(((ph - 0.8) / 0.3) ** 2)) - 0.3;
    // phone tilted: fore-aft along (0.6, 0.8, 0), gravity along z
    const hit = d.push({ t, ax: 0.6 * acc, ay: 0.8 * acc, az: 9.81, lx: 0.6 * acc, ly: 0.8 * acc, lz: 0 });
    if (hit !== null) out.push(hit);
  }
  assert.ok(out.length >= 21 && out.length <= 24, `counted ${out.length}`);
  const late = out.slice(3);
  for (const c of late) assert.ok(((c % T) + T) % T < 450, `stroke at ${(c % T).toFixed(0)} ms into the cycle, not at the catch`);
  assert.ok(Math.abs(d.rate(out[out.length - 1]) - 24) < 0.5);
});
