// Detector runs go to background threads (detect-worker.js), one per run at a time,
// so the page doesn't freeze while they replay the outing, and several runs (the
// detectors compared on /stroke-detector) go side by side. Each worker is sent the
// motion data once per outing. Where workers can't start, the runs happen here instead.
// job: detect-strokes.js detect. Used by /dash and /stroke-detector; no page state here.
import { timeIndex } from './outing.js';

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
// The same, reading the motion data there first (src: detect-strokes.js loadMotion).
// Resolves to { motion, ...the run }.
export function loadAndRun(src, job) {
  return new Promise((resolve, reject) => { queue.unshift({ src, job, resolve, reject }); pump(); });
}
// A run is back: the stroke phases get their time lookup again (a function, which
// can't come from another thread), and a run that read the motion data hands it on.
function done(q, r, motion) {
  if (r.phases) r.phases.at = timeIndex(motion.t);
  q.resolve(q.src ? { motion, ...r } : r);
}
function pump() {
  while (queue.length) {
    const w = freeWorker();
    if (w === 'busy') return; // the next worker to finish picks it up
    const q = queue.shift();
    if (!w) { // on this thread, after a frame so the page can draw first
      setTimeout(async () => {
        try {
          const { detect, loadMotion } = await import('./detect-strokes.js');
          const motion = q.src ? await loadMotion(q.src) : q.m;
          done(q, await detect(motion, q.job), motion);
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
      else { if (q.src) w.motion = data.motion; done(q, data.result, w.motion); }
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

