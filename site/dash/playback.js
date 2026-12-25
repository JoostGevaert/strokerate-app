// The playhead: seeking, playing, following it in the plots, jumping a stroke.
import { lastAtOrBefore } from './outing.js';
import { renderDisplay } from './display.js';
import { followOverview, renderCycle, winAround } from './plots.js';
import { $, KEYS, S, store } from './state.js';

export function seek(ms, fromClick) {
  S.at = Math.max(0, Math.min(S.t1 - S.t0, ms));
  follow(fromClick);
}

export function follow(fromClick) {
  followOverview();
  const d = S.plots.detail, r = S.plots.raw;
  const cur = d.scales.x;
  // keep the window still for clicks inside it; otherwise centre it on the playhead
  const sec = S.at / 1000;
  if (!fromClick || cur.min === undefined || sec < cur.min || sec > cur.max || Math.abs(cur.max - cur.min - S.win) > 0.01) {
    const w = winAround(S.at);
    d.setScale('x', w); r.setScale('x', w);
  } else { d.redraw(false); r.redraw(false); }
  S.plots.overview.redraw(false); S.plots.compare.redraw(false);
  renderCycle();
  $('scrub').value = sec;
  renderDisplay();
}

// the outing time sits centred under the slider's dot, kept inside the slider's ends;
// placed again whenever the slider changes width (panel resized)
export function placeClock() {
  if (!S.outing) return;
  const ck = $('clock'), w = ck.parentElement.clientWidth, cw = ck.offsetWidth;
  const x = 8 + Math.min(1, S.at / Math.max(1, S.t1 - S.t0)) * (w - 16); // the dot's centre (16 px thumb)
  ck.style.left = Math.max(0, Math.min(w - cw, x - cw / 2)) + 'px';
}

// Follow: the timeline, map and tables move along to keep the playhead in sight.
// Off (the default) they stay where you put them. Turning it on catches up at once.
export function setFollow(on, quiet) {
  S.follow = on;
  $('follow').setAttribute('aria-pressed', String(on));
  if (quiet) return;
  store(KEYS.follow, on);
  if (on) follow();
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
  if (on) requestAnimationFrame(frame);
}

export function jumpStroke(dir) {
  const st = S.tuned.strokes, t = S.t0 + S.at;
  const i = lastAtOrBefore(st, t - (dir < 0 ? 1 : 0));
  const j = dir < 0 ? i : i + 1;
  if (j >= 0 && j < st.length) seek(st[j] - S.t0, true);
}
