// Stroke detection from the phone's accelerometer, for a phone fixed in the
// boat at any angle.
//
// Each sample is { t (ms), ax, ay, az } for acceleration including gravity, and
// optionally { lx, ly, lz } for acceleration without gravity when the browser
// gives it. The detector:
// 1. tracks gravity with a slow average, so it knows which way is down;
// 2. takes the acceleration left over, in the horizontal plane, and smooths it
//    hard (two low-pass stages, about 0.7 Hz). On the water the raw signal is
//    full of 2-6 Hz hull and rigger vibration that is as big as the stroke
//    itself; after smoothing each stroke is one clean hump;
// 3. finds the boat's fore-aft axis as the direction the smoothed horizontal
//    acceleration swings most along (principal component over ~10 s);
// 4. counts one stroke per clear peak of the fore-aft signal, with an adaptive
//    threshold and a minimum gap between strokes. Peaks are tracked on both
//    signs of the axis; the detector sticks with one sign and only switches
//    when the other has been clearly better for several strokes in a row.
// Rate is 60 / (seconds since the previous stroke): the last stroke only.
//
// Tuned on a real 71-minute single scull session (Android, Chrome, 60 Hz,
// see test/fixtures/README.md).

// Defaults, tuned on real data. Pass an object with any of these to
// new StrokeDetector(...) to try other values (the /dash page does).
export const DEFAULTS = Object.freeze({
  TAU_GRAVITY: 1.0,     // s, gravity estimate
  TAU_SMOOTH: 0.15,     // s, each of the two low-pass stages on the horizontal signal
  TAU_BASE: 3.0,        // s, slow baseline removed from the fore-aft signal
  AXIS_WINDOW: 10000,   // ms of horizontal samples used to find the axis
  MIN_GAP: 1.0,         // s between strokes (60 spm max)
  MAX_GAP: 6.0,         // s; longer than this and the rate is unknown (10 spm min)
  MIN_PEAK: 0.6,        // m/s², below this nothing counts as a stroke
  PEAK_HALF_LIFE: 4,    // s, how fast the adaptive threshold forgets a big stroke
  SWITCH_VOTES: 4,      // strokes in a row the other sign must win before switching
  THR_FRACTION: 0.5,    // the threshold is this fraction of the running peak height
});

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
    this.buf = [];             // recent smoothed horizontal acceleration [t, x, y, z]
    this.axis = null;          // unit fore-aft axis
    this.axisAt = 0;
    this.base = 0;
    this.sig = [0, 0];         // fore-aft signal, for each sign
    this.peak = [0, 0];        // running peak height, for each sign
    this.state = [{ armed: true, max: 0, maxAt: 0 }, { armed: true, max: 0, maxAt: 0 }];
    this.strokes = [[], []];   // stroke times for each sign, ms
    this.lastStrokeAt = null;  // ms, last counted stroke
    this.count = 0;            // strokes counted
    this.sign = 0;             // 0 or 1: which sign of the axis gives the strokes
    this.votes = 0;            // strokes in a row that favoured the other sign
  }

  // Returns a stroke time (ms) when this sample completes a stroke, else null.
  push(s) {
    const dt = this.last === null ? 0 : Math.min(0.2, Math.max(0, (s.t - this.last) / 1000));
    this.last = s.t;
    const hasLinear = s.lx !== undefined && s.lx !== null;
    // With the browser's own gravity-free acceleration, gravity is the difference.
    const gNow = hasLinear ? [s.ax - s.lx, s.ay - s.ly, s.az - s.lz] : [s.ax, s.ay, s.az];
    if (this.g === null) { this.g = gNow; return null; }
    this.g = this.g.map((v, i) => ema(v, gNow[i], dt, this.p.TAU_GRAVITY));

    // Acceleration without gravity, then without its vertical part.
    let a = hasLinear
      ? [s.lx, s.ly, s.lz]
      : [s.ax - this.g[0], s.ay - this.g[1], s.az - this.g[2]];
    const gn = Math.hypot(...this.g) || 1;
    const down = this.g.map((v) => v / gn);
    const vert = a[0] * down[0] + a[1] * down[1] + a[2] * down[2];
    a = a.map((v, i) => v - vert * down[i]);

    // Two low-pass stages: keep the stroke, drop the vibration.
    this.f1 = this.f1 ? this.f1.map((v, i) => ema(v, a[i], dt, this.p.TAU_SMOOTH)) : a;
    this.f2 = this.f2 ? this.f2.map((v, i) => ema(v, this.f1[i], dt, this.p.TAU_SMOOTH)) : this.f1;
    const f = this.f2;

    this.buf.push([s.t, f[0], f[1], f[2]]);
    while (this.buf.length && this.buf[0][0] < s.t - this.p.AXIS_WINDOW) this.buf.shift();
    if (!this.axis || s.t - this.axisAt > 1000) this.findAxis(s.t);
    if (!this.axis) return null;

    const along = f[0] * this.axis[0] + f[1] * this.axis[1] + f[2] * this.axis[2];
    this.base = ema(this.base, along, dt, this.p.TAU_BASE);
    const x = along - this.base;
    const hits = [0, 1].map((k) => {
      this.sig[k] = k === 0 ? x : -x;
      return this.detect(k, s.t, dt);
    });
    let hit = hits[this.sign];
    if (hits[0] !== null || hits[1] !== null) {
      const before = this.sign;
      this.chooseSign();
      if (this.sign !== before) {
        // The stroke just seen on the new sign may be the one already counted
        // on the old sign: count it only if it is well clear of that one.
        hit = hits[this.sign];
        const d = this.strokes[this.sign];
        const typical = d.length > 1 ? (d[d.length - 1] - d[0]) / (d.length - 1) : 0;
        if (hit !== null && this.lastStrokeAt !== null && hit - this.lastStrokeAt < 0.6 * typical) hit = null;
      }
    }
    if (hit !== null && this.lastStrokeAt !== null && (hit - this.lastStrokeAt) / 1000 < this.p.MIN_GAP) hit = null;
    if (hit !== null) {
      this.lastStrokeAt = hit;
      this.count++;
    }
    return hit;
  }

  // Current threshold for one sign of the fore-aft signal, m/s².
  threshold(k) { return Math.max(this.p.MIN_PEAK, this.peak[k] * this.p.THR_FRACTION); }

  // Peak detection with hysteresis on one sign of the fore-aft signal.
  detect(k, t, dt) {
    const v = this.sig[k], st = this.state[k];
    const thr = this.threshold(k);
    const prev = this.strokes[k][this.strokes[k].length - 1];
    this.peak[k] *= Math.pow(0.5, dt / this.p.PEAK_HALF_LIFE);
    if (st.armed) {
      if (v > thr && v > st.max) { st.max = v; st.maxAt = t; }
      // the peak is over once the signal falls back below half of it
      if (st.max > 0 && v < st.max * 0.5) {
        const at = st.maxAt, height = st.max;
        st.max = 0; st.armed = false;
        if (prev === undefined || (at - prev) / 1000 >= this.p.MIN_GAP) {
          this.peak[k] = Math.max(this.peak[k], height);
          this.strokes[k].push(at);
          if (this.strokes[k].length > 12) this.strokes[k].shift();
          return at;
        }
      }
    } else if (v < 0) {
      st.armed = true;
    }
    return null;
  }

  // Pick the sign that gives one clean peak per stroke. A sign that counts
  // about twice as often as the other is seeing two bumps per stroke, so the
  // slower one wins; otherwise the clearly more regular one does. Both signs
  // usually see every stroke, and switching costs a wrong rate, so the
  // other sign has to win several strokes in a row.
  chooseSign() {
    const stats = (arr) => {
      if (arr.length < 5) return null;
      const d = arr.slice(1).map((t, i) => t - arr[i]).slice(-8);
      const m = d.reduce((a, b) => a + b, 0) / d.length;
      const sd = Math.sqrt(d.reduce((a, b) => a + (b - m) ** 2, 0) / d.length);
      const med = d.slice().sort((a, b) => a - b)[d.length >> 1];
      return { cv: sd / m, med };
    };
    const a = stats(this.strokes[0]), b = stats(this.strokes[1]);
    let want = this.sign;
    if (!a && !b) return;
    if (!a || !b) want = a ? 0 : 1;
    else if (a.med < b.med * 0.7) want = 1;
    else if (b.med < a.med * 0.7) want = 0;
    else if (b.cv < a.cv * 0.5) want = 1;
    else if (a.cv < b.cv * 0.5) want = 0;
    if (want === this.sign) { this.votes = 0; return; }
    // Before any stroke is counted there is nothing to lose by switching.
    if (++this.votes >= this.p.SWITCH_VOTES || this.count === 0) { this.sign = want; this.votes = 0; }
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
    // keep the axis pointing the same way as before so the signs don't swap
    if (this.axis && v[0] * this.axis[0] + v[1] * this.axis[1] + v[2] * this.axis[2] < 0) v = v.map((x) => -x);
    this.axis = v;
  }

  // Strokes per minute from the last stroke interval, or null when unknown.
  rate(now) {
    const arr = this.strokes[this.sign];
    if (arr.length < 2) return null;
    const a = arr[arr.length - 2], b = arr[arr.length - 1];
    if ((now - b) / 1000 > this.p.MAX_GAP) return null;
    return 60000 / (b - a);
  }
}
