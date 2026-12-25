// Running the detectors over the open outing: the one being tuned (again after every
// slider change), and the comparison: the old detector, both live detectors with their
// defaults, and an offline reference rate to score them against. The runs go to
// background threads (dash/pool.js), side by side.
import { matchStrokes, score, timeIndex } from '../dash/outing.js';
import { detectRun, loadAndRun } from '../dash/pool.js';
import { refreshComparison, refreshTuned } from './plots.js';
import { $, CATCH_DEFAULTS, PEAK_DEFAULTS, S } from './state.js';

// the detector being tuned counts strokes as the app would: only while the boat moves (js/moving.js)
const tunedJob = (fixes = S.outing.gps) => ({ kind: S.kind, params: { ...S.params }, linear: S.linear, phases: true, fixes });
const withAt = (r, motion) => { if (r.phases) r.phases.at = timeIndex(motion.t); return r; }; // a function, so it can't come from another thread

// The first run of a newly opened outing: reads its motion data in the background too.
// Resolves to { motion, run, phases }.
export async function firstRun(src, gps) {
  const r = await loadAndRun(src, tunedJob(gps));
  return withAt(r, r.motion);
}

let runTimer = null, tuneSeq = 0;
export function retune() {
  if (!S.tuned) return; // still opening: the run on its way uses the new settings
  $('busy').classList.add('on');
  clearTimeout(runTimer);
  runTimer = setTimeout(async () => {
    const n = ++tuneSeq, outing = S.outing;
    try {
      const { run, phases } = withAt(await detectRun(outing.motion, tunedJob(), true), outing.motion);
      if (n !== tuneSeq || outing !== S.outing) return; // changed again since, or another outing
      S.tuned = run; S.cyc = phases;
      refreshTuned();
    } catch (e) { console.error(e); }
    if (n === tuneSeq) $('busy').classList.remove('on');
  }, 200);
}

// Share of a run's strokes within 0.35 s of a catch found with hindsight.
export const atCatch = (run) => (run.strokes.length && S.catches ? matchStrokes(run.strokes, S.catches, 350).both / run.strokes.length : NaN);
export const dist = () => S.speed.dist[S.speed.dist.length - 1];

export async function runComparison() {
  const m = S.outing.motion, outing = S.outing;
  const [old, peak, bc] = await Promise.all([
    detectRun(m, { kind: 'old' }),
    detectRun(m, { kind: 'peak', params: PEAK_DEFAULTS, ref: true }),
    detectRun(m, { kind: 'catch', params: CATCH_DEFAULTS }),
  ]);
  if (outing !== S.outing) return;
  S.old = old.run;
  S.ref = peak.ref;
  S.catches = peak.catches;
  S.base = { ...score(peak.run, S.ref, dist()), atCatch: atCatch(peak.run) };
  S.baseCatch = { ...score(bc.run, S.ref, dist()), atCatch: atCatch(bc.run) };
  refreshComparison();
}
