// The picture a link preview shows for a published outing (WhatsApp, Signal,
// Slack…): 1200×630, the track's shape and the outing's summary numbers.
// Drawn in the browser when an outing is published, from the anonymized track
// (only its shape is drawn, so where it was rowed doesn't matter), and stored
// next to the outing by the publish Worker, which serves the share page.
import { duration, split } from './format.js';
import { BOATS, boatText } from './boats.js';
import { palettePng, quantize, rampPalette } from './png.js';

export const CARD_W = 1200, CARD_H = 630;
const YELLOW = '#eaff00', WHITE = '#f3ece5', DIM = '#8f9a3a', GREY = '#7d7d72';
const VIRIDIS = ['#355f8d', '#21918c', '#44bf70', '#a0da39', '#fde725'];
const NUM = '"Barlow Condensed", "Roboto Condensed", "Arial Narrow", sans-serif';
const UI = '"Barlow", system-ui, sans-serif';

// gps: CSV text with t_ms, lat, lon -> [{ x, y, mps }] in metres from the first fix.
export function trackPoints(gps) {
  const lines = (gps || '').trim().split('\n');
  const h = (lines[0] || '').split(','), ti = h.indexOf('t_ms'), li = h.indexOf('lat'), lo = h.indexOf('lon');
  if (li < 0 || lo < 0) return [];
  const raw = [];
  for (const line of lines.slice(1)) {
    const r = line.split(','), lat = parseFloat(r[li]), lon = parseFloat(r[lo]), t = parseFloat(r[ti]);
    if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) raw.push([lat, lon, t]);
  }
  if (!raw.length) return [];
  const k = Math.cos((raw[0][0] * Math.PI) / 180), M = 111320;
  const pts = raw.map(([lat, lon, t]) => ({ x: (lon - raw[0][1]) * k * M, y: (lat - raw[0][0]) * M, t }));
  // speed over ~10 s around each point (at least its neighbours), for coloring the track
  for (let i = 0, a0 = 0, b0 = 0; i < pts.length; i++) {
    while (a0 < i && pts[i].t - pts[a0].t > 5000) a0++;
    while (b0 < pts.length - 1 && pts[b0 + 1].t - pts[i].t <= 5000) b0++;
    const a = Math.max(0, Math.min(a0, i - 1)), b = Math.min(pts.length - 1, Math.max(b0, i + 1));
    let d = 0;
    for (let j = a; j < b; j++) d += Math.hypot(pts[j + 1].x - pts[j].x, pts[j + 1].y - pts[j].y);
    const s = (pts[b].t - pts[a].t) / 1000;
    pts[i].mps = s > 2 ? d / s : NaN;
  }
  return pts;
}

// Fewer points for drawing: one every `step` metres.
function thin(pts, step) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.y - q.y) >= step) out.push(p);
  }
  return out;
}

// The six numbers, formatted. s: outing.summary; sec/distance fall back to the outing's own.
export function cardNumbers({ summary: s = {}, distance_m, sec } = {}) {
  const dist = Number.isFinite(s.distance_m) ? s.distance_m : distance_m;
  const dur = Number.isFinite(s.duration_s) ? s.duration_s : sec;
  const sp = Number.isFinite(s.split_s_per_500m) ? s.split_s_per_500m : dist > 0 && dur > 0 ? dur / (dist / 500) : NaN;
  const f = (x, fn) => (Number.isFinite(x) ? fn(x) : '–');
  return {
    distance: f(dist, (m) => (m / 1000).toFixed(m < 10000 ? 2 : 1)), distanceUnit: 'km',
    time: f(dur, (x) => duration(x).value), timeUnit: Number.isFinite(dur) ? duration(dur).unit : '',
    split: f(sp, (x) => split(x).replace(/\.\d$/, '')), splitUnit: '/500m',
    rate: f(s.rate_spm, (x) => x.toFixed(1)), rateUnit: 'spm',
    strokes: f(s.strokes, (x) => x.toLocaleString('en-US')),
    perStroke: f(s.m_per_stroke, (x) => x.toFixed(1)), perStrokeUnit: 'm',
  };
}

// The strokerate.app mark: a scull with crossed oars (site/icons/icon.svg, simplified).
function logo(ctx, x, y, size, color = YELLOW) {
  const s = size / 100;
  ctx.save();
  ctx.translate(x, y); ctx.scale(s, s);
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.ellipse(50, 50, 3.2, 46, 0, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = 3.4;
  for (const d of [1, -1]) {
    ctx.beginPath(); ctx.moveTo(50 - d * 30, 88); ctx.lineTo(50 + d * 36, 14); ctx.stroke();
    ctx.save(); ctx.translate(50 + d * 38, 12); ctx.rotate(d * 0.66); ctx.fillRect(-4.5, -9, 9, 18); ctx.restore();
  }
  ctx.restore();
}

function brand(ctx, x, y, size = 40) {
  logo(ctx, x, y - size * 0.82, size);
  ctx.font = `600 ${size * 0.8}px ${NUM}`; ctx.fillStyle = YELLOW; ctx.textBaseline = 'alphabetic';
  ctx.fillText('strokerate.app', x + size * 1.05, y - size * 0.1);
}

const lerp = (a, b, t) => a + (b - a) * t;
function viridis(t) {
  t = Math.min(1, Math.max(0, t)) * (VIRIDIS.length - 1);
  const i = Math.min(VIRIDIS.length - 2, Math.floor(t)), f = t - i;
  const c = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
  const [a, b] = [c(VIRIDIS[i]), c(VIRIDIS[i + 1])];
  return `rgb(${a.map((v, k) => Math.round(lerp(v, b[k], f))).join(',')})`;
}

// Draws the track to fit the box. color: a colour, or 'speed' (viridis by speed).
function drawTrack(ctx, pts, box, { color = YELLOW, width = 6, glow = true } = {}) {
  if (pts.length < 2) return;
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const sc = Math.min(box.w / Math.max(1, x1 - x0), box.h / Math.max(1, y1 - y0));
  const ox = box.x + (box.w - (x1 - x0) * sc) / 2, oy = box.y + (box.h - (y1 - y0) * sc) / 2;
  const P = (p) => [ox + (p.x - x0) * sc, oy + (y1 - p.y) * sc];
  const line = thin(pts, Math.max(1, 1.5 / sc));
  ctx.save();
  ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.lineWidth = width;
  if (color === 'speed') {
    const v = line.map((p) => p.mps).filter(Number.isFinite).sort((a, b) => a - b);
    const lo = v[Math.floor(v.length * 0.05)] ?? 0, hi = v[Math.floor(v.length * 0.95)] ?? 1;
    for (let i = 1; i < line.length; i++) {
      ctx.strokeStyle = viridis((line[i].mps - lo) / Math.max(0.1, hi - lo));
      ctx.beginPath(); ctx.moveTo(...P(line[i - 1])); ctx.lineTo(...P(line[i])); ctx.stroke();
    }
  } else {
    if (glow) { ctx.shadowColor = color; ctx.shadowBlur = 18; }
    ctx.strokeStyle = color;
    ctx.beginPath(); line.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](...P(p))); ctx.stroke();
  }
  ctx.shadowBlur = 0;
  // start: a ring
  const [sx, sy] = P(line[0]);
  ctx.lineWidth = width * 0.7; ctx.strokeStyle = WHITE; ctx.fillStyle = '#000';
  ctx.beginPath(); ctx.arc(sx, sy, width * 1.6, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.restore();
}

// A number with a small unit after it, and a label above. Returns its width.
function stat(ctx, x, y, { label, value, unit, size = 96, color = YELLOW, labelSize = 26 }) {
  ctx.textBaseline = 'alphabetic';
  ctx.font = `500 ${labelSize}px ${UI}`; ctx.fillStyle = GREY;
  ctx.fillText(label, x, y - size * 0.82);
  ctx.font = `600 ${size}px ${NUM}`; ctx.fillStyle = color;
  ctx.fillText(value, x, y);
  const w = ctx.measureText(value).width;
  if (unit) {
    ctx.font = `500 ${size * 0.34}px ${UI}`; ctx.fillStyle = DIM;
    ctx.fillText(unit, x + w + 8, y);
  }
  return w;
}

// The boat with its name, so "1x" reads as a boat: "1x Skiff" (or just the code).
function boatName(code) {
  const b = BOATS.find((x) => x[0] === code);
  return b && b[1] ? b[1] : '';
}

// The boat in the top right, three ways (BOAT_STYLES).
function drawBoat(ctx, code, right, base, style) {
  const text = boatText(code);
  if (!text) return;
  const name = code === 'other' ? '' : boatName(code);
  ctx.save(); ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
  // the biggest font size up to `size` that fits `max` pixels
  const fit = (t, size, max) => { do ctx.font = `600 ${size}px ${NUM}`; while (ctx.measureText(t).width > max && --size > 20); return size; };
  if (style === 'label') {
    // like the numbers, at the top of their column: a small "Boat" label, then "1x Skiff"
    ctx.textAlign = 'left';
    ctx.font = `500 26px ${UI}`; ctx.fillStyle = GREY; ctx.fillText('Boat', 600, 58);
    fit(name ? `${text} ${name}` : text, 64, 540); ctx.fillStyle = YELLOW;
    ctx.fillText(name ? `${text} ${name}` : text, 600, 114);
  } else if (style === 'pill') {
    // an outlined pill: "1x · Skiff"
    const t = name ? `${text} · ${name}` : text;
    fit(t, 40, 220);
    const w = ctx.measureText(t).width + 44, h = 60, x = right - w, y = base - 46;
    ctx.strokeStyle = YELLOW; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.roundRect(x, y, w, h, h / 2); ctx.stroke();
    ctx.fillStyle = YELLOW; ctx.textAlign = 'center'; ctx.fillText(t, x + w / 2, y + 44);
  } else {
    // the name in words, the code after it: "Skiff (1x)"
    fit(name ? `${name} (${text})` : text, 52, 250); ctx.fillStyle = YELLOW;
    ctx.fillText(name ? `${name} (${text})` : text, right, base);
  }
  ctx.restore();
}
export const BOAT_STYLES = ['label', 'pill', 'name'];

const LAYOUTS = {
  // A: the track on the left, six numbers on the right.
  track(ctx, pts, n, boat, opts) {
    const left = opts.boatStyle === 'label'; // the logo above the track, the boat above the numbers
    drawTrack(ctx, pts, left ? { x: 60, y: 170, w: 470, h: 400 } : { x: 60, y: 60, w: 470, h: 510 }, { width: 7 });
    brand(ctx, left ? 60 : 600, 104, 52);
    drawBoat(ctx, boat, 1140, 100, opts.boatStyle);
    const cols = [600, 880], rows = [262, 412, 562];
    const s = [
      { label: 'Distance', value: n.distance, unit: n.distanceUnit }, { label: 'Time', value: n.time, unit: n.timeUnit },
      { label: 'Avg split', value: n.split, unit: n.splitUnit }, { label: 'Avg stroke rate', value: n.rate, unit: n.rateUnit },
      { label: 'Strokes', value: n.strokes }, { label: 'Per stroke', value: n.perStroke, unit: n.perStrokeUnit },
    ];
    s.forEach((st, i) => stat(ctx, cols[i % 2], rows[Math.floor(i / 2)], { size: 92, ...st }));
  },
  // B: like the app's display: split and rate huge, the rest small, no track.
  display(ctx, pts, n, boat) {
    brand(ctx, 60, 100, 48);
    if (boat) { ctx.font = `600 52px ${NUM}`; ctx.fillStyle = WHITE; ctx.textAlign = 'right'; ctx.fillText(boat, 1140, 96); ctx.textAlign = 'left'; }
    stat(ctx, 60, 360, { label: 'Avg split /500m', value: n.split, size: 200, labelSize: 30 });
    stat(ctx, 640, 360, { label: 'Avg stroke rate', value: n.rate, unit: n.rateUnit, size: 200, labelSize: 30 });
    ctx.fillStyle = '#1d1f0c'; ctx.fillRect(0, 440, CARD_W, 190);
    const s = [
      { label: 'Distance', value: n.distance, unit: n.distanceUnit }, { label: 'Time', value: n.time, unit: n.timeUnit },
      { label: 'Strokes', value: n.strokes }, { label: 'Per stroke', value: n.perStroke, unit: n.perStrokeUnit },
    ];
    s.forEach((st, i) => stat(ctx, 60 + i * 285, 580, { size: 76, color: WHITE, ...st }));
  },
  // C: the track big, coloured by speed like the dashboard's map, numbers in a band.
  map(ctx, pts, n, boat) {
    drawTrack(ctx, pts, { x: 40, y: 30, w: 1120, h: 360 }, { color: 'speed', width: 7 });
    ctx.fillStyle = '#111204'; ctx.fillRect(0, 420, CARD_W, 210);
    brand(ctx, 40, 72, 44);
    if (boat) { ctx.font = `600 48px ${NUM}`; ctx.fillStyle = WHITE; ctx.textAlign = 'right'; ctx.fillText(boat, 1160, 70); ctx.textAlign = 'left'; }
    const s = [
      { label: 'Distance', value: n.distance, unit: n.distanceUnit }, { label: 'Time', value: n.time, unit: n.timeUnit },
      { label: 'Avg split', value: n.split, unit: n.splitUnit }, { label: 'Avg stroke rate', value: n.rate, unit: n.rateUnit },
    ];
    const xs = [40, 330, 590, 920];
    s.forEach((st, i) => stat(ctx, xs[i], 560, { size: 100, ...st }));
    ctx.font = `500 26px ${UI}`; ctx.fillStyle = GREY;
    ctx.fillText(`${n.strokes} strokes · ${n.perStroke} m per stroke`, 40, 608);
  },
};
export const CARD_LAYOUTS = Object.keys(LAYOUTS);

// Draws the card on a 1200×630 canvas (HTMLCanvasElement or OffscreenCanvas).
// outing: { gps (CSV text), summary, distance_m, sec, boat }.
// opts.boatStyle: how the boat shows (BOAT_STYLES).
export function drawCard(canvas, outing, layout = 'track', opts = {}) {
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, CARD_W, CARD_H);
  const pts = trackPoints(outing.gps);
  LAYOUTS[layout](ctx, pts, cardNumbers(outing), layout === 'track' ? outing.boat : boatText(outing.boat), { boatStyle: 'label', ...opts });
}

// The colors a card can hold: shades from black to each color it draws with.
export const CARD_PALETTE = rampPalette([YELLOW, WHITE, DIM, GREY, ...VIRIDIS], 12);

// The card as a PNG Blob, once the fonts it uses have loaded: a palette PNG of
// ~20 KB rather than the canvas's own ~100 KB (png.js), so link previews load
// in time on a phone with poor signal.
export async function cardPng(outing, layout, opts) {
  try { await Promise.all([`600 96px ${NUM}`, `500 26px ${UI}`].map((f) => document.fonts.load(f))); } catch (e) {}
  const c = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(CARD_W, CARD_H) : Object.assign(document.createElement('canvas'), { width: CARD_W, height: CARD_H });
  drawCard(c, outing, layout, opts);
  const { data } = c.getContext('2d').getImageData(0, 0, CARD_W, CARD_H);
  return new Blob([await palettePng(CARD_W, CARD_H, quantize(data, CARD_PALETTE), CARD_PALETTE)], { type: 'image/png' });
}
