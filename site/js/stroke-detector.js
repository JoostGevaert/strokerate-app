// Counts a stroke at each catch, from the phone's accelerometer.
//
// Input: samples { t (ms), ax, ay, az } with gravity, and optionally
// { lx, ly, lz } without it (the browser's own gravity-free acceleration).
//
// 1. Remove gravity and the vertical part, smooth twice to damp the hull's
//    vibration, and project onto the fore-aft axis (the main direction of the
//    horizontal acceleration).
// 2. Split that signal into dips and pushes with a zigzag: a turning point
//    counts once the signal has moved back by a swing that adapts to the
//    recent stroke height.
// 3. Find which way is forward from timing: the drive (catch dip to push) is
//    shorter than the recovery. Every stroke votes; the phone stays put, so
//    the direction only flips on a strong majority.
// 4. A dip followed within MAX_DRIVE by a push at least MIN_STROKE higher is
//    one stroke, counted at the catch (the smoothed dip less CATCH_DELAY).
// The rate is worked out from the strokes by StrokeRate (stroke-rate.js).

// Saved with each outing's summary. Bump it with every change to how strokes
// are found or counted, or how the rate is averaged (this file, stroke-rate.js or
// moving.js); test/summary.test.mjs fails until you do.
export const STROKE_DETECTOR = '1.2';

// The detector's settings, in groups by the step they belong to. Written as JSON,
// so /stroke-detector can copy tuned values straight in. Each one is a number, or
// { value, and for its slider min, max, step, unit, label, help }.
export const PARAMETERS = {
  "Clean up the signal": {
    "TAU_GRAVITY": { "value": 1, "min": 0.2, "max": 5, "step": 0.1, "unit": "s", "label": "Gravity smoothing", "help": "How slowly the stroke detector follows which way is down: a running average over about this long. Also used, for the tilt, when the phone removes gravity itself." },
    "TAU_SMOOTH": { "value": 0.15, "min": 0.02, "max": 0.5, "step": 0.01, "unit": "s", "label": "Smoothing", "help": "Each of the two low-pass stages. Higher is calmer, but later." },
    "TAU_BASE": { "value": 3, "min": 0.5, "max": 10, "step": 0.1, "unit": "s", "label": "Baseline", "help": "Slow drift removed from the fore-aft signal." }
  },
  "Find the boat's direction": {
    "AXIS_WINDOW": { "value": 10000, "min": 2000, "max": 30000, "step": 1000, "unit": "ms", "label": "Axis window", "help": "Data used to find the fore-aft axis." },
    "AXIS_MIN_SPREAD": { "value": 0.04, "min": 0, "max": 0.5, "step": 0.01, "unit": "(m/s²)²", "label": "Keep axis below", "help": "With less movement along the axis than this (resting), the axis stays as it was." },
    "ORIENT_VOTES": { "value": 30, "min": 2, "max": 60, "step": 1, "unit": "votes", "label": "Direction votes", "help": "Strokes of evidence kept for which way is forward; it flips at half." }
  },
  "Spot the dips and pushes": {
    "MIN_SWING": { "value": 0.6, "min": 0.2, "max": 3, "step": 0.05, "unit": "m/s²", "label": "Minimum swing", "help": "A dip or top counts once the signal has turned back at least this much." },
    "SWING_FRACTION": { "value": 0.5, "min": 0.1, "max": 0.9, "step": 0.05, "unit": "", "label": "Swing fraction", "help": "... or this fraction of the recent top-to-bottom height, if more." },
    "SWING_HALF_LIFE": { "value": 4, "min": 0.5, "max": 15, "step": 0.5, "unit": "s", "label": "Height half-life", "help": "How fast that height forgets a big stroke." }
  },
  "Decide what is a stroke": {
    "MIN_STROKE": { "value": 0.8, "min": 0, "max": 5, "step": 0.1, "unit": "m/s²", "label": "Minimum stroke", "help": "From the catch's dip up to the drive's push. Lighter dips, with no drive behind them, are not strokes." },
    "MAX_DRIVE": { "value": 2, "min": 0.8, "max": 3, "step": 0.1, "unit": "s", "label": "Longest drive", "help": "From the catch's dip to the push." },
    "MIN_GAP": { "value": 1, "min": 0.5, "max": 3, "step": 0.05, "unit": "s", "label": "Minimum gap", "help": "Between catches (1 s is 60 spm at most)." },
    "CATCH_DELAY": { "value": 0.2, "min": 0, "max": 0.5, "step": 0.01, "unit": "s", "label": "Catch delay", "help": "How long after the catch the smoothed dip comes." },
    "MAX_SAMPLE_GAP": { "value": 0.5, "min": 0.1, "max": 3, "step": 0.1, "unit": "s", "label": "Sample gap", "help": "Without samples this long, the stroke in progress is broken off." }
  },
  "Ignore the phone being handled": {
    "MAX_TILT": { "value": 8, "min": 2, "max": 30, "step": 1, "unit": "°", "label": "Tilt", "help": "The phone may tilt this much before strokes around it are ignored." },
    "TILT_HOLD": { "value": 1, "min": 0, "max": 3, "step": 0.1, "unit": "s", "label": "Tilt lasting", "help": "How long the tilt must last; the boat pitching at a piece's start is shorter." }
  },
  "Show the stroke rate": {
    "RATE_STROKES": { "value": 3, "min": 1, "max": 8, "step": 1, "unit": "strokes", "label": "Stroke rate over", "help": "The stroke rate shown is the average over this many strokes." },
    "MAX_GAP": { "value": 6, "min": 2, "max": 15, "step": 0.5, "unit": "s", "label": "Maximum gap", "help": "With no stroke for this long, the stroke rate shows --." }
  }
};
for (const group of Object.values(PARAMETERS)) { for (const p of Object.values(group)) Object.freeze(p); Object.freeze(group); }
Object.freeze(PARAMETERS);

// { NAME: value } from PARAMETERS.
export const parameterValues = (groups) => Object.fromEntries(Object.values(groups).flatMap((g) => Object.entries(g).map(([k, p]) => [k, typeof p === 'number' ? p : p.value])));
const VALUES = Object.freeze(parameterValues(PARAMETERS));

import { StrokeRate } from './stroke-rate.js';

const ema = (prev, x, dt, tau) => prev + (x - prev) * (dt / (tau + dt));

export class StrokeDetector {
  constructor(options = {}) {
    this.p = Object.assign({}, VALUES, options);
    this.reset();
  }

  reset() {
    this.last = null;          // last sample time, ms
    this.g = null;             // gravity estimate [x, y, z]
    this.f1 = null;            // horizontal acceleration, first low-pass stage
    this.f2 = null;            // second low-pass stage
    this.buf = [];             // recent smoothed horizontal acceleration [t, x, y, z], from bufStart on
    this.bufStart = 0;
    this.axis = null;          // unit fore-aft axis
    this.axisAt = 0;
    this.spread = 0;           // variance along the axis at the last update, (m/s²)²
    this.base = 0;
    this.x = 0;                // fore-aft signal, m/s²
    this.early = [];           // turning points seen before the forward direction was known
    this.seek = 1;             // looking for a top (1) or a bottom (-1)
    this.ext = 0;              // the extreme so far, and when
    this.extAt = 0;
    this.height = 0;           // recent top-to-bottom height, m/s²
    this.turns = [];           // last turning points { t, v, kind: 1 top, -1 bottom }
    this.votes = 0;            // forward-direction votes, -ORIENT_VOTES..ORIENT_VOTES
    this.orient = 0;           // +1: forward is +x, -1: forward is -x, 0: not known yet
    this.sign = 0;             // 1 when forward is -x
    this.strokes = [];         // catch times, ms
    this.dips = [];            // the smoothed dips behind them, ms: steadier, so the rate uses these
    this.added = [];           // catch times counted by the last push (usually none or one)
    this.rater = new StrokeRate({ maxGap: this.p.MAX_GAP, strokes: this.p.RATE_STROKES });
    this.lastStrokeAt = null;
    this.count = 0;
    this.gSlow = null;         // slow gravity, to notice the phone being moved
    this.handledUntil = -Infinity;
    this.tiltSince = null;     // when the phone started tilting, ms
  }

  // The swing a turning point needs, m/s².
  swing() { return Math.max(this.p.MIN_SWING, this.p.SWING_FRACTION * this.height); }

  // Returns a catch time (ms) when this sample confirms one, else null. All
  // catches it confirms are in this.added (several when the forward direction
  // has just been found and the earlier strokes count too).
  push(s) {
    this.added = [];
    // a gap in the samples breaks off the stroke in progress
    if (this.last !== null && s.t - this.last > 1000 * this.p.MAX_SAMPLE_GAP) {
      this.seek = 1; this.ext = -Infinity; this.turns = []; this.early = [];
    }
    const dt = this.last === null ? 0 : Math.min(0.2, Math.max(0, (s.t - this.last) / 1000));
    this.last = s.t;
    // per axis, without new arrays: this runs for every sample
    const P = this.p;
    const hasLinear = s.lx !== undefined && s.lx !== null && Number.isFinite(s.lx);
    const n0 = hasLinear ? s.ax - s.lx : s.ax, n1 = hasLinear ? s.ay - s.ly : s.ay, n2 = hasLinear ? s.az - s.lz : s.az;
    if (this.g === null) { this.g = [n0, n1, n2]; return null; }
    const g = this.g;
    g[0] = ema(g[0], n0, dt, P.TAU_GRAVITY); g[1] = ema(g[1], n1, dt, P.TAU_GRAVITY); g[2] = ema(g[2], n2, dt, P.TAU_GRAVITY);
    // the phone tilting for a while (picked up, knocked) means strokes around
    // it are the hand, not the boat; a short tilt is the boat pitching
    const gs = this.gSlow;
    if (gs) { gs[0] = ema(gs[0], g[0], dt, 5); gs[1] = ema(gs[1], g[1], dt, 5); gs[2] = ema(gs[2], g[2], dt, 5); }
    else this.gSlow = g.slice();
    const sl = this.gSlow;
    const gn = Math.hypot(g[0], g[1], g[2]);
    const cos = (g[0] * sl[0] + g[1] * sl[1] + g[2] * sl[2]) / ((gn * Math.hypot(sl[0], sl[1], sl[2])) || 1);
    if (cos < Math.cos(P.MAX_TILT * Math.PI / 180)) {
      if (this.tiltSince === null) this.tiltSince = s.t;
      if (s.t - this.tiltSince >= 1000 * P.TILT_HOLD) this.handledUntil = s.t + 3000;
    } else this.tiltSince = null;

    // acceleration without gravity, then without its vertical part
    let a0 = hasLinear ? s.lx : s.ax - g[0], a1 = hasLinear ? s.ly : s.ay - g[1], a2 = hasLinear ? s.lz : s.az - g[2];
    const gd = gn || 1;
    const d0 = g[0] / gd, d1 = g[1] / gd, d2 = g[2] / gd;
    const vert = a0 * d0 + a1 * d1 + a2 * d2;
    a0 = a0 - vert * d0; a1 = a1 - vert * d1; a2 = a2 - vert * d2;

    const f1 = this.f1, f2 = this.f2;
    if (f1) { f1[0] = ema(f1[0], a0, dt, P.TAU_SMOOTH); f1[1] = ema(f1[1], a1, dt, P.TAU_SMOOTH); f1[2] = ema(f1[2], a2, dt, P.TAU_SMOOTH); }
    else this.f1 = [a0, a1, a2];
    if (f2) { f2[0] = ema(f2[0], this.f1[0], dt, P.TAU_SMOOTH); f2[1] = ema(f2[1], this.f1[1], dt, P.TAU_SMOOTH); f2[2] = ema(f2[2], this.f1[2], dt, P.TAU_SMOOTH); }
    else this.f2 = this.f1.slice();
    const f = this.f2;
    // keep the last AXIS_WINDOW for the axis
    this.buf.push([s.t, f[0], f[1], f[2]]);
    while (this.bufStart < this.buf.length && this.buf[this.bufStart][0] < s.t - P.AXIS_WINDOW) this.bufStart++;
    if (this.bufStart > 4096) { this.buf = this.buf.slice(this.bufStart); this.bufStart = 0; }
    if (!this.axis || s.t - this.axisAt > 1000) this.findAxis(s.t);
    if (!this.axis) return null;

    const along = f[0] * this.axis[0] + f[1] * this.axis[1] + f[2] * this.axis[2];
    this.base = ema(this.base, along, dt, this.p.TAU_BASE);
    const x = this.x = along - this.base;
    this.height *= Math.pow(0.5, dt / this.p.SWING_HALF_LIFE);

    // zigzag: follow the extreme until the signal turns back by a full swing
    if (this.seek * (x - this.ext) > 0) { this.ext = x; this.extAt = s.t; return null; }
    if (this.seek * (this.ext - x) < this.swing()) return null;
    const turn = { t: this.extAt, v: this.ext, kind: this.seek };
    const prev = this.turns[this.turns.length - 1];
    if (prev) this.height = Math.max(this.height, Math.abs(turn.v - prev.v));
    this.turns.push(turn);
    if (this.turns.length > 4) this.turns.shift();
    this.seek = -this.seek; this.ext = x; this.extAt = s.t;
    const before = this.orient;
    this.vote();
    if (this.orient === 0) {
      this.early.push(turn);
      while (this.early.length && this.early[0].t < turn.t - 3000 * this.p.MAX_GAP) this.early.shift();
      return null;
    }
    // just found which way is forward: the strokes seen so far count too
    const turns = before === 0 ? [...this.early, turn] : this.turns.slice(-2);
    this.early = [];
    for (let i = 1; i < turns.length; i++) this.stroke(turns[i - 1], turns[i]);
    return this.added.length ? this.added[this.added.length - 1] : null;
  }

  // A catch (a dip, seen forward) followed soon by a clearly higher push.
  stroke(dip, top) {
    const o = this.orient;
    if (dip.kind !== -o || top.kind !== o) return;
    if (top.t - dip.t > 1000 * this.p.MAX_DRIVE || o * (top.v - dip.v) < this.p.MIN_STROKE) return;
    if (dip.t - 3000 < this.handledUntil) return;     // the phone was being moved
    this.count1(dip.t);
  }

  count1(dipAt) {
    const at = this.catchTime(dipAt);
    if (this.lastStrokeAt !== null && (at - this.lastStrokeAt) / 1000 < this.p.MIN_GAP) return;
    this.strokes.push(at);
    this.dips.push(dipAt);
    if (this.strokes.length > 12) { this.strokes.shift(); this.dips.shift(); }
    this.rater.stroke(dipAt);
    this.lastStrokeAt = at;
    this.count++;
    this.added.push(at);
  }

  // The catch itself: the smoothed dip at t, less the smoothing's delay.
  catchTime(t) { return t - 1000 * this.p.CATCH_DELAY; }

  // One vote per turning point, from the last three x, y, z: if x and z are
  // dips, forward is +x when x -> y (the drive) is quicker than y -> z.
  vote() {
    const n = this.turns.length;
    if (n < 3) return;
    const [x, y, z] = this.turns.slice(-3);
    const d1 = y.t - x.t, d2 = z.t - y.t;
    if (d1 + d2 > this.p.MAX_GAP * 1000 || Math.abs(d2 - d1) < 0.1 * (d1 + d2)) return;
    const V = this.p.ORIENT_VOTES;
    this.votes = Math.max(-V, Math.min(V, this.votes - x.kind * (d1 < d2 ? 1 : -1)));
    const want = Math.sign(this.votes);
    if (this.orient === 0 ? Math.abs(this.votes) >= 2 : want === -this.orient && Math.abs(this.votes) >= V / 2) {
      this.orient = want;
      this.sign = want > 0 ? 0 : 1;
    }
  }

  // Principal axis of the horizontal acceleration (power iteration on 3x3 covariance).
  findAxis(now) {
    const buf = this.buf, b0 = this.bufStart, n = buf.length - b0;
    if (n < 60) return;
    this.axisAt = now;
    let m0 = 0, m1 = 0, m2 = 0;
    for (let k = b0; k < buf.length; k++) { const r = buf[k]; m0 += r[1] / n; m1 += r[2] / n; m2 += r[3] / n; }
    let c00 = 0, c01 = 0, c02 = 0, c10 = 0, c11 = 0, c12 = 0, c20 = 0, c21 = 0, c22 = 0;
    for (let k = b0; k < buf.length; k++) {
      const r = buf[k], x = r[1] - m0, y = r[2] - m1, z = r[3] - m2;
      c00 += x * x / n; c01 += x * y / n; c02 += x * z / n;
      c10 += y * x / n; c11 += y * y / n; c12 += y * z / n;
      c20 += z * x / n; c21 += z * y / n; c22 += z * z / n;
    }
    let v = this.axis ? this.axis.slice() : [1, 0.5, 0.25];
    for (let it = 0; it < 30; it++) {
      const w0 = c00 * v[0] + c01 * v[1] + c02 * v[2], w1 = c10 * v[0] + c11 * v[1] + c12 * v[2], w2 = c20 * v[0] + c21 * v[1] + c22 * v[2];
      const len = Math.hypot(w0, w1, w2);
      if (!len) return;
      v = [w0 / len, w1 / len, w2 / len];
    }
    // during a rest there is too little signal for a reliable axis: keep the old one
    const spread = c00 * v[0] * v[0] + c11 * v[1] * v[1] + c22 * v[2] * v[2] + 2 * (c01 * v[0] * v[1] + c02 * v[0] * v[2] + c12 * v[1] * v[2]);
    this.spread = spread;
    if (this.axis && spread < this.p.AXIS_MIN_SPREAD) return;
    // keep it pointing the same way, so forward stays forward
    if (this.axis && v[0] * this.axis[0] + v[1] * this.axis[1] + v[2] * this.axis[2] < 0) v = v.map((x) => -x);
    this.axis = v;
  }

  // Strokes per minute, or null (stroke-rate.js). Fed the smoothed dips, which are
  // steadier than the catch times.
  rate(now) { return this.rater.rate(now); }
}
