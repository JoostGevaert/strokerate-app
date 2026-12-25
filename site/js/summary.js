// An outing's six summary numbers, as /dash shows them at the top, saved in its
// .parquet info (outing.summary) when the file is written:
//   distance_m, duration_s, split_s_per_500m   from GPS and Start/Stop
//   strokes, rate_spm, m_per_stroke            from the stroke detector, so
//   stroke_detector names which one counted them (stroke-detector.js STROKE_DETECTOR).
// Always the catch detector with its defaults, whatever /dash is tuned to.
import { readFiles, outingStats, replaySpeed, runDetector } from '../dash/outing.js';
import { StrokeDetector, DEFAULTS, STROKE_DETECTOR } from './stroke-detector.js';
import { keepMoving } from './moving.js';

const r = (x, n) => (Number.isFinite(x) ? Math.round(x * 10 ** n) / 10 ** n : null);

// motion, gps: CSV text.
export async function outingSummary({ motion, gps }) {
  const file = (name, text) => ({ name, text: async () => text || '' });
  let o;
  try { o = await readFiles([file('x-motion.csv', motion), file('x-gps.csv', gps)]); } catch (e) { return null; }
  const m = o.motion, t0 = m.t[0], t1 = m.t[m.n - 1];
  const sp = replaySpeed(o.gps, t0, t1);
  const st = outingStats(keepMoving(runDetector(StrokeDetector, m, DEFAULTS, { linear: true }), o.gps).strokes, sp, t0, t1);
  return {
    distance_m: r(st.dist, 0), duration_s: r(st.sec, 1), split_s_per_500m: r(st.split, 1),
    strokes: st.strokes, rate_spm: r(st.rate, 1), m_per_stroke: r(st.mPerStroke, 2), stroke_detector: STROKE_DETECTOR,
  };
}
// The fields, for checking a published file's summary is only these.
export const SUMMARY_KEYS = ['distance_m', 'duration_s', 'split_s_per_500m', 'strokes', 'rate_spm', 'm_per_stroke', 'stroke_detector'];
