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

export const WINDOW = 10000;
export const STALE = 5000;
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
    this.counting = false;
  }

  push(f) {
    if (f.accuracy !== null && f.accuracy !== undefined && f.accuracy > MAX_ACCURACY) return;
    let v = (f.speed !== null && f.speed !== undefined && f.speed >= 0) ? f.speed : null;
    if (this.prev) {
      const d = haversine(this.prev, f), dt = (f.t - this.prev.t) / 1000;
      if (dt > 0) {
        if (v === null) v = d / dt;
        if (this.counting && dt * 1000 <= STALE) this.distance += d;
      }
    }
    this.prev = f;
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

// 500 m split in seconds, or null when not moving.
export const splitSeconds = (v) => (v && v > 0.3 ? 500 / v : null);

// Average 500 m split of time / distance, or null for the first 10 m.
export const avgSplitSeconds = (elapsed, dist) => (dist >= 10 && elapsed > 0 ? elapsed * 500 / dist : null);

// The average split while rowing: only the time and distance from one catch to
// the next, when they are at most maxGap ms apart (the same rule as the rate).
// Rests, drifting and turning between pieces don't count. Feed it every catch
// with the distance at that moment.
export class RowingAverage {
  constructor(maxGap = 6000) { this.maxGap = maxGap; this.reset(); }
  reset() { this.sec = 0; this.dist = 0; this.last = null; }
  stroke(t, dist) {
    const p = this.last;
    if (p && t > p.t && t - p.t <= this.maxGap) { this.sec += (t - p.t) / 1000; this.dist += Math.max(0, dist - p.dist); }
    this.last = { t, dist };
  }
  split() { return avgSplitSeconds(this.sec, this.dist); }
}
