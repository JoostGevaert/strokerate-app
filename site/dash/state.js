// The dashboard's state and the settings it remembers. Every other dashboard module builds on this one.
import { stored } from '../js/page.js';
export { $, C, FILL, store, stored } from '../js/page.js';

export const KEYS = { table: 'strokerate-dash-table', orient: 'strokerate-dash-orient', sizes: 'strokerate-dash-sizes', panels: 'strokerate-dash-panels', cycle: 'strokerate-dash-cycle', follow: 'strokerate-dash-follow' };

// All the dashboard's state. Caches and timers stay next to the code that uses
// them: they only save work, and nothing else reads them.
export const S = {
  // the open outing
  outing: null,          // { motion, gps, meta, name }
  key: null,           // which outing is open: its id in this browser, "example", "file:<id>" for an opened .parquet, or null
  files: null,         // what it was read from, for Save
  t0: 0, t1: 0,        // ms
  // the detectors and what they found
  run: null, cyc: null,                    // the app's stroke detector over the outing (detect.js), and its stroke phases
  speed: null,                             // the app's speed, split and distance, replayed (replaySpeed)
  // playback
  play: false, pace: 4, at: 0,   // playhead, ms from start
  follow: stored(KEYS.follow, false), // the timeline, map and tables move along to keep the playhead in sight (the Follow button)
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
