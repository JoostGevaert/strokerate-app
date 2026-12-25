import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseMotion, parseGps, parseMeta, runDetector, replaySpeed, referenceRate, rateAt, score } from '../site/dash/outing.js';
import { PeakDetector, DEFAULTS } from '../site/js/stroke-peak.js';
import { StrokeDetector as OldDetector } from '../site/stroke-detector/stroke-v0.js';

const csv = gunzipSync(readFileSync(new URL('./fixtures/2026-12-16-rate18.csv.gz', import.meta.url))).toString();

test('the dashboard replays the same strokes as the detector on its own', () => {
  const m = parseMotion(csv);
  assert.ok(m.n > 15000);
  const run = runDetector(PeakDetector, m);
  const d = new PeakDetector();
  let n = 0;
  for (let i = 0; i < m.n; i++) {
    const s = { t: m.t[i], ax: m.gx[i], ay: m.gy[i], az: m.gz[i] };
    if (Number.isFinite(m.lx[i])) Object.assign(s, { lx: m.lx[i], ly: m.ly[i], lz: m.lz[i] });
    if (d.push(s) !== null) n++;
  }
  assert.equal(run.strokes.length, n);
  assert.equal(run.x.length, m.n);
});

test('options change the detector, and no options means the defaults', () => {
  const m = parseMotion(csv);
  const a = runDetector(PeakDetector, m, {});
  const b = runDetector(PeakDetector, m, { ...DEFAULTS });
  const c = runDetector(PeakDetector, m, { MIN_PEAK: 5 });
  assert.equal(a.strokes.length, b.strokes.length);
  assert.ok(c.strokes.length < a.strokes.length / 4);
  assert.ok(runDetector(OldDetector, m).strokes.length > 0);
});

test('the reference rate finds 18 spm in the steady excerpt', () => {
  const m = parseMotion(csv);
  const run = runDetector(PeakDetector, m);
  const ref = referenceRate(m.t, run.x);
  const mid = ref.spm.filter(Number.isFinite).sort((a, b) => a - b);
  assert.ok(Math.abs(mid[mid.length >> 1] - 18) < 1.5, `median ${mid[mid.length >> 1]}`);
  const s = score(run, ref, 1000);
  assert.ok(s.within > 0.8, `within ${s.within}`);
  assert.equal(rateAt(run, m.t[0]), null);
});

test('untrusted CSV: junk rows and columns are ignored, not trusted', () => {
  const m = parseMotion('t_ms,interval_ms,ax,ay,az,gx,gy,gz\n1,16,,,,0,0,9.8\n<b>,x\n0,16,,,,0,0,9.8\n2,16,,,,1,0,9.8\n');
  assert.equal(m.n, 2); // the junk row and the one going back in time are dropped
  assert.throws(() => parseMotion('hello\n1,2,3\n'), /not a strokerate motion/);
  const g = parseGps('t_ms,recv_ms,lat,lon,accuracy_m\n5,10,52,4.5,5\n6,11,999,4.5,5\n7,12,52.001,4.5,5\n');
  assert.deepEqual(g.map((f) => f.t), [10, 12]);
  const sp = replaySpeed(g, 10, 12, 1);
  assert.ok(sp.dist[sp.dist.length - 1] > 100);
  assert.deepEqual(parseMeta('{"strokes":"<img>","id":5,"distance_m":100}'), { id: undefined, startedAt: undefined, endedAt: undefined, ua: undefined, source: undefined, strokes: undefined, distance_m: 100 });
  assert.deepEqual(parseMeta('not json'), {});
});

test('rower numbers: summary and 500 m pieces', async () => {
  const { outingStats, pieces, distAt } = await import('../site/dash/outing.js');
  // 4 m/s for 300 s, a stroke every 3 s (20 spm)
  const stepMs = 250, n = 300000 / stepMs + 1;
  const sp = { t0: 0, stepMs, speed: new Float32Array(n).fill(4), dist: Float32Array.from({ length: n }, (_, i) => i * stepMs / 1000 * 4) };
  const strokes = Float64Array.from({ length: 100 }, (_, i) => 1500 + i * 3000);
  assert.equal(distAt(sp, 125000), 500);
  const s = outingStats(strokes, sp, 0, 300000);
  assert.equal(Math.round(s.dist), 1200);
  assert.equal(Math.round(s.split * 10) / 10, 125);
  assert.equal(Math.round(s.rate), 20);
  assert.equal(s.mPerStroke, 12);
  // a 100 s rest in the middle, standing still: time grows, the average split does not
  const rowing = (t) => (t < 100000 ? t : t < 200000 ? 100000 : t - 100000);
  const sp2 = { t0: 0, stepMs, speed: new Float32Array(n), dist: Float32Array.from({ length: n }, (_, i) => 4 * rowing(i * stepMs) / 1000) };
  sp2.rowDist = sp2.dist; sp2.rowSec = Float32Array.from({ length: n }, (_, i) => rowing(i * stepMs) / 1000);
  const st2 = Float64Array.from([...Array(33)].map((_, i) => 1500 + i * 3000).concat([...Array(33)].map((_, i) => 201500 + i * 3000)));
  const s2 = outingStats(st2, sp2, 0, 300000);
  assert.equal(Math.round(s2.sec), 300);
  assert.equal(Math.round(s2.split * 10) / 10, 125, 'the rest is left out of the average split');
  // the rest falls in the 1st 500 m (at 400 m): it takes 225 s, its split stays 2:05
  const p2 = pieces(st2, sp2, 0, 300000);
  assert.equal(Math.round(p2[0].sec), 225);
  assert.equal(Math.round(p2[0].split), 125, 'the rest is left out of the 500 m split');
  assert.equal(Math.round(p2[1].sec), 75); // the last 300 m
  assert.equal(Math.round(p2[1].split), 125);
  const p = pieces(strokes, sp, 0, 300000);
  assert.deepEqual(p.map((x) => x.to), [500, 1000, 1200]);
  assert.equal(Math.round(p[0].sec), 125);
  assert.equal(Math.round(p[0].rate), 20);
  assert.ok(Math.abs(p[0].mPerStroke - 12) < 0.6);
});

test('stroke cycle: catch, drive, release, recovery on real data', async () => {
  const { strokePhases, rhythm } = await import('../site/dash/outing.js');
  for (const [name, lo, hi] of [['2026-12-16-rate18', 1.4, 2.2], ['2026-12-16-rate24', 1.0, 1.6]]) {
    const m = parseMotion(gunzipSync(readFileSync(new URL('./fixtures/' + name + '.csv.gz', import.meta.url))).toString());
    const run = runDetector(PeakDetector, m);
    const { phases } = strokePhases(m, run);
    const r = rhythm(phases.filter((p) => p.catch > 15000));
    assert.ok(r.drive > 0.8 && r.drive < 1.4, `${name} drive ${r.drive}`);
    assert.ok(r.ratio > lo && r.ratio < hi, `${name} ratio ${r.ratio}`);
    for (const p of phases) assert.ok(p.catch < p.peak && p.peak <= p.release, 'phases in order');
  }
});

test('summary CSV: numbers with a dot, unknowns empty, text quoted', async () => {
  const { toCsv } = await import('../site/dash/outing.js');
  const out = toCsv([['n', (r) => r.n], ['rate_spm', (r) => r.rate, 1], ['note', (r) => r.note]],
    [{ n: 1, rate: 18.25, note: 'ok' }, { n: 2, rate: NaN, note: 'a, "b"' }, { n: 3, rate: null, note: null }]);
  assert.equal(out, 'n,rate_spm,note\n1,18.3,ok\n2,,"a, ""b"""\n3,,\n');
});
