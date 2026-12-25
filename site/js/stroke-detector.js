// Stroke detection that always counts a stroke at the catch.
//
// Same input as stroke-peak.js: samples { t (ms), ax, ay, az } with gravity, and
// optionally { lx, ly, lz } without it. Steps 1-3 are the same as there:
// gravity, the horizontal plane, two low-pass stages and the fore-aft axis
// (principal component). After that it works differently:
//
// 4. the fore-aft signal is split into turning points with a "zigzag": a top
//    counts once the signal has fallen a set swing below it, a bottom once it
//    has risen that swing above it. The swing adapts to the strokes (a
//    fraction of the recent top-to-bottom height), so small vibration humps
//    are ignored;
// 5. which way along the axis is forward is decided from timing. In every
//    stroke the boat brakes hard at the catch (the dip) and is pushed during
//    the drive (the hump). The drive is shorter than the recovery, so going
//    forward, dip -> hump is quicker than hump -> next dip. Each stroke casts a
//    vote; the phone doesn't move in the boat, so the direction only changes
//    on a strong majority;
// 6. a dip, seen the forward way round, followed within MAX_DRIVE by a push
//    at least MIN_STROKE higher is a catch and its drive: one stroke. It is
//    known once the push is over, about a second after the catch, and counted
//    at the catch. The smoothing runs a steady CATCH_DELAY behind the boat, so
//    the catch is the smoothed dip moved back by that. (Looking for the lowest
//    point in a lightly smoothed copy instead lands on vibration spikes.)
// 7. at the start, the strokes rowed before the forward direction was known
//    (the first two or three) are counted as soon as it is.
// The rate is worked out separately, by StrokeRate (rate.js), from the dips.
//
// Tuned on the 16 Dec 2026 outing (see test/fixtures/README.md): about as
// close to the offline reference rate as stroke-peak.js, but the count always
// lands on the catch instead of switching between the catch and the drive.

// Which detector counted an outing's strokes, saved with its summary (summary.js).
// Bump it with every change to how strokes are found, which count or how rate is
// averaged (this file, rate.js or moving.js); test/summary.test.mjs fails until you do.
export const STROKE_DETECTOR = '1.2';

export const DEFAULTS = Object.freeze({
  TAU_GRAVITY: 1.0,      // s, gravity estimate
  TAU_SMOOTH: 0.15,      // s, each of the two low-pass stages on the horizontal signal
  TAU_BASE: 3.0,         // s, slow baseline removed from the fore-aft signal
  AXIS_WINDOW: 10000,    // ms of horizontal samples used to find the axis
  AXIS_MIN_SPREAD: 0.04, // (m/s²)², variance along the axis below which the axis is kept as it was
  MIN_GAP: 1.0,          // s between catches (60 spm max)
  MAX_GAP: 6.0,          // s; longer than this and the rate is unknown (10 spm min)
  MIN_SWING: 0.6,        // m/s², a turning point needs at least this swing
  SWING_FRACTION: 0.5,   // ... or this fraction of the recent top-to-bottom height
  SWING_HALF_LIFE: 4,    // s, how fast that height forgets a big stroke
  ORIENT_VOTES: 30,      // votes kept for the forward direction; it flips at half this
  MIN_STROKE: 0.8,       // m/s² from the catch's dip up to the drive's push
  MAX_DRIVE: 2.0,        // s from the catch's dip to the push, at most
  RATE_STROKES: 3,       // the rate is the average over this many strokes (rate.js)
  MAX_SAMPLE_GAP: 0.5,   // s without samples that breaks off the stroke in progress
  MAX_TILT: 8,           // degrees the phone may tilt quickly before strokes around it are ignored
  TILT_HOLD: 1.0,        // s the tilt must last: the boat pitching at the first strokes of a piece is shorter
  CATCH_DELAY: 0.2,      // s the smoothed dip comes after the catch (measured on 16 Dec: 0.18-0.25 s)
});

import { StrokeRate } from './rate.js';

const ema = (prev, x, dt, tau) => prev + (x - prev) * (dt / (tau + dt));

export class StrokeDetector {
  constructor(options = {}) {
    this.p = Object.assign({}, DEFAULTS, options);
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
    this.sign = 0;             // 0 or 1, as in stroke-peak.js: 1 when forward is -x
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

  // Returns a catch time (ms) when this sample confirms one, else null. When
  // the forward direction has just been found, the catches before it count too:
  // all of them are in this.added, and the latest is returned.
  push(s) {
    this.added = [];
    // a gap in the samples (the page was in the background, the phone busy):
    // nothing from before it belongs to a stroke after it
    if (this.last !== null && s.t - this.last > 1000 * this.p.MAX_SAMPLE_GAP) {
      this.seek = 1; this.ext = -Infinity; this.turns = []; this.early = [];
    }
    const dt = this.last === null ? 0 : Math.min(0.2, Math.max(0, (s.t - this.last) / 1000));
    this.last = s.t;
    // Written out per axis, without new arrays: it runs for every sample, and on a
    // phone /dash replays a whole outing (hundreds of thousands of samples) at once.
    const P = this.p;
    const hasLinear = s.lx !== undefined && s.lx !== null && Number.isFinite(s.lx);
    const n0 = hasLinear ? s.ax - s.lx : s.ax, n1 = hasLinear ? s.ay - s.ly : s.ay, n2 = hasLinear ? s.az - s.lz : s.az;
    if (this.g === null) { this.g = [n0, n1, n2]; return null; }
    const g = this.g;
    g[0] = ema(g[0], n0, dt, P.TAU_GRAVITY); g[1] = ema(g[1], n1, dt, P.TAU_GRAVITY); g[2] = ema(g[2], n2, dt, P.TAU_GRAVITY);
    // the phone tilting (picked up, knocked, remounted) moves the gravity
    // direction quickly; strokes around that are the hand, not the boat
    const gs = this.gSlow;
    if (gs) { gs[0] = ema(gs[0], g[0], dt, 5); gs[1] = ema(gs[1], g[1], dt, 5); gs[2] = ema(gs[2], g[2], dt, 5); }
    else this.gSlow = g.slice();
    const sl = this.gSlow;
    const gn = Math.hypot(g[0], g[1], g[2]);
    const cos = (g[0] * sl[0] + g[1] * sl[1] + g[2] * sl[2]) / ((gn * Math.hypot(sl[0], sl[1], sl[2])) || 1);
    // (a short tilt is the boat itself: the first catches of a piece pitch it
    // briefly by 8-9 degrees, and those strokes count; 16, 19 and 20 Dec 2026)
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
    // the last AXIS_WINDOW of it, from bufStart on (cheaper than shifting the array each time)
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

  // A stroke is a catch (a dip, seen forward) followed by the drive's push (a
  // top) soon after and clearly higher. Light dips while paddling or drifting,
  // with no drive behind them, don't count.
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

  // One vote per turning point, from the last three: x, y and z. If x and z are
  // bottoms, forward is +x when x -> y (the drive) is quicker than y -> z.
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
    // While the boat drifts or rests there is hardly any fore-aft signal, and the
    // axis of what's left (noise, waves) wanders: it can turn right round and come
    // back pointing aft, and then the strokes after the rest are read backwards
    // until enough votes flip the direction (20 Dec 2026: 75 s of rowing lost).
    // So keep the axis from before the rest until there is signal again.
    const spread = c00 * v[0] * v[0] + c11 * v[1] * v[1] + c22 * v[2] * v[2] + 2 * (c01 * v[0] * v[1] + c02 * v[0] * v[2] + c12 * v[1] * v[2]);
    this.spread = spread;
    if (this.axis && spread < this.p.AXIS_MIN_SPREAD) return;
    // keep the axis pointing the same way as before so forward stays forward
    if (this.axis && v[0] * this.axis[0] + v[1] * this.axis[1] + v[2] * this.axis[2] < 0) v = v.map((x) => -x);
    this.axis = v;
  }

  // Strokes per minute, or null when there is no rate to show (see rate.js).
  // It is fed the smoothed dips: the exact catch times wobble by a tenth of a
  // second with the hull's vibration, the dips don't.
  rate(now) { return this.rater.rate(now); }
}
