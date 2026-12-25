// Small pieces of page UI: the menu under strokerate.app / dash and the (i) explanations.
import { $, S } from './state.js';

// the menu under strokerate.app / dash: the stroke detector and the way back to the app
export const menu = $('menu'), menuBtn = $('menu-btn');
export function setMenu(open) {
  menu.hidden = !open; menuBtn.setAttribute('aria-expanded', String(open));
  menu.style.minWidth = menuBtn.offsetWidth + 'px';
  if (open) { $('sd-link').href = strokeDetectorLink(); $('sd-what').textContent = sdWhat(Boolean(S.outing)); }
}
// what the menu says /stroke-detector is for: "this outing" only while one is open
export const sdWhat = (open) => 'Tune stroke detection on ' + (open ? 'this outing' : 'any outing');
// /stroke-detector with the outing that is open here, at the playhead (s)
export function strokeDetectorLink() {
  const q = new URLSearchParams(location.search);
  if (S.outing && S.run) q.set('t', String(Math.round(S.at / 1000)));
  const qs = q.toString();
  return '../stroke-detector/' + (qs ? '?' + qs.replace(/=(?=&|$)/g, '') : '');
}

// The (i) buttons: their note shows on hover and on click or tap (which keeps it
// open until a click elsewhere, Escape, or another click on the same button).
export const tip = $('tip');
export let tipFor = null, tipPinned = false;
export function showTip(btn, pin) {
  tipFor?.setAttribute('aria-expanded', 'false');
  tipFor = btn; tipPinned = pin;
  btn.setAttribute('aria-expanded', 'true');
  tip.textContent = btn.dataset.tip; tip.hidden = false;
  const r = btn.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
  const left = Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2));
  const below = r.bottom + 8 + h <= innerHeight - 12;
  tip.style.left = left + 'px';
  tip.style.top = (below ? r.bottom + 8 : Math.max(12, r.top - 8 - h)) + 'px';
}
export function hideTip() {
  tipFor?.setAttribute('aria-expanded', 'false');
  tipFor = null; tipPinned = false; tip.hidden = true;
}
