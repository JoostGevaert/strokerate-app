// One detector run with what the dashboard draws from it, on whichever thread calls it:
// detect-worker.js runs it in the background, detect.js here where workers can't start.
// kind: peak | catch. fixes: see detect. phases: also the stroke phases (strokePhases). ref: also the
// offline reference rate and the catches found with hindsight (from the peak detector).
import { parseMotion, runDetector, strokePhases, referenceRate } from './outing.js';
import { StrokeDetector } from './stroke-detector.js';
import { keepMoving } from './moving.js';

// The peak detector is only for the reference on /stroke-detector, so it loads only there.
const strokeDetector = async (kind) => (kind === 'peak' ? (await import('../stroke-detector/stroke-peak.js')).PeakDetector : StrokeDetector);

// An outing's motion data from where it is kept: { blob } (a .parquet in this browser),
// { url } (a .parquet on a server, read in parts) or { csv } (motion.csv text).
export async function loadMotion(src) {
  if (typeof src.csv === 'string') return parseMotion(src.csv);
  const P = await import('./parquet.js');
  const buf = src.url ? await P.urlBuffer(src.url) : P.blobBuffer(src.blob);
  const m = await (await P.parquetOutingReader(buf)).motion();
  if (m.n < 2) throw new Error('This outing has no motion data to show');
  return m;
}

// fixes: the outing's GPS fixes, to count only strokes while the boat moves, as the app does (js/moving.js).
export async function detect(m, { kind, params = {}, linear = true, phases = false, ref = false, fixes = null }) {
  let run = runDetector(await strokeDetector(kind), m, params, { linear });
  if (fixes) run = keepMoving(run, fixes);
  const out = { run };
  if (phases || ref) { const { at, ...p } = strokePhases(m, run); out.phases = p; } // at is a function, which can't go between threads: detect-pool.js puts it back
  if (ref) { out.ref = referenceRate(m.t, run.x); out.catches = out.phases.phases.map((p) => p.catch); }
  return out;
}
