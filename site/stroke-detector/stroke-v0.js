// Stroke detection from the phone's accelerometer, for a phone fixed in the
// boat at any angle.
//
// Each sample is { t (ms), ax, ay, az } for acceleration including gravity, and
// optionally { lx, ly, lz } for acceleration without gravity when the browser
// gives it. The detector:
// 1. tracks gravity with a slow average, so it knows which way is down;
// 2. takes the acceleration left over, in the horizontal plane;
// 3. finds the boat's fore-aft axis as the direction the horizontal
//    acceleration swings most along (principal component over ~8 s);
// 4. smooths that fore-aft signal and counts one stroke per clear peak, with
//    an adaptive threshold and a minimum gap between strokes.
// Rate is 60 / (seconds since the previous stroke): the last stroke only.

const TAU_GRAVITY = 1.0;   // s, gravity estimate
const TAU_SMOOTH = 0.08;   // s, low-pass on the fore-aft signal
const TAU_BASE = 2.0;      // s, slow baseline removed from the fore-aft signal
const AXIS_WINDOW = 8000;  // ms of horizontal samples used to find the axis
const MIN_GAP = 1.0;       // s between strokes (60 spm max)
const MAX_GAP = 6.0;       // s; longer than this and the rate is unknown (10 spm min)
const MIN_PEAK = 0.35;     // m/s², below this nothing counts as a stroke
const PEAK_HALF_LIFE = 4;  // s, how fast the adaptive threshold forgets a big stroke

const ema = (prev, x, dt, tau) => prev + (x - prev) * (dt / (tau + dt));

export class StrokeDetector {
  constructor() { this.reset(); }

  reset() {
    this.last = null;          // last sample time, ms
    this.g = null;             // gravity estimate [x, y, z]
    this.buf = [];             // recent horizontal acceleration [t, x, y, z]
    this.axis = null;          // unit fore-aft axis
    this.axisAt = 0;
    this.sig = [0, 0];         // smoothed fore-aft signal, for each sign
    this.base = 0;
    this.peak = [0, 0];        // running peak height, for each sign
    this.state = [{ armed: true, max: 0, maxAt: 0 }, { armed: true, max: 0, maxAt: 0 }];
    this.strokes = [[], []];   // stroke times for each sign, ms
    this.lastStrokeAt = null;  // ms, from the chosen sign
    this.count = 0;            // strokes counted on the chosen sign
    this.sign = 0;             // 0 or 1: which sign of the axis gives the strokes
  }

  // Returns a stroke time (ms) when this sample completes a stroke, else null.
  push(s) {
    const dt = this.last === null ? 0 : Math.min(0.2, Math.max(0, (s.t - this.last) / 1000));
    this.last = s.t;
    if (this.g === null) { this.g = [s.ax, s.ay, s.az]; return null; }
    this.g = this.g.map((v, i) => ema(v, [s.ax, s.ay, s.az][i], dt, TAU_GRAVITY));

    // Acceleration without gravity, then without its vertical part.
    let a = s.lx !== undefined && s.lx !== null
      ? [s.lx, s.ly, s.lz]
      : [s.ax - this.g[0], s.ay - this.g[1], s.az - this.g[2]];
    const gn = Math.hypot(...this.g) || 1;
    const down = this.g.map((v) => v / gn);
    const vert = a[0] * down[0] + a[1] * down[1] + a[2] * down[2];
    a = a.map((v, i) => v - vert * down[i]);

    this.buf.push([s.t, a[0], a[1], a[2]]);
    while (this.buf.length && this.buf[0][0] < s.t - AXIS_WINDOW) this.buf.shift();
    if (!this.axis || s.t - this.axisAt > 1000) this.findAxis(s.t);
    if (!this.axis) return null;

    const along = a[0] * this.axis[0] + a[1] * this.axis[1] + a[2] * this.axis[2];
    this.base = ema(this.base, along, dt, TAU_BASE);
    const x = along - this.base;
    let hit = null;
    for (const k of [0, 1]) {
      const v = k === 0 ? x : -x;
      this.sig[k] = ema(this.sig[k], v, dt, TAU_SMOOTH);
      const t = this.detect(k, s.t, dt);
      if (t !== null && k === this.sign) hit = t;
    }
    this.chooseSign();
    if (hit !== null) {
      this.lastStrokeAt = hit;
      this.count++;
    }
    return hit;
  }

  // Peak detection with hysteresis on one sign of the fore-aft signal.
  detect(k, t, dt) {
    const v = this.sig[k], st = this.state[k];
    const thr = Math.max(MIN_PEAK, this.peak[k] * 0.5);
    const prev = this.strokes[k][this.strokes[k].length - 1];
    this.peak[k] *= Math.pow(0.5, dt / PEAK_HALF_LIFE);
    if (st.armed) {
      if (v > thr && v > st.max) { st.max = v; st.maxAt = t; }
      // the peak is over once the signal falls back below half of it
      if (st.max > 0 && v < st.max * 0.5) {
        const at = st.maxAt, height = st.max;
        st.max = 0; st.armed = false;
        if (prev === undefined || (at - prev) / 1000 >= MIN_GAP) {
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
  // slower one wins; otherwise the more regular one does.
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
    if (!a && !b) return;
    if (!a || !b) { this.sign = a ? 0 : 1; return; }
    if (a.med < b.med * 0.7) { this.sign = 1; return; }
    if (b.med < a.med * 0.7) { this.sign = 0; return; }
    if (b.cv < a.cv * 0.8) this.sign = 1;
    else if (a.cv < b.cv * 0.8) this.sign = 0;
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
    if ((now - b) / 1000 > MAX_GAP) return null;
    return 60000 / (b - a);
  }
}
