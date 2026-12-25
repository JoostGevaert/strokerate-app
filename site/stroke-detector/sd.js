// strokerate.app/stroke-detector: compare your version of the stroke detector with the
// app's on one outing, by tuning its settings or editing its code. The dashboard (/dash)
// and the app run only the app's detector; everything for working on detection lives here.
// This file wires the page up. The work is in state.js, outings.js (which outing, opening
// it), run.js (detector runs), sandbox.js (edited code, walled off), plots.js, playback.js,
// tuning.js (the sliders), params.js (PARAMETERS) and editor.js (the code). Plot basics and the detector runs' background threads are
// shared with /dash (dash/plot-kit.js, dash/pool.js, dash/detectors.js).
import { openFile, renderList, route, showHome } from './outings.js';
import { jumpStroke, placeClock, seek, setPlay, setWin } from './playback.js';
import { retune } from './run.js';
import { loadAppCode, loadFile, setupEditor } from './editor.js';
import { showOlder } from './plots.js';
import { $, S, store } from './state.js';
import { buildParams, loadParams, saveParams } from './tuning.js';
import { width } from '../dash/plot-kit.js';
import { sdWhat } from '../dash/ui.js';

// the slider panel
$('linear').addEventListener('change', () => { S.linear = $('linear').checked; saveParams(); retune(); });
setupEditor();
$('older').checked = S.older;
$('older').addEventListener('change', () => { S.older = $('older').checked; store('strokerate-sd-older', S.older); showOlder(); });
document.body.classList.toggle('older', S.older);
$('raw-toggle').addEventListener('click', () => {
  const show = $('rawplot').hidden;
  $('rawplot').hidden = !show; $('raw-toggle').textContent = show ? 'Hide' : 'Show'; $('raw-toggle').setAttribute('aria-expanded', String(show));
  const p = S.plots.raw; if (show && p) p.setSize({ width: width($('rawplot')), height: p.height });
});
$('reset').addEventListener('click', () => { S.values = {}; S.linear = true; buildParams(); saveParams(); retune(); });
// playback
$('play').addEventListener('click', () => setPlay(!S.play));
$('back').addEventListener('click', () => seek(S.at - 10000));
$('fwd').addEventListener('click', () => seek(S.at + 10000));
$('pace').addEventListener('change', () => { S.pace = +$('pace').value; });
$('scrub').addEventListener('input', () => seek(+$('scrub').value * 1000));
$('win').addEventListener('change', () => { setWin(+$('win').value); seek(S.at); });
setWin(innerWidth < 600 && S.win === 30 ? 10 : S.win);

// plots follow the width of their cards
const ro = new ResizeObserver(() => {
  for (const [k, id] of [['compare', 'compare'], ['detail', 'detail'], ['raw', 'rawplot']]) {
    const p = S.plots[k], w = width($(id));
    if (p && p.width !== w) p.setSize({ width: w, height: p.height });
  }
  placeClock();
});
for (const id of ['compare', 'detail', 'rawplot']) ro.observe($(id));

// the menus: strokerate.app / stroke-detector, and the outing (date) with the list of outings
const menus = { menu: $('menu-btn'), 'open-menu': $('open') };
function setMenu(id, open) {
  $(id).hidden = !open; menus[id].setAttribute('aria-expanded', String(open));
  if (id === 'menu') $(id).style.minWidth = menus.menu.offsetWidth + 'px'; // as wide as the button above it
  if (open && id === 'open-menu') renderList($('open-list'), () => setMenu('open-menu', false));
  if (open && id === 'menu') { $('dash-link').href = dashLink(); $('sd-what').textContent = sdWhat(Boolean(S.outing)); }
}
for (const [id, btn] of Object.entries(menus)) btn.addEventListener('click', (e) => { e.stopPropagation(); for (const o of Object.keys(menus)) if (o !== id) setMenu(o, false); setMenu(id, $(id).hidden); });
document.addEventListener('click', (e) => { for (const id of Object.keys(menus)) if (!$(id).hidden && (!$(id).contains(e.target) || e.target.closest('a'))) setMenu(id, false); });
$('go-home').addEventListener('click', () => { setMenu('open-menu', false); history.pushState(null, '', location.pathname); showHome(); });
$('open-file').addEventListener('click', () => { setMenu('open-menu', false); $('file').click(); });

// the same outing on the dashboard, at the playhead
function dashLink() {
  const q = new URLSearchParams(location.search);
  q.delete('t');
  const qs = q.toString().replace(/=(?=&|$)/g, '');
  return '../dash/' + (qs ? '?' + qs : '');
}
$('to-dash').addEventListener('click', () => { $('to-dash').href = dashLink(); });

// opening a file: pick one, or drop it anywhere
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
  const js = files.find((f) => /\.m?js$/i.test(f.name));
  if (js) loadFile(js); // detector code, into the editor
  else if (files.length) openFile(files);
});
window.addEventListener('popstate', route);

// The keyboard: ← → step 1 s (Shift 10 s); [ ] jump a stroke; Space plays.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { for (const id of Object.keys(menus)) setMenu(id, false); return; }
  if (!S.outing || e.target.closest('input, select, textarea, [contenteditable]') || e.ctrlKey || e.metaKey || e.altKey) return;
  const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (dir) { e.preventDefault(); seek(S.at + dir * (e.shiftKey ? 10000 : 1000)); }
  else if (e.code === 'Space') { e.preventDefault(); setPlay(!S.play); }
  else if (e.key === '[') jumpStroke(-1);
  else if (e.key === ']') jumpStroke(1);
});

loadParams();
buildParams();
loadAppCode().catch((e) => console.error(e)).finally(route);
