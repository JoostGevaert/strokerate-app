// Builds a synthetic session .parquet from a SpeedCoach GPS per-stroke export,
// rowed up and down the Willem-Alexander Baan (Zevenhuizen, NL).
//
//   node tools/synth-session.mjs speedcoach.csv out.parquet [--seed 1] [--start ISO]
//
// What comes from the SpeedCoach file: when each stroke was taken and how far
// the boat had gone by then. Everything else is made up:
// - GPS: one fix a second along a back-and-forth track on the course, at the
//   distance the SpeedCoach had at that moment (so split and speed match it),
//   with a slowly wandering position error of about 1.5 m. The SpeedCoach's own lat/lon are not used.
// - Accelerometer: ~60 Hz, one synthetic boat-acceleration cycle per stroke
//   (catch dip, drive push, recovery), plus hull vibration and noise, turned
//   into a tilted phone's axes, with and without gravity, rounded to 0.1 m/s²
//   like the phone the app was tuned on. Rests (> MAX_CYCLE_S between strokes)
//   get only a gently rocking boat.
// The output is written with the app's own writer, so /dash and tools/replay.mjs read it.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MOTION_HEAD, GPS_HEAD } from '../site/js/recorder.js';
import { sessionParquet } from '../site/js/parquet.js';

// Course centreline, south (start) to north (finish), checked against the
// OpenStreetMap water outline (© OpenStreetMap contributors, ODbL): every point
// within 40 m of this line between the ends is on the water.
export const COURSE = Object.freeze({ south: [51.991132, 4.557257], north: [52.007122, 4.565938] });
export const LANE_M = 15;          // up the course this far east of the centreline, back as far west
export const MAX_CYCLE_S = 6;      // a longer gap between strokes is a rest
export const HZ = 60;

const R = 6371008.8, RAD = Math.PI / 180;

// Seeded PRNG (mulberry32) and a normal from it, so a re-run gives the same file.
export function rng(seed) {
  let a = seed >>> 0;
  const u = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const n = () => Math.sqrt(-2 * Math.log(u() || 1e-12)) * Math.cos(2 * Math.PI * u());
  return { u, n };
}

const hms = (s) => { const [h, m, sec] = s.split(':').map(Number); return h * 3600 + m * 60 + sec; };

// SpeedCoach CSV text -> { start: Date|null, strokes: [{ t, d, rate }] } (t in s from the start, d in m)
export function parseSpeedCoach(text) {
  const lines = text.split(/\r?\n/);
  const startLine = lines.find((l) => l.startsWith('Start Time:'));
  const m = startLine && startLine.split(',')[1].match(/(\d+)\/(\d+)\/(\d+) (\d+):(\d+):(\d+)/);
  const start = m ? { y: +m[3], mo: +m[1], d: +m[2], h: +m[4], mi: +m[5], s: +m[6] } : null;
  const at = lines.findIndex((l) => l.startsWith('Per-Stroke Data'));
  if (at < 0) throw new Error('no "Per-Stroke Data:" section; is this a SpeedCoach GPS export?');
  const head = lines[at + 2].split(',');
  const ci = (name) => { const i = head.indexOf(name); if (i < 0) throw new Error(`no ${name} column`); return i; };
  const [cd, ct, cr] = [ci('Distance (GPS)'), ci('Elapsed Time'), ci('Stroke Rate')];
  const strokes = [];
  for (const l of lines.slice(at + 4)) {
    const c = l.split(',');
    if (c.length <= ct || !/^\d/.test(c[0])) continue;
    const t = hms(c[ct]), d = +c[cd];
    if (Number.isFinite(t) && Number.isFinite(d)) strokes.push({ t, d, rate: +c[cr] });
  }
  return { start, strokes };
}

// Local metres east/north around the course's south end.
const kx = R * RAD * Math.cos(COURSE.south[0] * RAD), ky = R * RAD;
const toLatLon = (e, n) => [COURSE.south[0] + n / ky, COURSE.south[1] + e / kx];
const NE = [(COURSE.north[1] - COURSE.south[1]) * kx, (COURSE.north[0] - COURSE.south[0]) * ky];
export const COURSE_M = Math.hypot(...NE);
const ux = NE[0] / COURSE_M, uy = NE[1] / COURSE_M;   // unit vector up the course
const px = uy, py = -ux;                              // unit vector to the right going up (east-ish)
const BEARING = Math.atan2(ux, uy) / RAD;             // ~18.5 deg

// Distance rowed -> position and heading on a loop: up the east lane, a
// half-circle turn at the north end, down the west lane, a turn at the south end.
export function trackAt(dist) {
  const L = COURSE_M, turn = Math.PI * LANE_M, lap = 2 * L + 2 * turn;
  let s = ((dist % lap) + lap) % lap;
  let along, side, heading;
  if (s < L) { along = s; side = LANE_M; heading = BEARING; }
  else if ((s -= L) < turn) { const a = s / LANE_M; along = L + LANE_M * Math.sin(a); side = LANE_M * Math.cos(a); heading = BEARING - a / RAD; }
  else if ((s -= turn) < L) { along = L - s; side = -LANE_M; heading = BEARING + 180; }
  else { s -= L; const a = s / LANE_M; along = -LANE_M * Math.sin(a); side = -LANE_M * Math.cos(a); heading = BEARING + 180 - a / RAD; }
  const e = along * ux + side * px, n = along * uy + side * py;
  return { latlon: toLatLon(e, n), heading: ((heading % 360) + 360) % 360 };
}

// Boat's fore-aft acceleration (m/s²) at time tau (s) after the catch, in a
// stroke cycle of length T s. Roughly a single scull: a sharp check at the
// catch, the drive push, the surge as the rower comes forward on the recovery.
export function strokeAccel(tau, T, power = 1) {
  const drive = Math.min(1.05, 0.48 * T);
  const g = (x, mu, sd) => Math.exp(-0.5 * ((x - mu) / sd) ** 2);
  let a = -4.5 * g(tau, 0.06, 0.07);                                        // catch
  if (tau > 0.12 && tau < drive) a += 3.2 * Math.sin(Math.PI * (tau - 0.12) / (drive - 0.12)); // drive
  const rec = T - drive;
  if (tau >= drive) { const x = (tau - drive) / rec; a += 1.0 * Math.sin(Math.PI * x) - 1.6 * g(x, 0.9, 0.08); } // recovery
  return a * power;
}

// Mean of strokeAccel over a cycle, removed so the boat doesn't gain speed every stroke.
function cycleMean(T) { let s = 0; const n = 200; for (let i = 0; i < n; i++) s += strokeAccel((i + 0.5) * T / n, T); return s / n; }

// Phone mount: gravity along about (-0.37, 0.63, 0.66) in phone axes, like the
// real 16 Dec session. Columns of PHONE map boat (fore, left, up) to phone axes.
function mount() {
  const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const up = norm([-0.37, 0.63, 0.66]);
  const fore = norm(cross([1, 0, 0], up).map((x, i) => x + 0.3 * cross(up, [0, 0, 1])[i]));
  const left = cross(up, fore);
  return (f, l, u) => [0, 1, 2].map((i) => f * fore[i] + l * left[i] + u * up[i]);
}

// SpeedCoach strokes -> { motion, gps } CSV texts and session meta.
export function synthesize({ start, strokes }, { seed = 1, startMs } = {}) {
  if (strokes.length < 2) throw new Error('need at least 2 strokes');
  const { n: noise, u: unif } = rng(seed);
  const toPhone = mount();
  const t0 = startMs ?? (start ? Date.UTC(start.y, start.mo - 1, start.d, start.h, start.mi, start.s) : 0);
  const end = strokes[strokes.length - 1].t + 5;

  // catch times and cycle lengths; SpeedCoach times are taken as the catches
  const cycles = strokes.map((s, k) => {
    const next = strokes[k + 1];
    const gap = next ? next.t - s.t : Infinity;
    const T = gap <= MAX_CYCLE_S ? gap : Math.min(MAX_CYCLE_S, 60 / Math.max(s.rate || 20, 10), 3.5);
    return { t: s.t, T, power: 0.85 + 0.3 * unif(), mean: 0 };
  });
  for (const c of cycles) c.mean = cycleMean(c.T);

  // distance at time t: linear between strokes
  const distAt = (t) => {
    if (t <= strokes[0].t) return strokes[0].d * Math.max(0, t) / Math.max(strokes[0].t, 1e-3);
    let lo = 0, hi = strokes.length - 1;
    if (t >= strokes[hi].t) return strokes[hi].d;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (strokes[mid].t <= t) lo = mid; else hi = mid; }
    const a = strokes[lo], b = strokes[hi];
    return a.d + (b.d - a.d) * (t - a.t) / (b.t - a.t);
  };

  // motion
  const r1 = (x) => (Math.round(x * 10) / 10).toFixed(1);
  const motion = [MOTION_HEAD];
  let k = 0, ph1 = 0, ph2 = 0, t = 0, roll = 0;
  while (t < end) {
    const dt = 1 / HZ + 0.0012 * noise();
    t += dt;
    while (k + 1 < cycles.length && cycles[k + 1].t <= t) k++;
    const c = cycles[k];
    const tau = t - c.t;
    const rowing = tau >= 0 && tau < c.T;
    const fore = rowing ? c.power * (strokeAccel(tau, c.T) - c.mean) : 0;
    // hull vibration (2-6 Hz) and heave/roll that come with the stroke
    ph1 += 2 * Math.PI * 3.3 * dt; ph2 += 2 * Math.PI * 5.1 * dt;
    const vib = (rowing ? 0.7 : 0.15) * Math.sin(ph1) + (rowing ? 0.4 : 0.1) * Math.sin(ph2);
    roll += (-roll * 0.5 + 0.6 * noise()) * dt;
    const heave = rowing ? 0.8 * Math.sin(2 * Math.PI * tau / c.T + 1) : 0.2 * Math.sin(ph1 / 7);
    const lin = toPhone(fore + vib + 0.25 * noise(), 0.6 * vib + 0.25 * noise(), heave + 0.5 * vib + 0.25 * noise());
    const gUp = toPhone(0, 9.81 * Math.sin(roll * 0.05), 9.81 * Math.cos(roll * 0.05));
    const g = lin.map((x, i) => x + gUp[i]);
    const rot = [2 * noise(), 2 * noise() + 15 * roll * 0.05, 1.5 * noise()];
    motion.push([(t * 1000).toFixed(1), (dt * 1000).toFixed(1), ...lin.map(r1), ...g.map(r1), ...rot.map((x) => x.toFixed(2))].join(','));
  }

  // GPS, 1 Hz, from the first second
  const gps = [GPS_HEAD];
  let prev = null, je = 0, jn = 0;
  for (let s = 1; s < end; s++) {
    const d = distAt(s);
    const { latlon, heading } = trackAt(d);
    // GPS error wanders slowly rather than jumping every fix: ~1.5 m, ~20 s memory
    je += -je / 20 + 0.47 * noise(); jn += -jn / 20 + 0.47 * noise();
    const jitter = [jn / ky, je / kx];
    const speed = prev === null ? 0 : Math.max(0, d - prev);
    prev = d;
    const ms = s * 1000 + Math.round(40 * unif());
    gps.push([s * 1000, ms, (latlon[0] + jitter[0]).toFixed(7), (latlon[1] + jitter[1]).toFixed(7),
      (3 + 2 * unif()).toFixed(1), (-6 + noise()).toFixed(1), '', speed.toFixed(2), speed > 0.3 ? heading.toFixed(1) : ''].join(','));
  }

  const shift = (lines, cols) => lines.map((l, i) => {
    if (!i) return l;
    const c = l.split(',');
    for (const j of cols) c[j] = (+c[j] + t0).toFixed(j === 0 && lines === motion ? 1 : 0);
    return c.join(',');
  });
  const meta = {
    id: 'synthetic',
    startedAt: new Date(t0).toISOString(),
    endedAt: new Date(t0 + end * 1000).toISOString(),
    ua: 'synthetic',
    source: 'synthetic: SpeedCoach per-stroke data on the Willem-Alexander Baan (tools/synth-session.mjs)',
    strokes: strokes.length,
    distance_m: strokes[strokes.length - 1].d,
  };
  return { motion: shift(motion, [0]).join('\n') + '\n', gps: shift(gps, [0, 1]).join('\n') + '\n', meta };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name, dflt) => { const i = args.indexOf(name); return i < 0 ? dflt : args.splice(i, 2)[1]; };
  const seed = +opt('--seed', 1);
  const startIso = opt('--start', null);
  const [src, dst] = args;
  if (!src || !dst) { console.error('usage: node tools/synth-session.mjs speedcoach.csv out.parquet [--seed N] [--start ISO-time]'); process.exit(1); }
  const sc = parseSpeedCoach(readFileSync(src, 'utf8'));
  // SpeedCoach start time is local; Europe/Amsterdam in winter is UTC+1
  const startMs = startIso ? Date.parse(startIso) : (sc.start ? Date.UTC(sc.start.y, sc.start.mo - 1, sc.start.d, sc.start.h - 1, sc.start.mi, sc.start.s) : 0);
  const files = synthesize(sc, { seed, startMs });
  const buf = sessionParquet(files);
  writeFileSync(dst, new Uint8Array(buf));
  console.error(`${dst}: ${sc.strokes.length} strokes, ${files.meta.distance_m} m, ` +
    `${files.motion.split('\n').length - 2} motion samples, ${files.gps.split('\n').length - 2} GPS fixes, ${(buf.byteLength / 1e6).toFixed(2)} MB`);
}
