import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PeakDetector } from '../site/stroke-detector/stroke-peak.js';

// Seeded random numbers so failures repeat.
function rng(seed) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296); }

// Fore-aft boat acceleration over one stroke, phase p in [0, 1): a drive hump,
// a gentle run during the recovery and a sharp check at the catch.
function surge(p) {
  if (p < 0.38) return 2.6 * Math.sin(Math.PI * p / 0.38);
  if (p < 0.9) return -0.6 * Math.sin(Math.PI * (p - 0.38) / 0.52);
  return -3.5 * Math.sin(Math.PI * (p - 0.9) / 0.1);
}

// A random rotation (phone mounted at any angle).
function rotation(r) {
  const [a, b, c] = [r() * 6.283, r() * 6.283, r() * 6.283];
  const Rx = [[1, 0, 0], [0, Math.cos(a), -Math.sin(a)], [0, Math.sin(a), Math.cos(a)]];
  const Ry = [[Math.cos(b), 0, Math.sin(b)], [0, 1, 0], [-Math.sin(b), 0, Math.cos(b)]];
  const Rz = [[Math.cos(c), -Math.sin(c), 0], [Math.sin(c), Math.cos(c), 0], [0, 0, 1]];
  const mul = (A, B) => A.map((row) => B[0].map((_, j) => row.reduce((s, x, k) => s + x * B[k][j], 0)));
  return mul(mul(Rz, Ry), Rx);
}

// Simulate `secs` of rowing at `spm` and return the detector's result.
function row({ spm, secs = 90, seed = 1, hz = 60, noise = 0.3, withLinear = false, jitter = 0.03 }) {
  const r = rng(seed), R = rotation(r), d = new PeakDetector();
  const gauss = () => (r() + r() + r() + r() - 2) * 0.87;
  let t = 0, p = 0, period = 60 / spm, strokes = 0;
  const rates = [];
  for (let i = 0; i < secs * hz; i++) {
    const dt = 1 / hz;
    t += dt; p += dt / period;
    if (p >= 1) { p -= 1; strokes++; period = (60 / spm) * (1 + (r() - 0.5) * 2 * jitter); }
    // boat frame: x fore-aft, y sideways, z up
    const boat = [surge(p) + gauss() * noise, 0.4 * Math.sin(t * 2.1) + gauss() * noise, 1.2 * Math.sin(t * 3.3) + gauss() * noise];
    const g = [0, 0, 9.81];
    const ph = R.map((row) => row[0] * (boat[0] + g[0]) + row[1] * (boat[1] + g[1]) + row[2] * (boat[2] + g[2]));
    const lin = R.map((row) => row[0] * boat[0] + row[1] * boat[1] + row[2] * boat[2]);
    const s = { t: t * 1000, ax: ph[0], ay: ph[1], az: ph[2] };
    if (withLinear) Object.assign(s, { lx: lin[0], ly: lin[1], lz: lin[2] });
    if (d.push(s) !== null && t > 20) rates.push(d.rate(t * 1000));
  }
  return { d, rates, strokes };
}

for (const spm of [16, 20, 24, 28, 34]) {
  for (const seed of [1, 2, 3]) {
    test(`${spm} spm, mount ${seed}: rate within 1.5 spm after warm-up`, () => {
      const { rates } = row({ spm, seed });
      assert.ok(rates.length > 0, 'no strokes after warm-up');
      const bad = rates.filter((x) => Math.abs(x - spm) > 1.5);
      assert.ok(bad.length <= rates.length * 0.1, `rates off: ${rates.map((x) => x.toFixed(1)).join(' ')}`);
    });
  }
}

test('stroke count matches the strokes rowed', () => {
  const { d, strokes } = row({ spm: 22, secs: 120, seed: 5 });
  assert.ok(Math.abs(d.count - strokes) <= 4, `counted ${d.count}, rowed ${strokes}`);
});

test('uses acceleration without gravity when the browser gives it', () => {
  const { rates } = row({ spm: 26, seed: 7, withLinear: true });
  const bad = rates.filter((x) => Math.abs(x - 26) > 1.5);
  assert.ok(rates.length && bad.length <= rates.length * 0.1);
});

test('no strokes when the boat sits still in waves', () => {
  const r = rng(9), d = new PeakDetector();
  let n = 0;
  for (let i = 0; i < 60 * 60; i++) {
    const t = i / 60;
    if (d.push({ t: t * 1000, ax: 0.05 * Math.sin(t * 3) + (r() - 0.5) * 0.1, ay: (r() - 0.5) * 0.1, az: 9.81 + 0.6 * Math.sin(t * 3.3) }) !== null) n++;
  }
  assert.ok(n <= 3, `counted ${n} strokes while still`);
});

test('rate goes blank after a long pause', () => {
  const { d } = row({ spm: 20, secs: 40 });
  assert.equal(d.rate(40000 + 7000), null);
});
