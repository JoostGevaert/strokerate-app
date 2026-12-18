// What fits on one screen: the tabs, panel sizes and their drag handles, hidden panels,
// the top bar's steps, the stroke card's steps, the map key and the plots' sizes.
import { sizeFrame } from './display.js';
import { follow } from './playback.js';
import { plotHeight, width } from './plots.js';
import { $, FILL, KEYS, S, store, stored } from './state.js';

const TABS = ['outing', 'strokes'];
export function showTab() {
  const name = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'outing';
  for (const t of TABS) {
    $('tab-' + t).hidden = t !== name;
    $('t-' + t).setAttribute('aria-selected', String(t === name));
  }
  // the app's display and the playhead controls go with you
  const aside = $('tab-' + name).querySelector('aside');
  const disp = document.querySelector('.c-display');
  if (disp.parentElement !== aside) { S.appReady = false; aside.prepend(disp); } // moving the frame reloads the app
  // playback sits in the outing tab's dock; elsewhere it goes under the display
  const home = $('tab-' + name).querySelector('.player-home') || disp;
  if ($('player').parentElement !== home) home.append($('player'));
  if (S.outing) requestAnimationFrame(() => follow());
}
// Plots and map follow the size of their cards (window resize, rotation, layout change).
let resizeT = null;
export function fitPlots() {
  for (const [k, el, h] of [['overview', 'overview', 'overview'], ['compare', 'compare', 'overview'], ['cycle', 'cycle', 'cycle'], ['detail', 'detail', 'detail'], ['raw', 'rawplot', 'raw']]) {
    const p = S.plots[k], w = width($(el)), ht = plotHeight($(el), h);
    if (p && (p.width !== w || p.height !== ht)) p.setSize({ width: w, height: ht });
  }
  if (S.map) { S.map.resize(); if (S.fit) S.fit(); }
  fitKey();
}
// The map's color key on one line while it fits 12 px left of the Map | Tables switch,
// else as a small legend (picker, ramp, its ends under it). Only where the switch floats over the map.
export function fitKey() {
  const key = document.querySelector('.map-key');
  key.classList.remove('legend');
  if (FILL.matches && key.getBoundingClientRect().right + 12 > $('view').getBoundingClientRect().left) key.classList.add('legend');
}
// The stroke card, on a one-screen layout, in four steps by height (joost):
// 0: four numbers and the plot; 1: the top two numbers (m/stroke, drive : recovery)
// and the plot; 2: the plot or the numbers, with a Plot | Numbers switch; 3: too
// short for a plot that reads: numbers only (four if they fit, else the top two).
// JS, not a container query, because the numbers' height depends on how their labels wrap.
const CYCLE_PLOT_MIN = 170, CYCLE_ALONE_MIN = 110, CYCLE_SLACK = 20; // px; the slack stops it flipping back and forth at the edge
let cycleView = stored(KEYS.cycle, 'plot') === 'numbers' ? 'numbers' : 'plot'; // the switch's choice, remembered
export function fitCycle() {
  const card = document.querySelector('.c-cycle'); if (!card || !card.offsetParent) return;
  const was = card.classList.contains('tight') ? 3 : card.classList.contains('pick') ? 2 : card.classList.contains('one-row') ? 1 : 0;
  const cs = getComputedStyle(card);
  const inner = () => card.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  const used = (skip) => [...card.children].filter((c) => !skip(c)).reduce((h, c) => h + c.offsetHeight + parseFloat(getComputedStyle(c).marginTop) + parseFloat(getComputedStyle(c).marginBottom), 0);
  const set = (lvl, view) => {
    card.classList.toggle('tight', lvl === 3); card.classList.toggle('pick', lvl === 2);
    card.classList.toggle('one-row', lvl === 1);
    card.classList.toggle('show-plot', view === 'plot'); card.classList.toggle('show-numbers', view === 'numbers');
    $('cycle-view').hidden = lvl !== 2;
  };
  // the plot's height at a level (2: the plot alone), measured without painting in between
  const plotH = (lvl) => { set(lvl, lvl === 2 ? 'plot' : null); return FILL.matches ? inner() - used((c) => c.id === 'cycle') : Infinity; };
  // only height decides: a narrow card has room for the numbers above the plot
  const slack = (lvl) => (was > lvl ? CYCLE_SLACK : 0);
  const lvl = plotH(0) >= CYCLE_PLOT_MIN + slack(0) ? 0 : plotH(1) >= CYCLE_PLOT_MIN + slack(1) ? 1 : plotH(2) >= CYCLE_ALONE_MIN + slack(2) ? 2 : 3;
  set(lvl, lvl === 2 ? cycleView : null);
  for (const b of $('cycle-view').querySelectorAll('button')) b.setAttribute('aria-pressed', String(b.dataset.v === cycleView));
  // numbers only: all four if they fit, else the top two
  if ((lvl === 3 || (lvl === 2 && cycleView === 'numbers')) && used(() => false) > inner()) card.classList.add('one-row');
}
$('cycle-view').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  cycleView = b.dataset.v; store(KEYS.cycle, cycleView);
  fitCycle(); fitPlots();
});
export const ro = new ResizeObserver(() => { clearTimeout(resizeT); resizeT = setTimeout(fitPlots, 100); });

// Drag the gutters to resize the outing tab's columns and the timeline; remembered here.
// Double-click (or Escape while focused) resets one. Arrow keys move a focused gutter.
export function applySizes() {
  const tab = $('tab-outing');
  for (const k of ['lw', 'rw', 'dock']) {
    if (Number.isFinite(S.sizes[k])) tab.style.setProperty('--' + k, S.sizes[k] + 'px'); else tab.style.removeProperty('--' + k);
  }
  sizeFrame();
}
export function saveSizes() { store(KEYS.sizes, S.sizes); }
export const GUTTERS = {
  'g-left': { key: 'lw', panel: 'left', size: (r, e) => e.clientX - r.left - 12 - 6, min: 220, max: () => current.lw() + mapSpare() },
  'g-right': { key: 'rw', panel: 'right', size: (r, e) => r.right - 12 - e.clientX - 6, min: 150, max: () => current.rw() + mapSpare() },
  'g-dock': { key: 'dock', panel: 'dock', size: (r, e) => r.bottom - 12 - e.clientY - 6, min: 190, max: (r) => Math.max(190, r.height - 36 - topMin()) }, // 36: the tab's top and bottom padding and the gutter, 12 px each
};
// The timeline grows only until the top row is as short as the stroke card's last step
// (its title and two numbers) under the playback card; past that the map and the app's
// phone get too small as well.
// the stroke card at its last step: its title and one row of numbers
const strokeCardMin = () => {
  const c = document.querySelector('.c-cycle'), st = c.querySelector('#rhythm .stat');
  if (!st || !st.offsetParent) return 90; // numbers hidden (the switch is on Plot)
  return st.getBoundingClientRect().bottom - c.getBoundingClientRect().top + parseFloat(getComputedStyle(c).paddingBottom);
};
// The side columns grow only while the map stays wide enough for the color key (as the
// small legend) and the Map | Tables switch side by side, 12 px apart and from its edges.
const mapSpare = () => {
  const key = document.querySelector('.map-key'), view = $('view');
  const was = key.classList.contains('legend'); key.classList.add('legend');
  const legend = key.offsetWidth; key.classList.toggle('legend', was); // the key as the small legend
  return $('map').offsetWidth - (12 + legend + 12 + view.offsetWidth + 12);
};
const topMin = () => {
  const play = document.querySelector('#tab-outing .c-play');
  return play.offsetParent ? play.offsetHeight + 12 + strokeCardMin() : 300; // 300 with the left column hidden, for the map and the app
};
export const current = { lw: () => document.querySelector('#tab-outing .right').offsetWidth, rw: () => $('tab-outing').querySelector('aside').offsetWidth, dock: () => document.querySelector('.dock').offsetHeight };
export function setSize(key, v, r) {
  const g = Object.values(GUTTERS).find((x) => x.key === key);
  S.sizes[key] = Math.round(Math.max(g.min, Math.min(g.max(r), v)));
  applySizes();
}

// The top bar in up to four steps, the first that fits: one line; the date and
// the totals beside the menu, one above the other; the totals in two rows of
// three; the whole block below the menu. JS, because whether it fits depends on
// the outing's date and totals (and the font), not on a fixed width.
export function fitHeader() {
  const h = document.querySelector('header'), sum = h.querySelector('.summary');
  h.classList.remove('stacked', 'three', 'wrapped', 'short');
  const a = h.querySelector('.dd').getBoundingClientRect(), b = sum.getBoundingClientRect();
  const one = b.top < a.bottom - 4 && b.height <= 52; // same line, and the totals didn't wrap
  if (one) return;
  // next: the block beside the menu with the totals on one line under the date,
  // then the totals in two rows of three, then with short labels, and last the block below the menu
  const fits = () => sum.scrollWidth <= sum.clientWidth + 1 && sum.getBoundingClientRect().right <= h.getBoundingClientRect().right + 1;
  h.classList.add('stacked'); if (fits()) return;
  h.classList.add('three'); if (fits()) return;
  h.classList.add('short'); if (fits()) return; // short labels (spm, m/stroke) before leaving the menu's side (joost)
  h.classList.remove('short'); h.classList.add('wrapped'); if (fits()) return; // below the menu, full labels when they fit
  h.classList.add('short');
}
let headerW = 0;
new ResizeObserver(() => { if (innerWidth !== headerW) { headerW = innerWidth; fitHeader(); } }).observe(document.body);

// Hide or show the three panels around the map: drag a handle past the panel's
// smallest size, or Shift + [ \\ ]; a hidden panel leaves a rail to get it back.
// A hidden panel's column or row takes no room, so the map grows. Remembered here.
export const RAILS = { left: { id: 'g-left', label: 'Playback & the stroke', key: '[' }, right: { id: 'g-right', label: 'The app', key: ']' }, dock: { id: 'g-dock', label: 'Stroke rate and split', key: '\\' } };
export function applyPanels() {
  const tab = $('tab-outing');
  for (const p of ['left', 'right', 'dock']) {
    tab.classList.toggle('no-' + p, !!S.hidden[p]);
    const g = $(RAILS[p].id);
    g.classList.toggle('rail', !!S.hidden[p]);
    g.dataset.label = RAILS[p].label;
    g.title = S.hidden[p] ? `Show ${RAILS[p].label.toLowerCase()} (click, drag out, or Shift+${RAILS[p].key})` : `Drag to resize · double-click to reset · Shift+${RAILS[p].key} hides`;
    g.setAttribute('aria-label', S.hidden[p] ? `Show ${RAILS[p].label.toLowerCase()}` : g.dataset.resize);
  }
  sizeFrame();
  requestAnimationFrame(() => { fitPlots(); S.map?.resize(); });
}
export function togglePanel(p, hide = !S.hidden[p]) {
  if (hide) S.hidden[p] = true; else delete S.hidden[p];
  store(KEYS.panels, S.hidden);
  applyPanels();
}
