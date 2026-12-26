// The overview strip under the timeline (joost picked option A, 2026-12-25): the whole
// outing small, with a box around the part the timeline shows. One finger is enough:
// drag the box to scroll, drag one of its ends to zoom, tap outside it to jump there.
// The timeline itself keeps tap and drag for the playhead, and pinch for zoom.
import { $, C, S } from './state.js';

const EDGE = 16; // px either side of a box end that grabs the end (a finger is ~40 px wide)
const strip = () => $('ov-strip');
let line = null, lineKey = ''; // the whole outing's rate line, drawn once per size and data

// the strip's x for a time (s), lined up with the timeline's plot area
function geom(u) {
  const dpr = devicePixelRatio, left = u.bbox.left / dpr, w = u.bbox.width / dpr, end = u.data[0].length - 1;
  return { left, w, end, x: (t) => left + t / end * w, t: (x) => (x - left) / w * end };
}

// Drawn with every timeline draw (a uPlot draw hook): zoom, scroll, playhead, size, data.
export function drawStrip(u) {
  const cv = strip(); if (!cv || cv.offsetParent === null) return;
  const dpr = devicePixelRatio, W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  const g = geom(u), c = cv.getContext('2d');
  const key = W + 'x' + H + ':' + dpr + ':' + g.left + ':' + g.w + ':' + u.series[1].show + ':' + u.series[2].show + ':' + S.key;
  if (key !== lineKey || !line || u.data !== line.data) { line = { img: drawLine(u, g, W, H, dpr), data: u.data }; lineKey = key; }
  c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, cv.width, cv.height);
  c.drawImage(line.img, 0, 0);
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const [a, b] = S.ovView || [0, g.end], xa = g.x(a), xb = g.x(b);
  c.fillStyle = 'rgba(0,0,0,.6)'; c.fillRect(g.left, 0, xa - g.left, H); c.fillRect(xb, 0, g.left + g.w - xb, H);
  // the box, drawn at least 12 px wide (around its middle) so a tiny box still looks grabbable
  const bw = Math.max(12, xb - xa), ba = (xa + xb) / 2 - bw / 2;
  c.strokeStyle = C.fg; c.lineWidth = 1.5; c.strokeRect(ba + 0.75, 0.75, bw - 1.5, H - 1.5);
  // grips at the box's ends: they zoom
  c.fillStyle = C.fg; for (const x of [ba, ba + bw]) c.fillRect(x - 1.5, H / 2 - H / 5, 3, H * 2 / 5);
  const xp = g.x(S.at / 1000);
  c.fillStyle = '#fff'; c.fillRect(xp - 0.75, 0, 1.5, H);
}
function drawLine(u, g, W, H, dpr) {
  const img = document.createElement('canvas'); img.width = Math.round(W * dpr); img.height = Math.round(H * dpr);
  const c = img.getContext('2d'); c.scale(dpr, dpr);
  c.fillStyle = '#0a0b04'; c.fillRect(g.left, 0, g.w, H);
  const step = Math.max(1, Math.floor(g.end / g.w)); // about one point per px
  const plot = (arr, lo, hi, color, inv) => {
    c.strokeStyle = color; c.lineWidth = 1; c.beginPath(); let pen = false;
    for (let i = 0; i <= g.end; i += step) {
      const v = arr[i]; if (!Number.isFinite(v)) { pen = false; continue; }
      const f = Math.max(0, Math.min(1, (v - lo) / (hi - lo))), y = 3 + (inv ? f : 1 - f) * (H - 6);
      pen ? c.lineTo(g.x(i), y) : c.moveTo(g.x(i), y); pen = true;
    }
    c.stroke();
  };
  if (u.series[2].show) plot(u.data[2], 90, 210, 'rgba(60,200,255,.55)', true);
  if (u.series[1].show) plot(u.data[1], 10, 45, 'rgba(234,255,0,.7)', false);
  return img;
}

// Which part of the strip x is on: an end of the box (zooms), the box (scrolls) or outside it.
// The middle of the box always scrolls (at least 24 px of it, even when the box is narrower:
// joost found a small box could only be resized); its ends zoom, reaching out past the box.
function partAt(x, xa, xb) {
  const inner = Math.min(EDGE, (xb - xa) / 4), mid = (xa + xb) / 2;
  if (Math.abs(x - mid) <= Math.max((xb - xa) / 2 - inner, 12)) return 'box'; // at least 24 px to grab, for a finger
  const da = Math.abs(x - xa), db = Math.abs(x - xb);
  if (da <= EDGE + 12 && x < mid) return 'from';
  if (db <= EDGE + 12 && x > mid) return 'to';
  return x > xa && x < xb ? 'box' : 'out';
}

// setView(v): the timeline's zoom, [from, to] s or null (plots.js setOvView)
export function stripGestures(setView) {
  const cv = strip(); let d = null;
  const at = (e) => e.clientX - cv.getBoundingClientRect().left;
  cv.addEventListener('pointerdown', (e) => {
    const u = S.plots.overview; if (!u) return;
    const g = geom(u), x = at(e), [a, b] = S.ovView || [0, g.end], xa = g.x(a), xb = g.x(b);
    // which part was pressed: an end (the nearer one), inside the box, or outside it
    const part = partAt(x, xa, xb);
    d = { id: e.pointerId, x0: e.clientX, y0: e.clientY, g, a, b, part, moved: false, mouse: e.pointerType === 'mouse' };
    if (d.mouse) { d.moved = true; cv.setPointerCapture(e.pointerId); }
  });
  cv.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) { hover(e); return; }
    const dx = e.clientX - d.x0, dy = e.clientY - d.y0;
    if (!d.moved) {
      if (Math.abs(dy) > 6 && Math.abs(dy) >= Math.abs(dx)) { d = null; return; } // scrolling the page
      if (Math.abs(dx) <= 6) return;
      d.moved = true; cv.setPointerCapture(e.pointerId);
    }
    const dt = dx / d.g.w * d.g.end, { a, b } = d;
    if (d.part === 'from') setView([Math.min(a + dt, b - 1), b]);
    else if (d.part === 'to') setView([a, Math.max(b + dt, a + 1)]);
    else if (d.part === 'box') setView([a + dt, b + dt]);
    else { const w = b - a, t = d.g.t(at(e)); setView([t - w / 2, t + w / 2]); } // outside: the box jumps under the finger and follows it
  });
  // a sideways drag holds the page still (iOS can start a scroll under it)
  cv.addEventListener('touchmove', (e) => { if (d?.moved && e.touches.length === 1) e.preventDefault(); }, { passive: false });
  cv.addEventListener('pointerup', (e) => {
    if (d && !d.moved && d.part === 'out') { const w = d.b - d.a, t = d.g.t(at(e)); setView([t - w / 2, t + w / 2]); }
    d = null;
  });
  cv.addEventListener('pointercancel', () => { d = null; });
  // the mouse pointer says what a press would do
  function hover(e) {
    const u = S.plots.overview; if (!u || e.pointerType !== 'mouse') return;
    const g = geom(u), x = at(e), [a, b] = S.ovView || [0, g.end], xa = g.x(a), xb = g.x(b);
    const part = partAt(x, xa, xb);
    cv.style.cursor = part === 'from' || part === 'to' ? 'ew-resize' : part === 'box' ? 'grab' : 'pointer';
  }
}
