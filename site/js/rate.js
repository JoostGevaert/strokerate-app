// Stroke rate from stroke times, kept apart from finding the strokes.
//
// A detector says when strokes happen; this decides what rate to show. The
// rate is 60 / (seconds between the last two strokes), the last stroke only,
// but only when those two strokes belong to one piece of rowing: a gap longer
// than MAX_GAP (a pause, or the first stroke after one) gives no rate, and so
// does a stroke that is MAX_GAP old by now. The display then shows --.

export class StrokeRate {
  constructor({ maxGap = 6.0 } = {}) {
    this.maxGap = maxGap * 1000;   // ms
    this.times = [];               // the last two stroke times, ms
  }

  reset() { this.times = []; }

  stroke(t) {
    this.times.push(t);
    if (this.times.length > 2) this.times.shift();
  }

  // Strokes per minute at time now (ms), or null when there is no rhythm to show.
  rate(now) {
    if (this.times.length < 2) return null;
    const [a, b] = this.times;
    if (b - a > this.maxGap || now - b > this.maxGap || b <= a) return null;
    return 60000 / (b - a);
  }
}
