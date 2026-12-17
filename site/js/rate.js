// Stroke rate from stroke times, kept apart from finding the strokes.
//
// A detector says when strokes happen; this decides what rate to show: the
// average over the last STROKES catch-to-catch intervals, i.e. STROKES strokes
// divided by the time they took. Only strokes of one piece of rowing count: a
// gap longer than MAX_GAP (a pause) starts afresh, and there is no rate
// until the piece has STROKES full intervals, from stroke STROKES + 1 on. A stroke that is
// MAX_GAP old by now gives no rate either. The display then shows --.

export class StrokeRate {
  constructor({ maxGap = 6.0, strokes = 3 } = {}) {
    this.maxGap = maxGap * 1000;   // ms
    this.n = Math.max(1, Math.round(strokes));
    this.times = [];               // recent stroke times of this piece, ms
  }

  reset() { this.times = []; }

  stroke(t) {
    const last = this.times[this.times.length - 1];
    if (last !== undefined && (t - last > this.maxGap || t <= last)) this.times = [];
    this.times.push(t);
    if (this.times.length > this.n + 1) this.times.shift();
  }

  // Strokes per minute at time now (ms), or null when there is no rhythm to show.
  rate(now) {
    const k = this.times.length - 1;
    if (k < this.n) return null;
    const first = this.times[0], last = this.times[k];
    if (now - last > this.maxGap) return null;
    return 60000 * k / (last - first);
  }
}
