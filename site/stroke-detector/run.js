// Running the detectors over the open outing: your version (again after every slider
// change or Run), and the comparison: the app's detector as it is, the older ones, and
// an offline reference rate to score them against. The app's code runs in background
// threads (dash/pool.js), side by side; edited code runs walled off (sandbox.js).
import { matchStrokes, score, strokePhases } from '../dash/outing.js';
import { detectRun, loadAndRun } from '../dash/pool.js';
import { keepMoving } from '../js/moving.js';
import { readParameters } from './params.js';
import { refreshComparison, refreshTuned } from './plots.js';
import { runSandboxed, stopSandbox } from './sandbox.js';
import { $, changed, PEAK_DEFAULTS, S, valueOf } from './state.js';

// The slider values that differ from the code's: the rest the detector has itself.
const values = () => Object.fromEntries(changed().map((p) => [p.key, valueOf(p)]));
// your version with the app's code; it counts strokes as the app would: only while the boat moves (js/moving.js)
const tunedJob = (fixes = S.outing.gps) => ({ kind: 'catch', params: values(), linear: S.linear, phases: true, fixes });

// The first run of a newly opened outing: reads its motion data in the background too.
// With edited code that run is the app's, and retune runs yours once it is in.
// Resolves to { motion, run, phases }.
export const firstRun = (src, gps) => loadAndRun(src, tunedJob(gps));

// Called when the edited code's PARAMETERS come back (tuning.js builds the sliders).
let onGroups = () => {};
export const whenGroups = (fn) => { onGroups = fn; };

const setCodeStatus = (text) => { $('code-status').textContent = text; };

let runTimer = null, tuneSeq = 0;
export function retune(now = false) {
  if (!S.tuned) return; // still opening: the run on its way uses the new settings
  $('busy').classList.add('on');
  clearTimeout(runTimer);
  runTimer = setTimeout(async () => {
    const n = ++tuneSeq, outing = S.outing;
    try {
      let run, phases;
      if (S.code === null) {
        stopSandbox();
        ({ run, phases } = await detectRun(outing.motion, tunedJob(), true));
      } else {
        setCodeStatus('Running your code…');
        const groups = (p) => {
          const g = readParameters(p);
          if (n === tuneSeq && JSON.stringify(g) !== JSON.stringify(S.groups)) { S.groups = g; onGroups(); }
        };
        run = keepMoving(await runSandboxed(S.code, outing.motion, { linear: S.linear, values: values(), onParameters: groups }), outing.gps);
        phases = strokePhases(outing.motion, run);
      }
      if (n !== tuneSeq || outing !== S.outing) return; // changed again since, or another outing
      S.tuned = run; S.cyc = phases; S.codeError = '';
      setCodeStatus('');
      refreshTuned();
    } catch (e) {
      if (e.name === 'stopped' || n !== tuneSeq) return;
      console.error(e);
      S.codeError = e.message;
      setCodeStatus('Your code stopped: ' + e.message);
      refreshTuned();
    }
    if (n === tuneSeq) $('busy').classList.remove('on');
  }, now ? 0 : 200);
}

// Share of a run's strokes within 0.35 s of a catch found with hindsight.
export const atCatch = (run) => (run.strokes.length && S.catches ? matchStrokes(run.strokes, S.catches, 350).both / run.strokes.length : NaN);
export const dist = () => S.speed.dist[S.speed.dist.length - 1];

export async function runComparison() {
  const m = S.outing.motion, outing = S.outing;
  const [old, peak, app] = await Promise.all([
    detectRun(m, { kind: 'old' }),
    detectRun(m, { kind: 'peak', params: PEAK_DEFAULTS, ref: true }),
    detectRun(m, { kind: 'catch', fixes: S.outing.gps }), // as the app counts: only while the boat moves
  ]);
  if (outing !== S.outing) return;
  S.old = old.run;
  S.ref = peak.ref;
  S.catches = peak.catches;
  S.base = { ...score(peak.run, S.ref, dist()), atCatch: atCatch(peak.run) };
  S.app = app.run;
  S.appScore = { ...score(app.run, S.ref, dist()), atCatch: atCatch(app.run) };
  refreshComparison();
  if (S.code !== null) retune(true); // the first run was the app's code
}
