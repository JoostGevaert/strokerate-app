// The playhead: seeking, playing, the acceleration plots' window around it, jumping a stroke.
import { lastAtOrBefore } from '../dash/outing.js';
import { clock } from '../js/format.js';
import { $, S, store } from './state.js';

export const winAround = (atMs) => {
  const c = atMs / 1000, h = S.win / 2;
  return { min: c - h, max: c + h };
};
export function setWin(s) {
  S.win = s; store('strokerate-sd-win', s);
  const sel = $('win'); if ([...sel.options].some((o) => +o.value === s)) sel.value = String(s);
}

export function seek(ms, fromClick) {
  S.at = Math.max(0, Math.min(S.t1 - S.t0, ms));
  follow(fromClick);
}
// The address keeps the playhead (?t=s), so a reload or a shared link opens the same moment.
let addrT = 0;
function keepInAddress() {
  clearTimeout(addrT);
  addrT = setTimeout(() => {
    const q = new URLSearchParams(location.search); q.set('t', String(Math.round(S.at / 1000)));
    history.replaceState(null, '', location.pathname + '?' + q.toString().replace(/=(?=&|$)/g, ''));
  }, 400);
}

export function follow(fromClick) {
  if (!S.plots.detail) return; // still opening: the plots aren't there yet
  const d = S.plots.detail, r = S.plots.raw, cur = d.scales.x;
  // keep the window still for clicks inside it; otherwise centre it on the playhead
  const sec = S.at / 1000;
  if (!fromClick || cur.min === undefined || sec < cur.min || sec > cur.max || Math.abs(cur.max - cur.min - S.win) > 0.01) {
    const w = winAround(S.at);
    d.setScale('x', w); r.setScale('x', w);
  } else { d.redraw(false); r.redraw(false); }
  S.plots.compare.redraw(false);
  $('scrub').value = sec;
  placeClock();
  if (!S.play) keepInAddress();
}

// the outing time sits centred under the slider's dot, kept inside the slider's ends
export function placeClock() {
  if (!S.outing) return;
  const ck = $('clock'), w = ck.parentElement.clientWidth;
  ck.textContent = clock(S.at / 1000);
  const cw = ck.offsetWidth, x = 8 + Math.min(1, S.at / Math.max(1, S.t1 - S.t0)) * (w - 16); // the dot's centre (16 px thumb)
  ck.style.left = Math.max(0, Math.min(w - cw, x - cw / 2)) + 'px';
}

let lastFrame = 0;
function frame(now) {
  if (!S.play) return;
  const dt = lastFrame ? now - lastFrame : 0;
  lastFrame = now;
  if (S.at >= S.t1 - S.t0) { setPlay(false); return; }
  seek(S.at + dt * S.pace);
  requestAnimationFrame(frame);
}
export function setPlay(on) {
  S.play = on;
  $('play').textContent = on ? 'Pause' : 'Play';
  lastFrame = 0;
  if (on) requestAnimationFrame(frame); else if (S.outing) keepInAddress();
}

export function jumpStroke(dir) {
  if (!S.tuned) return;
  const st = S.tuned.strokes, t = S.t0 + S.at;
  const i = lastAtOrBefore(st, t - (dir < 0 ? 1 : 0));
  const j = dir < 0 ? i : i + 1;
  if (j >= 0 && j < st.length) seek(st[j] - S.t0, true);
}
