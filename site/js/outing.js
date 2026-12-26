// Loads a recorded outing and works out everything the dashboard shows:
// the stroke detector replayed over the motion data (with a trace of its
// inner signals), the app's speed and distance replayed over the GPS fixes,
// and an offline reference rate. No DOM here, so it runs in Node tests too.
//
// The CSV files come from users' phones or from anywhere on disk: they are
// treated as untrusted. Only numbers are taken from them; nothing from them
// is ever put into the page as HTML.

import { SpeedTracker, LiveSpeed, strokeSpeed } from './speed.js';
import { StrokeRate } from './stroke-rate.js';

export const MAX_ROWS = 2_000_000; // ~9 hours at 60 Hz; more than that is refused

// Splits CSV text into a header map and rows of number columns.
function columns(text, wanted) {
  const nl = text.indexOf('\n');
  if (nl < 0) return null;
  const head = text.slice(0, nl).trim().split(',');
  const idx = wanted.map((w) => head.indexOf(w));
  const out = wanted.map(() => []);
  let p = nl + 1, rows = 0;
  while (p < text.length && rows < MAX_ROWS) {
    let e = text.indexOf('\n', p);
    if (e < 0) e = text.length;
    if (e > p + 1) {
      const c = text.slice(p, e).split(',');
      for (let k = 0; k < idx.length; k++) {
        const v = idx[k] >= 0 ? c[idx[k]] : undefined;
        out[k].push(v === undefined || v === '' || v === '\r' ? NaN : +v);
      }
      rows++;
    }
    p = e + 1;
  }
  return { head, idx, out, rows };
}

// motion.csv: t_ms, ax..az (without gravity, may be empty), gx..gz (with gravity).
export function parseMotion(text) {
  const c = columns(text, ['t_ms', 'ax', 'ay', 'az', 'gx', 'gy', 'gz']);
  if (!c || c.idx[0] < 0 || c.idx[4] < 0) throw new Error('This is not a strokerate motion.csv (no t_ms or gx column)');
  const [t, lx, ly, lz, gx, gy, gz] = c.out.map((a, i) => (i === 0 ? Float64Array.from(a) : Float32Array.from(a)));
  // keep time increasing: drop rows that go back in time or have no time
  const keep = [];
  let last = -Infinity;
  for (let i = 0; i < t.length; i++) if (Number.isFinite(t[i]) && t[i] >= last) { keep.push(i); last = t[i]; }
  const pick = (a) => (keep.length === a.length ? a : a.constructor.from(keep, (i) => a[i]));
  return { n: keep.length, t: pick(t), lx: pick(lx), ly: pick(ly), lz: pick(lz), gx: pick(gx), gy: pick(gy), gz: pick(gz) };
}

// gps.csv: times by recv_ms (the phone's own clock, same as motion t_ms) when
// present, since the GPS's own timestamp can run minutes off.
export function parseGps(text) {
  const c = columns(text, ['t_ms', 'recv_ms', 'lat', 'lon', 'accuracy_m', 'speed_mps']);
  if (!c || c.idx[2] < 0 || c.idx[3] < 0) throw new Error('This is not a strokerate gps.csv (no lat/lon columns)');
  const [tg, tr, lat, lon, acc, spd] = c.out;
  const fixes = [];
  for (let i = 0; i < lat.length; i++) {
    const t = Number.isFinite(tr[i]) ? tr[i] : tg[i];
    if (!Number.isFinite(t) || !(Math.abs(lat[i]) <= 90) || !(Math.abs(lon[i]) <= 180)) continue;
    if (fixes.length && t < fixes[fixes.length - 1].t) continue;
    fixes.push({ t, lat: lat[i], lon: lon[i], accuracy: Number.isFinite(acc[i]) ? acc[i] : null, speed: Number.isFinite(spd[i]) ? spd[i] : null });
  }
  return fixes;
}

// Only plain values from outing.json, so nothing odd travels further.
export function parseMeta(text) {
  let j = {};
  try { j = JSON.parse(text); } catch (e) { return {}; }
  if (!j || typeof j !== 'object') return {};
  const str = (v) => (typeof v === 'string' ? v.slice(0, 300) : undefined);
  const nr = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  return { id: str(j.id), startedAt: str(j.startedAt), endedAt: str(j.endedAt), ua: str(j.ua), source: str(j.source), strokes: nr(j.strokes), distance_m: nr(j.distance_m), ...(str(j.boat) ? { boat: str(j.boat) } : {}) };
}

// Picks motion/gps/outing files out of a list of { name, text() } by name or header.
export async function readFiles(files) {
  const s = { motion: null, gps: null, meta: {}, name: '' };
  for (const f of files) {
    const name = f.name || '';
    if (/\.json$/i.test(name)) { s.meta = parseMeta(await f.text()); continue; }
    if (!/\.csv$/i.test(name)) continue;
    const text = await f.text();
    const head = text.slice(0, 200);
    if (/-motion\.csv$/i.test(name) || /^t_ms,interval_ms,/.test(head)) s.motion = parseMotion(text);
    else if (/-gps\.csv$/i.test(name) || /^t_ms,recv_ms,lat/.test(head)) s.gps = parseGps(text);
    if (!s.name) s.name = name.replace(/-(motion|gps)\.csv$/i, '');
  }
  if (!s.motion) throw new Error('No motion.csv found');
  if (s.motion.n < 2) throw new Error('This outing has no motion data to show');
  if (!s.gps) s.gps = [];
  return s;
}

// The same in parts, as parquet.js parquetOutingReader reads a .parquet: the GPS
// fixes first (a small file), then the motion data. For this browser's recordings.
// span: the first and last motion time, from the first and last line, without parsing the rest.
export async function csvOutingReader(files) {
  let meta = {}, gpsText = '', motionText = null, name = '';
  for (const f of files) {
    const fn = f.name || '';
    if (/\.json$/i.test(fn)) { meta = parseMeta(await f.text()); continue; }
    if (!/\.csv$/i.test(fn)) continue;
    const text = await f.text(), head = text.slice(0, 200);
    if (/-motion\.csv$/i.test(fn) || /^t_ms,interval_ms,/.test(head)) motionText = text;
    else if (/-gps\.csv$/i.test(fn) || /^t_ms,recv_ms,lat/.test(head)) gpsText = text;
    if (!name) name = fn.replace(/-(motion|gps)\.csv$/i, '');
  }
  if (motionText === null) throw new Error('No motion.csv found');
  return { meta, name, span: csvSpan(motionText), src: { csv: motionText }, gps: async () => (gpsText ? parseGps(gpsText) : []), motion: async () => parseMotion(motionText) };
}
function csvSpan(text) {
  const a = text.indexOf('\n') + 1, rest = text.trimEnd(), b = rest.lastIndexOf('\n') + 1;
  const t0 = parseFloat(text.slice(a, text.indexOf(',', a))), t1 = parseFloat(rest.slice(b, rest.indexOf(',', b)));
  return a > 0 && b > a && t1 > t0 ? { t0, t1 } : null;
}

// Runs a detector over the motion data and keeps a trace of what it saw.
// Works with the catch detector (stroke-detector.js), the peak detector (stroke-peak.js) and the first one (test/fixtures/stroke-v0.js).
export function runDetector(Detector, m, options = {}, { linear = true, oldMinPeak = 0.35 } = {}) {
  const d = new Detector(options);
  const n = m.n;
  const x = new Float32Array(n), raw = new Float32Array(n), thrPos = new Float32Array(n), thrNeg = new Float32Array(n);
  const sign = new Uint8Array(n);
  const strokes = [], rates = [], found = [], lags = [];
  const thr = d.threshold ? (k) => d.threshold(k) : (k) => Math.max(oldMinPeak, d.peak[k] * 0.5);
  const hasLin = linear && Number.isFinite(m.lx[0] + m.lx[Math.floor(n / 2)]);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(m.gx[i])) { x[i] = raw[i] = thrPos[i] = thrNeg[i] = NaN; continue; }
    const s = { t: m.t[i], ax: m.gx[i], ay: m.gy[i], az: m.gz[i] };
    if (hasLin && Number.isFinite(m.lx[i])) { s.lx = m.lx[i]; s.ly = m.ly[i]; s.lz = m.lz[i]; }
    const hit = d.push(s);
    if (hit !== null) {
      // the catch detector can count several at once (at the start of an outing)
      const hits = d.added && d.added.length ? d.added : [hit];
      for (const h of hits) { strokes.push(h); rates.push(NaN); found.push(s.t); }
      rates[rates.length - 1] = d.rate(s.t) ?? NaN;
      if (d.dips) lags.push(d.dips[d.dips.length - 1] - hit);
    }
    if (d.axis) {
      const a = s.lx !== undefined ? [s.lx, s.ly, s.lz] : [s.ax - d.g[0], s.ay - d.g[1], s.az - d.g[2]];
      raw[i] = a[0] * d.axis[0] + a[1] * d.axis[1] + a[2] * d.axis[2];
      if (d.swing) {
        // catch detector: the level the signal has to cross to confirm the turn it follows
        x[i] = d.x;
        const sw = d.swing();
        thrPos[i] = d.seek < 0 ? d.ext + sw : NaN;
        thrNeg[i] = d.seek > 0 ? d.ext - sw : NaN;
      } else {
        x[i] = d.sig[0];
        thrPos[i] = thr(0);
        thrNeg[i] = -thr(1);
      }
    } else { x[i] = raw[i] = thrPos[i] = thrNeg[i] = NaN; }
    sign[i] = d.sign;
  }
  // The catch detector times each catch on a lightly smoothed signal, while its
  // heavily smoothed one runs about 0.2 s behind. Draw that one earlier by its
  // typical delay, so its dips sit on the catches.
  let lag = 0;
  if (lags.length > 10) {
    lag = lags.sort((p, q) => p - q)[lags.length >> 1];
    const shift = (arr) => {
      const out = new Float32Array(n);
      for (let i = 0, j = 0; i < n; i++) {
        while (j < n - 1 && m.t[j] < m.t[i] + lag) j++;
        out[i] = m.t[j] >= m.t[i] + lag ? arr[j] : NaN;
      }
      return out;
    };
    x.set(shift(x)); thrPos.set(shift(thrPos)); thrNeg.set(shift(thrNeg));
  }
  return { strokes: Float64Array.from(strokes), rates: Float32Array.from(rates), found: Float64Array.from(found), x, raw, thrPos, thrNeg, sign, lag, atCatch: !!d.swing, maxGap: (d.p && d.p.MAX_GAP) || 6, rateStrokes: (d.p && d.p.RATE_STROKES) || 3 };
}

// The app's speed, split and distance, replayed every stepMs.
// catches: stroke times (ms, ascending); the speed then follows the strokes as
// the app's does (LiveSpeed). Without them it is the plain time average.
// rate: { maxGap (s), strokes }, the detector's own MAX_GAP and RATE_STROKES.
export function replaySpeed(fixes, t0, t1, stepMs = 250, catches = [], rate = {}) {
  const n = Math.max(1, Math.ceil((t1 - t0) / stepMs) + 1);
  const speed = new Float32Array(n), dist = new Float32Array(n), rowSec = new Float32Array(n), rowDist = new Float32Array(n);
  const tr = new SpeedTracker(); tr.counting = true;
  const rater = new StrokeRate(rate), live = new LiveSpeed(tr);
  let j = 0, c = 0;
  for (let i = 0; i < n; i++) {
    const t = t0 + i * stepMs;
    while (j < fixes.length && fixes[j].t <= t) tr.push(fixes[j++]);
    while (c < catches.length && catches[c] <= t) rater.stroke(catches[c++]);
    const v = catches.length ? live.at(rater.times, t, rater.maxGap) : strokeSpeed(tr, rater.times, t, rater.maxGap);
    speed[i] = v === null ? NaN : v;
    dist[i] = tr.distance; rowSec[i] = tr.rowSec; rowDist[i] = tr.rowDist;
  }
  return { t0, stepMs, speed, dist, rowSec, rowDist };
}

// Offline reference rate: autocorrelation of a fore-aft signal over 20 s
// windows every 5 s, on a 10 Hz copy. Not something the phone can do live;
// here it is a yardstick for the live detector. Returns { t: ms[], spm: [] }.
export function referenceRate(t, x, { win = 20000, step = 5000, hz = 10, minSpm = 10, maxSpm = 50 } = {}) {
  const t0 = t[0], t1 = t[t.length - 1], dtMs = 1000 / hz;
  const n = Math.floor((t1 - t0) / dtMs);
  const y = new Float32Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const tt = t0 + i * dtMs;
    while (j < t.length - 1 && t[j + 1] <= tt) j++;
    y[i] = Number.isFinite(x[j]) ? x[j] : 0;
  }
  const W = Math.round(win / dtMs), S = Math.round(step / dtMs);
  const lo = Math.floor(60 / maxSpm * hz), hi = Math.ceil(60 / minSpm * hz);
  const out = { t: [], spm: [] };
  for (let s = 0; s + W <= n; s += S) {
    let mean = 0;
    for (let i = s; i < s + W; i++) mean += y[i] / W;
    let e0 = 0;
    for (let i = s; i < s + W; i++) e0 += (y[i] - mean) ** 2;
    const r = new Float32Array(hi + 2);
    for (let L = lo - 1; L <= hi + 1; L++) {
      let acc = 0;
      for (let i = s; i + L < s + W; i++) acc += (y[i] - mean) * (y[i + L] - mean);
      r[L] = e0 > 0 ? acc / e0 : 0;
    }
    let best = -1, bestL = 0;
    for (let L = lo; L <= hi; L++) if (r[L] > r[L - 1] && r[L] >= r[L + 1] && r[L] > best) { best = r[L]; bestL = L; }
    out.t.push(t0 + (s + W / 2) * dtMs);
    if (best < 0.3 || !bestL) { out.spm.push(NaN); continue; }
    const den = r[bestL - 1] - 2 * r[bestL] + r[bestL + 1];
    const off = den ? 0.5 * (r[bestL - 1] - r[bestL + 1]) / den : 0;
    out.spm.push(60 * hz / (bestL + off));
  }
  return out;
}

// Index of the last value <= v in a sorted array, or -1.
export function lastAtOrBefore(arr, v) {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= v) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

// Rate the app would show at time t: from the last stroke, unless it is too old.
export function rateAt(run, t) {
  const i = lastAtOrBefore(run.strokes, t);
  if (i < 1 || (t - run.strokes[i]) / 1000 > run.maxGap) return null;
  // the rate the detector itself gave with that stroke, as the app shows it
  if (run.rates) return Number.isFinite(run.rates[i]) ? run.rates[i] : null;
  return 60000 / (run.strokes[i] - run.strokes[i - 1]);
}

// Summary numbers for a detector run against the reference rate.
export function score(run, ref, distance) {
  let within = 0, judged = 0;
  for (let k = 0; k < ref.t.length; k++) {
    if (!Number.isFinite(ref.spm[k])) continue;
    const r = rateAt(run, ref.t[k]);
    judged++;
    if (r !== null && Math.abs(r - ref.spm[k]) <= 1.5) within++;
  }
  const n = run.strokes.length;
  return { strokes: n, within: judged ? within / judged : NaN, mPerStroke: n ? distance / n : NaN };
}

// Strokes of a and b that line up (within tol ms of each other).
export function matchStrokes(a, b, tol = 400) {
  let i = 0, j = 0, both = 0;
  while (i < a.length && j < b.length) {
    const d = a[i] - b[j];
    if (Math.abs(d) <= tol) { both++; i++; j++; } else if (d < 0) i++; else j++;
  }
  return { both, onlyA: a.length - both, onlyB: b.length - both };
}

// ---------------- what a rower wants to know ----------------
// Distance (m) at time t from the replayed speed, linear between steps.
export function distAt(sp, t, arr = sp.dist) {
  const f = (t - sp.t0) / sp.stepMs, n = arr.length;
  if (f <= 0) return arr[0];
  if (f >= n - 1) return arr[n - 1];
  const i = Math.floor(f);
  return arr[i] + (arr[i + 1] - arr[i]) * (f - i);
}
// First time (ms) the distance reaches d, or null.
function timeAtDist(sp, d) {
  const n = sp.dist.length;
  if (sp.dist[n - 1] < d) return null;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (sp.dist[m] >= d) hi = m; else lo = m; }
  const a = sp.dist[lo], b = sp.dist[hi], f = b > a ? (d - a) / (b - a) : 0;
  return sp.t0 + (lo + Math.min(1, Math.max(0, f))) * sp.stepMs;
}
// Average rate over strokes, counting only gaps of a rowing stroke (rests left out).
function rowingRate(strokes, i0, i1, maxGap = 6000) {
  let sum = 0, k = 0;
  for (let i = Math.max(1, i0); i < i1; i++) {
    const g = strokes[i] - strokes[i - 1];
    if (g > 0 && g <= maxGap) { sum += 60000 / g; k++; }
  }
  return k ? sum / k : NaN;
}
const firstAtOrAfter = (arr, v) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < v) lo = m + 1; else hi = m; } return lo; };

// Time (s) and distance (m) while rowing, from a to b (ms): GPS speed of at
// least MOVING m/s (speed.js), as in the app. Not from the strokes.
export function rowingTime(sp, a, b) {
  if (!sp.rowSec) return { sec: (b - a) / 1000, dist: distAt(sp, b) - distAt(sp, a) };
  return { sec: distAt(sp, b, sp.rowSec) - distAt(sp, a, sp.rowSec), dist: distAt(sp, b, sp.rowDist) - distAt(sp, a, sp.rowDist) };
}

// Whole-outing numbers, like a rowing computer's summary. time and distance are
// Start to Stop; the split is the average while rowing (rowSec, rowDist).
export function outingStats(strokes, sp, t0, t1) {
  const sec = (t1 - t0) / 1000, dist = distAt(sp, t1) - distAt(sp, t0), n = strokes.length;
  const row = rowingTime(sp, t0, t1);
  return { sec, dist, rowSec: row.sec, rowDist: row.dist, strokes: n, split: row.dist >= 10 ? row.sec * 500 / row.dist : NaN, rate: rowingRate(strokes, 0, n), mPerStroke: n ? dist / n : NaN };
}

// One row per `every` metres (the last one may be shorter): time, split, rate and metres per stroke.
// sec is all the time the stretch took; the split is only while rowing (rowSec, rowDist), rests left out.
export function pieces(strokes, sp, t0, t1, every = 500) {
  const out = [], total = distAt(sp, t1) - distAt(sp, t0), d0 = distAt(sp, t0);
  let from = 0, ta = t0;
  while (from < total - 1) {
    const to = Math.min(total, from + every);
    const tb = to >= total ? t1 : timeAtDist(sp, d0 + to) ?? t1;
    const i0 = firstAtOrAfter(strokes, ta), i1 = firstAtOrAfter(strokes, tb), n = i1 - i0, sec = (tb - ta) / 1000;
    const row = rowingTime(sp, ta, tb);
    out.push({ from, to, sec, rowSec: row.sec, rowDist: row.dist, split: row.dist >= 10 ? row.sec * 500 / row.dist : NaN, strokes: n, rate: rowingRate(strokes, i0 + 1, i1), mPerStroke: n ? (to - from) / n : NaN });
    from = to; ta = tb;
  }
  return out;
}

// ---------------- the stroke cycle: catch, drive, release, recovery ----------------
// From the boat's fore-aft acceleration, lightly smoothed with a zero-phase
// filter (fine offline; the vibration is averaged away per stroke). In a stroke
// the boat decelerates hard at the catch, accelerates through the drive, and
// the push ends at the release; the recovery runs to the next catch.
// - catch: the deepest deceleration around each detected stroke;
// - drive: from the catch until the push is over: the acceleration has fallen back
//   to a quarter of its peak above the stroke's mean (the mean takes out any offset);
// - release: that moment; recovery: from there to the next catch.
// The detector's axis sign is arbitrary, so which way is forward is decided per
// stroke: the catch dip comes shortly before the drive's push, so going forward
// the lowest point is followed quickly by the highest, and the other way round slowly.
// Estimates from one accelerometer, not oar angles: expect a few tenths of a second.
// The first index in ts (ascending) at or after t, or the last one.
export const timeIndex = (ts) => (t) => { let lo = 0, hi = ts.length - 1; while (lo < hi) { const k = (lo + hi) >> 1; if (ts[k] < t) lo = k + 1; else hi = k; } return lo; };
export function strokePhases(m, run, { tau = 0.06, maxGap = 6000, minSwing = 1.0 } = {}) {
  const n = m.n, a = new Float32Array(n);
  let s = 0;
  for (let i = 0; i < n; i++) {
    const v = Number.isFinite(run.raw[i]) ? run.raw[i] * (run.sign[i] ? -1 : 1) : 0;
    const dt = i ? Math.max(0, (m.t[i] - m.t[i - 1]) / 1000) : 0.016;
    s += (v - s) * dt / (tau + dt); a[i] = s;
  }
  for (let i = n - 2; i >= 0; i--) { const dt = Math.max(0, (m.t[i + 1] - m.t[i]) / 1000); a[i] = a[i + 1] + (a[i] - a[i + 1]) * dt / (tau + dt); }
  const idx = timeIndex(m.t);
  const P = run.strokes, K = P.length;
  const vote = new Float32Array(K).fill(NaN);
  for (let k = 0; k + 1 < K; k++) {
    const T = P[k + 1] - P[k]; if (T > maxGap) continue;
    const i0 = idx(P[k]), i1 = idx(P[k + 1]); let mn = i0, mx = i0;
    for (let i = i0; i < i1; i++) { if (a[i] < a[mn]) mn = i; if (a[i] > a[mx]) mx = i; }
    // seen forward, the lowest point (catch) is followed quickly by the highest (drive);
    // this holds wherever in the cycle the detector put its strokes
    const lead = (((m.t[mx] - m.t[mn]) % T) + T) % T;
    vote[k] = lead < 0.5 * T ? 1 : -1;
  }
  const out = [];
  for (let k = 0; k < K; k++) {
    // the stroke's length from its neighbours in the same piece; a stroke on its
    // own (the first after a pause) is taken as 3 s
    const gaps = [k > 0 ? P[k] - P[k - 1] : Infinity, k + 1 < K ? P[k + 1] - P[k] : Infinity].filter((g) => g <= maxGap);
    const T = gaps.length ? Math.min(...gaps) : 3000;
    let v = 0;
    for (let j = Math.max(0, k - 4); j <= Math.min(K - 1, k + 4); j++) if (Number.isFinite(vote[j])) v += vote[j];
    // the catch detector already counts at the catch, the right way round
    const o = run.atCatch ? 1 : v >= 0 ? 1 : -1, g = (i) => a[i] * o;
    let c = idx(P[k]);
    if (!run.atCatch) {
      c = idx(P[k] - 0.6 * T); const ce = idx(P[k] + 0.4 * T);
      for (let i = c; i < ce; i++) if (g(i) < g(c)) c = i;
    }
    // a drive lasts about a second whatever the rate: search 1.6 s at most, not
    // 60% of a long, slow stroke
    let pk = c; const pe = idx(m.t[c] + Math.min(0.6 * T, 1600));
    for (let i = c; i < pe; i++) if (g(i) > g(pk)) pk = i;
    // the acceleration averages to zero over a stroke; the phone's signal can
    // carry a small offset, so "stops accelerating" is measured from this stroke's mean
    let sum = 0, cnt = 0; const ee = idx(m.t[c] + T);
    for (let i = c; i < ee; i++) { sum += g(i); cnt++; }
    const zero = cnt ? sum / cnt : 0;
    // the push is over once the acceleration has fallen most of the way back:
    // early in the recovery the boat often still gains a little speed as the
    // rower slides forward, so waiting for it to cross zero overshoots
    const endAt = zero + 0.25 * (g(pk) - zero);
    let r = pk; const re = idx(m.t[pk] + Math.min(0.5 * T, 1000));
    while (r < re && g(r) >= endAt) r++;
    // too light to tell the phases apart (paddling, or easing in after a rest)
    if (g(pk) - g(c) < minSwing) continue;
    // a gap in the samples inside the stroke: no phases to see
    let gap = false;
    for (let i = c + 1; i <= r && !gap; i++) gap = m.t[i] - m.t[i - 1] > 500;
    if (gap) continue;
    out.push({ catch: m.t[c], peak: m.t[pk], release: m.t[r], next: NaN, o, catchAcc: g(c), peakAcc: g(pk) });
  }
  for (let i = 0; i + 1 < out.length; i++) {
    const nx = out[i + 1].catch;
    if (nx > out[i].release && nx - out[i].catch <= maxGap) out[i].next = nx;
  }
  return { a, phases: out, at: idx };
}

const median = (xs) => { const v = xs.filter(Number.isFinite).sort((p, q) => p - q); return v.length ? v[v.length >> 1] : NaN; };

// Drive and recovery times (s) and the ratio recovery : drive, as medians over complete strokes.
export function rhythm(phases) {
  const ok = phases.filter((p) => Number.isFinite(p.next));
  const drive = median(ok.map((p) => (p.release - p.catch) / 1000)), recovery = median(ok.map((p) => (p.next - p.release) / 1000));
  return { strokes: ok.length, drive, recovery, ratio: recovery / drive };
}

// The spread of several strokes on a seconds axis xs: each stroke is stretched to
// their median length T (catch at 0, next catch at T), and at every point the
// 10th to 90th percentile across the strokes is kept.
export function cycleBand(cyc, phases, xs) {
  const ok = phases.filter((p) => Number.isFinite(p.next));
  if (!ok.length) return null;
  const T = median(ok.map((p) => (p.next - p.catch) / 1000)), rel = median(ok.map((p) => (p.release - p.catch) / (p.next - p.catch)));
  const q = (v, f) => v[Math.min(v.length - 1, Math.max(0, Math.round(f * (v.length - 1))))];
  const lo = [], hi = [];
  for (const x of xs) {
    const f = x / T, v = [];
    if (f <= 1.0001) for (const p of ok) { const a = cyc.a[cyc.at(p.catch + (p.next - p.catch) * f)] * p.o; if (Number.isFinite(a)) v.push(a); }
    v.sort((a, b) => a - b);
    lo.push(v.length ? q(v, 0.1) : null); hi.push(v.length ? q(v, 0.9) : null);
  }
  return { lo, hi, T, release: rel * T, strokes: ok.length };
}

// One stroke as it happened, on a seconds axis xs from its catch (null after its next catch).
export function strokeTrace(cyc, p, xs) {
  const dur = (p.next - p.catch) / 1000;
  return xs.map((x) => { if (x > dur + 1e-6) return null; const a = cyc.a[cyc.at(p.catch + x * 1000)] * p.o; return Number.isFinite(a) ? a : null; });
}


// ---------------- CSV for spreadsheets ----------------
// One header line and one line per row. cols: [header, (row) => value]. Numbers
// are written with `digits` decimals (a plain dot, whatever the locale); anything
// unknown (NaN, null, ±Infinity) is an empty cell. Text with a comma, quote or
// line break is quoted.
export function toCsv(cols, rows) {
  const val = (v, digits) => {
    if (typeof v === 'number') return Number.isFinite(v) ? (digits === undefined ? String(v) : v.toFixed(digits)) : '';
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [cols.map(([h]) => val(h)).join(',')];
  for (const r of rows) lines.push(cols.map(([, f, digits]) => val(f(r), digits)).join(','));
  return lines.join('\n') + '\n';
}
