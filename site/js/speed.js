// Speed, split and distance from GPS fixes.
// Each fix is { t (ms), lat, lon, accuracy (m), speed (m/s or null) }.
// The boat speeds up and slows down within every stroke, and a phone gives one
// fix a second, so an average over a few seconds swings with the strokes (on a
// real outing a 5 s average moved the split ~10 s every second). So while
// rowing, the speed is the average over whole strokes: from the catch of up to
// 3 strokes ago to the last catch (strokeSpeed), the same strokes as the rate.
// It changes once per stroke. Without strokes (paddling light, drifting) it is
// the average over the last WINDOW ms. When no usable fix has arrived for
// STALE ms, speed is unknown (null) and distance stops growing.

// The average split counts only time and distance while rowing: from one fix to
// the next (at most STALE ms apart) when the boat goes at least MOVING m/s
// (5:33 /500m). Rests, drifting and turning slowly don't count. From GPS only,
// so it doesn't depend on the stroke detector.

export const WINDOW = 10000;
export const STALE = 5000;
export const MOVING = 1.5;
export const SLOWEST = 1.0; // m/s (8:20 /500m); slower shows no live split. The same as MIN_SPEED for strokes (moving.js)
const KEEP = 30000;      // ms of fixes kept: must cover RATE_STROKES strokes at MAX_GAP apart (3 × 6 s = 18 s today)
const MAX_ACCURACY = 25;  // m; worse fixes are ignored for distance and speed

const R = 6371008.8;
const rad = (d) => d * Math.PI / 180;
export function haversine(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export class SpeedTracker {
  constructor() { this.reset(); }

  reset() {
    this.fixes = [];      // recent usable fixes with a speed: { t, v }
    this.prev = null;     // last usable fix
    this.distance = 0;    // m, while counting
    this.rowSec = 0;      // s while rowing (MOVING), while counting
    this.rowDist = 0;     // m while rowing
    this.counting = false;
  }

  push(f) {
    if (f.accuracy !== null && f.accuracy !== undefined && f.accuracy > MAX_ACCURACY) return;
    let v = (f.speed !== null && f.speed !== undefined && f.speed >= 0) ? f.speed : null;
    if (this.prev) {
      const d = haversine(this.prev, f), dt = (f.t - this.prev.t) / 1000;
      if (dt > 0) {
        if (v === null) v = d / dt;
        if (this.counting && dt * 1000 <= STALE) {
          this.distance += d;
          // the boat's speed over this step: the two fixes' GPS speeds (less noisy than d / dt at 1 fix a second)
          const pv = this.prev.v ?? d / dt;
          if ((pv + v) / 2 >= MOVING) { this.rowSec += dt; this.rowDist += d; }
        }
      }
    }
    this.prev = { ...f, v };
    if (v !== null) this.fixes.push({ t: f.t, v });
    while (this.fixes.length && this.fixes[0].t < f.t - KEEP) this.fixes.shift();
  }

  // Average speed in m/s over the window, or null when GPS is stale.
  speed(now) { return this.speedBetween(now - WINDOW, now, now); }

  // Average speed of the fixes from a to b (ms), or null when GPS is stale at now.
  speedBetween(a, b, now) {
    if (!this.prev || now - this.prev.t > STALE) return null;
    const r = this.fixes.filter((x) => x.t >= a && x.t <= b);
    if (!r.length) return null;
    return r.reduce((s, x) => s + x.v, 0) / r.length;
  }
}

// Speed in m/s to show at now. catches: the catch times of the current piece,
// oldest first, at most 4 (StrokeRate.times). From the 2nd stroke on, the
// average from the first to the last of them; otherwise, or once the last
// stroke is more than maxGap ms old, the plain time average.
export function strokeSpeed(tracker, catches, now, maxGap = 6000) {
  const k = catches.length - 1;
  if (k >= 1 && now - catches[k] <= maxGap) {
    const v = tracker.speedBetween(catches[0], catches[k], now);
    if (v !== null || tracker.speed(now) === null) return v;
  }
  return tracker.speed(now);
}

// The speed to show live, called at every refresh. Once the split has gone to
// -:--.- (at Start, slower than SLOWEST, no GPS) it only comes back when you row: with a counted
// stroke in the last maxGap ms. A phone lying still can report 1 to 2 m/s while its GPS settles.
export class LiveSpeed {
  constructor(tracker) { this.tracker = tracker; this.on = false; }

  // catches, now, maxGap: as strokeSpeed. motion: false when the phone gives no motion
  // data; no stroke can count then, so GPS alone decides. Returns m/s, or null to show -:--.-.
  at(catches, now, maxGap = 6000, motion = true) {
    const v = strokeSpeed(this.tracker, catches, now, maxGap);
    const rowing = !motion || catches.length > 0 && now - catches[catches.length - 1] <= maxGap;
    this.on = v !== null && v >= SLOWEST && (this.on || rowing);
    return this.on ? v : null;
  }
}

// 500 m split in seconds, or null when not moving.
export const splitSeconds = (v) => (v && v > 0.3 ? 500 / v : null);

// Average 500 m split of time / distance, or null for the first 10 m.
export const avgSplitSeconds = (elapsed, dist) => (dist >= 10 && elapsed > 0 ? elapsed * 500 / dist : null);


// The average split while rowing, from a gps.csv text (as recorded): for
// outings saved before it was kept at Stop. Times as the app used them: its own
// clock (recv_ms), else the fix time. null when unknown.
export function avgSplitFromGps(text) {
  const lines = (text || '').split('\n');
  const h = (lines[0] || '').trim().split(','), col = (k) => h.indexOf(k);
  const [tg, tr, la, lo, ac, sp] = ['t_ms', 'recv_ms', 'lat', 'lon', 'accuracy_m', 'speed_mps'].map(col);
  if (la < 0 || lo < 0) return null;
  const tracker = new SpeedTracker(); tracker.counting = true;
  const f = (r, i) => (i < 0 || r[i] === undefined || r[i].trim() === '' ? null : Number(r[i]));
  let last = -Infinity;
  for (let i = 1; i < lines.length; i++) {
    const r = lines[i].split(',');
    const t = f(r, tr) ?? f(r, tg), lat = f(r, la), lon = f(r, lo);
    if (!Number.isFinite(t) || !Number.isFinite(lat) || !Number.isFinite(lon) || t < last) continue;
    last = t;
    tracker.push({ t, lat, lon, accuracy: f(r, ac), speed: f(r, sp) });
  }
  return avgSplitSeconds(tracker.rowSec, tracker.rowDist);
}
