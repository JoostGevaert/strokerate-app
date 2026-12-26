// The uPlot plots: the timeline (rate and split) and the stroke card; zoom on the timeline.
// Axes, sizes and click-to-seek are in plot-kit.js, shared with /stroke-detector.
import { split } from '../js/format.js';
import { rateAt, rhythm, cycleBand, strokeTrace } from '../js/outing.js';
import uPlot from '../vendor/uplot/uPlot.esm.js';
import { splitGrid, stepAt } from './detect.js';
import { seek } from './playback.js';
import { axis, clickToSeek, hideCursorOnTouch, mouseOnly, playheadHook as playhead, plotHeight, width, xAxis } from '../js/plot-kit.js';
import { $, C, S } from './state.js';
import { drawStrip, stripGestures } from './strip.js';

const playheadHook = playhead(() => S.at);

// Rate the app would show, every second.
export function rateGrid(run) {
  const n = Math.floor((S.t1 - S.t0) / 1000) + 1;
  return Array.from({ length: n }, (_, i) => rateAt(run, S.t0 + i * 1000));
}

// Horizontal zoom on the stroke rate and split plot (S.ovView = [from, to] s, or
// null for the whole outing). Ctrl + scroll zooms around the pointer (a touchpad
// pinch arrives as Ctrl + scroll too), two fingers pinch on a touch screen,
// Shift + scroll or a sideways scroll pans. Double-click or "Whole outing" resets.
const MIN_VIEW = 30; // s
function setOvView(v, end) {
  if (v) {
    let [a, b] = v; const w = Math.min(end, Math.max(MIN_VIEW, b - a));
    if (w >= end) v = null;
    else { a = Math.max(0, Math.min(end - w, a)); v = [a, a + w]; }
  }
  S.ovView = v;
  $('ov-reset').classList.toggle('off', !v);
  S.plots.overview.setScale('x', v ? { min: v[0], max: v[1] } : { min: 0, max: end });
}
function zoomable(u, end) {
  const view = () => S.ovView || [0, end];
  const xAt = (clientX) => u.posToVal(clientX - u.over.getBoundingClientRect().left, 'x');
  const zoomAt = (x, f) => { const [a, b] = view(); setOvView([x - (x - a) * f, x + (b - x) * f], end); };
  const pan = (ds) => { const [a, b] = view(); if (S.ovView) setOvView([a + ds, b + ds], end); };
  u.over.addEventListener('wheel', (e) => {
    const px = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoomAt(xAt(e.clientX), Math.exp(e.deltaY * px * 0.002));
    } else if (S.ovView && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
      e.preventDefault();
      const [a, b] = view(), d = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      pan(d * px * (b - a) / u.over.clientWidth);
    }
  }, { passive: false });
  // two-finger pinch (and pan) on touch screens
  const pts = new Map(); let pinch = null;
  u.over.style.touchAction = 'pan-y';
  u.over.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    pts.set(e.pointerId, e.clientX);
    if (pts.size === 2) {
      const [x1, x2] = [...pts.values()];
      u.pinching = true;
      pinch = { d: Math.max(20, Math.abs(x2 - x1)), x: xAt((x1 + x2) / 2), view: view() };
    }
  });
  u.over.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, e.clientX);
    if (!pinch || pts.size !== 2) return;
    const [x1, x2] = [...pts.values()];
    const f = pinch.d / Math.max(20, Math.abs(x2 - x1));
    const [a, b] = pinch.view, w = (b - a) * f;
    // keep the point between the fingers under the fingers
    const r = u.over.getBoundingClientRect(), frac = ((x1 + x2) / 2 - r.left) / r.width;
    setOvView([pinch.x - frac * w, pinch.x - frac * w + w], end);
  });
  const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; if (!pts.size) u.pinching = false; };
  u.over.addEventListener('pointerup', up);
  u.over.addEventListener('pointercancel', up);
  u.over.addEventListener('dblclick', () => setOvView(null, end));
  $('ov-reset').onclick = () => setOvView(null, end);
  stripGestures((v) => setOvView(v, end));
}
// With Follow on, a zoomed view moves along so the playhead stays in sight.
export function followOverview() {
  const v = S.ovView; if (!v || !S.follow) return;
  const t = S.at / 1000, w = v[1] - v[0];
  if (t < v[0] || t > v[1]) setOvView([t - w * 0.1, t + w * 0.9], S.plots.overview.data[0].length - 1);
}

// Stroke rate and split above the timeline, by their axes: at the mouse while it is over
// the plot, else at the playhead.
export function ovReadout() {
  const u = S.plots.overview; if (!u) return;
  const hover = u.cursor.idx !== null && u.cursor.idx !== undefined && u.cursor.left >= 0;
  const i = hover ? u.cursor.idx : Math.min(u.data[0].length - 1, Math.round(S.at / 1000));
  const r = u.data[1][i], sp = u.data[2][i];
  $('ov-rate').textContent = Number.isFinite(r) ? String(Math.round(r)) : '--';
  $('ov-split').textContent = split(Number.isFinite(sp) ? sp : null);
}

export function buildPlots() {
  for (const p of Object.values(S.plots)) p.destroy();
  S.plots = {};

  // per-second grids for the whole-outing plots
  const n = Math.floor((S.t1 - S.t0) / 1000) + 1;
  const sec = Array.from({ length: n }, (_, i) => i);
  const rateLine = rateGrid(S.run);
  // the split axis: fewer labels on a short plot, so they never run into each other
  const splitAxis = axis({ scale: 'split', side: 1, grid: { show: false }, ticks: { show: false }, size: 52, label: '/500m', labelSize: 18, splits: (u) => { const h = u.bbox.height / devicePixelRatio; return h >= 110 ? [90, 120, 150, 180, 210] : h >= 55 ? [90, 150, 210] : [150]; }, values: (u, v) => v.map((x) => split(x).replace(/\.\d$/, '')) });

  // Outing tab: what you rowed, stroke rate and split over the whole outing
  const ov = $('overview');
  S.plots.overview = new uPlot({
    width: width(ov), height: plotHeight(ov, 'overview'),
    legend: { show: false }, // the readout above the plot names the lines (ovReadout)
    cursor: { bind: mouseOnly, drag: { x: false, y: false }, points: { size: 8 } }, // dots on the lines under the mouse
    scales: { x: { time: false, range: () => S.ovView || [0, n - 1] }, y: { range: [10, 45] }, split: { range: [90, 210], dir: -1 } },
    series: [
      {},
      { label: 'Stroke rate (spm, left)', stroke: C.fg, width: 1.25 },
      { label: 'Split (/500m, right)', stroke: C.speed, width: 1, scale: 'split' },
    ],
    axes: [xAxis(), axis({ label: 'spm', labelSize: 18, size: 44, ticks: { show: false } }), splitAxis], // no tick stubs: the grid ends where the plot and the strip under it end
    hooks: { draw: [playheadHook, drawStrip], setCursor: [() => ovReadout()] },
  }, [sec, rateLine, splitGrid(n)], ov);
  S.ovView = null; $('ov-reset').classList.add('off');
  hideCursorOnTouch(S.plots.overview); clickToSeek(S.plots.overview, seek, true);
  zoomable(S.plots.overview, n - 1);

  // Outing tab: the average stroke around the playhead
  const cy = $('cycle');
  S.plots.cycle = new uPlot({
    width: width(cy), height: plotHeight(cy, 'cycle'),
    padding: [null, 8, null, null], // no room kept on the right for a tick label at the very end
    legend: { show: false },
    cursor: { show: false },
    scales: { x: { time: false }, y: { range: (u, lo, hi) => { const a = Math.max(2, Math.ceil(Math.max(-lo, hi))); return [-a, a]; } } },
    series: [{}, { stroke: 'rgba(244,247,224,.35)', width: 1 }, { stroke: 'rgba(244,247,224,.35)', width: 1 }, { stroke: C.fg, width: 2.5 }],
    bands: [{ series: [1, 2], fill: 'rgba(244,247,224,.13)' }],
    axes: [axis({ size: 30, ticks: { stroke: C.grid, width: 1, size: 6 }, gap: 4, values: (u, v) => v.map((x) => x.toFixed(1) + ' s') }), axis({ size: 38 })], // the quantity and unit are in the card's caption
    hooks: { drawAxes: [drawCycleBands] },
  }, [[0], [null], [null], [null]], cy);
  cycleKey = null;
}

// The stroke at the playhead (yellow), only when the detector counted one there,
// against a band of the 20 strokes around it (10th to 90th percentile, each
// stretched to their median length). Drive shading and the numbers: the band's.
let cycleKey = null;
// The stroke card's four numbers (– where not known).
function rhythmStats(vals) {
  $('rhythm').textContent = '';
  ['m/stroke', 'drive : recovery', 'drive', 'rate spm'].forEach((l, i) => {
    const d = document.createElement('div'); d.className = 'stat';
    const b = document.createElement('b'); b.textContent = vals[i] ?? '–';
    const sp = document.createElement('span'); sp.textContent = l;
    d.append(b, sp); $('rhythm').append(d);
  });
}
export function renderCycle(fresh = false) { // fresh: the strokes changed, draw it again
  if (fresh) cycleKey = null;
  if (!S.cyc || !S.plots.cycle) return;
  const ph = S.cyc.phases, t = S.t0 + S.at;
  // the stroke under the playhead: catch at or before it, next catch after it
  let k = 0; while (k < ph.length - 1 && ph[k + 1].catch <= t) k++;
  const cur = ph.length && ph[k].catch <= t && Number.isFinite(ph[k].next) && t < ph[k].next ? ph[k] : null;
  const lo = Math.max(0, k - 10), hi = Math.min(ph.length, lo + 21);
  const key = lo + ':' + hi + ':' + (cur ? k : -1);
  const u = S.plots.cycle;
  if (key !== cycleKey) {
    cycleKey = key;
    const sel = ph.slice(lo, hi).filter((p) => p !== cur && Math.abs(p.catch - t) < 90000);
    const r = rhythm(sel);
    const first = cycleBand(S.cyc, sel, [0]);
    const dur = cur ? (cur.next - cur.catch) / 1000 : 0;
    // the axis ends at the next catch: this stroke's when there is one, else the band's typical one
    const X = (cur ? dur : first ? first.T : 0) || 1, N = 160;
    const xs = Array.from({ length: N }, (_, j) => X * j / (N - 1));
    const band = first ? cycleBand(S.cyc, sel, xs) : null;
    S.cycle = band && { T: band.T, release: band.release, cur: cur && { T: dur, release: (cur.release - cur.catch) / 1000 } };
    const none = !band && !cur;
    // no rowing: the same four numbers, hidden under a note, so the card keeps its height (the page would jump)
    $('rhythm').classList.toggle('none', none);
    if (none) { u.setData([[0], [null], [null], [null]]); rhythmStats([]); S.cycleAt = null; return; }
    u.setData([xs, band ? band.hi : xs.map(() => null), band ? band.lo : xs.map(() => null), cur ? strokeTrace(S.cyc, cur, xs) : xs.map(() => null)], false);
    u.setScale('x', { min: 0, max: X });
    const f = (v) => (Number.isFinite(v) ? v.toFixed(2) + ' s' : '–');
    // metres per stroke: GPS distance from catch to next catch, median over the same strokes
    const dAt = (t) => S.speed.dist[stepAt(t)];
    const per = sel.filter((p) => Number.isFinite(p.next)).map((p) => dAt(p.next) - dAt(p.catch)).filter((d) => Number.isFinite(d) && d > 0).sort((a, b) => a - b);
    const mps = per.length ? per[per.length >> 1] : NaN;
    rhythmStats([Number.isFinite(mps) ? mps.toFixed(1) : '–', Number.isFinite(r.ratio) ? '1 : ' + r.ratio.toFixed(1) : '–', f(r.drive), band && Number.isFinite(band.T) ? (60 / band.T).toFixed(1) : '–']);
  }
  // where the playhead is in this stroke
  const at = cur ? (t - cur.catch) / 1000 : null;
  if (at !== S.cycleAt) { S.cycleAt = at; u.redraw(false, false); }
}

function drawCycleBands(u) {
  if (!S.cycle) return;
  const p = S.cycle.cur || S.cycle; // the stroke at the playhead, else the band's typical stroke
  const c = u.ctx, dpr = devicePixelRatio, top = u.bbox.top, h = u.bbox.height;
  const x0 = u.valToPos(0, 'x', true), xr = u.valToPos(p.release, 'x', true), x1 = u.valToPos(p.T, 'x', true);
  c.save();
  c.fillStyle = 'rgba(60,200,255,.13)'; c.fillRect(x0, top, xr - x0, h);
  c.fillStyle = '#3cc8ff'; c.fillRect(x0, top, 1.5 * dpr, h); c.fillRect(x1 - 1.5 * dpr, top, 1.5 * dpr, h);
  c.fillStyle = 'rgba(60,200,255,.6)'; c.fillRect(xr - 0.5 * dpr, top, dpr, h);
  if (Number.isFinite(S.cycleAt)) { // the playhead
    const xp = u.valToPos(S.cycleAt, 'x', true);
    c.strokeStyle = '#f4f7e0'; c.lineWidth = dpr; c.setLineDash([3 * dpr, 3 * dpr]);
    c.beginPath(); c.moveTo(xp, top); c.lineTo(xp, top + h); c.stroke(); c.setLineDash([]);
  }
  c.font = `600 ${11 * dpr}px Barlow, system-ui`; c.textBaseline = 'middle';
  const label = (t, x, y, align, color) => { c.fillStyle = color; c.textAlign = align; c.fillText(t, x, y); };
  const blue = '#3cc8ff', y1 = top + 10 * dpr, y2 = top + 24 * dpr, yb = top + h - 10 * dpr;
  label('CATCH', x0 + 5 * dpr, y1, 'left', blue);
  label('RELEASE', xr + 5 * dpr, y1, 'left', blue);
  label('NEXT', x1 - 5 * dpr, y1, 'right', blue); label('CATCH', x1 - 5 * dpr, y2, 'right', blue);
  label('DRIVE', (x0 + xr) / 2, yb, 'center', blue);
  label('RECOVERY', (xr + x1) / 2, yb, 'center', '#9aa080');
  c.restore();
}
