// Running the stroke detectors over the outing and refreshing what depends on them.
import { lastAtOrBefore, replaySpeed, score, timeIndex } from './outing.js';
import { splitSeconds } from '../js/speed.js';
import { renderDisplay } from './display.js';
import { drawStrokeDots } from './map.js';
import { nulls, rateGrid, renderCycle, winAround } from './plots.js';
import { $, S } from './state.js';
import { DEFAULTS } from '../js/stroke-peak.js';
import { DEFAULTS as CATCH_DEFAULTS } from '../js/stroke-detector.js';
import { atCatch, renderRower, renderSummary } from './tables.js';

// Detector runs go to background threads (detect-worker.js), one per run at a time,
// so the page doesn't freeze while they replay the outing, and the comparison runs
// for the Stroke detection tab go side by side. Each worker is sent the motion data
// once per outing. Where workers can't start, the runs happen here instead.
const POOL = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 2) - 1));
const workers = [], queue = [];
let jobId = 0, noWorkers = typeof Worker === 'undefined';
// A free worker, a new one while there is room, 'busy', or null where workers can't start.
function freeWorker() {
  if (noWorkers) return null;
  const idle = workers.find((x) => !x.busy);
  if (idle) return idle;
  if (workers.length >= POOL) return 'busy';
  try {
    const w = { worker: new Worker(new URL('./detect-worker.js', import.meta.url), { type: 'module' }), busy: false, motion: null };
    workers.push(w);
    return w;
  } catch (e) { noWorkers = true; return null; }
}
// first: ahead of runs already waiting (the detector shown, over the comparison).
export function detectRun(m, job, first = false) {
  return new Promise((resolve, reject) => { queue[first ? 'unshift' : 'push']({ m, job, resolve, reject }); pump(); });
}
// The same, reading the motion data there first (src: detectors.js loadMotion).
// Resolves to { motion, ...the run }.
function loadAndRun(src, job) {
  return new Promise((resolve, reject) => { queue.unshift({ src, job, resolve, reject }); pump(); });
}
function pump() {
  while (queue.length) {
    const w = freeWorker();
    if (w === 'busy') return; // the next worker to finish picks it up
    const q = queue.shift();
    if (!w) { // on this thread, after a frame so the page can draw first
      setTimeout(async () => {
        try {
          const { detect, loadMotion } = await import('./detectors.js');
          if (q.src) { const motion = await loadMotion(q.src); q.resolve({ motion, ...detect(motion, q.job) }); }
          else q.resolve(detect(q.m, q.job));
        } catch (e) { q.reject(e); }
      }, 30);
      continue;
    }
    const id = ++jobId, fresh = !q.src && w.motion !== q.m;
    w.busy = true; w.motion = q.m || null;
    w.worker.onmessage = ({ data }) => {
      if (data.id !== id) return;
      w.busy = false;
      if (data.error) q.reject(new Error(data.error));
      else if (q.src) { w.motion = data.motion; q.resolve({ motion: data.motion, ...data.result }); }
      else q.resolve(data.result);
      pump();
    };
    // the worker itself didn't start (a browser without module workers): run here from now on
    w.worker.onerror = (e) => {
      e.preventDefault();
      for (const x of workers) x.worker.terminate();
      workers.length = 0; noWorkers = true;
      queue.unshift(q); pump();
    };
    w.worker.postMessage(q.src ? { id, src: q.src, job: q.job } : fresh ? { id, motion: q.m, job: q.job } : { id, job: q.job });
  }
}

// The detector with the settings on the Stroke detection tab, and its stroke phases.
// src: read the motion data in the background first (detectors.js loadMotion), as an
// outing opens; else the open outing's. Resolves to { motion, run, phases }.
const tunedJob = () => ({ kind: S.kind, params: { ...S.params }, linear: S.linear, phases: true });
export async function runTuned(src) {
  const r = src ? await loadAndRun(src, tunedJob()) : { motion: S.outing.motion, ...(await detectRun(S.outing.motion, tunedJob(), true)) };
  r.phases.at = timeIndex(r.motion.t); // a function, so it can't come from another thread
  return r;
}

let runTimer = null, tuneSeq = 0;
export function retune() {
  if (!S.tuned) return; // still opening: the run on its way uses the new settings
  $('busy').classList.add('on');
  clearTimeout(runTimer);
  runTimer = setTimeout(async () => {
    const n = ++tuneSeq, outing = S.outing;
    try {
      const { run, phases } = await runTuned();
      if (n !== tuneSeq || outing !== S.outing) return; // changed again since, or another outing
      S.tuned = run; S.cyc = phases;
      refreshTuned();
    } catch (e) { console.error(e); }
    if (n === tuneSeq) $('busy').classList.remove('on');
  }, 200);
}

// The comparison on the Stroke detection tab: the old detector, both detectors with
// their defaults, and an offline reference rate to score them against. Nothing on the
// Outing tab needs it, so it only runs once that tab is opened (ensureComparison).
let comparing = null;
export function ensureComparison() {
  if (location.hash !== '#strokes' || !S.tuned || S.ref) return;
  const outing = S.outing;
  if (comparing?.outing === outing) return;
  comparing = { outing };
  runComparison().catch((e) => console.error('Comparing detectors failed', e)).finally(() => { if (comparing?.outing === outing) comparing = null; });
}
async function runComparison() {
  const m = S.outing.motion, outing = S.outing;
  // with untouched settings the detector shown already is the catch detector with its defaults
  const same = S.kind === 'catch' && S.linear && Object.keys(CATCH_DEFAULTS).every((k) => S.params[k] === CATCH_DEFAULTS[k]);
  const [old, peak, bc] = await Promise.all([
    detectRun(m, { kind: 'old' }),
    detectRun(m, { kind: 'peak', params: DEFAULTS, ref: true }),
    same ? { run: S.tuned } : detectRun(m, { kind: 'catch', params: CATCH_DEFAULTS }),
  ]);
  if (outing !== S.outing) return false;
  const dist = S.speed.dist[S.speed.dist.length - 1];
  S.old = old.run;
  S.ref = peak.ref;
  S.catches = peak.catches;
  S.base = { ...score(peak.run, S.ref, dist), atCatch: atCatch(peak.run) };
  S.baseCatch = { ...score(bc.run, S.ref, dist), atCatch: atCatch(bc.run) };
  refreshComparison();
  return true;
}
// Puts the comparison into the plots and the table once it is in.
function refreshComparison() {
  const c = S.plots.compare, d = S.plots.detail;
  if (c) { c.setData([c.data[0], rateGrid(S.old), refGrid(c.data[0]), c.data[3]], false); c.redraw(); }
  if (d) { d.setData([...d.data.slice(0, 5), nulls(S.old.x)], false); d.redraw(); }
  renderSummary();
}
// The reference rate per second of the outing (null where it has none).
export function refGrid(sec) {
  if (!S.ref) return sec.map(() => null);
  return sec.map((s) => {
    const t = S.t0 + s * 1000;
    const k = lastAtOrBefore(S.ref.t, t + 2500);
    return k >= 0 && Number.isFinite(S.ref.spm[k]) && Math.abs(S.ref.t[k] - t) <= 2500 ? S.ref.spm[k] : null;
  });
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
