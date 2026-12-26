// The real app, embedded in a phone frame and fed this outing's numbers.
import { clock } from '../js/format.js';
import { lastAtOrBefore, rateAt, rowingTime } from '../js/outing.js';
import { stepAt } from './detect.js';
import { headData } from './map.js';
import { placeClock } from './playback.js';
import { ovReadout } from './plots.js';
import { $, FILL, KEYS, S, store } from './state.js';
import { renderTables } from './tables.js';

// The real app page in replay mode: it shows what we send it, in any of its
// layouts and colors. Same site, so messages go to and come from that frame only.
export const PHONE = { portrait: [390, 844], landscape: [844, 390] };
export const appWin = () => $('appframe').contentWindow;
export function sizeFrame() {
  const f = $('frame'), [w, h] = PHONE[f.dataset.orient] || PHONE.portrait;
  // One-screen outing tab: the phone takes the height its card has left under the card's title.
  const card = f.closest('.c-display');
  if (FILL.matches && card.closest('#tab-outing')) {
    const pad = parseFloat(getComputedStyle(card).paddingBottom) + parseFloat(getComputedStyle(card).borderBottomWidth);
    const room = card.getBoundingClientRect().bottom - pad - f.getBoundingClientRect().top - 6; // 6: the frame's borders
    // once the app column has been given a width, the phone also fits that width
    const cs = getComputedStyle(card), across = $('tab-outing').style.getPropertyValue('--rw')
      ? card.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 6 : Infinity;
    const fw = Math.max(120, Math.min(across, f.dataset.orient === 'landscape' ? Math.min(innerWidth * 0.44, room * w / h) : room * w / h)) + 6;
    if (Math.abs(parseFloat(f.style.width || 0) - fw) > 0.5) f.style.width = fw + 'px';
  } else if (f.style.width) f.style.width = '';
  const k = f.clientWidth / w;
  // the corners scale with the phone, like a real one (about 9% of its short side)
  f.style.borderRadius = Math.max(8, Math.round(Math.min(w, h) * k * 0.09)) + 'px';
  Object.assign($('appframe').style, { width: w + 'px', height: h + 'px', transform: `scale(${k})` });
}
// The app says when it's ready; if it loaded before this script ran, its load event tells us instead.
export const onAppLoad = () => {
  S.appReady = true; S.lastCount = -1;
  renderDisplay();
};
// Rotate the phone: portrait or landscape, remembered.
export function setOrient(o) {
  $('frame').dataset.orient = o;
  store(KEYS.orient, o);
  sizeFrame();
}

export function renderDisplay() {
  if (!S.run) return; // still opening: no strokes yet
  renderTables();
  ovReadout();
  const t = S.t0 + S.at;
  $('clock').textContent = clock(S.at / 1000);
  placeClock();
  const count = lastAtOrBefore(S.run.strokes, t) + 1;
  const k = stepAt(S.t0 + S.at);
  const v = Number.isFinite(S.speed.speed[k]) ? S.speed.speed[k] : null;
  if (S.appReady) {
    appWin().postMessage({
      type: 'strokerate-replay', elapsed: S.at / 1000, rate: rateAt(S.run, t), speed: v,
      avg: (() => { if (!count && S.run.strokes.length) return null; const r = rowingTime(S.speed, S.t0, t); return r.dist >= 10 ? r.sec * 500 / r.dist : null; })(),
      dist: S.speed.dist[k], strokes: count, catch: S.play && count === S.lastCount + 1, boat: S.outing?.meta?.boat,
    }, '*');
  }
  S.lastCount = count;
  if (S.mapReady) {
    const hd = headData();
    S.map.getSource('head').setData(hd);
    const c = hd.features[0]?.geometry.coordinates;
    if (c && S.follow && !$('tab-outing').hidden && !S.map.getBounds().contains(c)) S.map.panTo(c, { animate: false });
  }
}
