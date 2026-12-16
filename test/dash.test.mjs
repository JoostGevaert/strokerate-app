import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { parseMotion, parseGps, parseMeta, runDetector, replaySpeed, referenceRate, rateAt, score } from '../site/dash/session.js';
import { StrokeDetector, DEFAULTS } from '../site/js/stroke.js';
import { StrokeDetector as OldDetector } from '../site/dash/stroke-v0.js';

const csv = gunzipSync(readFileSync(new URL('./fixtures/2026-12-16-rate18.csv.gz', import.meta.url))).toString();

test('the dashboard replays the same strokes as the detector on its own', () => {
  const m = parseMotion(csv);
  assert.ok(m.n > 15000);
  const run = runDetector(StrokeDetector, m);
  const d = new StrokeDetector();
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
  const a = runDetector(StrokeDetector, m, {});
  const b = runDetector(StrokeDetector, m, { ...DEFAULTS });
  const c = runDetector(StrokeDetector, m, { MIN_PEAK: 5 });
  assert.equal(a.strokes.length, b.strokes.length);
  assert.ok(c.strokes.length < a.strokes.length / 4);
  assert.ok(runDetector(OldDetector, m).strokes.length > 0);
});

test('the reference rate finds 18 spm in the steady excerpt', () => {
  const m = parseMotion(csv);
  const run = runDetector(StrokeDetector, m);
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
