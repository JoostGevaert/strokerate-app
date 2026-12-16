// Loads a recorded session and works out everything the dashboard shows:
// the stroke detector replayed over the motion data (with a trace of its
// inner signals), the app's speed and distance replayed over the GPS fixes,
// and an offline reference rate. No DOM here, so it runs in Node tests too.
//
// The CSV files come from users' phones or from anywhere on disk: they are
// treated as untrusted. Only numbers are taken from them; nothing from them
// is ever put into the page as HTML.

import { SpeedTracker } from '../js/speed.js';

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

// Only plain values from session.json, so nothing odd travels further.
export function parseMeta(text) {
  let j = {};
  try { j = JSON.parse(text); } catch (e) { return {}; }
  if (!j || typeof j !== 'object') return {};
  const str = (v) => (typeof v === 'string' ? v.slice(0, 300) : undefined);
  const nr = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  return { id: str(j.id), startedAt: str(j.startedAt), endedAt: str(j.endedAt), ua: str(j.ua), source: str(j.source), strokes: nr(j.strokes), distance_m: nr(j.distance_m) };
}

// Picks motion/gps/session files out of a list of { name, text() } by name or header.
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
  if (!s.gps) s.gps = [];
  return s;
}

// Runs a detector over the motion data and keeps a trace of what it saw.
// Works with both the current detector (threshold(k)) and the old one.
export function runDetector(Detector, m, options = {}, { linear = true, oldMinPeak = 0.35 } = {}) {
  const d = new Detector(options);
  const n = m.n;
  const x = new Float32Array(n), raw = new Float32Array(n), thrPos = new Float32Array(n), thrNeg = new Float32Array(n);
  const sign = new Uint8Array(n);
  const strokes = [], rates = [];
  const thr = d.threshold ? (k) => d.threshold(k) : (k) => Math.max(oldMinPeak, d.peak[k] * 0.5);
  const hasLin = linear && Number.isFinite(m.lx[0] + m.lx[Math.floor(n / 2)]);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(m.gx[i])) { x[i] = raw[i] = thrPos[i] = thrNeg[i] = NaN; continue; }
    const s = { t: m.t[i], ax: m.gx[i], ay: m.gy[i], az: m.gz[i] };
    if (hasLin && Number.isFinite(m.lx[i])) { s.lx = m.lx[i]; s.ly = m.ly[i]; s.lz = m.lz[i]; }
    const hit = d.push(s);
    if (hit !== null) { strokes.push(hit); rates.push(d.rate(s.t) ?? NaN); }
    if (d.axis) {
      const a = s.lx !== undefined ? [s.lx, s.ly, s.lz] : [s.ax - d.g[0], s.ay - d.g[1], s.az - d.g[2]];
      raw[i] = a[0] * d.axis[0] + a[1] * d.axis[1] + a[2] * d.axis[2];
      x[i] = d.sig[0];
      thrPos[i] = thr(0);
      thrNeg[i] = -thr(1);
    } else { x[i] = raw[i] = thrPos[i] = thrNeg[i] = NaN; }
    sign[i] = d.sign;
  }
  return { strokes: Float64Array.from(strokes), rates: Float32Array.from(rates), x, raw, thrPos, thrNeg, sign, maxGap: (d.p && d.p.MAX_GAP) || 6 };
}

// The app's speed, split and distance, replayed every stepMs.
export function replaySpeed(fixes, t0, t1, stepMs = 250) {
  const n = Math.max(1, Math.ceil((t1 - t0) / stepMs) + 1);
  const speed = new Float32Array(n), dist = new Float32Array(n);
  const tr = new SpeedTracker(); tr.counting = true;
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = t0 + i * stepMs;
    while (j < fixes.length && fixes[j].t <= t) tr.push(fixes[j++]);
    const v = tr.speed(t);
    speed[i] = v === null ? NaN : v;
    dist[i] = tr.distance;
  }
  return { t0, stepMs, speed, dist };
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
export function distAt(sp, t) {
  const f = (t - sp.t0) / sp.stepMs, n = sp.dist.length;
  if (f <= 0) return sp.dist[0];
  if (f >= n - 1) return sp.dist[n - 1];
  const i = Math.floor(f);
  return sp.dist[i] + (sp.dist[i + 1] - sp.dist[i]) * (f - i);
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

// Whole-session numbers, like a rowing computer's summary.
export function sessionStats(strokes, sp, t0, t1) {
  const sec = (t1 - t0) / 1000, dist = distAt(sp, t1) - distAt(sp, t0), n = strokes.length;
  return { sec, dist, strokes: n, split: dist >= 10 ? sec * 500 / dist : NaN, rate: rowingRate(strokes, 0, n), mPerStroke: n ? dist / n : NaN };
}

// One row per `every` metres (the last one may be shorter): time, split, rate and metres per stroke.
export function pieces(strokes, sp, t0, t1, every = 500) {
  const out = [], total = distAt(sp, t1) - distAt(sp, t0), d0 = distAt(sp, t0);
  let from = 0, ta = t0;
  while (from < total - 1) {
    const to = Math.min(total, from + every);
    const tb = to >= total ? t1 : timeAtDist(sp, d0 + to) ?? t1;
    const i0 = firstAtOrAfter(strokes, ta), i1 = firstAtOrAfter(strokes, tb), n = i1 - i0, sec = (tb - ta) / 1000;
    out.push({ from, to, sec, split: sec * 500 / (to - from), strokes: n, rate: rowingRate(strokes, i0 + 1, i1), mPerStroke: n ? (to - from) / n : NaN });
    from = to; ta = tb;
  }
  return out;
}
