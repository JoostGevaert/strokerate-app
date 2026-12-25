// The uPlot plots: the timeline (rate and split), the stroke card, and the Stroke
// detection tab's plots; their axes, sizes, zoom and click-to-seek.
import { clock, split } from '../js/format.js';
import { rateAt, lastAtOrBefore, rhythm, cycleBand, strokeTrace } from './outing.js';
import uPlot from './vendor/uplot/uPlot.esm.js';
import { splitGrid, stepAt } from './detect.js';
import { follow, seek } from './playback.js';
import { $, C, FILL, S } from './state.js';

export const nulls = (a) => Array.from(a, (v) => (Number.isFinite(v) ? v : null));
const fmtT = (s) => (s === null || s === undefined ? '' : clock(s));
const axis = (extra = {}) => Object.assign({ stroke: C.dim, grid: { stroke: C.grid, width: 1 }, ticks: { stroke: C.grid, width: 1 }, font: '11px Barlow, system-ui' }, extra);
// Legend values with a fixed width, so they don't jump around under the mouse.
const accVal = (u, v) => (v === null || v === undefined || !Number.isFinite(v) ? '   –  ' : (v < 0 ? '−' : '+') + Math.abs(v).toFixed(2));
const timeVal = (u, v) => (v === null || v === undefined ? '' : clock(v) + '.' + String(Math.floor((v % 1) * 100)).padStart(2, '0'));
// Time ticks on round steps from the start (1, 2, 5, 10 s ... 1, 2, 5, 10 min),
// at least ~80 px apart, so labels read 5:00, 10:00 and never repeat.
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
// Acceleration plots keep 0 m/s² in the vertical middle.
const zeroMid = (u, lo, hi) => { const a = Math.max(Math.abs(lo || 0), Math.abs(hi || 0)) * 1.05 || 1; return [-a, a]; };
const xAxis = () => axis({
  size: 30, ticks: { stroke: C.grid, width: 1, size: 6 }, gap: 4, // labels right under the plot, no empty band below them
  splits: (u, i, min, max) => {
    const px = u.bbox.width / devicePixelRatio || 600;
    const step = STEPS.find((st) => (px / (max - min)) * st >= 80) || 3600;
    const out = [];
    for (let v = Math.ceil(min / step) * step; v <= max; v += step) out.push(v);
    return out;
  },
  values: (u, splits) => splits.map((v) => (v < 0 ? '' : fmtT(v))),
});
// The hover crosshair and dots are for a mouse. A tap on a touch screen also sends
// mouse events, and nothing ever "leaves" after it, so the dots would stay stuck where
// you tapped, next to the playhead. uPlot only sees mouse events that come from a mouse.
let lastPointer = 'mouse';
for (const ev of ['pointerdown', 'pointermove']) addEventListener(ev, (e) => { lastPointer = e.pointerType; }, { capture: true, passive: true });
const fromMouse = (ev) => ev === 'mouseleave' || ev === 'mouseup' || ev === 'dblclick';
const mouseOnly = Object.fromEntries(['mousedown', 'mouseup', 'mousemove', 'mouseenter', 'mouseleave', 'dblclick', 'click'].map((ev) => [ev,
  (u, targ, handler) => (e) => { if (fromMouse(ev) || lastPointer !== 'touch') handler(e); }]));
// After a touch, hide any crosshair that is showing (readouts fall back to the playhead).
function hideCursorOnTouch(u) {
  u.over.addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') u.setCursor({ left: -10, top: -10 }); });
}

export const winAround = (atMs) => {
  const c = atMs / 1000, h = S.win / 2;
  return { min: c - h, max: c + h };
};

// Rate the app would show, every second.
export function rateGrid(run) {
  const n = Math.floor((S.t1 - S.t0) / 1000) + 1;
  return Array.from({ length: n }, (_, i) => rateAt(run, S.t0 + i * 1000));
}

export function width(el) { return Math.max(120, el.clientWidth); }
// Plot heights follow the width, so phones get shorter plots.
const H = { overview: [220, 0.25, 280], cycle: [190, 0.25, 240], detail: [200, 0.3, 320], raw: [150, 0.2, 220] };
function height(kind, w) { const [lo, k, hi] = H[kind]; return Math.round(Math.min(hi, Math.max(lo, w * k))); }
export function plotHeight(el, kind) {
  if (!FILL.matches || !el.closest('[data-fill]')) return height(kind, width(el));
  const legend = el.querySelector('.u-legend');
  return Math.max(80, el.clientHeight - (legend ? legend.offsetHeight : 0));
}

function playheadHook(u) {
  const x = u.valToPos(S.at / 1000, 'x', true);
  if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) return;
  const c = u.ctx;
  c.save(); c.strokeStyle = '#ffffff'; c.lineWidth = 1.5 * devicePixelRatio;
  c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke(); c.restore();
}

// Click to jump; press and drag to scrub. A drag on a plot that zooms (detail) still zooms.
// On a touch screen a finger that moves up or down scrolls the page and leaves the
// playhead alone; one that moves sideways scrubs, and the page holds still meanwhile.
const SLOP = 6; // px a finger moves before we tell a scroll from a scrub
function clickToSeek(u, scrub = false) {
  let down = null, dragging = false, raf = 0, last = null;
  const at = (e) => u.posToVal(e.clientX - u.over.getBoundingClientRect().left, 'x');
  const go = (e) => { if (u.pinching) return; const v = at(e); if (Number.isFinite(v)) seek(Math.max(0, v) * 1000, true); };
  const drag = (e) => { dragging = true; last = e; if (!raf) raf = requestAnimationFrame(() => { raf = 0; go(last); }); }; // one seek per frame
  u.over.addEventListener('pointerdown', (e) => {
    down = { x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch', scrub: false }; dragging = false;
    if (scrub && !down.touch) { down.scrub = true; u.over.setPointerCapture(e.pointerId); go(e); }
  });
  u.over.addEventListener('pointermove', (e) => {
    if (!scrub || down === null) return;
    if (!down.scrub) {
      const dx = Math.abs(e.clientX - down.x), dy = Math.abs(e.clientY - down.y);
      if (dy > SLOP && dy >= dx) { down = null; return; } // scrolling the page
      if (dx <= SLOP) return;
      down.scrub = true; u.over.setPointerCapture(e.pointerId);
    }
    drag(e);
  });
  // iOS can still start a scroll under a sideways drag; a scrub keeps the page still
  if (scrub) u.over.addEventListener('touchmove', (e) => {
    const t = e.touches[0];
    if (e.touches.length === 1 && down?.touch && (down.scrub || (Math.abs(t.clientX - down.x) > SLOP && Math.abs(t.clientX - down.x) > Math.abs(t.clientY - down.y)))) e.preventDefault();
  }, { passive: false });
  u.over.addEventListener('pointerup', (e) => {
    if (down !== null && !dragging && Math.abs(e.clientX - down.x) < SLOP && Math.abs(e.clientY - down.y) < SLOP) go(e);
    down = null; dragging = false;
  });
  u.over.addEventListener('pointercancel', () => { down = null; dragging = false; });
  if (scrub) u.over.style.cursor = 'ew-resize';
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
  $('ov-reset').hidden = !v;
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
}
// With Follow on, a zoomed view moves along so the playhead stays in sight.
export function followOverview() {
  const v = S.ovView; if (!v || !S.follow) return;
  const t = S.at / 1000, w = v[1] - v[0];
  if (t < v[0] || t > v[1]) setOvView([t - w * 0.1, t + w * 0.9], S.plots.overview.data[0].length - 1);
}

// Stroke rate and split under the timeline, by their axes: at the mouse while it is over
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
  const refGrid = sec.map((s) => {
    const t = S.t0 + s * 1000;
    const k = lastAtOrBefore(S.ref.t, t + 2500);
    return k >= 0 && Number.isFinite(S.ref.spm[k]) && Math.abs(S.ref.t[k] - t) <= 2500 ? S.ref.spm[k] : null;
  });
  const tunedGrid = rateGrid(S.tuned);
  // the split axis: fewer labels on a short plot, so they never run into each other
  const splitAxis = axis({ scale: 'split', side: 1, grid: { show: false }, size: 52, label: '/500m', labelSize: 18, splits: (u) => { const h = u.bbox.height / devicePixelRatio; return h >= 110 ? [90, 120, 150, 180, 210] : h >= 55 ? [90, 150, 210] : [150]; }, values: (u, v) => v.map((x) => split(x).replace(/\.\d$/, '')) });

  // Outing tab: what you rowed, stroke rate and split over the whole outing
  const ov = $('overview');
  S.plots.overview = new uPlot({
    width: width(ov), height: plotHeight(ov, 'overview'),
    legend: { show: false }, // the readout under the plot names the lines (ovReadout)
    cursor: { bind: mouseOnly, drag: { x: false, y: false }, points: { size: 8 } }, // dots on the lines under the mouse
    scales: { x: { time: false, range: () => S.ovView || [0, n - 1] }, y: { range: [10, 45] }, split: { range: [90, 210], dir: -1 } },
    series: [
      {},
      { label: 'Stroke rate (spm, left)', stroke: C.fg, width: 1.25 },
      { label: 'Split (/500m, right)', stroke: C.speed, width: 1, scale: 'split' },
    ],
    axes: [xAxis(), axis({ label: 'spm', labelSize: 18, size: 44 }), splitAxis],
    hooks: { draw: [playheadHook], setCursor: [() => ovReadout()] },
  }, [sec, tunedGrid, splitGrid(n)], ov);
  S.ovView = null; $('ov-reset').hidden = true;
  hideCursorOnTouch(S.plots.overview); clickToSeek(S.plots.overview, true);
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

  // Stroke detection tab: the detectors' rate against an independent reference
  const cm = $('compare');
  S.plots.compare = new uPlot({
    width: width(cm), height: plotHeight(cm, 'overview'),
    legend: { live: false },
    cursor: { bind: mouseOnly, drag: { x: false, y: false }, points: { show: false } },
    scales: { x: { time: false, range: () => [0, n - 1] }, y: { range: [10, 45] } },
    series: [
      {},
      { label: 'Old detector (before PR 12)', stroke: C.old, width: 1, alpha: 0.35 },
      { label: 'Reference (offline, 20 s windows)', stroke: C.ref, width: 1.5, dash: [4, 3] },
      { label: 'Detector with these settings', stroke: C.fg, width: 1.25 },
    ],
    axes: [xAxis(), axis({ label: 'spm', labelSize: 18, size: 44 })],
    hooks: {
      draw: [(u) => {
        // the window shown below, shaded
        const d = S.plots.detail;
        if (d && d.scales.x.min !== undefined) {
          const a = u.valToPos(d.scales.x.min, 'x', true), b = u.valToPos(d.scales.x.max, 'x', true);
          u.ctx.save(); u.ctx.fillStyle = 'rgba(234,255,0,0.10)';
          u.ctx.fillRect(a, u.bbox.top, Math.max(2, b - a), u.bbox.height); u.ctx.restore();
        }
        playheadHook(u);
      }],
    },
  }, [sec, rateGrid(S.old), refGrid, tunedGrid], cm);
  hideCursorOnTouch(S.plots.compare); clickToSeek(S.plots.compare, true);

  // detail: fore-aft signal, thresholds, strokes
  const det = $('detail');
  const old = nulls(S.old.x);
  S.plots.detail = new uPlot({
    width: width(det), height: plotHeight(det, 'detail'),
    cursor: { bind: mouseOnly, sync: { key: 'detail' }, drag: { x: true, y: false } },
    scales: { x: { time: false }, y: { range: zeroMid } },
    legend: { live: true },
    series: [
      { label: 'time', value: timeVal },
      { value: accVal, label: 'raw', stroke: C.raw, width: 1, show: true },
      { value: accVal, label: 'smoothed', stroke: C.fg, width: 2 },
      { value: accVal, label: 'threshold +', stroke: 'rgba(234,255,0,.55)', width: 1, dash: [5, 4] },
      { value: accVal, label: 'threshold −', stroke: 'rgba(234,255,0,.55)', width: 1, dash: [5, 4] },
      { value: accVal, label: 'old signal', stroke: C.old, width: 1, show: false },
    ],
    axes: [xAxis(), axis({ label: 'm/s²', labelSize: 18, size: 44 })],
    hooks: {
      drawAxes: [drawPhases],
      draw: [drawStrokes, playheadHook],
      setSelect: [(u) => {
        if (u.select.width < 4) return;
        const min = u.posToVal(u.select.left, 'x'), max = u.posToVal(u.select.left + u.select.width, 'x');
        u.setSelect({ left: 0, width: 0, top: 0, height: 0 }, false);
        S.win = Math.max(2, max - min);
        S.at = ((min + max) / 2) * 1000;
        follow();
      }],
    },
  }, [S.xs, nulls(S.tuned.raw), nulls(S.tuned.x), nulls(S.tuned.thrPos), nulls(S.tuned.thrNeg), old], det);
  hideCursorOnTouch(S.plots.detail); clickToSeek(S.plots.detail);

  // raw accelerometer
  const m = S.outing.motion;
  const lin = Number.isFinite(m.lx[Math.floor(m.n / 2)]);
  const rp = $('rawplot');
  S.plots.raw = new uPlot({
    width: width(rp), height: plotHeight(rp, 'raw'),
    cursor: { bind: mouseOnly, sync: { key: 'detail' }, drag: { x: false, y: false } },
    scales: { x: { time: false }, y: lin ? { range: zeroMid } : {} },
    series: [
      { label: 'time', value: timeVal },
      { value: accVal, label: lin ? 'x' : 'x (with gravity)', stroke: C.x, width: 1 },
      { value: accVal, label: lin ? 'y' : 'y (with gravity)', stroke: C.y, width: 1 },
      { value: accVal, label: lin ? 'z' : 'z (with gravity)', stroke: C.z, width: 1 },
    ],
    axes: [xAxis(), axis({ label: 'm/s²', labelSize: 18, size: 44 })],
    hooks: { draw: [playheadHook] },
  }, [S.xs, nulls(lin ? m.lx : m.gx), nulls(lin ? m.ly : m.gy), nulls(lin ? m.lz : m.gz)], rp);
  hideCursorOnTouch(S.plots.raw); clickToSeek(S.plots.raw);
}

// Tuned strokes as dots on the smoothed signal, old strokes as ticks at the bottom.
// Drive (catch to release) as a band under the lines, with catch and release marked.
function drawPhases(u) {
  if (!S.cyc) return;
  const { min, max } = u.scales.x, c = u.ctx, dpr = devicePixelRatio, top = u.bbox.top, h = u.bbox.height;
  const labels = (u.bbox.width / dpr) / (max - min) > 70; // room for words: under ~15 s in view
  c.save(); c.beginPath(); c.rect(u.bbox.left, top, u.bbox.width, h); c.clip();
  c.font = `${10 * dpr}px Barlow, system-ui`; c.textBaseline = 'bottom';
  const yl = top + h - 18 * dpr, yw = top + h - 30 * dpr; // words low down, clear of the rate labels
  for (const p of S.cyc.phases) {
    const a = (p.catch - S.t0) / 1000, b = (p.release - S.t0) / 1000;
    if (b < min || a > max) continue;
    const xa = u.valToPos(a, 'x', true), xb = u.valToPos(b, 'x', true);
    c.fillStyle = 'rgba(60,200,255,.13)'; c.fillRect(xa, top, xb - xa, h);
    c.fillStyle = '#3cc8ff'; c.fillRect(xa - 0.75 * dpr, top, 1.5 * dpr, h);
    c.fillStyle = 'rgba(60,200,255,.5)'; c.fillRect(xb - 0.5 * dpr, top, dpr, h);
    if (labels) {
      c.fillStyle = '#3cc8ff'; c.textAlign = 'left'; c.fillText('catch', xa + 3 * dpr, yl);
      c.textAlign = 'center'; c.fillText('drive', (xa + xb) / 2, yw);
      c.fillStyle = 'rgba(60,200,255,.8)'; c.textAlign = 'left'; c.fillText('release', xb + 3 * dpr, yl);
      if (Number.isFinite(p.next)) { const xn = u.valToPos((p.next - S.t0) / 1000, 'x', true); c.fillStyle = 'rgba(154,160,128,.9)'; c.textAlign = 'center'; c.fillText('recovery', (xb + xn) / 2, yw); }
    }
  }
  c.restore();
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

function drawStrokes(u) {
  const { min, max } = u.scales.x;
  const c = u.ctx, dpr = devicePixelRatio, bottom = u.bbox.top + u.bbox.height;
  c.save();
  c.beginPath();
  c.rect(u.bbox.left, u.bbox.top, u.bbox.width, u.bbox.height);
  c.clip();
  const m = S.outing.motion;
  const draw = (run, fn) => {
    let i = Math.max(0, lastAtOrBefore(run.strokes, S.t0 + min * 1000));
    for (; i < run.strokes.length && run.strokes[i] <= S.t0 + max * 1000; i++) fn(run.strokes[i], i);
  };
  c.fillStyle = C.old;
  draw(S.old, (t) => {
    const x = u.valToPos((t - S.t0) / 1000, 'x', true);
    c.fillRect(x - 1.5 * dpr, bottom - 14 * dpr, 3 * dpr, 14 * dpr);
  });
  // rate labels only when strokes are far enough apart on screen (~2.5 s each)
  const labelRoom = (u.bbox.width / dpr) / (max - min) * 2.2 > 34;
  draw(S.tuned, (t, i) => {
    const x = u.valToPos((t - S.t0) / 1000, 'x', true);
    const j = lastAtOrBefore(m.t, t);
    const y = u.valToPos(S.tuned.x[j], 'y', true);
    c.strokeStyle = 'rgba(234,255,0,.25)'; c.lineWidth = dpr;
    c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, bottom); c.stroke();
    c.fillStyle = C.fg; c.strokeStyle = '#000'; c.lineWidth = 1.5 * dpr;
    c.beginPath(); c.arc(x, y, 5 * dpr, 0, 2 * Math.PI); c.fill(); c.stroke();
    const r = S.tuned.rates[i];
    if (Number.isFinite(r) && labelRoom) {
      c.fillStyle = C.fg; c.font = `${11 * dpr}px Barlow, system-ui`; c.textAlign = 'center';
      c.fillText(r.toFixed(1), x, u.bbox.top + 12 * dpr);
    }
  });
  c.restore();
}
