// Running the stroke detectors over the outing and refreshing what depends on them.
import { runDetector, strokePhases, replaySpeed } from './outing.js';
import { splitSeconds } from '../js/speed.js';
import { renderDisplay } from './display.js';
import { drawStrokeDots } from './map.js';
import { nulls, rateGrid, renderCycle, winAround } from './plots.js';
import { $, K, S } from './state.js';
import { renderRower, renderSummary } from './tables.js';

let runTimer = null;
export function retune() {
  $('busy').classList.add('on');
  clearTimeout(runTimer);
  runTimer = setTimeout(() => {
    S.tuned = runDetector(K().Det, S.outing.motion, S.params, { linear: S.linear });
    S.cyc = strokePhases(S.outing.motion, S.tuned);
    refreshTuned();
    $('busy').classList.remove('on');
  }, 200);
}

// The split follows the detector's strokes (as in the app), so it is redone when they change.
function strokeSplits() {
  const { maxGap, rateStrokes } = S.tuned;
  S.speed.speed = replaySpeed(S.outing.gps, S.t0, S.t1, S.speed.stepMs, S.tuned.strokes, { maxGap, strokes: rateStrokes }).speed;
}
// Index into S.speed.speed / S.speed.dist for an outing time t (ms).
export const stepAt = (t) => Math.min(S.speed.speed.length - 1, Math.max(0, Math.round((t - S.t0) / S.speed.stepMs)));
// The split the app showed, in s/500 m, per second of the outing (gaps where it showed -:--.-).
export function splitGrid(n) {
  return Array.from({ length: n }, (_, s) => {
    const v = S.speed.speed[stepAt(S.t0 + s * 1000)];
    const sec = splitSeconds(Number.isFinite(v) ? v : null);
    return sec !== null && sec < 600 ? sec : null;
  });
}

export function refreshTuned() {
  strokeSplits();
  $('lagnote').textContent = S.tuned.lag ? `, drawn ${(S.tuned.lag / 1000).toFixed(1)} s earlier to undo the smoothing's delay` : '';
  const d = S.plots.detail;
  d.setData([S.xs, nulls(S.tuned.raw), nulls(S.tuned.x), nulls(S.tuned.thrPos), nulls(S.tuned.thrNeg), d.data[5]], false);
  d.setScale('x', d.scales.x.min !== undefined ? { min: d.scales.x.min, max: d.scales.x.max } : winAround(S.at));
  const tunedGrid = rateGrid(S.tuned);
  const o = S.plots.overview, c = S.plots.compare;
  o.setData([o.data[0], tunedGrid, splitGrid(o.data[0].length)], false); o.redraw();
  c.setData([c.data[0], c.data[1], c.data[2], tunedGrid], false); c.redraw();
  drawStrokeDots();
  renderSummary();
  renderRower();
  renderCycle(true);
  renderDisplay();
}
