// Session dashboard: map, accelerometer plots, a replay of the app's display
// and live tuning of the stroke detector, for one recorded session.
// Sessions come from a dropped zip/CSV files, or from this browser's own
// recordings when the page runs on the same site as the app.
import uPlot from './vendor/uplot/uPlot.esm.js';
import * as L from './vendor/leaflet/leaflet-src.esm.js';
import { StrokeDetector, DEFAULTS } from '../js/stroke.js';
import { StrokeDetector as OldDetector } from './stroke-v0.js';
import { splitSeconds } from '../js/speed.js';
import { clock, split } from '../js/format.js';
import { unzip } from '../js/zip.js';
import { listSessions, sessionFiles, saveSession } from '../js/recorder.js';
import { readFiles, runDetector, replaySpeed, referenceRate, rateAt, score, lastAtOrBefore } from './session.js';

const $ = (id) => document.getElementById(id);
const C = { fg: '#eaff00', old: '#ff8a1f', ref: '#f4f7e0', raw: '#5d6440', dim: '#9aa080', grid: '#1b1e0b', speed: '#3cc8ff', x: '#ff40c8', y: '#39ff14', z: '#3cc8ff' };

// What can be tuned, with ranges for the sliders. Help text matches stroke.js.
const PARAMS = [
  ['MIN_PEAK', 'Minimum peak', 'm/s². Below this nothing counts as a stroke.', 0.1, 2, 0.05],
  ['THR_FRACTION', 'Threshold fraction', 'Threshold = this × the running peak height (if above the minimum).', 0.1, 0.9, 0.05],
  ['PEAK_HALF_LIFE', 'Peak half-life', 's. How fast the threshold forgets a big stroke.', 0.5, 15, 0.5],
  ['MIN_GAP', 'Minimum gap', 's between strokes (1.0 = 60 spm max).', 0.5, 3, 0.05],
  ['TAU_SMOOTH', 'Smoothing', 's, each of the two low-pass stages. Higher = calmer, later.', 0.02, 0.5, 0.01],
  ['TAU_BASE', 'Baseline', 's. Slow drift removed from the fore-aft signal.', 0.5, 10, 0.1],
  ['AXIS_WINDOW', 'Axis window', 'ms of data used to find the fore-aft axis.', 2000, 30000, 1000],
  ['SWITCH_VOTES', 'Switch votes', 'Strokes in a row before switching to the other sign.', 1, 12, 1],
  ['TAU_GRAVITY', 'Gravity', 's. Time constant of the gravity estimate.', 0.2, 5, 0.1],
  ['MAX_GAP', 'Maximum gap', 's. Longer than this and the rate shows --.', 2, 15, 0.5],
];

const S = {
  sess: null,          // { motion, gps, meta, name }
  t0: 0, t1: 0,        // ms
  xs: null,            // motion time in s from start
  params: { ...DEFAULTS }, linear: true,
  tuned: null, old: null, ref: null, speed: null,
  play: false, pace: 4, at: 0,   // playhead, ms from start
  win: 30,
  plots: {}, map: null,
};

// ---------------- loading ----------------
const status = (t) => { $('status').textContent = t || ''; };
const tick = () => new Promise((r) => setTimeout(r, 30));

async function loadFiles(list) {
  try {
    status('Reading…'); await tick();
    let files = [];
    for (const f of list) {
      if (/\.zip$/i.test(f.name) || f.type === 'application/zip') {
        for (const e of await unzip(f)) files.push({ name: e.name.split('/').pop(), text: () => e.blob.text() });
      } else files.push(f);
    }
    const sess = await readFiles(files);
    await open(sess);
  } catch (e) {
    console.error(e);
    status('Could not open that: ' + e.message);
  }
}

async function open(sess) {
  S.sess = sess;
  const m = sess.motion;
  S.t0 = m.t[0]; S.t1 = m.t[m.n - 1];
  S.xs = Float64Array.from(m.t, (t) => (t - S.t0) / 1000);
  S.at = 0;
  if (innerWidth < 600 && S.win === 30) { S.win = 10; $('win').value = '10'; }
  $('scrub').max = (S.t1 - S.t0) / 1000;
  status('Running detectors…'); await tick();
  S.old = runDetector(OldDetector, m);
  S.speed = replaySpeed(sess.gps, S.t0, S.t1);
  const base = runDetector(StrokeDetector, m, DEFAULTS, { linear: true });
  S.ref = referenceRate(m.t, base.x);
  S.base = score(base, S.ref, S.speed.dist[S.speed.dist.length - 1]);
  S.tuned = runDetector(StrokeDetector, m, S.params, { linear: S.linear });
  $('empty').hidden = true; $('dash').hidden = false; $('tabs').hidden = false;
  showMeta();
  buildPlots();
  buildMap();
  refreshTuned();
  seek(0);
  status('');
}

function showMeta() {
  const { meta, gps, motion, name } = S.sess;
  const start = meta.startedAt ? new Date(meta.startedAt) : new Date(S.t0);
  const el = $('meta'); el.textContent = '';
  const b = document.createElement('b');
  b.textContent = isNaN(start) ? name : start.toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const hz = motion.n / ((S.t1 - S.t0) / 1000);
  const phone = (meta.ua || '').match(/\(([^)]*)\)/);
  el.append(b, ' · ' + [clock((S.t1 - S.t0) / 1000), motion.n.toLocaleString('en') + ' motion samples (' + hz.toFixed(0) + ' Hz)', gps.length + ' GPS fixes', phone ? phone[1] : null].filter(Boolean).join(' · '));
}

// ---------------- detector runs ----------------
let runTimer = null;
function retune() {
  $('busy').classList.add('on');
  clearTimeout(runTimer);
  runTimer = setTimeout(() => {
    S.tuned = runDetector(StrokeDetector, S.sess.motion, S.params, { linear: S.linear });
    refreshTuned();
    $('busy').classList.remove('on');
  }, 200);
}

function refreshTuned() {
  const d = S.plots.detail;
  d.setData([S.xs, nulls(S.tuned.raw), nulls(S.tuned.x), nulls(S.tuned.thrPos), nulls(S.tuned.thrNeg), d.data[5]], false);
  d.setScale('x', d.scales.x.min !== undefined ? { min: d.scales.x.min, max: d.scales.x.max } : winAround(S.at));
  const o = S.plots.overview;
  o.setData([o.data[0], o.data[1], o.data[2], o.data[3], rateGrid(S.tuned)], false);
  o.redraw();
  drawStrokeDots();
  renderSummary();
  renderDisplay();
}

function renderSummary() {
  const dist = S.speed.dist[S.speed.dist.length - 1];
  const rows = [
    ['Tuned', C.fg, score(S.tuned, S.ref, dist)],
    ['PR 12 defaults', '#7d8a00', S.base],
    ['Old (main)', C.old, score(S.old, S.ref, dist)],
  ];
  const tb = $('sum'); tb.textContent = '';
  const td = (t) => { const c = document.createElement('td'); c.textContent = t; return c; };
  for (const [name, col, s] of rows) {
    const tr = document.createElement('tr');
    const first = td(name);
    const sw = document.createElement('i'); sw.className = 'sw'; sw.style.background = col; first.prepend(sw);
    tr.append(first, td(s.strokes.toLocaleString('en')), td(s.mPerStroke.toFixed(1)), td(Math.round(s.within * 100) + '%'));
    tb.append(tr);
  }
  const ph = S.sess.meta;
  if (ph.strokes !== undefined) {
    const tr = document.createElement('tr');
    tr.append(td('On the phone'), td(ph.strokes.toLocaleString('en')), td(ph.distance_m ? (ph.distance_m / ph.strokes).toFixed(1) : '–'), td(''));
    tb.append(tr);
  }
}

// ---------------- plots ----------------
const nulls = (a) => Array.from(a, (v) => (Number.isFinite(v) ? v : null));
const fmtT = (s) => (s === null || s === undefined ? '' : clock(s));
const axis = (extra = {}) => Object.assign({ stroke: C.dim, grid: { stroke: C.grid, width: 1 }, ticks: { stroke: C.grid, width: 1 }, font: '11px Barlow, system-ui' }, extra);
const xAxis = () => axis({ values: (u, splits) => splits.map(fmtT) });
const winAround = (atMs) => {
  const c = atMs / 1000, h = S.win / 2;
  return { min: c - h, max: c + h };
};

// Rate the app would show, every second.
function rateGrid(run) {
  const n = Math.floor((S.t1 - S.t0) / 1000) + 1;
  return Array.from({ length: n }, (_, i) => rateAt(run, S.t0 + i * 1000));
}

function width(el) { return Math.max(240, el.clientWidth); }
// Plot heights follow the width, so phones get shorter plots.
const H = { overview: [140, 0.2, 200], detail: [200, 0.3, 320], raw: [150, 0.2, 220] };
function height(kind, w) { const [lo, k, hi] = H[kind]; return Math.round(Math.min(hi, Math.max(lo, w * k))); }

function playheadHook(u) {
  const x = u.valToPos(S.at / 1000, 'x', true);
  if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) return;
  const c = u.ctx;
  c.save(); c.strokeStyle = '#ffffff'; c.lineWidth = 1.5 * devicePixelRatio;
  c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke(); c.restore();
}

// Click to seek, drag to zoom (uPlot does the drag; this tells the two apart).
function clickToSeek(u) {
  let down = null;
  u.over.addEventListener('pointerdown', (e) => { down = e.clientX; });
  u.over.addEventListener('pointerup', (e) => {
    if (down !== null && Math.abs(e.clientX - down) < 6) {
      const v = u.posToVal(e.clientX - u.over.getBoundingClientRect().left, 'x');
      if (Number.isFinite(v)) seek(v * 1000, true);
    }
    down = null;
  });
}

function buildPlots() {
  for (const p of Object.values(S.plots)) p.destroy();
  S.plots = {};

  // whole-session overview: rate (reference, tuned, old) and speed
  const n = Math.floor((S.t1 - S.t0) / 1000) + 1;
  const sec = Array.from({ length: n }, (_, i) => i);
  const refGrid = sec.map((s) => {
    const t = S.t0 + s * 1000;
    const k = lastAtOrBefore(S.ref.t, t + 2500);
    return k >= 0 && Number.isFinite(S.ref.spm[k]) && Math.abs(S.ref.t[k] - t) <= 2500 ? S.ref.spm[k] : null;
  });
  const spdGrid = sec.map((s) => {
    const v = S.speed.speed[Math.min(S.speed.speed.length - 1, Math.round(s * 1000 / S.speed.stepMs))];
    return Number.isFinite(v) ? v : null;
  });
  const ov = $('overview');
  S.plots.overview = new uPlot({
    width: width(ov), height: height('overview', width(ov)),
    legend: { live: false },
    cursor: { drag: { x: false, y: false }, points: { show: false } },
    scales: { x: { time: false, range: () => [0, n - 1] }, y: { range: [10, 45] }, spd: { range: [0, 6] } },
    series: [
      {},
      { label: 'Old (main)', stroke: C.old, width: 1, alpha: 0.35 },
      { label: 'Speed m/s (right)', stroke: C.speed, width: 1, scale: 'spd', alpha: 0.6 },
      { label: 'Reference', stroke: C.ref, width: 1.5, dash: [4, 3] },
      { label: 'Tuned', stroke: C.fg, width: 1.25 },
    ],
    axes: [xAxis(), axis({ label: 'spm', labelSize: 18, size: 44 }), axis({ scale: 'spd', side: 1, grid: { show: false }, size: 34 })],
    hooks: {
      draw: [(u) => {
        // the detail window, shaded
        const d = S.plots.detail;
        if (d && d.scales.x.min !== undefined) {
          const a = u.valToPos(d.scales.x.min, 'x', true), b = u.valToPos(d.scales.x.max, 'x', true);
          u.ctx.save(); u.ctx.fillStyle = 'rgba(234,255,0,0.10)';
          u.ctx.fillRect(a, u.bbox.top, Math.max(2, b - a), u.bbox.height); u.ctx.restore();
        }
        playheadHook(u);
      }],
    },
  }, [sec, rateGrid(S.old), spdGrid, refGrid, rateGrid(S.tuned)], ov);
  clickToSeek(S.plots.overview);

  // detail: fore-aft signal, thresholds, strokes
  const det = $('detail');
  const old = nulls(S.old.x);
  S.plots.detail = new uPlot({
    width: width(det), height: height('detail', width(det)),
    cursor: { sync: { key: 'detail' }, drag: { x: true, y: false } },
    scales: { x: { time: false } },
    legend: { live: true },
    series: [
      { label: 'time', value: (u, v) => (v === null ? '' : clock(v) + '.' + String(Math.floor((v % 1) * 100)).padStart(2, '0')) },
      { label: 'raw', stroke: C.raw, width: 1, show: $('show-raw').checked },
      { label: 'smoothed', stroke: C.fg, width: 2 },
      { label: 'threshold +', stroke: 'rgba(234,255,0,.55)', width: 1, dash: [5, 4] },
      { label: 'threshold −', stroke: 'rgba(234,255,0,.55)', width: 1, dash: [5, 4] },
      { label: 'old signal', stroke: C.old, width: 1, show: $('show-old').checked },
    ],
    axes: [xAxis(), axis({ label: 'm/s²', labelSize: 18, size: 44 })],
    hooks: {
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
  clickToSeek(S.plots.detail);

  // raw accelerometer
  const m = S.sess.motion;
  const lin = Number.isFinite(m.lx[Math.floor(m.n / 2)]);
  const rp = $('rawplot');
  S.plots.raw = new uPlot({
    width: width(rp), height: height('raw', width(rp)),
    cursor: { sync: { key: 'detail' }, drag: { x: false, y: false } },
    scales: { x: { time: false } },
    series: [
      { label: 'time', value: (u, v) => fmtT(v) },
      { label: lin ? 'x' : 'x (with gravity)', stroke: C.x, width: 1 },
      { label: lin ? 'y' : 'y (with gravity)', stroke: C.y, width: 1 },
      { label: lin ? 'z' : 'z (with gravity)', stroke: C.z, width: 1 },
    ],
    axes: [xAxis(), axis({ label: 'm/s²', labelSize: 18, size: 44 })],
    hooks: { draw: [playheadHook] },
  }, [S.xs, nulls(lin ? m.lx : m.gx), nulls(lin ? m.ly : m.gy), nulls(lin ? m.lz : m.gz)], rp);
  clickToSeek(S.plots.raw);
}

// Tuned strokes as dots on the smoothed signal, old strokes as ticks at the bottom.
function drawStrokes(u) {
  const { min, max } = u.scales.x;
  const c = u.ctx, dpr = devicePixelRatio, bottom = u.bbox.top + u.bbox.height;
  c.save();
  c.beginPath();
  c.rect(u.bbox.left, u.bbox.top, u.bbox.width, u.bbox.height);
  c.clip();
  const m = S.sess.motion;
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

// ---------------- map ----------------
let strokeLayer = null, head = null;
function buildMap() {
  if (S.map) { S.map.remove(); S.map = null; }
  const fixes = S.sess.gps;
  const map = S.map = L.map('map', { preferCanvas: true, zoomControl: true });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  if (!fixes.length) { map.setView([52, 5], 7); return; }
  const good = fixes.filter((f) => f.accuracy === null || f.accuracy <= 25);
  L.polyline(fixes.map((f) => [f.lat, f.lon]), { color: '#666', weight: 2, opacity: 0.6 }).addTo(map);
  const line = L.polyline(good.map((f) => [f.lat, f.lon]), { color: C.fg, weight: 3, opacity: 0.9 }).addTo(map);
  line.on('click', (e) => {
    let best = null, bd = Infinity;
    for (const f of good) {
      const d = (f.lat - e.latlng.lat) ** 2 + (f.lon - e.latlng.lng) ** 2;
      if (d < bd) { bd = d; best = f; }
    }
    if (best) seek(best.t - S.t0, true);
  });
  map.fitBounds(line.getBounds().isValid() ? line.getBounds() : L.latLngBounds(fixes.map((f) => [f.lat, f.lon])), { padding: [20, 20] });
  strokeLayer = L.layerGroup().addTo(map);
  head = L.circleMarker([fixes[0].lat, fixes[0].lon], { radius: 8, color: '#000', weight: 2, fillColor: '#fff', fillOpacity: 1 }).addTo(map);
}

function posAt(t) {
  const f = S.sess.gps;
  if (!f.length) return null;
  const i = lastAtOrBefore(fixTimes(), t);
  if (i < 0) return [f[0].lat, f[0].lon];
  if (i >= f.length - 1) return [f[f.length - 1].lat, f[f.length - 1].lon];
  const a = f[i], b = f[i + 1], k = (t - a.t) / (b.t - a.t || 1);
  return [a.lat + (b.lat - a.lat) * k, a.lon + (b.lon - a.lon) * k];
}
let _ft = null, _ftFor = null;
function fixTimes() {
  if (_ftFor !== S.sess) { _ft = Float64Array.from(S.sess.gps, (f) => f.t); _ftFor = S.sess; }
  return _ft;
}

function drawStrokeDots() {
  if (!strokeLayer) return;
  strokeLayer.clearLayers();
  for (const t of S.tuned.strokes) {
    const p = posAt(t);
    if (p) L.circleMarker(p, { radius: 1.5, stroke: false, fillColor: '#000', fillOpacity: 0.5 }).addTo(strokeLayer);
  }
}

// ---------------- playhead ----------------
function seek(ms, fromClick) {
  S.at = Math.max(0, Math.min(S.t1 - S.t0, ms));
  follow(fromClick);
}

function follow(fromClick) {
  const d = S.plots.detail, r = S.plots.raw;
  const cur = d.scales.x;
  // keep the window still for clicks inside it; otherwise centre it on the playhead
  const sec = S.at / 1000;
  if (!fromClick || cur.min === undefined || sec < cur.min || sec > cur.max || Math.abs(cur.max - cur.min - S.win) > 0.01) {
    const w = winAround(S.at);
    d.setScale('x', w); r.setScale('x', w);
  } else { d.redraw(false); r.redraw(false); }
  S.plots.overview.redraw(false);
  $('scrub').value = sec;
  renderDisplay();
}

function renderDisplay() {
  if (!S.sess) return;
  const t = S.t0 + S.at;
  $('d-time').textContent = clock(S.at / 1000);
  $('clock').textContent = clock(S.at / 1000);
  const r = rateAt(S.tuned, t);
  $('d-rate').textContent = r === null ? '--' : Math.round(r);
  $('d-strokes').textContent = lastAtOrBefore(S.tuned.strokes, t) + 1;
  const k = Math.min(S.speed.speed.length - 1, Math.max(0, Math.round(S.at / S.speed.stepMs)));
  const v = Number.isFinite(S.speed.speed[k]) ? S.speed.speed[k] : null;
  $('d-speed').textContent = v === null ? '-.--' : v.toFixed(2);
  $('d-split').textContent = split(splitSeconds(v));
  $('d-dist').textContent = Math.floor(S.speed.dist[k]);
  if (head) {
    const p = posAt(t);
    if (p) {
      head.setLatLng(p);
      if (S.play && !S.map.getBounds().pad(-0.1).contains(p)) S.map.panTo(p, { animate: false });
    }
  }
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
function setPlay(on) {
  S.play = on;
  $('play').textContent = on ? 'Pause' : 'Play';
  lastFrame = 0;
  if (on) requestAnimationFrame(frame);
}

function jumpStroke(dir) {
  const st = S.tuned.strokes, t = S.t0 + S.at;
  const i = lastAtOrBefore(st, t - (dir < 0 ? 1 : 0));
  const j = dir < 0 ? i : i + 1;
  if (j >= 0 && j < st.length) seek(st[j] - S.t0, true);
}

// ---------------- tuning panel ----------------
// Tuned values are kept in this browser, so a reload keeps them.
const STORE = 'strokerate-dash-params';
function loadParams() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(STORE) || 'null'); } catch (e) {}
  if (!saved || typeof saved !== 'object') return;
  for (const [key, , , min, max] of PARAMS) {
    const v = saved[key];
    if (typeof v === 'number' && v >= min && v <= max) S.params[key] = v;
  }
  if (saved.linear === false) S.linear = false;
}
function saveParams() {
  try { localStorage.setItem(STORE, JSON.stringify({ ...S.params, linear: S.linear })); } catch (e) {}
}

// ---------------- tabs ----------------
const TABS = ['session', 'strokes'];
function showTab() {
  const name = TABS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'session';
  for (const t of TABS) {
    $('tab-' + t).hidden = t !== name;
    $('t-' + t).setAttribute('aria-selected', String(t === name));
  }
  // the app's display and the playhead controls go with you
  const aside = $('tab-' + name).querySelector('aside');
  const disp = document.querySelector('.c-display');
  if (disp.parentElement !== aside) aside.prepend(disp);
  if (S.sess) requestAnimationFrame(() => follow());
}
window.addEventListener('hashchange', showTab);

function buildParams() {
  const box = $('params'); box.textContent = '';
  for (const [key, label, help, min, max, step] of PARAMS) {
    const row = document.createElement('div'); row.className = 'param';
    const lab = document.createElement('label'); lab.htmlFor = 'p-' + key;
    lab.textContent = label;
    const sm = document.createElement('small'); sm.textContent = `${key} · PR 12: ${DEFAULTS[key]} · ${help}`; lab.append(sm);
    const num = document.createElement('input'); num.type = 'number'; num.id = 'p-' + key;
    const rng = document.createElement('input'); rng.type = 'range'; rng.setAttribute('aria-label', label);
    for (const el of [num, rng]) { el.min = min; el.max = max; el.step = step; el.value = S.params[key]; }
    const set = (v) => {
      v = Math.min(max, Math.max(min, +v));
      if (!Number.isFinite(v)) return;
      S.params[key] = v; num.value = v; rng.value = v;
      row.classList.toggle('changed', v !== DEFAULTS[key]);
      saveParams(); retune();
    };
    num.addEventListener('change', () => set(num.value));
    rng.addEventListener('input', () => set(rng.value));
    row.classList.toggle('changed', S.params[key] !== DEFAULTS[key]);
    row.append(lab, num, rng); box.append(row);
  }
  $('linear').checked = S.linear;
}

$('linear').addEventListener('change', () => { S.linear = $('linear').checked; saveParams(); retune(); });
$('reset').addEventListener('click', () => {
  S.params = { ...DEFAULTS }; S.linear = true;
  buildParams(); saveParams(); retune();
});
$('copy').addEventListener('click', async () => {
  const changed = PARAMS.filter(([k]) => S.params[k] !== DEFAULTS[k]).map(([k]) => `${k}: ${S.params[k]} (PR 12: ${DEFAULTS[k]})`);
  const s = S.tuned ? score(S.tuned, S.ref, S.speed.dist[S.speed.dist.length - 1]) : null;
  const text = [
    changed.length ? changed.join('\n') : 'Same values as PR 12.',
    S.linear ? '' : 'Without the browser\'s gravity-free acceleration.',
    s ? `Result: ${s.strokes} strokes, ${s.mPerStroke.toFixed(1)} m/stroke, ${Math.round(s.within * 100)}% within 1.5 spm of the reference.` : '',
  ].filter(Boolean).join('\n');
  $('copied').textContent = text; $('copied').hidden = false;
  try { await navigator.clipboard.writeText(text); $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy values'; }, 1500); } catch (e) {}
});

// ---------------- controls ----------------
$('play').addEventListener('click', () => setPlay(!S.play));
$('back').addEventListener('click', () => seek(S.at - 10000));
$('fwd').addEventListener('click', () => seek(S.at + 10000));
$('pace').addEventListener('change', () => { S.pace = +$('pace').value; });
$('scrub').addEventListener('input', () => seek(+$('scrub').value * 1000));
$('win').addEventListener('change', () => { S.win = +$('win').value; follow(); });
$('show-raw').addEventListener('change', () => S.plots.detail && S.plots.detail.setSeries(1, { show: $('show-raw').checked }));
$('show-old').addEventListener('change', () => S.plots.detail && S.plots.detail.setSeries(5, { show: $('show-old').checked }));
document.addEventListener('keydown', (e) => {
  if (!S.sess || e.target.closest('input, select, textarea')) return;
  if (e.code === 'Space') { e.preventDefault(); setPlay(!S.play); }
  else if (e.key === 'ArrowLeft') seek(S.at - (e.shiftKey ? 10000 : 1000));
  else if (e.key === 'ArrowRight') seek(S.at + (e.shiftKey ? 10000 : 1000));
  else if (e.key === '[') jumpStroke(-1);
  else if (e.key === ']') jumpStroke(1);
});
// Plots and map follow the size of their cards (window resize, rotation, layout change).
let resizeT = null;
const ro = new ResizeObserver(() => {
  clearTimeout(resizeT);
  resizeT = setTimeout(() => {
    for (const [k, el] of [['overview', 'overview'], ['detail', 'detail'], ['raw', 'rawplot']]) {
      const p = S.plots[k], w = width($(el));
      if (p && p.width !== w) p.setSize({ width: w, height: height(k, w) });
    }
    if (S.map) S.map.invalidateSize();
  }, 100);
});
for (const id of ['overview', 'detail', 'rawplot', 'map']) ro.observe($(id));

// opening files
$('open').addEventListener('click', () => { if (S.sess) { $('dash').hidden = true; $('tabs').hidden = true; $('empty').hidden = false; setPlay(false); } else $('file').click(); });
$('drop').addEventListener('click', () => $('file').click());
$('drop').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') $('file').click(); });
$('file').addEventListener('change', () => { if ($('file').files.length) loadFiles([...$('file').files]); $('file').value = ''; });
let dragDepth = 0;
document.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
document.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
  const files = [...(e.dataTransfer?.files || [])];
  if (files.length) loadFiles(files);
});

// sessions recorded in this browser (on strokerate.app itself)
async function listDevice() {
  let list = [];
  try { list = await listSessions(); } catch (e) { return; }
  const ul = $('device-list'); ul.textContent = '';
  if (!list.length) return;
  const h = document.createElement('p'); h.className = 'hint'; h.textContent = 'Or a session recorded in this browser:';
  ul.before(h);
  for (const x of list) {
    const li = document.createElement('li');
    const b = document.createElement('b');
    b.textContent = new Date(x.startedAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const sp = document.createElement('span');
    sp.append(b, ' · ' + [x.distance_m !== undefined ? x.distance_m + ' m' : null, x.strokes !== undefined ? x.strokes + ' strokes' : null, (x.motion || 0).toLocaleString('en') + ' samples'].filter(Boolean).join(' · '));
    const view = document.createElement('button'); view.type = 'button'; view.className = 'primary'; view.textContent = 'View';
    view.onclick = async () => loadFiles(await sessionFiles(x));
    const save = document.createElement('button'); save.type = 'button'; save.textContent = 'Save zip';
    save.onclick = async () => { try { status('Saved ' + await saveSession(x)); } catch (e) { status('Save failed: ' + e.message); } };
    li.append(sp, view, save); ul.append(li);
  }
}

loadParams();
buildParams();
showTab();
listDevice();
