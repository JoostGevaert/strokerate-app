// Strokes only count while the boat moves.
//
// Turning the boat, backing down to the start or tapping it round with one oar
// looks like rowing to the stroke detector, but the boat hardly moves, and a
// stroke rate means nothing there. So a stroke counts only when the GPS shows
// the boat going at least MIN_SPEED within HOLD of it: a piece starts from
// standstill, so its first strokes wait (at most HOLD) for the boat to get going
// and then count, and strokes while turning are dropped. Without GPS (none yet,
// or no fix for a while) strokes count as they come, as the split shows --:--.
// The stroke rate (stroke-rate.js) is worked out from the strokes that count.
//
// The app runs this live (MovingGate); /dash and the outing summary replay the
// same thing afterwards (keepMoving), so they count the same strokes.
import { SpeedTracker, strokeSpeed, avgSplitSeconds } from './speed.js';
import { StrokeRate } from './stroke-rate.js';

export const MIN_SPEED = 1.0; // m/s (8:20 /500m)
export const HOLD = 5000;     // ms a stroke waits for the boat to reach MIN_SPEED
const WINDOW = 3000;          // ms of GPS speeds averaged for "the boat moves now"

export class MovingGate {
  // tracker: the SpeedTracker the fixes go to. rate: { maxGap (s), strokes }, as StrokeRate.
  constructor(tracker, rate = {}) {
    this.tracker = tracker;
    this.rater = new StrokeRate(rate);
    this.pending = [];  // stroke times waiting for the boat to move, ms
    this.count = 0;
    this.added = [];    // strokes counted by the last call, ms
  }

  // true: the boat moves, false: it doesn't, null: no GPS to tell.
  moving(now) {
    const v = this.tracker.speedBetween(now - WINDOW, now, now);
    return v === null ? null : v >= MIN_SPEED;
  }

  // A stroke at `at` (ms) found by the detector at `now`. Returns the strokes that count now.
  stroke(at, now) { this.pending.push(at); return this.check(now); }

  // After each GPS fix (and each stroke): count or drop the strokes waiting.
  check(now) {
    this.added = [];
    if (!this.pending.length) return this.added;
    const m = this.moving(now);
    if (m === false) {
      this.pending = this.pending.filter((t) => now - t <= HOLD);
      return this.added;
    }
    for (const t of this.pending) {
      if (m === true && now - t > HOLD) continue; // GPS saw the boat still since then
      this.rater.stroke(t);
      this.count++;
      this.added.push(t);
    }
    this.pending = [];
    return this.added;
  }

  rate(now) { return this.rater.rate(now); }

  // The speed (m/s) and average split (s) to show at now: null until the first stroke
  // counts. While a phone lies still its first GPS fixes can jump around, which looks
  // like 1 to 2 m/s. motion: false when the phone gives no motion data; no stroke can
  // count then, so GPS alone decides.
  shown(now, motion = true) {
    if (motion && !this.count) return { speed: null, avg: null };
    const { tracker, rater } = this;
    return { speed: strokeSpeed(tracker, rater.times, now, rater.maxGap), avg: avgSplitSeconds(tracker.rowSec, tracker.rowDist) };
  }
}

// The same afterwards, for a whole run of the detector (js/outing.js runDetector):
// run.strokes (catch times) with run.found (when each was found), and the GPS fixes
// as recorded ({ t, lat, lon, accuracy, speed }, t on the app's clock). Returns the
// run with only the strokes that count, and the rate the app showed at each.
export function keepMoving(run, fixes) {
  if (!fixes || !fixes.length || !run.found) return run;
  const tracker = new SpeedTracker();
  const gate = new MovingGate(tracker, { maxGap: run.maxGap, strokes: run.rateStrokes });
  const strokes = [], rates = [];
  const take = (now) => { for (const t of gate.added) { strokes.push(t); rates.push(NaN); } if (gate.added.length) rates[rates.length - 1] = gate.rate(now) ?? NaN; };
  let j = 0;
  for (let i = 0; i < run.strokes.length; i++) {
    const now = run.found[i];
    while (j < fixes.length && fixes[j].t <= now) { tracker.push(fixes[j]); gate.check(fixes[j].t); take(fixes[j].t); j++; }
    gate.stroke(run.strokes[i], now); take(now);
  }
  for (; j < fixes.length && gate.pending.length; j++) { tracker.push(fixes[j]); gate.check(fixes[j].t); take(fixes[j].t); }
  return { ...run, strokes: Float64Array.from(strokes), rates: Float32Array.from(rates), found: undefined, dropped: run.strokes.length - strokes.length };
}
