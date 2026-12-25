// Outing dashboard: map, accelerometer plots, a replay of the app's display
// and live tuning of the stroke detector, for one recorded outing.
// Outings come from a dropped .parquet file, the published example, or from this browser's own
// recordings when the page runs on the same site as the app.
// This file wires the page up: event handlers and start-up, in page order. The work is in
// state.js (shared state and settings), open.js (opening outings, the home list), save.js,
// detect.js (detector runs), tables.js, plots.js, map.js, playback.js, display.js (the
// embedded app), tuning.js (the detector panel), layout.js (panel sizes and what fits) and ui.js.
import { setWorkerUrl } from './vendor/maplibre/maplibre-gl.js';
import { score } from './outing.js';
import { retune } from './detect.js';
import { PHONE, appWin, onAppLoad, setOrient, sizeFrame } from './display.js';
import { GUTTERS, RAILS, applyPanels, applySizes, current, fitCycle, fitHeader, ro, saveSizes, setSize, showTab, togglePanel } from './layout.js';
import { renderKey, trackColor } from './map.js';
import { openFile, openMenu, route, setOpenMenu } from './open.js';
import { follow, jumpStroke, placeClock, seek, setFollow, setPlay } from './playback.js';
import { saveCsv, saveMenu, saveParquet, setSaveMenu } from './save.js';
import './publish.js';
import { $, FILL, K, KEYS, S, stored } from './state.js';
import { setTable } from './tables.js';
import { buildParams, loadParams, saveParams } from './tuning.js';
import { hideTip, menu, menuBtn, setMenu, showTip, tip, tipFor, tipPinned } from './ui.js';

// vendored as plain .js files so any static host serves them with the right type
setWorkerUrl(new URL('./vendor/maplibre/maplibre-gl-worker.js', import.meta.url).href);
// Click an entry to hide or show its line, like a legend.
for (const [id, i] of [['ov-k-rate', 1], ['ov-k-split', 2]]) $(id).addEventListener('click', () => {
  const u = S.plots.overview; if (!u) return;
  const show = !u.series[i].show;
  u.setSeries(i, { show });
  $(id).setAttribute('aria-pressed', String(show));
});
$('color-by').addEventListener('change', () => {
  renderKey();
  if (S.mapReady) S.map.setPaintProperty('track', 'line-color', trackColor());
});
new ResizeObserver(sizeFrame).observe($('frame'));
new ResizeObserver(sizeFrame).observe(document.querySelector('.c-display'));
FILL.addEventListener('change', sizeFrame);
$('appframe').addEventListener('load', onAppLoad);
try { if ($('appframe').contentDocument?.readyState === 'complete' && $('appframe').contentWindow.location.search.includes('replay')) onAppLoad(); } catch (e) {}
window.addEventListener('message', (e) => {
  if (e.source !== appWin() || !e.data) return;
  if (e.data.type === 'strokerate-ready') onAppLoad();
});
$('rotate').addEventListener('click', () => setOrient($('frame').dataset.orient === 'portrait' ? 'landscape' : 'portrait'));
{ const o = stored(KEYS.orient, null); if (PHONE[o]) $('frame').dataset.orient = o; }
new ResizeObserver(placeClock).observe(document.querySelector('.scrub'));
window.addEventListener('hashchange', showTab);

$('linear').addEventListener('change', () => { S.linear = $('linear').checked; saveParams(); retune(); });
$('reset').addEventListener('click', () => {
  S.saved[S.kind] = { ...K().DEFAULTS }; S.linear = true;
  buildParams(); saveParams(); retune();
});
for (const b of document.querySelectorAll('#kind button')) b.addEventListener('click', () => {
  if (S.kind === b.dataset.kind) return;
  S.kind = b.dataset.kind;
  buildParams(); saveParams(); if (S.outing) retune();
});
$('copy').addEventListener('click', async () => {
  const { PARAMS, DEFAULTS } = K();
  const changed = PARAMS.filter(([k]) => S.params[k] !== DEFAULTS[k]).map(([k]) => `${k}: ${S.params[k]} (default ${DEFAULTS[k]})`);
  const s = S.tuned ? score(S.tuned, S.ref, S.speed.dist[S.speed.dist.length - 1]) : null;
  const text = [
    S.kind === 'catch' ? 'Detector: at the catch (stroke-detector.js).' : 'Detector: at the peak (stroke-peak.js, PR 12).',
    changed.length ? changed.join('\n') : 'Default values.',
    S.linear ? '' : 'Without the browser\'s gravity-free acceleration.',
    s ? `Result: ${s.strokes} strokes, ${s.mPerStroke.toFixed(1)} m/stroke, ${Math.round(s.within * 100)}% within 1.5 spm of the reference.` : '',
  ].filter(Boolean).join('\n');
  $('copied').textContent = text; $('copied').hidden = false;
  try { await navigator.clipboard.writeText(text); $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy values'; }, 1500); } catch (e) {}
});

$('play').addEventListener('click', () => setPlay(!S.play));
$('back').addEventListener('click', () => seek(S.at - 10000));
$('fwd').addEventListener('click', () => seek(S.at + 10000));
$('pace').addEventListener('change', () => { S.pace = +$('pace').value; });
$('follow').addEventListener('click', () => setFollow(!S.follow));
setFollow(S.follow, true);
$('scrub').addEventListener('input', () => seek(+$('scrub').value * 1000));
$('win').addEventListener('change', () => { S.win = +$('win').value; follow(); });
new ResizeObserver(fitCycle).observe(document.querySelector('.c-cycle'));
for (const id of ['overview', 'compare', 'cycle', 'detail', 'rawplot', 'map']) ro.observe($(id));
$('open').addEventListener('click', (e) => { e.stopPropagation(); setSaveMenu(false); setOpenMenu(openMenu.hidden); });
$('open-file').addEventListener('click', () => { setOpenMenu(false); $('file').click(); });
document.addEventListener('click', (e) => { if (!openMenu.hidden && !openMenu.contains(e.target)) setOpenMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !openMenu.hidden) { setOpenMenu(false); $('open').focus(); } });
$('drop').addEventListener('click', () => $('file').click());
$('drop').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') $('file').click(); });
$('file').addEventListener('change', () => { if ($('file').files.length) openFile($('file').files); $('file').value = ''; });
let dragDepth = 0;
document.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) openFile(files);
});
$('parquet').addEventListener('click', (e) => { e.stopPropagation(); setSaveMenu(saveMenu.hidden); });
document.addEventListener('click', (e) => { if (!saveMenu.hidden && !saveMenu.contains(e.target)) setSaveMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !saveMenu.hidden) { setSaveMenu(false); $('parquet').focus(); } });
for (const b of saveMenu.querySelectorAll('button')) b.addEventListener('click', () => {
  setSaveMenu(false);
  if (!S.outing) return;
  if (b.dataset.get === 'parquet') saveParquet(S.files);
  else if (b.dataset.get === 'anon') saveParquet(S.files, true);
  else saveCsv(b.dataset.get);
});
window.addEventListener('popstate', route);
menuBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(menu.hidden); });
document.addEventListener('click', (e) => { if (!menu.hidden && (!menu.contains(e.target) || e.target.closest('a'))) setMenu(false); });
for (const b of document.querySelectorAll('#tables-tabs button')) b.addEventListener('click', () => setTable(b.dataset.t));
setTable(stored(KEYS.table, 'strokes'), true);
for (const [id, g] of Object.entries(GUTTERS)) {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault(); el.setPointerCapture(e.pointerId); el.classList.add('on');
    const r = $('tab-outing').getBoundingClientRect();
    // dragged well past its smallest size, towards the edge: the panel hides
    const panel = g.panel;
    // on a hidden panel's rail: a click brings it back as it was, a drag pulls it out
    const wasHidden = !!S.hidden[panel], x0 = e.clientX, y0 = e.clientY;
    // while dragging, the panel hides as soon as it is pulled well past its smallest
    // size, and comes back when dragged out again
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
      moved = true;
      const raw = g.size(r, ev), gone = raw < g.min * 0.5;
      if (gone !== !!S.hidden[panel]) togglePanel(panel, gone);
      if (!gone) setSize(g.key, raw, r);
    };
    const up = () => {
      el.classList.remove('on'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('lostpointercapture', up);
      if (wasHidden && !moved) togglePanel(panel, false);
      saveSizes();
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('lostpointercapture', up);
  });
  const reset = () => { delete S.sizes[g.key]; applySizes(); saveSizes(); };
  el.addEventListener('dblclick', reset);
  el.addEventListener('keydown', (e) => {
    const panel = g.panel;
    if (S.hidden[panel]) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); togglePanel(panel, false); } return; }
    const r = $('tab-outing').getBoundingClientRect();
    const step = e.shiftKey ? 40 : 10, sign = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 }[e.key];
    if (e.key === 'Escape') reset();
    else if (sign) {
      e.preventDefault(); e.stopPropagation();
      // left grows to the right; the app column and the timeline grow towards the left and up
      const dir = g.key === 'lw' ? sign : -sign;
      setSize(g.key, current[g.key]() + dir * step, r); saveSizes();
    }
  });
}
applySizes();

loadParams();
buildParams();
showTab();
route();
document.fonts?.ready.then(fitHeader); // the web font changes the text widths it measured
document.fonts?.addEventListener?.('loadingdone', fitHeader); // and again when a font arrives later (ready can come first)
for (const b of document.querySelectorAll('.info')) {
  b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse' && !tipPinned) showTip(b, false); });
  b.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !tipPinned && tipFor === b) hideTip(); });
  b.addEventListener('click', (e) => { e.stopPropagation(); if (tipFor === b && tipPinned) hideTip(); else showTip(b, true); });
  b.addEventListener('focus', () => { if (!tipFor) showTip(b, false); });
  b.addEventListener('blur', () => { if (tipFor === b && !tipPinned) hideTip(); });
}
document.addEventListener('click', (e) => { if (tipFor && !tip.contains(e.target)) hideTip(); });
addEventListener('scroll', () => { if (tipFor) hideTip(); }, true);
for (const r of Object.values(RAILS)) $(r.id).dataset.resize = $(r.id).getAttribute('aria-label');

// The keyboard, in one place. ← → step 1 s (Shift 10 s, Ctrl 1 min); [ ] jump a stroke; Shift + [ ] \ hide or show the panels.
// e.code for the panels: Shift changes e.key ({ } |), and differs per keyboard layout.
const MAC = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform || navigator.platform || '');
if (MAC) for (const k of document.querySelectorAll('.k-big')) k.textContent = '⌥ Option';
const PANEL_KEYS = { BracketLeft: 'left', BracketRight: 'right', Backslash: 'dock' };
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!menu.hidden) { setMenu(false); menuBtn.focus(); } else if (tipFor) hideTip();
    return;
  }
  if (!S.outing || e.target.closest('input, select, textarea')) return;
  // arrows step 1 s, with Shift 10 s, with Ctrl (Option on a Mac) 1 min. Each system
  // keeps the other one for itself: Alt+← is Back on Windows, Ctrl+← switches desktops on a Mac.
  const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  const big = MAC ? e.altKey && !e.ctrlKey : e.ctrlKey && !e.altKey;
  if (dir && !e.metaKey && (big || !(e.ctrlKey || e.altKey))) { e.preventDefault(); seek(S.at + dir * (big ? 60000 : e.shiftKey ? 10000 : 1000)); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const panel = e.shiftKey && PANEL_KEYS[e.code];
  if (panel) { if (!$('tab-outing').hidden) { e.preventDefault(); togglePanel(panel); } }
  else if (e.code === 'Space') { e.preventDefault(); setPlay(!S.play); }
  else if (e.key === '[') jumpStroke(-1);
  else if (e.key === ']') jumpStroke(1);
  else if (e.key === 'r' || e.key === 'R') $('rotate').click();
  else if (e.key === 'f' || e.key === 'F') setFollow(!S.follow);
});
applyPanels();
