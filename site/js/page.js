// Page basics /dash and /stroke-detector share: elements, plot colors, what this browser
// remembers, and whether the page fits one screen. It imports nothing.
export const $ = (id) => document.getElementById(id);
export const C = { fg: '#eaff00', old: '#ff8a1f', ref: '#f4f7e0', raw: '#5d6440', dim: '#9aa080', grid: '#1b1e0b', speed: '#3cc8ff', x: '#ff40c8', y: '#39ff14', z: '#3cc8ff', app: '#c77dff' };

// Settings this browser remembers. Never throws: where storage is blocked the
// page still works, it only forgets. Strings are stored as they are.
export function stored(key, fallback) {
  let raw = null;
  try { raw = localStorage.getItem(key); } catch (e) {}
  if (raw === null) return fallback;
  let v = raw;
  try { v = JSON.parse(raw); } catch (e) {}
  return v === null || (fallback !== null && typeof v !== typeof fallback) ? fallback : v;
}
export function store(key, v) { try { localStorage.setItem(key, typeof v === 'string' ? v : JSON.stringify(v)); } catch (e) {} }

// On a desktop-sized window the page doesn't scroll: plots in a [data-fill] card take the height
// their card has left (less uPlot's legend under the plot). Elsewhere the height follows the width.
export const FILL = matchMedia('(min-width: 901px) and (min-height: 560px)');

// What the menu says /stroke-detector is for: "this outing" only while one is open
export const sdWhat = (open) => 'Tune stroke detection on ' + (open ? 'this outing' : 'any outing');
