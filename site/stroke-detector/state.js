// /stroke-detector's state, the detectors' tunable settings, and what this browser
// remembers. Every other module of the page builds on this one.
import { StrokeDetector, DEFAULTS as CATCH_DEFAULTS } from '../js/stroke-detector.js';
import { PeakDetector, DEFAULTS } from '../js/stroke-peak.js';
import { stored } from '../dash/state.js';
export { $, C, store, stored } from '../dash/state.js';
export { CATCH_DEFAULTS, DEFAULTS as PEAK_DEFAULTS };

// What can be tuned, with ranges for the sliders, grouped by the step of finding a
// stroke they belong to. Help text matches stroke-peak.js and stroke-detector.js.
// [key, label, help, min, max, step]
const CLEAN = ['Clean up the signal', 'Separate gravity from the boat\'s movement, and smooth out the hull\'s vibration.'];
const AXIS = ['Find the boat\'s direction', 'Which way along the phone the boat goes, and which way of that is forward.'];
const RATE = ['Show the rate', 'From the strokes found, the rate on the display.'];
const CATCH_PARAMS = [
  [...CLEAN, [
    ['TAU_GRAVITY', 'Gravity', 's. Time constant of the gravity estimate.', 0.2, 5, 0.1],
    ['TAU_SMOOTH', 'Smoothing', 's, each of the two low-pass stages. Higher = calmer, later.', 0.02, 0.5, 0.01],
    ['TAU_BASE', 'Baseline', 's. Slow drift removed from the fore-aft signal.', 0.5, 10, 0.1],
  ]],
  [...AXIS, [
    ['AXIS_WINDOW', 'Axis window', 'ms of data used to find the fore-aft axis.', 2000, 30000, 1000],
    ['AXIS_MIN_SPREAD', 'Keep axis below', '(m/s²)². With less movement than this (resting), the axis stays as it was.', 0, 0.5, 0.01],
    ['ORIENT_VOTES', 'Direction votes', 'Strokes of evidence kept for which way is forward; it flips at half.', 2, 60, 1],
  ]],
  ['Spot the dips and pushes', 'The turning points of the fore-aft signal: the catch\'s dip and the drive\'s push.', [
    ['MIN_SWING', 'Minimum swing', 'm/s². A dip or top only counts once the signal has turned back at least this much.', 0.2, 3, 0.05],
    ['SWING_FRACTION', 'Swing fraction', '... or this × the recent top-to-bottom height, if more.', 0.1, 0.9, 0.05],
    ['SWING_HALF_LIFE', 'Height half-life', 's. How fast that height forgets a big stroke.', 0.5, 15, 0.5],
  ]],
  ['Decide what is a stroke', 'A dip followed soon by a clearly higher push is a catch and its drive.', [
    ['MIN_STROKE', 'Minimum stroke', 'm/s² from the catch dip up to the drive push. Lighter dips, with no drive behind them, are not strokes.', 0, 5, 0.1],
    ['MAX_DRIVE', 'Longest drive', 's from the catch dip to the push.', 0.8, 3, 0.1],
    ['MIN_GAP', 'Minimum gap', 's between catches (1.0 = 60 spm max).', 0.5, 3, 0.05],
  ]],
  ['Ignore the phone being handled', 'Strokes around the phone tilting (picked up, knocked) don\'t count.', [
    ['MAX_TILT', 'Tilt', 'degrees the phone may tilt quickly before strokes around it are ignored.', 2, 30, 1],
    ['TILT_HOLD', 'Tilt lasting', 's the tilt must last; the boat pitching at a piece\'s start is shorter.', 0, 3, 0.1],
  ]],
  [...RATE, [
    ['RATE_STROKES', 'Rate over', 'strokes. The rate shown is the average over this many strokes.', 1, 8, 1],
    ['MAX_GAP', 'Maximum gap', 's. Longer than this and the rate shows --.', 2, 15, 0.5],
  ]],
];
const PEAK_PARAMS = [
  [...CLEAN, [
    ['TAU_GRAVITY', 'Gravity', 's. Time constant of the gravity estimate.', 0.2, 5, 0.1],
    ['TAU_SMOOTH', 'Smoothing', 's, each of the two low-pass stages. Higher = calmer, later.', 0.02, 0.5, 0.01],
    ['TAU_BASE', 'Baseline', 's. Slow drift removed from the fore-aft signal.', 0.5, 10, 0.1],
  ]],
  [...AXIS, [
    ['AXIS_WINDOW', 'Axis window', 'ms of data used to find the fore-aft axis.', 2000, 30000, 1000],
    ['SWITCH_VOTES', 'Switch votes', 'Strokes in a row before switching to the other sign.', 1, 12, 1],
  ]],
  ['Decide what is a stroke', 'A peak of the fore-aft signal above an adaptive threshold.', [
    ['MIN_PEAK', 'Minimum peak', 'm/s². Below this nothing counts as a stroke.', 0.1, 2, 0.05],
    ['THR_FRACTION', 'Threshold fraction', 'Threshold = this × the running peak height (if above the minimum).', 0.1, 0.9, 0.05],
    ['PEAK_HALF_LIFE', 'Peak half-life', 's. How fast the threshold forgets a big stroke.', 0.5, 15, 0.5],
    ['MIN_GAP', 'Minimum gap', 's between strokes (1.0 = 60 spm max).', 0.5, 3, 0.05],
  ]],
  [...RATE, [
    ['MAX_GAP', 'Maximum gap', 's. Longer than this and the rate shows --.', 2, 15, 0.5],
  ]],
];
// every slider of a detector, ungrouped
export const flat = (groups) => groups.flatMap((g) => g[2]);
// Two live detectors to tune: the one the app uses (at the catch), or the one
// before it, at the clearest peak, which can be the catch or the drive (PR 12).
export const KINDS = {
  catch: { Det: StrokeDetector, DEFAULTS: CATCH_DEFAULTS, PARAMS: CATCH_PARAMS },
  peak: { Det: PeakDetector, DEFAULTS, PARAMS: PEAK_PARAMS },
};
export const K = () => KINDS[S.kind];

// Settings this browser remembers. The key is the one the dashboard used when the
// sliders were on it, so values tuned there carry over.
export const KEYS = { params: 'strokerate-dash-params' };

export const S = {
  // the open outing
  outing: null,        // { motion, gps, meta, name }
  key: null,           // its id in this browser, "example", "file:<id>", "pub:<id>", or null
  src: null,           // where the detectors read its motion data (dash/detectors.js loadMotion)
  t0: 0, t1: 0,        // ms
  xs: null,            // motion time in s from start
  speed: null,         // the GPS distance along the outing (dash/outing.js replaySpeed)
  // the detector being tuned
  kind: 'catch', saved: { catch: { ...CATCH_DEFAULTS }, peak: { ...DEFAULTS } }, linear: true,
  get params() { return this.saved[this.kind]; },
  tuned: null, cyc: null,     // its run, and the stroke phases found from it
  // the comparison
  old: null,                  // the old detector's run (before PR 12)
  base: null, baseCatch: null, // both detectors with their defaults, scored
  ref: null, catches: null,   // offline reference rate; catches found with hindsight
  mine: null,                 // a detector from a .js file (mine.js): { name, code, run, error }
  // playback and the view
  play: false, pace: 4, at: 0, // playhead, ms from start
  win: stored('strokerate-sd-win', 30), // s shown in the acceleration plots
  older: stored('strokerate-sd-older', false), // show the detectors from before the app's (old, PR 12 peak)
  plots: {},
};
