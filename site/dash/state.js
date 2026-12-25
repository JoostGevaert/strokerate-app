// The dashboard's shared state, colors, the detectors' tunable settings, and what this
// browser remembers. Every other module builds on this one; it imports none of them.
import { StrokeDetector, DEFAULTS as CATCH_DEFAULTS } from '../js/stroke-detector.js';
import { PeakDetector, DEFAULTS } from '../js/stroke-peak.js';


export const $ = (id) => document.getElementById(id);
export const C = { fg: '#eaff00', old: '#ff8a1f', ref: '#f4f7e0', raw: '#5d6440', dim: '#9aa080', grid: '#1b1e0b', speed: '#3cc8ff', x: '#ff40c8', y: '#39ff14', z: '#3cc8ff' };

// What can be tuned, with ranges for the sliders. Help text matches stroke-peak.js
// and stroke-detector.js.
const CATCH_PARAMS = [
  ['MIN_SWING', 'Minimum swing', 'm/s². A dip or top only counts once the signal has turned back at least this much.', 0.2, 3, 0.05],
  ['SWING_FRACTION', 'Swing fraction', '... or this × the recent top-to-bottom height, if more.', 0.1, 0.9, 0.05],
  ['SWING_HALF_LIFE', 'Height half-life', 's. How fast that height forgets a big stroke.', 0.5, 15, 0.5],
  ['MIN_GAP', 'Minimum gap', 's between catches (1.0 = 60 spm max).', 0.5, 3, 0.05],
  ['MIN_STROKE', 'Minimum stroke', 'm/s² from the catch dip up to the drive push. Lighter dips, with no drive behind them, are not strokes.', 0, 5, 0.1],
  ['MAX_DRIVE', 'Longest drive', 's from the catch dip to the push.', 0.8, 3, 0.1],
  ['RATE_STROKES', 'Rate over', 'strokes. The rate shown is the average over this many strokes.', 1, 8, 1],
  ['TAU_SMOOTH', 'Smoothing', 's, each of the two low-pass stages. Higher = calmer, later.', 0.02, 0.5, 0.01],
  ['ORIENT_VOTES', 'Direction votes', 'Strokes of evidence kept for which way is forward; it flips at half.', 2, 60, 1],
  ['TAU_BASE', 'Baseline', 's. Slow drift removed from the fore-aft signal.', 0.5, 10, 0.1],
  ['AXIS_WINDOW', 'Axis window', 'ms of data used to find the fore-aft axis.', 2000, 30000, 1000],
  ['TAU_GRAVITY', 'Gravity', 's. Time constant of the gravity estimate.', 0.2, 5, 0.1],
  ['MAX_GAP', 'Maximum gap', 's. Longer than this and the rate shows --.', 2, 15, 0.5],
];
const PEAK_PARAMS = [
  ['MIN_PEAK', 'Minimum peak', 'm/s². Below this nothing counts as a stroke.', 0.1, 2, 0.05],
  ['THR_FRACTION', 'Threshold fraction', 'Threshold = this × the running peak height (if above the minimum).', 0.1, 0.9, 0.05],
  ['PEAK_HALF_LIFE', 'Peak half-life', 's. How fast the threshold forgets a big stroke.', 0.5, 15, 0.5],
  ['MIN_GAP', 'Minimum gap', 's between strokes (1.0 = 60 spm max).', 0.5, 3, 0.05],
  ['TAU_SMOOTH', 'Smoothing', 's, each of the two low-pass stages. Higher = calmer, later.', 0.02, 0.5, 0.01],
  ['TAU_BASE', 'Baseline', 's. Slow drift removed from the fore-aft signal.', 0.5, 10, 0.1],
  ['AXIS_WINDOW', 'Axis window', 'ms of data used to find the fore-aft axis.', 2000, 30000, 1000],
  ['SWITCH_VOTES', 'Switch votes', 'Strokes in a row before switching to the other sign.', 1, 12, 1],
  ['TAU_GRAVITY', 'Gravity', 's. Time constant of the gravity estimate.', 0.2, 5, 0.1],
  ['MAX_GAP', 'Maximum gap', 's. Longer than this and the rate shows --.', 2, 15, 0.5],
];
// Two live detectors to choose from: count at the catch (new), or at the
// clearest peak, which can be the catch or the drive (PR 12).
export const KINDS = {
  catch: { Det: StrokeDetector, DEFAULTS: CATCH_DEFAULTS, PARAMS: CATCH_PARAMS },
  peak: { Det: PeakDetector, DEFAULTS, PARAMS: PEAK_PARAMS },
};
export const K = () => KINDS[S.kind];

// Settings this browser remembers. Never throws: where storage is blocked the
// dashboard still works, it only forgets. Strings are stored as they are.
export const KEYS = { params: 'strokerate-dash-params', table: 'strokerate-dash-table', orient: 'strokerate-dash-orient', sizes: 'strokerate-dash-sizes', panels: 'strokerate-dash-panels', cycle: 'strokerate-dash-cycle', follow: 'strokerate-dash-follow' };
export function stored(key, fallback) {
  let raw = null;
  try { raw = localStorage.getItem(key); } catch (e) {}
  if (raw === null) return fallback;
  let v = raw;
  try { v = JSON.parse(raw); } catch (e) {}
  return v === null || (fallback !== null && typeof v !== typeof fallback) ? fallback : v;
}
export function store(key, v) { try { localStorage.setItem(key, typeof v === 'string' ? v : JSON.stringify(v)); } catch (e) {} }

// All the dashboard's state. Caches and timers stay next to the code that uses
// them: they only save work, and nothing else reads them.
export const S = {
  // the open outing
  outing: null,          // { motion, gps, meta, name }
  key: null,           // which outing is open: its id in this browser, "example", "file:<id>" for an opened .parquet, or null
  files: null,         // what it was read from, for Save
  t0: 0, t1: 0,        // ms
  xs: null,            // motion time in s from start
  // the detectors and what they found
  kind: 'catch', saved: { catch: { ...CATCH_DEFAULTS }, peak: { ...DEFAULTS } }, linear: true,
  get params() { return this.saved[this.kind]; },
  tuned: null, old: null, cyc: null,       // the tuned detector's run and its stroke phases; the old detector's run
  base: null, baseCatch: null,             // both detectors' defaults, scored
  ref: null, catches: null,                // reference rate; catches found with hindsight
  speed: null,                             // the app's speed, split and distance, replayed (replaySpeed)
  // playback
  play: false, pace: 4, at: 0,   // playhead, ms from start
  follow: stored(KEYS.follow, false), // the timeline, map and tables move along to keep the playhead in sight (the Follow button)
  win: 30,                       // s shown in the detail plots
  // the view
  table: 'strokes',              // raw | strokes | pieces
  ovView: null,                  // timeline zoom [from, to] s, or null for the whole outing
  cycle: null, cycleAt: null,    // the stroke card: band and current stroke, and the catch it was drawn for
  sizes: stored(KEYS.sizes, {}), // dragged sizes of the outing tab's panels, px: { lw, rw, dock }
  hidden: stored(KEYS.panels, {}), // hidden panels: { left, right, dock }
  plots: {},
  map: null, mapReady: false, fit: null, userMoved: false,
  appReady: false, lastCount: -1, // the embedded app: loaded, and the stroke count it last showed
};
// On a desktop-sized window the page doesn't scroll: plots in a [data-fill] card take the height
// their card has left (less uPlot's legend under the plot). Elsewhere the height follows the width.
export const FILL = matchMedia('(min-width: 901px) and (min-height: 560px)');
