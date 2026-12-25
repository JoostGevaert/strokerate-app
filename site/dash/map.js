// The map: MapLibre, the track colored by split or rate, the playhead and the strokes.
import { split } from '../js/format.js';
import { Map as MLMap, NavigationControl, AttributionControl } from './vendor/maplibre/maplibre-gl.js';
import { rateAt, lastAtOrBefore } from './outing.js';
import { stepAt } from './detect.js';
import { renderDisplay } from './display.js';
import { fitKey } from './layout.js';
import { seek } from './playback.js';
import { $, S } from './state.js';

// Vector tiles from OpenFreeMap: free, no account or key. Where they can't be
// reached (offline, or a page that blocks other sites) the track is drawn on
// a plain background instead.
const STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
const BLANK = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#16180c' } }] };
// Viridis from 0.3 to 1: perceptually uniform, lightness rising with the value,
// readable for color-blind people, and its dark end still shows on a dark map.
const VIRIDIS = ['#355f8d', '#21918c', '#44bf70', '#a0da39', '#fde725'];
const RAMPS = {
  rate: { key: 'rate', stops: [16, VIRIDIS[0], 20, VIRIDIS[1], 24, VIRIDIS[2], 28, VIRIDIS[3], 32, VIRIDIS[4]], label: (v) => v + ' spm' },
  speed: { key: 'speed', stops: [2.5, VIRIDIS[0], 3, VIRIDIS[1], 3.5, VIRIDIS[2], 4, VIRIDIS[3], 4.5, VIRIDIS[4]], label: (v) => split(500 / v).replace(/\.\d$/, '') },
};

async function mapStyle() {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    const res = await fetch(STYLE_URL, { signal: ctl.signal });
    clearTimeout(timer);
    if (res.ok) return await res.json();
  } catch (e) {}
  return BLANK;
}

export async function buildMap() {
  if (S.map) { S.map.remove(); S.map = null; }
  S.mapReady = false;
  const outing = S.outing, fixes = outing.gps;
  const good = fixes.filter((f) => f.accuracy === null || f.accuracy <= 25);
  const pts = good.length ? good : fixes;
  const style = await mapStyle();
  if (S.outing !== outing) return; // another outing was opened, or the list, while the style loaded
  const map = S.map = new MLMap({ container: 'map', style, center: pts.length ? [pts[0].lon, pts[0].lat] : [5, 52], zoom: pts.length ? 13 : 6, attributionControl: false,
    maxPitch: 0, pitchWithRotate: false, dragRotate: false, touchPitch: false }); // flat and north up: no tilting or turning
  map.touchZoomRotate.disableRotation(); map.keyboard.disableRotation();
  map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
  // OpenStreetMap's credit comes with the style itself (not repeated here). Compact: it shows
  // when the map opens and folds into the (i) once the map is touched, as OSM's guidelines allow.
  map.addControl(new AttributionControl({ compact: true, customAttribution: style === BLANK ? 'No background map here' : undefined }));
  if (!pts.length) return;
  let w = Infinity, so = Infinity, e = -Infinity, n = -Infinity;
  for (const f of pts) { w = Math.min(w, f.lon); e = Math.max(e, f.lon); so = Math.min(so, f.lat); n = Math.max(n, f.lat); }
  S.fit = () => { if (!S.userMoved) map.fitBounds([[w, so], [e, n]], { padding: 30, animate: false }); };
  S.userMoved = false;
  S.fit();
  // until the map is moved by hand, keep the whole track in view when the card resizes
  map.on('movestart', (ev) => { if (ev.originalEvent) S.userMoved = true; });
  map.on('load', () => {
    if (S.map !== map) return;
    map.addSource('track', { type: 'geojson', data: trackData(), tolerance: 0 }); // short segments would be simplified away when zoomed out
    map.addSource('strokes', { type: 'geojson', data: strokeData() });
    map.addSource('head', { type: 'geojson', data: headData() });
    map.addLayer({ id: 'track-casing', type: 'line', source: 'track', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#000', 'line-width': 7, 'line-opacity': 0.6 } });
    map.addLayer({ id: 'track', type: 'line', source: 'track', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': trackColor(), 'line-width': 4 } });
    map.addLayer({ id: 'strokes', type: 'circle', source: 'strokes', minzoom: 15, paint: { 'circle-radius': 2, 'circle-color': '#000', 'circle-opacity': 0.7 } });
    map.addLayer({ id: 'head', type: 'circle', source: 'head', paint: { 'circle-radius': 7, 'circle-color': '#fff', 'circle-stroke-color': '#000', 'circle-stroke-width': 2 } });
    scrubOnTrack(map);
    S.mapReady = true;
    renderKey();
    renderDisplay();
  });
}

// Tap the track to move the playhead there; press on the track (or the dot) and drag
// along it to scrub. Anywhere else, dragging pans the map as usual. On a track that
// runs over itself (out and back), a drag follows the stretch it started on.
const TOL = { mouse: 10, pen: 14, touch: 22 }; // px from the line that still counts as on it
function scrubOnTrack(map) {
  const box = map.getCanvasContainer();
  const xy = (e) => { const r = box.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  // where the pointer is on the track: every segment within tol px, with its distance and time there
  const hits = (p, tol) => {
    const out = [];
    for (const f of map.queryRenderedFeatures([[p[0] - tol, p[1] - tol], [p[0] + tol, p[1] + tol]], { layers: ['track'] })) {
      const { t0, t1, x0, y0, x1, y1 } = f.properties; // the segment's own ends: the rendered geometry can be cut at tile edges
      const a = map.project([x0, y0]), b = map.project([x1, y1]);
      const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
      const u = len ? Math.max(0, Math.min(1, ((p[0] - a.x) * dx + (p[1] - a.y) * dy) / len)) : 0;
      const d = Math.hypot(a.x + u * dx - p[0], a.y + u * dy - p[1]);
      if (d <= tol) out.push({ d, t: t0 + u * (t1 - t0) });
    }
    return out;
  };
  const onHead = (p, tol) => { const h = posAt(S.t0 + S.at); if (!h) return false; const q = map.project([h[1], h[0]]); return Math.hypot(q.x - p[0], q.y - p[1]) <= tol + 7; };
  // the hit nearest in time to t, so a drag stays on its own stretch
  const pick = (hs, t) => hs.reduce((best, h) => (!best || Math.abs(h.t - t) < Math.abs(best.t - t) ? h : best), null);
  // a press: the nearest stretch; where stretches lie on top of each other (within 3 px), the one nearest the playhead
  const pressed = (hs, tol) => { const dmin = Math.min(...hs.map((h) => h.d)); return pick(hs.filter((h) => h.d <= dmin + tol / 3), S.t0 + S.at); };
  let drag = null, swallow = false;
  // While scrubbing, MapLibre must not see the press: no pan, and no tap-then-drag zoom on touch.
  // Pointer events come before the mouse/touch events it listens to, so this can stop them first.
  for (const type of ['mousedown', 'touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    window.addEventListener(type, (e) => {
      if (!swallow || !box.contains(e.target)) return;
      e.stopPropagation();
      if (type === 'touchmove') e.preventDefault();
      if ((type === 'touchend' || type === 'touchcancel') && !e.touches.length) swallow = false;
    }, { capture: true, passive: false });
  }
  box.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary || !S.mapReady || drag) return;
    const p = xy(e), tol = TOL[e.pointerType] || TOL.mouse;
    const head = onHead(p, tol), hs = head ? [] : hits(p, tol);
    if (!head && !hs.length) return; // not on the track: the map pans
    swallow = true;
    box.setPointerCapture(e.pointerId);
    const t = head ? S.t0 + S.at : pressed(hs, tol).t;
    drag = { id: e.pointerId, p, tol, moved: false, tap: head ? null : t, t };
    box.style.cursor = 'grabbing';
  });
  box.addEventListener('pointermove', (e) => {
    const p = xy(e);
    if (!drag) { // hover: show what a press would do
      if (e.pointerType === 'mouse' && S.mapReady) box.style.cursor = onHead(p, TOL.mouse) ? 'grab' : hits(p, TOL.mouse).length ? 'pointer' : '';
      return;
    }
    if (e.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(p[0] - drag.p[0], p[1] - drag.p[1]) < 4) return;
    drag.moved = true;
    const h = pick(hits(p, drag.tol * 2), drag.t) || nearestFix(map, p, drag.t);
    if (h) { drag.t = h.t; seek(h.t - S.t0, true); }
  });
  const end = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved && drag.tap !== null) seek(drag.tap - S.t0, true);
    if (e.pointerType === 'mouse') swallow = false; // a touch ends with touchend, after this
    drag = null; box.style.cursor = '';
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
}
// While dragging off the line: the GPS fix nearest the pointer within two minutes of t.
function nearestFix(map, p, t) {
  const f = S.outing.gps, ft = fixTimes();
  let best = null;
  for (let i = Math.max(0, lastAtOrBefore(ft, t - 120000)); i < f.length && f[i].t <= t + 120000; i++) {
    const q = map.project([f[i].lon, f[i].lat]), d = Math.hypot(q.x - p[0], q.y - p[1]);
    if (!best || d < best.d) best = { d, t: f[i].t };
  }
  return best;
}

// The track as short segments, each with the rate and speed the app showed there.
function trackData() {
  const f = S.outing.gps.filter((x) => x.accuracy === null || x.accuracy <= 25);
  const features = [];
  for (let i = 1; i < f.length; i++) {
    if (f[i].t - f[i - 1].t > 5000) continue;
    const t = (f[i].t + f[i - 1].t) / 2;
    const r = S.tuned ? rateAt(S.tuned, t) : null;
    const v = S.speed.speed[stepAt(t)];
    features.push({ type: 'Feature', properties: { rate: r === null ? -1 : r, speed: Number.isFinite(v) ? v : -1, t, t0: f[i - 1].t, t1: f[i].t, x0: f[i - 1].lon, y0: f[i - 1].lat, x1: f[i].lon, y1: f[i].lat }, geometry: { type: 'LineString', coordinates: [[f[i - 1].lon, f[i - 1].lat], [f[i].lon, f[i].lat]] } });
  }
  return { type: 'FeatureCollection', features };
}
function strokeData() {
  const features = [];
  for (const t of S.tuned?.strokes || []) {
    const p = posAt(t);
    if (p) features.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p[1], p[0]] } });
  }
  return { type: 'FeatureCollection', features };
}
export function headData() {
  const p = posAt(S.t0 + S.at);
  return { type: 'FeatureCollection', features: p ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p[1], p[0]] } }] : [] };
}
export function trackColor() {
  const ramp = RAMPS[$('color-by').value] || RAMPS.speed;
  return ['case', ['<', ['get', ramp.key], 0], '#666666', ['interpolate-lab', ['linear'], ['get', ramp.key], ...ramp.stops]];
}
export function renderKey() {
  const ramp = RAMPS[$('color-by').value] || RAMPS.speed;
  const st = ramp.stops;
  $('key-ramp').style.background = `linear-gradient(90deg in oklab, ${st.filter((_, i) => i % 2).join(', ')})`;
  $('key-lo').textContent = ramp.label(st[0]);
  $('key-hi').textContent = ramp.label(st[st.length - 2]);
  fitKey(); // its width changed
}

function posAt(t) {
  const f = S.outing.gps;
  if (!f.length) return null;
  const i = lastAtOrBefore(fixTimes(), t);
  if (i < 0) return [f[0].lat, f[0].lon];
  if (i >= f.length - 1) return [f[f.length - 1].lat, f[f.length - 1].lon];
  const a = f[i], b = f[i + 1], k = (t - a.t) / (b.t - a.t || 1);
  return [a.lat + (b.lat - a.lat) * k, a.lon + (b.lon - a.lon) * k];
}
let _ft = null, _ftFor = null;
function fixTimes() {
  if (_ftFor !== S.outing) { _ft = Float64Array.from(S.outing.gps, (f) => f.t); _ftFor = S.outing; }
  return _ft;
}

export function drawStrokeDots() {
  if (!S.mapReady) return;
  S.map.getSource('strokes').setData(strokeData());
  S.map.getSource('track').setData(trackData());
}
