// Stroke detection on real recordings (see test/fixtures/README.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { PeakDetector } from '../site/stroke-detector/stroke-peak.js';

const dir = new URL('./fixtures/', import.meta.url);

function load(name) {
  const lines = gunzipSync(readFileSync(new URL(name + '.csv.gz', dir))).toString().trim().split('\n').slice(1);
  const ref = JSON.parse(readFileSync(new URL(name + '.json', dir), 'utf8'));
  const samples = lines.map((l) => {
    const [t, lx, ly, lz, ax, ay, az] = l.split(',').map(Number);
    return { t, ax, ay, az, lx, ly, lz };
  });
  return { samples, ref };
}

// Reference rate at time t (s): 20 s autocorrelation estimate, nearest window.
const refRate = (ref, t) => ref.rate.reduce((best, r) => (Math.abs(r[0] - t) < Math.abs(best[0] - t) ? r : best))[1];

function run(samples, ref, { linear = true } = {}) {
  const d = new PeakDetector();
  const shown = [];
  let counted = 0;
  for (const s of samples) {
    const hit = d.push(linear ? s : { t: s.t, ax: s.ax, ay: s.ay, az: s.az });
    const ts = s.t / 1000;
    if (hit !== null && ts >= ref.from_s && ts < ref.to_s) {
      counted++;
      shown.push([ts, d.rate(s.t)]);
    }
  }
  return { counted, shown };
}

for (const name of ['2026-12-16-rate24', '2026-12-16-rate18']) {
  const { samples, ref } = load(name);
  const strokes = ref.strokes_pos;

  test(`${name}: stroke count within 3% of the strokes rowed`, () => {
    const { counted } = run(samples, ref);
    assert.ok(Math.abs(counted - strokes) <= Math.ceil(strokes * 0.03), `counted ${counted}, rowed ${strokes}`);
  });

  test(`${name}: shown rate within 1.5 spm for 90% of strokes`, () => {
    const { shown } = run(samples, ref);
    const bad = shown.filter(([t, r]) => r === null || Math.abs(r - refRate(ref, t)) > 1.5);
    assert.ok(bad.length <= shown.length * 0.1, `${bad.length} of ${shown.length} off: ${bad.map(([t, r]) => `${t.toFixed(0)}s ${r?.toFixed(1)}/${refRate(ref, t)}`).join(', ')}`);
  });

  test(`${name}: without the browser's gravity-free acceleration, count within 5%`, () => {
    const { counted } = run(samples, ref, { linear: false });
    assert.ok(Math.abs(counted - strokes) <= Math.ceil(strokes * 0.05), `counted ${counted}, rowed ${strokes}`);
  });
}
