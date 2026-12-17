// Stroke detection that always counts a stroke at the catch.
//
// Same input as stroke.js: samples { t (ms), ax, ay, az } with gravity, and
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
//    at the catch. The heavy smoothing runs about 0.2 s behind the boat, so
//    the catch's time is then taken from a lightly smoothed copy of the signal:
//    its lowest point in the CATCH_LOOKBACK before the smoothed dip.
// 7. at the start, the strokes rowed before the forward direction was known
//    (the first two or three) are counted as soon as it is.
// The rate is worked out separately, by StrokeRate (rate.js), from the dips.
//
// Tuned on the 16 Dec 2026 session (see test/fixtures/README.md): about as
// close to the offline reference rate as stroke.js, but the count always
// lands on the catch instead of switching between the catch and the drive.

export const DEFAULTS = Object.freeze({
  TAU_GRAVITY: 1.0,      // s, gravity estimate
  TAU_SMOOTH: 0.15,      // s, each of the two low-pass stages on the horizontal signal
  TAU_BASE: 3.0,         // s, slow baseline removed from the fore-aft signal
  AXIS_WINDOW: 10000,    // ms of horizontal samples used to find the axis
  MIN_GAP: 1.0,          // s between catches (60 spm max)
  MAX_GAP: 6.0,          // s; longer than this and the rate is unknown (10 spm min)
  MIN_SWING: 0.6,        // m/s², a turning point needs at least this swing
  SWING_FRACTION: 0.5,   // ... or this fraction of the recent top-to-bottom height
  SWING_HALF_LIFE: 4,    // s, how fast that height forgets a big stroke
  ORIENT_VOTES: 30,      // votes kept for the forward direction; it flips at half this
  MIN_STROKE: 0.8,       // m/s² from the catch's dip up to the drive's push
  MAX_DRIVE: 2.0,        // s from the catch's dip to the push, at most
  RATE_STROKES: 3,
  MAX_SAMPLE_GAP: 0.5,
  MAX_TILT: 8,           // degrees the phone may tilt quickly before strokes around it are ignored   // s without samples that breaks off the stroke in progress       // the rate is the average over this many strokes (rate.js)
  TAU_FAST: 0.05,        // s, light low-pass used only to time the catch
  CATCH_LOOKBACK: 0.5,   // s before the smoothed dip searched for the actual catch
});

import { StrokeRate } from './rate.js';

const ema = (prev, x, dt, tau) => prev + (x - prev) * (dt / (tau + dt));

export class CatchDetector {
  constructor(options = {}) {
    this.p = Object.assign({}, DEFAULTS, options);
    this.reset();
  }

  reset() {
    this.last = null;          // last sample time, ms
    this.g = null;             // gravity estimate [x, y, z]
    this.f1 = null;            // horizontal acceleration, first low-pass stage
    this.f2 = null;            // second low-pass stage
    this.buf = [];             // recent smoothed horizontal acceleration [t, x, y, z]
    this.axis = null;          // unit fore-aft axis
    this.axisAt = 0;
    this.base = 0;
    this.x = 0;                // fore-aft signal, m/s²
    this.fast = null;          // lightly smoothed horizontal acceleration
    this.recent = [];          // [t, lightly smoothed fore-aft] for the last few seconds
    this.early = [];           // turning points seen before the forward direction was known
    this.seek = 1;             // looking for a top (1) or a bottom (-1)
    this.ext = 0;              // the extreme so far, and when
    this.extAt = 0;
    this.height = 0;           // recent top-to-bottom height, m/s²
    this.turns = [];           // last turning points { t, v, kind: 1 top, -1 bottom }
    this.votes = 0;            // forward-direction votes, -ORIENT_VOTES..ORIENT_VOTES
    this.orient = 0;           // +1: forward is +x, -1: forward is -x, 0: not known yet
    this.sign = 0;             // 0 or 1, as in stroke.js: 1 when forward is -x
    this.strokes = [];         // catch times, ms
    this.dips = [];            // the smoothed dips behind them, ms: steadier, so the rate uses these
    this.added = [];           // catch times counted by the last push (usually none or one)
    this.rater = new StrokeRate({ maxGap: this.p.MAX_GAP, strokes: this.p.RATE_STROKES });
    this.lastStrokeAt = null;
    this.count = 0;
    this.gSlow = null;         // slow gravity, to notice the phone being moved
    this.handledUntil = -Infinity;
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
      this.seek = 1; this.ext = -Infinity; this.turns = []; this.recent = []; this.early = [];
    }
    const dt = this.last === null ? 0 : Math.min(0.2, Math.max(0, (s.t - this.last) / 1000));
    this.last = s.t;
    const hasLinear = s.lx !== undefined && s.lx !== null && Number.isFinite(s.lx);
    const gNow = hasLinear ? [s.ax - s.lx, s.ay - s.ly, s.az - s.lz] : [s.ax, s.ay, s.az];
    if (this.g === null) { this.g = gNow; return null; }
    this.g = this.g.map((v, i) => ema(v, gNow[i], dt, this.p.TAU_GRAVITY));
    // the phone tilting (picked up, knocked, remounted) moves the gravity
    // direction quickly; strokes around that are the hand, not the boat
    this.gSlow = this.gSlow ? this.gSlow.map((v, i) => ema(v, this.g[i], dt, 5)) : this.g.slice();
    const cos = (this.g[0] * this.gSlow[0] + this.g[1] * this.gSlow[1] + this.g[2] * this.gSlow[2]) / ((Math.hypot(...this.g) * Math.hypot(...this.gSlow)) || 1);
    if (cos < Math.cos(this.p.MAX_TILT * Math.PI / 180)) this.handledUntil = s.t + 3000;

    // acceleration without gravity, then without its vertical part
    let a = hasLinear ? [s.lx, s.ly, s.lz] : [s.ax - this.g[0], s.ay - this.g[1], s.az - this.g[2]];
    const gn = Math.hypot(...this.g) || 1;
    const down = this.g.map((v) => v / gn);
    const vert = a[0] * down[0] + a[1] * down[1] + a[2] * down[2];
    a = a.map((v, i) => v - vert * down[i]);

    this.fast = this.fast ? this.fast.map((v, i) => ema(v, a[i], dt, this.p.TAU_FAST)) : a;
    this.f1 = this.f1 ? this.f1.map((v, i) => ema(v, a[i], dt, this.p.TAU_SMOOTH)) : a;
    this.f2 = this.f2 ? this.f2.map((v, i) => ema(v, this.f1[i], dt, this.p.TAU_SMOOTH)) : this.f1;
    const f = this.f2;
    this.buf.push([s.t, f[0], f[1], f[2]]);
    while (this.buf.length && this.buf[0][0] < s.t - this.p.AXIS_WINDOW) this.buf.shift();
    if (!this.axis || s.t - this.axisAt > 1000) this.findAxis(s.t);
    if (!this.axis) return null;

    const along = f[0] * this.axis[0] + f[1] * this.axis[1] + f[2] * this.axis[2];
    this.base = ema(this.base, along, dt, this.p.TAU_BASE);
    const x = this.x = along - this.base;
    const quick = this.fast[0] * this.axis[0] + this.fast[1] * this.axis[1] + this.fast[2] * this.axis[2] - this.base;
    this.recent.push([s.t, quick]);
    while (this.recent.length && this.recent[0][0] < s.t - 1000 * (this.p.CATCH_LOOKBACK + this.p.MAX_GAP * 2)) this.recent.shift();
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

  // The catch itself: the lowest point (seen forward) of the lightly smoothed
  // signal shortly before the heavily smoothed dip at t.
  catchTime(t) {
    let best = t, low = Infinity;
    for (const [tt, v] of this.recent) {
      if (tt < t - 1000 * this.p.CATCH_LOOKBACK || tt > t) continue;
      if (this.orient * v < low) { low = this.orient * v; best = tt; }
    }
    return best;
  }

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
    if (this.buf.length < 60) return;
    this.axisAt = now;
    const n = this.buf.length;
    const m = [0, 0, 0];
    for (const r of this.buf) for (let i = 0; i < 3; i++) m[i] += r[i + 1] / n;
    const c = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (const r of this.buf) for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) c[i][j] += (r[i + 1] - m[i]) * (r[j + 1] - m[j]) / n;
    let v = this.axis ? this.axis.slice() : [1, 0.5, 0.25];
    for (let it = 0; it < 30; it++) {
      const w = [0, 1, 2].map((i) => c[i][0] * v[0] + c[i][1] * v[1] + c[i][2] * v[2]);
      const len = Math.hypot(...w);
      if (!len) return;
      v = w.map((x) => x / len);
    }
    // keep the axis pointing the same way as before so forward stays forward
    if (this.axis && v[0] * this.axis[0] + v[1] * this.axis[1] + v[2] * this.axis[2] < 0) v = v.map((x) => -x);
    this.axis = v;
  }

  // Strokes per minute, or null when there is no rate to show (see rate.js).
  // It is fed the smoothed dips: the exact catch times wobble by a tenth of a
  // second with the hull's vibration, the dips don't.
  rate(now) { return this.rater.rate(now); }
}
