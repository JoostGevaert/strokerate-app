// Speed, split and distance from GPS fixes.
// Each fix is { t (ms), lat, lon, accuracy (m), speed (m/s or null) }.
// Speed is averaged over the last WINDOW ms. When no usable fix has arrived for
// STALE ms, speed is unknown (null) and distance stops growing.

export const WINDOW = 5000;
export const STALE = 5000;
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
    while (this.fixes.length && this.fixes[0].t < f.t - WINDOW) this.fixes.shift();
  }

  // Average speed in m/s over the window, or null when GPS is stale.
  speed(now) {
    if (!this.prev || now - this.prev.t > STALE) return null;
    const recent = this.fixes.filter((x) => x.t >= now - WINDOW);
    if (!recent.length) return null;
    return recent.reduce((a, x) => a + x.v, 0) / recent.length;
  }
}

// 500 m split in seconds, or null when not moving.
export const splitSeconds = (v) => (v && v > 0.3 ? 500 / v : null);

// Average 500 m split over the session so far (time / distance), or null for the first 10 m.
export const avgSplitSeconds = (elapsed, dist) => (dist >= 10 && elapsed > 0 ? elapsed * 500 / dist : null);
