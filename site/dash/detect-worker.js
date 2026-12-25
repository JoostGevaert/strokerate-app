// A background thread for reading an outing's motion data and running the stroke
// detectors over it. Each detector replays every motion sample, which takes seconds
// on a phone; here the page stays responsive meanwhile (the map can be moved while the
// strokes are found), and several detectors run at once, each in a worker of its own.
// In: { id, job, and either motion (when new to this worker) or src (where to read it,
// detectors.js loadMotion) }. Out: { id, result, motion (when read from src) } or { id, error }.
import { detect, loadMotion } from './detectors.js';

let motion = null;
self.onmessage = async ({ data }) => {
  try {
    if (data.src) motion = await loadMotion(data.src);
    else if (data.motion) motion = data.motion;
    self.postMessage({ id: data.id, result: detect(motion, data.job), motion: data.src ? motion : undefined });
  } catch (e) { self.postMessage({ id: data.id, error: e.message }); }
};
