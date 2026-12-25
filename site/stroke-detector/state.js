// /stroke-detector's state and what this browser remembers. Every other module of the page builds on this one.
import { PARAMETERS } from '../js/stroke-detector.js';
import { stored } from '../dash/state.js';
import { flatParams, readParameters } from './params.js';
export { DEFAULTS as PEAK_DEFAULTS } from '../js/stroke-peak.js';
export { $, C, store, stored } from '../dash/state.js';

// The app's detector and its settings (PARAMETERS in js/stroke-detector.js), as sliders.
export const APP_GROUPS = readParameters(PARAMETERS);

// Settings this browser remembers. The params key is the one the dashboard used when the
// sliders were on it, so values tuned there carry over.
export const KEYS = { params: 'strokerate-dash-params', code: 'strokerate-sd-code' };

export const S = {
  // the open outing
  outing: null,        // { motion, gps, meta, name }
  key: null,           // its id in this browser, "example", "file:<id>", "pub:<id>", or null
  src: null,           // where the detectors read its motion data (dash/detectors.js loadMotion)
  t0: 0, t1: 0,        // ms
  xs: null,            // motion time in s from start
  speed: null,         // the GPS distance along the outing (dash/outing.js replaySpeed)
  // your version: the app's detector, tuned with the sliders, or with its code edited
  code: null, codeName: '',   // its code when edited (else the app's), and the file it came from
  groups: APP_GROUPS,         // its PARAMETERS, as sliders (params.js readParameters)
  values: {},                 // slider values set here, { NAME: value }; the rest are the code's
  linear: true,               // use the browser's gravity-free acceleration
  tuned: null, cyc: null,     // its run, and the stroke phases found from it
  codeError: '',              // why the edited code didn't run
  // the comparison
  app: null, appScore: null,  // the app's detector as it is, and its scores
  old: null,                  // the old detector's run (before PR 12)
  base: null,                 // the peak detector (PR 12), scored
  ref: null, catches: null,   // offline reference rate; catches found with hindsight
  // playback and the view
  play: false, pace: 4, at: 0, // playhead, ms from start
  win: stored('strokerate-sd-win', 30), // s shown in the acceleration plots
  older: stored('strokerate-sd-older', false), // show the detectors from before the app's (old, PR 12 peak)
  plots: {},
};

// A slider's value: set here, or the code's.
export const valueOf = (p) => S.values[p.key] ?? p.value;
// The slider values that differ from the code's.
export const changed = () => flatParams(S.groups).filter((p) => valueOf(p) !== p.value);
