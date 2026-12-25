// What every uPlot plot on /dash and /stroke-detector shares: axes on black, time ticks,
// legend values that don't jump, mouse-only hover, sizes, the playhead line and
// click-to-seek. No page state here: the playhead comes in as functions.
import { clock } from '../js/format.js';
import { C, FILL } from './state.js';

export const nulls = (a) => Array.from(a, (v) => (Number.isFinite(v) ? v : null));
const fmtT = (s) => (s === null || s === undefined ? '' : clock(s));
export const axis = (extra = {}) => Object.assign({ stroke: C.dim, grid: { stroke: C.grid, width: 1 }, ticks: { stroke: C.grid, width: 1 }, font: '11px Barlow, system-ui' }, extra);
// Legend values with a fixed width, so they don't jump around under the mouse.
export const accVal = (u, v) => (v === null || v === undefined || !Number.isFinite(v) ? '   –  ' : (v < 0 ? '−' : '+') + Math.abs(v).toFixed(2));
export const timeVal = (u, v) => (v === null || v === undefined ? '' : clock(v) + '.' + String(Math.floor((v % 1) * 100)).padStart(2, '0'));
// Time ticks on round steps from the start (1, 2, 5, 10 s ... 1, 2, 5, 10 min),
// at least ~80 px apart, so labels read 5:00, 10:00 and never repeat.
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
// Acceleration plots keep 0 m/s² in the vertical middle.
export const zeroMid = (u, lo, hi) => { const a = Math.max(Math.abs(lo || 0), Math.abs(hi || 0)) * 1.05 || 1; return [-a, a]; };
export const xAxis = () => axis({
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
export const mouseOnly = Object.fromEntries(['mousedown', 'mouseup', 'mousemove', 'mouseenter', 'mouseleave', 'dblclick', 'click'].map((ev) => [ev,
  (u, targ, handler) => (e) => { if (fromMouse(ev) || lastPointer !== 'touch') handler(e); }]));
// After a touch, hide any crosshair that is showing (readouts fall back to the playhead).
export function hideCursorOnTouch(u) {
  u.over.addEventListener('pointerup', (e) => { if (e.pointerType === 'touch') u.setCursor({ left: -10, top: -10 }); });
}

export function width(el) { return Math.max(120, el.clientWidth); }
// Plot heights follow the width, so phones get shorter plots.
const H = { overview: [220, 0.25, 280], cycle: [190, 0.25, 240], detail: [200, 0.3, 320], raw: [150, 0.2, 220] };
function height(kind, w) { const [lo, k, hi] = H[kind]; return Math.round(Math.min(hi, Math.max(lo, w * k))); }
// On a desktop-sized window a plot in a [data-fill] card takes the height its card has left.
export function plotHeight(el, kind) {
  if (!FILL.matches || !el.closest('[data-fill]')) return height(kind, width(el));
  const legend = el.querySelector('.u-legend');
  return Math.max(80, el.clientHeight - (legend ? legend.offsetHeight : 0));
}

// A white line at the playhead. atMs: the playhead, ms from the start.
export const playheadHook = (atMs) => (u) => {
  const x = u.valToPos(atMs() / 1000, 'x', true);
  if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) return;
  const c = u.ctx;
  c.save(); c.strokeStyle = '#ffffff'; c.lineWidth = 1.5 * devicePixelRatio;
  c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke(); c.restore();
};

// Click to jump; press and drag to scrub. A drag on a plot that zooms (detail) still zooms.
// On a touch screen a finger that moves up or down scrolls the page and leaves the
// playhead alone; one that moves sideways scrubs, and the page holds still meanwhile.
// seek(ms, fromClick) moves the playhead.
const SLOP = 6; // px a finger moves before we tell a scroll from a scrub
export function clickToSeek(u, seek, scrub = false) {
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
