// Running the stroke detector over the outing and refreshing what depends on them.
// /dash runs one detector: the one the app uses on the water, with its own settings.
// Other detectors and their settings are compared and tuned on /stroke-detector.
import { replaySpeed, timeIndex } from './outing.js';
import { splitSeconds } from '../js/speed.js';
import { renderDisplay } from './display.js';
import { drawStrokeDots } from './map.js';
import { detectRun, loadAndRun } from './pool.js';
import { rateGrid, renderCycle } from './plots.js';
import { S } from './state.js';
import { renderRower } from './tables.js';

// The app's detector (site/js/stroke-detector.js) with its defaults, and its stroke phases.
// src: read the motion data in the background first (detectors.js loadMotion), as an
// outing opens; else the open outing's. Resolves to { motion, run, phases }.
const strokesJob = () => ({ kind: 'catch', linear: true, phases: true, fixes: S.outing.gps });
export async function runStrokes(src) {
  const r = src ? await loadAndRun(src, strokesJob()) : { motion: S.outing.motion, ...(await detectRun(S.outing.motion, strokesJob(), true)) };
  r.phases.at = timeIndex(r.motion.t); // a function, so it can't come from another thread
  return r;
}

// The split follows the detector's strokes (as in the app), so it is redone when they change.
function strokeSplits() {
  const { maxGap, rateStrokes } = S.run;
  S.speed.speed = replaySpeed(S.outing.gps, S.t0, S.t1, S.speed.stepMs, S.run.strokes, { maxGap, strokes: rateStrokes }).speed;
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

export function refreshStrokes() {
  strokeSplits();
  const o = S.plots.overview;
  o.setData([o.data[0], rateGrid(S.run), splitGrid(o.data[0].length)], false); o.redraw();
  drawStrokeDots();
  renderRower();
  renderCycle(true);
  renderDisplay();
}
