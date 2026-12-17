// The map: MapLibre, the track colored by split or rate, the playhead and the strokes.
import { split } from '../js/format.js';
import { Map as MLMap, NavigationControl, AttributionControl } from './vendor/maplibre/maplibre-gl.js';
import { rateAt, lastAtOrBefore } from './session.js';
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
  const sess = S.sess, fixes = sess.gps;
  const good = fixes.filter((f) => f.accuracy === null || f.accuracy <= 25);
  const pts = good.length ? good : fixes;
  const style = await mapStyle();
  if (S.sess !== sess) return; // another session was opened, or the list, while the style loaded
  const map = S.map = new MLMap({ container: 'map', style, center: pts.length ? [pts[0].lon, pts[0].lat] : [5, 52], zoom: pts.length ? 13 : 6, attributionControl: false });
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
    map.on('click', 'track', (ev) => {
      let best = null, bd = Infinity;
      for (const f of pts) {
        const d = (f.lat - ev.lngLat.lat) ** 2 + (f.lon - ev.lngLat.lng) ** 2;
        if (d < bd) { bd = d; best = f; }
      }
      if (best) seek(best.t - S.t0, true);
    });
    map.on('mouseenter', 'track', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'track', () => { map.getCanvas().style.cursor = ''; });
    S.mapReady = true;
    renderKey();
    renderDisplay();
  });
}

// The track as short segments, each with the rate and speed the app showed there.
function trackData() {
  const f = S.sess.gps.filter((x) => x.accuracy === null || x.accuracy <= 25);
  const features = [];
  for (let i = 1; i < f.length; i++) {
    if (f[i].t - f[i - 1].t > 5000) continue;
    const t = (f[i].t + f[i - 1].t) / 2;
    const r = rateAt(S.tuned, t);
    const v = S.speed.speed[stepAt(t)];
    features.push({ type: 'Feature', properties: { rate: r === null ? -1 : r, speed: Number.isFinite(v) ? v : -1, t }, geometry: { type: 'LineString', coordinates: [[f[i - 1].lon, f[i - 1].lat], [f[i].lon, f[i].lat]] } });
  }
  return { type: 'FeatureCollection', features };
}
function strokeData() {
  const features = [];
  for (const t of S.tuned.strokes) {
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
  const f = S.sess.gps;
  if (!f.length) return null;
  const i = lastAtOrBefore(fixTimes(), t);
  if (i < 0) return [f[0].lat, f[0].lon];
  if (i >= f.length - 1) return [f[f.length - 1].lat, f[f.length - 1].lon];
  const a = f[i], b = f[i + 1], k = (t - a.t) / (b.t - a.t || 1);
  return [a.lat + (b.lat - a.lat) * k, a.lon + (b.lon - a.lon) * k];
}
let _ft = null, _ftFor = null;
function fixTimes() {
  if (_ftFor !== S.sess) { _ft = Float64Array.from(S.sess.gps, (f) => f.t); _ftFor = S.sess; }
  return _ft;
}

export function drawStrokeDots() {
  if (!S.mapReady) return;
  S.map.getSource('strokes').setData(strokeData());
  S.map.getSource('track').setData(trackData());
}
