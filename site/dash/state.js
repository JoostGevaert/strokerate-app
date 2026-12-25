// The dashboard's shared state, colors, and what this browser remembers. Every other module builds on this one; it imports none of them.
export const $ = (id) => document.getElementById(id);
export const C = { fg: '#eaff00', old: '#ff8a1f', ref: '#f4f7e0', raw: '#5d6440', dim: '#9aa080', grid: '#1b1e0b', speed: '#3cc8ff', x: '#ff40c8', y: '#39ff14', z: '#3cc8ff', mine: '#c77dff' };

// Settings this browser remembers. Never throws: where storage is blocked the
// dashboard still works, it only forgets. Strings are stored as they are.
export const KEYS = { table: 'strokerate-dash-table', orient: 'strokerate-dash-orient', sizes: 'strokerate-dash-sizes', panels: 'strokerate-dash-panels', cycle: 'strokerate-dash-cycle', follow: 'strokerate-dash-follow' };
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
// On a desktop-sized window the page doesn't scroll: plots in a [data-fill] card take the height
// their card has left (less uPlot's legend under the plot). Elsewhere the height follows the width.
export const FILL = matchMedia('(min-width: 901px) and (min-height: 560px)');
