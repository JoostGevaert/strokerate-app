// Session dashboard: map, accelerometer plots, a replay of the app's display
// and live tuning of the stroke detector, for one recorded session.
// Sessions come from a dropped .parquet file, the published example, or from this browser's own
// recordings when the page runs on the same site as the app.
import uPlot from './vendor/uplot/uPlot.esm.js';
import { Map as MLMap, NavigationControl, AttributionControl, setWorkerUrl } from './vendor/maplibre/maplibre-gl.js';
import { StrokeDetector, DEFAULTS } from '../js/stroke.js';
import { CatchDetector, DEFAULTS as CATCH_DEFAULTS } from '../js/stroke-catch.js';
import { StrokeDetector as OldDetector } from './stroke-v0.js';
import { clock, split, when, totals } from '../js/format.js';
import { splitSeconds } from '../js/speed.js';
import { listSessions, sessionFiles, deleteSession, download } from '../js/recorder.js';
import { fileId, keepFile, listFiles, getFile, forgetFile } from './files.js';
import { toCsv, readFiles, runDetector, replaySpeed, referenceRate, rateAt, score, matchStrokes, lastAtOrBefore, sessionStats, pieces, strokePhases, rhythm, cycleBand, strokeTrace } from './session.js';

const $ = (id) => document.getElementById(id);
// vendored as plain .js files so any static host serves them with the right type
setWorkerUrl(new URL('./vendor/maplibre/maplibre-gl-worker.js', import.meta.url).href);
const C = { fg: '#eaff00', old: '#ff8a1f', ref: '#f4f7e0', raw: '#5d6440', dim: '#9aa080', grid: '#1b1e0b', speed: '#3cc8ff', x: '#ff40c8', y: '#39ff14', z: '#3cc8ff' };

// What can be tuned, with ranges for the sliders. Help text matches stroke.js
// and stroke-catch.js.
const CATCH_PARAMS = [
  ['MIN_SWING', 'Minimum swing', 'm/s². A dip or top only counts once the signal has turned back at least this much.', 0.2, 3, 0.05],
  ['SWING_FRACTION', 'Swing fraction', '... or this × the recent top-to-bottom height, if more.', 0.1, 0.9, 0.05],
  ['SWING_HALF_LIFE', 'Height half-life', 's. How fast that height forgets a big stroke.', 0.5, 15, 0.5],
  ['MIN_GAP', 'Minimum gap', 's between catches (1.0 = 60 spm max).', 0.5, 3, 0.05],
  ['MIN_STROKE', 'Minimum stroke', 'm/s² from the catch dip up to the drive push. Lighter dips, with no drive behind them, are not strokes.', 0, 5, 0.1],
  ['MAX_DRIVE', 'Longest drive', 's from the catch dip to the push.', 0.8, 3, 0.1],
  ['RATE_STROKES', 'Rate over', 'strokes. The rate shown is the average over this many strokes.', 1, 8, 1],
  ['TAU_SMOOTH', 'Smoothing', 's, each of the two low-pass stages. Higher = calmer, later.', 0.02, 0.5, 0.01],
  ['ORIENT_VOTES', 'Direction votes', 'Strokes of evidence kept for which way is forward; it flips at half.', 2, 60, 1],
  ['TAU_BASE', 'Baseline', 's. Slow drift removed from the fore-aft signal.', 0.5, 10, 0.1],
  ['AXIS_WINDOW', 'Axis window', 'ms of data used to find the fore-aft axis.', 2000, 30000, 1000],
  ['TAU_GRAVITY', 'Gravity', 's. Time constant of the gravity estimate.', 0.2, 5, 0.1],
  ['MAX_GAP', 'Maximum gap', 's. Longer than this and the rate shows --.', 2, 15, 0.5],
];
const PEAK_PARAMS = [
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
// Two live detectors to choose from: count at the catch (new), or at the
// clearest peak, which can be the catch or the drive (PR 12).
const KINDS = {
  catch: { Det: CatchDetector, DEFAULTS: CATCH_DEFAULTS, PARAMS: CATCH_PARAMS },
  peak: { Det: StrokeDetector, DEFAULTS, PARAMS: PEAK_PARAMS },
};
const K = () => KINDS[S.kind];

// Settings this browser remembers. Never throws: where storage is blocked the
// dashboard still works, it only forgets. Strings are stored as they are.
const KEYS = { params: 'strokerate-dash-params', table: 'strokerate-dash-table', orient: 'strokerate-dash-orient', sizes: 'strokerate-dash-sizes', panels: 'strokerate-dash-panels', cycle: 'strokerate-dash-cycle' };
function stored(key, fallback) {
  let raw = null;
  try { raw = localStorage.getItem(key); } catch (e) {}
  if (raw === null) return fallback;
  let v = raw;
  try { v = JSON.parse(raw); } catch (e) {}
  return v === null || (fallback !== null && typeof v !== typeof fallback) ? fallback : v;
}
function store(key, v) { try { localStorage.setItem(key, typeof v === 'string' ? v : JSON.stringify(v)); } catch (e) {} }

// All the dashboard's state. Caches and timers stay next to the code that uses
// them: they only save work, and nothing else reads them.
const S = {
  // the open session
  sess: null,          // { motion, gps, meta, name }
  key: null,           // which session is open: its id in this browser, "example", "file:<id>" for an opened .parquet, or null
  files: null,         // what it was read from, for Save
  t0: 0, t1: 0,        // ms
  xs: null,            // motion time in s from start
  // the detectors and what they found
  kind: 'catch', saved: { catch: { ...CATCH_DEFAULTS }, peak: { ...DEFAULTS } }, linear: true,
  get params() { return this.saved[this.kind]; },
  tuned: null, old: null, cyc: null,       // the tuned detector's run and its stroke phases; the old detector's run
  base: null, baseCatch: null,             // both detectors' defaults, scored
  ref: null, catches: null,                // reference rate; catches found with hindsight
  speed: null,                             // the app's speed, split and distance, replayed (replaySpeed)
  // playback
  play: false, pace: 4, at: 0,   // playhead, ms from start
  win: 30,                       // s shown in the detail plots
  // the view
  table: 'strokes',              // raw | strokes | pieces
  ovView: null,                  // timeline zoom [from, to] s, or null for the whole session
  cycle: null, cycleAt: null,    // the stroke card: band and current stroke, and the catch it was drawn for
  sizes: stored(KEYS.sizes, {}), // dragged sizes of the session tab's panels, px: { lw, rw, dock }
  hidden: stored(KEYS.panels, {}), // hidden panels: { left, right, dock }
  plots: {},
  map: null, mapReady: false, fit: null, userMoved: false,
  appReady: false, lastCount: -1, // the embedded app: loaded, and the stroke count it last showed
};

// ---------------- loading ----------------
// #status is a small toast at the bottom of the screen: status() shows work in
// progress until the next call, toast() a result that fades out by itself.
let statusTimer = 0;
const status = (t) => { clearTimeout(statusTimer); const el = $('status'); el.classList.remove('out'); el.textContent = t || ''; };
const toast = (t, ms = 4000) => {
  status(t);
  statusTimer = setTimeout(() => { $('status').classList.add('out'); statusTimer = setTimeout(() => status(''), 400); }, ms);
};
const tick = () => new Promise((r) => setTimeout(r, 30));

// A session file downloaded from here (or from the app's old Save button): one .parquet.
// Unless it is the example, it is kept in this browser and listed with the
// recorded sessions, and gets an address (?file=…) that Back and reload return to.
async function openFile(list, opts = {}) {
  const f = [...list].find((x) => /\.parquet$/i.test(x.name));
  if (!f) { toast('That is not a session .parquet. Open one downloaded from this dashboard.'); return; }
  try {
    const n = navSeq;
    status('Reading…'); await tick();
    const { parquetSessionFiles } = await import('../js/parquet.js');
    const files = await parquetSessionFiles(f);
    if (n !== navSeq) return; // Back while this was read
    if (opts.example) { await loadFiles(files, opts); return; }
    const id = fileId(f);
    if (!(await loadFiles(files, { ...opts, key: 'file:' + id, query: '?file=' + encodeURIComponent(id) }))) return;
    const st = sessionStats(S.tuned.strokes, S.speed, S.t0, S.t1);
    keepFile(f, { startedAt: S.sess.meta.startedAt || new Date(S.t0).toISOString(), distance_m: Math.round(st.dist), sec: st.sec, strokes: st.strokes, motion: S.sess.motion.n })
      .catch((e) => console.warn('Could not keep the file in this browser', e));
  } catch (e) {
    console.error(e);
    toast('Could not open that: ' + e.message, 8000);
  }
}

// The session's tables (from a .parquet, or from this browser's own recordings).
// opts.query is what the address bar gets (?session=…, ?file=… or ?example), so a
// reload opens the same session, and the browser's Back returns to the list.
// opts.fromAddress: opened because of the address (a reload, Back), so no new history entry.
let navSeq = 0; // counts openings and returns to the list, so a slow read that was left behind stops
async function loadFiles(files, opts = {}) {
  const n = ++navSeq;
  try {
    status('Reading…'); await tick();
    const sess = await readFiles(files);
    if (n !== navSeq) return false; // Back (or another session) while this was read
    if (opts.example || sess.meta?.source === 'example' || sess.meta?.id === 'example') sess.example = true;
    S.key = opts.key || (sess.example ? 'example' : null);
    S.files = files;
    const url = location.pathname + (opts.query || '') + location.hash;
    if (opts.fromAddress) history.replaceState(null, '', url); else history.pushState(null, '', url);
    await open(sess);
    return true;
  } catch (e) {
    console.error(e);
    toast('Could not open that: ' + e.message, 8000);
    return false;
  }
}

// Back to the list of sessions (the browser's Back, from a session).
function showHome() {
  navSeq++;
  status('');
  setPlay(false);
  S.sess = null; S.key = null; S.files = null;
  if (S.map) { S.map.remove(); S.map = null; S.mapReady = false; }
  for (const id of ['dash', 'tabs', 'save', 'pick', 'stats']) $(id).hidden = true;
  $('empty').hidden = false;
  setOpenMenu(false);
  renderHome();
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
  // catches found afterwards with hindsight: the yardstick for "counts at the catch"
  S.catches = strokePhases(m, base).phases.map((p) => p.catch);
  S.base.atCatch = atCatch(base);
  const bc = runDetector(CatchDetector, m, CATCH_DEFAULTS, { linear: true });
  S.baseCatch = { ...score(bc, S.ref, S.speed.dist[S.speed.dist.length - 1]), atCatch: atCatch(bc) };
  S.tuned = runDetector(K().Det, m, S.params, { linear: S.linear });
  S.cyc = strokePhases(m, S.tuned);
  $('empty').hidden = true; $('dash').hidden = false; $('tabs').hidden = false; $('save').hidden = false; $('pick').hidden = false; $('stats').hidden = false;
  showMeta();
  buildPlots();
  buildMap();
  refreshTuned();
  seek(0);
  status('');
  requestAnimationFrame(fitPlots); // now that the legends are in, fill plots fit their cards
}

function showMeta() {
  const { meta, gps, motion, name } = S.sess;
  const start = meta.startedAt ? new Date(meta.startedAt) : new Date(S.t0);
  const el = $('meta'); el.textContent = '';
  const b = document.createElement('b');
  b.textContent = S.sess.example ? 'Example session' : when(start, { year: true }) || name;
  const sec = (S.t1 - S.t0) / 1000;
  el.append(b);
  // the technical details stay one hover away
  const hz = motion.n / sec, phone = (meta.ua || '').match(/Android [\d.]+|iPhone OS [\d_]+/);
  el.title = [motion.n.toLocaleString('en') + ' motion samples (' + hz.toFixed(0) + ' Hz)', gps.length.toLocaleString('en') + ' GPS fixes', phone ? phone[0].replace(/_/g, '.') : null].filter(Boolean).join(' · ');
}

// ---------------- detector runs ----------------
let runTimer = null;
function retune() {
  $('busy').classList.add('on');
  clearTimeout(runTimer);
  runTimer = setTimeout(() => {
    S.tuned = runDetector(K().Det, S.sess.motion, S.params, { linear: S.linear });
    S.cyc = strokePhases(S.sess.motion, S.tuned);
    refreshTuned();
    $('busy').classList.remove('on');
  }, 200);
}

// The split follows the detector's strokes (as in the app), so it is redone when they change.
function strokeSplits() {
  const { maxGap, rateStrokes } = S.tuned;
  S.speed.speed = replaySpeed(S.sess.gps, S.t0, S.t1, S.speed.stepMs, S.tuned.strokes, { maxGap, strokes: rateStrokes }).speed;
}
// Index into S.speed.speed / S.speed.dist for a session time t (ms).
const stepAt = (t) => Math.min(S.speed.speed.length - 1, Math.max(0, Math.round((t - S.t0) / S.speed.stepMs)));
// The split the app showed, in s/500 m, per second of the session (gaps where it showed -:--.-).
function splitGrid(n) {
  return Array.from({ length: n }, (_, s) => {
    const v = S.speed.speed[stepAt(S.t0 + s * 1000)];
    const sec = splitSeconds(Number.isFinite(v) ? v : null);
    return sec !== null && sec < 600 ? sec : null;
  });
}

function refreshTuned() {
  strokeSplits();
  $('lagnote').textContent = S.tuned.lag ? `, drawn ${(S.tuned.lag / 1000).toFixed(1)} s earlier to undo the smoothing's delay` : '';
  const d = S.plots.detail;
  d.setData([S.xs, nulls(S.tuned.raw), nulls(S.tuned.x), nulls(S.tuned.thrPos), nulls(S.tuned.thrNeg), d.data[5]], false);
  d.setScale('x', d.scales.x.min !== undefined ? { min: d.scales.x.min, max: d.scales.x.max } : winAround(S.at));
  const tunedGrid = rateGrid(S.tuned);
  const o = S.plots.overview, c = S.plots.compare;
  o.setData([o.data[0], tunedGrid, splitGrid(o.data[0].length)], false); o.redraw();
  c.setData([c.data[0], c.data[1], c.data[2], tunedGrid], false); c.redraw();
  drawStrokeDots();
  renderSummary();
  renderRower();
  cycleKey = null; renderCycle();
  renderDisplay();
}

// Every 500 m, with when it started (s since Start) and the median rhythm of its strokes.
function pieceRows() {
  let at = 0;
  return pieces(S.tuned.strokes, S.speed, S.t0, S.t1, 500).map((r) => {
    const pa = S.t0 + at * 1000, pb = pa + r.sec * 1000;
    const rh = rhythm(S.cyc.phases.filter((p) => p.catch >= pa && p.catch < pb));
    const row = { ...r, start: at, drive: rh.drive, recovery: rh.recovery, ratio: rh.ratio };
    at += r.sec;
    return row;
  });
}

// The rower's numbers: session summary and every 500 m, from the detector's strokes and the GPS.
function renderRower() {
  const st = sessionStats(S.tuned.strokes, S.speed, S.t0, S.t1);
  const tiles = [
    [(st.dist / 1000).toFixed(2), 'km', 'km'],
    [clock(st.sec), 'time', 'time'],
    [split(st.split), 'avg split /500m', '/500m'],
    [Number.isFinite(st.rate) ? st.rate.toFixed(1) : '–', 'avg rate spm', 'spm'],
    [st.strokes.toLocaleString('en'), 'strokes', 'strokes'],
    [Number.isFinite(st.mPerStroke) ? st.mPerStroke.toFixed(1) : '–', 'avg m/stroke', 'm/stroke'],
  ];
  // the short labels are for phones, where the six totals take two lines
  const box = $('stats'); box.textContent = '';
  for (const [v, l, short] of tiles) {
    const d = document.createElement('div'); d.className = 'stat'; d.title = l;
    const b = document.createElement('b'); b.textContent = v;
    const sp = document.createElement('span'); sp.className = 'long'; sp.textContent = l;
    const sh = document.createElement('span'); sh.className = 'short'; sh.textContent = short;
    d.append(b, sp, sh); box.append(d);
  }
  fitHeader();
  const rows = pieceRows();
  const full = rows.filter((r) => r.to - r.from >= 499);
  const best = full.length ? Math.min(...full.map((r) => r.split)) : NaN;
  const tb = $('pieces'); tb.textContent = '';
  for (const r of rows) {
    const tr = document.createElement('tr');
    tr.append(cell(`${Math.round(r.from)}–${Math.round(r.to)} m`), cell(clock(r.start + r.sec)), cell(split(r.split), r.split === best ? 'best' : ''),
      cell(fix(r.rate, 1)), cell(String(r.strokes)), cell(fix(r.mPerStroke, 1)), cell(fix(r.drive, 2)), cell(Number.isFinite(r.ratio) ? '1 : ' + r.ratio.toFixed(1) : '–'));
    tr.onclick = () => seek(r.start * 1000, true);
    tr.dataset.sec = r.sec;
    tb.append(tr);
  }
  renderStrokeTable();
  nowRow = null; rawKey = ''; renderTables();
}

// Tables, next to the map: raw sensor data around the playhead, one row per
// stroke, and every 500 m. Only the table on show is kept up to date.
let nowRow = null, rawKey = '';
function setTable(t, quiet) {
  if (!['raw', 'strokes', 'pieces'].includes(t)) return;
  S.table = t;
  for (const b of document.querySelectorAll('#tables-tabs button')) b.setAttribute('aria-pressed', String(b.dataset.t === t));
  for (const w of document.querySelectorAll('#tables-card .table-wrap')) w.hidden = w.dataset.t !== t;
  $('table-hint').hidden = t === 'raw';
  if (!quiet) store(KEYS.table, t);
  nowRow = null; rawKey = ''; renderTables();
}
const tablesShown = () => S.sess && !$('tables-card').hidden && !$('tab-session').hidden;
const cell = (t, cls) => { const c = document.createElement('td'); c.textContent = t; if (cls) c.className = cls; return c; };
const fix = (v, n) => (Number.isFinite(v) ? v.toFixed(n) : '–');

// One row per counted stroke: the rate and split the app showed with it, and
// drive and recovery from the stroke's phases where they could be told apart.
function strokeRows() {
  const run = S.tuned, P = run.strokes, ph = S.cyc.phases, rows = [];
  const at = (t) => S.speed.dist[stepAt(t)];
  const sp = (t) => S.speed.speed[stepAt(t)];
  let j = 0;
  for (let i = 0; i < P.length; i++) {
    const t = P[i];
    while (j < ph.length && ph[j].catch < t - 400) j++;
    const p = j < ph.length && Math.abs(ph[j].catch - t) <= 400 ? ph[j] : null;
    const drive = p ? (p.release - p.catch) / 1000 : NaN, rec = p && Number.isFinite(p.next) ? (p.next - p.release) / 1000 : NaN;
    const r = rateAt(run, t), v = sp(t), d = at(t);
    const prev = i && t - P[i - 1] <= run.maxGap * 1000 ? at(P[i - 1]) : NaN;
    rows.push({ n: i + 1, t, sec: (t - S.t0) / 1000, rate: r === null ? NaN : r, split: splitSeconds(Number.isFinite(v) ? v : null) ?? NaN, dist: d, mPerStroke: d - prev, drive, rec, ratio: rec / drive });
  }
  return rows;
}
function renderStrokeTable() {
  const tb = $('stroke-rows'), frag = document.createDocumentFragment();
  tb.textContent = '';
  for (const r of strokeRows()) {
    const tr = document.createElement('tr');
    tr.append(cell(String(r.n)), cell(clock(r.sec)), cell(fix(r.rate, 1)), cell(split(Number.isFinite(r.split) ? r.split : null)),
      cell(fix(r.dist, 0)), cell(fix(r.mPerStroke, 1)), cell(fix(r.drive, 2)), cell(fix(r.rec, 2)), cell(Number.isFinite(r.ratio) ? '1 : ' + r.ratio.toFixed(1) : '–'));
    tr.onclick = () => seek(r.t - S.t0, true);
    frag.append(tr);
  }
  tb.append(frag);
}

// The samples within 2.5 s of the playhead, motion and GPS rows in time order.
function renderRaw() {
  const m = S.sess.motion, g = S.sess.gps, t = S.t0 + S.at, a = t - 2500, b = t + 2500;
  const key = Math.round(t / 250);
  if (key === rawKey) return; rawKey = key;
  const rows = [];
  for (let i = Math.max(0, lastAtOrBefore(m.t, a)); i < m.n && m.t[i] <= b; i++) if (m.t[i] >= a) rows.push([m.t[i], i, null]);
  for (const f of g) if (f.t >= a && f.t <= b) rows.push([f.t, -1, f]);
  rows.sort((x, y) => x[0] - y[0]);
  const tb = $('raw-rows'), frag = document.createDocumentFragment();
  let now = null, best = Infinity;
  for (const [tt, i, f] of rows) {
    const tr = document.createElement('tr');
    const sec = (tt - S.t0) / 1000, ts = clock(Math.floor(sec)) + '.' + String(Math.floor((sec % 1) * 1000)).padStart(3, '0');
    if (f) { tr.className = 'gps'; tr.append(cell(ts), ...Array.from({ length: 6 }, () => cell('')), cell(f.lat.toFixed(6)), cell(f.lon.toFixed(6)), cell(fix(f.accuracy, 1)), cell(fix(f.speed, 2))); }
    else tr.append(cell(ts), cell(fix(m.lx[i], 2)), cell(fix(m.ly[i], 2)), cell(fix(m.lz[i], 2)), cell(fix(m.gx[i], 2)), cell(fix(m.gy[i], 2)), cell(fix(m.gz[i], 2)), cell(''), cell(''), cell(''), cell(''));
    if (Math.abs(tt - t) < best) { best = Math.abs(tt - t); now = tr; }
    frag.append(tr);
  }
  tb.textContent = ''; tb.append(frag);
  if (now) { now.classList.add('now'); scrollRowIntoView(now, true); }
}
function scrollRowIntoView(tr, centre) {
  const w = tr.closest('.table-wrap'), r = tr.getBoundingClientRect(), wr = w.getBoundingClientRect(), head = 28;
  // out of view (or asked to): bring it to the middle, so the next rows show too
  if (centre || r.top < wr.top + head || r.bottom > wr.bottom) w.scrollTop += r.top - wr.top - (wr.height - r.height) / 2;
}
// Marks the row of the stroke or 500 m at the playhead, and keeps it in view.
function renderTables() {
  if (!tablesShown()) return;
  if (S.table === 'raw') { renderRaw(); return; }
  const tb = $(S.table === 'strokes' ? 'stroke-rows' : 'pieces');
  let k = -1;
  if (S.table === 'strokes') k = lastAtOrBefore(S.tuned.strokes, S.t0 + S.at);
  else { let at = 0; for (const tr of tb.rows) { if (S.at / 1000 >= at) k++; at += +tr.dataset.sec || 0; } }
  const tr = tb.rows[k] || null;
  if (tr === nowRow) return;
  nowRow?.classList.remove('now'); nowRow = tr;
  if (tr) { tr.classList.add('now'); scrollRowIntoView(tr, false); }
}

const atCatch = (run) => (run.strokes.length ? matchStrokes(run.strokes, S.catches, 350).both / run.strokes.length : NaN);

function renderSummary() {
  const dist = S.speed.dist[S.speed.dist.length - 1];
  const rows = [
    ['These settings', C.fg, { ...score(S.tuned, S.ref, dist), atCatch: atCatch(S.tuned) }],
    ['At the catch, defaults', '#b5c900', S.baseCatch],
    ['At the peak (PR 12)', '#7d8a00', S.base],
    ['Old detector', C.old, { ...score(S.old, S.ref, dist), atCatch: atCatch(S.old) }],
  ];
  const tb = $('sum'); tb.textContent = '';
  for (const [name, col, s] of rows) {
    const tr = document.createElement('tr');
    const first = cell(name);
    const sw = document.createElement('i'); sw.className = 'sw'; sw.style.background = col; first.prepend(sw);
    tr.append(first, cell(s.strokes.toLocaleString('en')), cell(s.mPerStroke.toFixed(1)), cell(Math.round(s.within * 100) + '%'), cell(Math.round(s.atCatch * 100) + '%'));
    tb.append(tr);
  }
  const ph = S.sess.meta;
  if (ph.strokes !== undefined) {
    const tr = document.createElement('tr');
    tr.append(cell('On the phone'), cell(ph.strokes.toLocaleString('en')), cell(ph.distance_m ? (ph.distance_m / ph.strokes).toFixed(1) : '–'), cell(''), cell(''));
    tb.append(tr);
  }
}

// ---------------- plots ----------------
const nulls = (a) => Array.from(a, (v) => (Number.isFinite(v) ? v : null));
const fmtT = (s) => (s === null || s === undefined ? '' : clock(s));
const axis = (extra = {}) => Object.assign({ stroke: C.dim, grid: { stroke: C.grid, width: 1 }, ticks: { stroke: C.grid, width: 1 }, font: '11px Barlow, system-ui' }, extra);
// Legend values with a fixed width, so they don't jump around under the mouse.
const accVal = (u, v) => (v === null || v === undefined || !Number.isFinite(v) ? '   –  ' : (v < 0 ? '−' : '+') + Math.abs(v).toFixed(2));
const timeVal = (u, v) => (v === null || v === undefined ? '' : clock(v) + '.' + String(Math.floor((v % 1) * 100)).padStart(2, '0'));
// Time ticks on round steps from the start (1, 2, 5, 10 s ... 1, 2, 5, 10 min),
// at least ~80 px apart, so labels read 5:00, 10:00 and never repeat.
const STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
// Acceleration plots keep 0 m/s² in the vertical middle.
const zeroMid = (u, lo, hi) => { const a = Math.max(Math.abs(lo || 0), Math.abs(hi || 0)) * 1.05 || 1; return [-a, a]; };
const xAxis = () => axis({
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
const winAround = (atMs) => {
  const c = atMs / 1000, h = S.win / 2;
  return { min: c - h, max: c + h };
};

// Rate the app would show, every second.
function rateGrid(run) {
  const n = Math.floor((S.t1 - S.t0) / 1000) + 1;
  return Array.from({ length: n }, (_, i) => rateAt(run, S.t0 + i * 1000));
}

function width(el) { return Math.max(120, el.clientWidth); }
// Plot heights follow the width, so phones get shorter plots.
const H = { overview: [220, 0.25, 280], cycle: [190, 0.25, 240], detail: [200, 0.3, 320], raw: [150, 0.2, 220] };
function height(kind, w) { const [lo, k, hi] = H[kind]; return Math.round(Math.min(hi, Math.max(lo, w * k))); }
// On a desktop-sized window the page doesn't scroll: plots in a [data-fill] card take the height
// their card has left (less uPlot's legend under the plot). Elsewhere the height follows the width.
const FILL = matchMedia('(min-width: 901px) and (min-height: 560px)');
function plotHeight(el, kind) {
  if (!FILL.matches || !el.closest('[data-fill]')) return height(kind, width(el));
  const legend = el.querySelector('.u-legend');
  return Math.max(80, el.clientHeight - (legend ? legend.offsetHeight : 0));
}

function playheadHook(u) {
  const x = u.valToPos(S.at / 1000, 'x', true);
  if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) return;
  const c = u.ctx;
  c.save(); c.strokeStyle = '#ffffff'; c.lineWidth = 1.5 * devicePixelRatio;
  c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke(); c.restore();
}

// Click to jump; press and drag to scrub. A drag on a plot that zooms (detail) still zooms.
function clickToSeek(u, scrub = false) {
  let down = null, dragging = false, raf = 0, last = null;
  const at = (e) => u.posToVal(e.clientX - u.over.getBoundingClientRect().left, 'x');
  const go = (e) => { if (u.pinching) return; const v = at(e); if (Number.isFinite(v)) seek(Math.max(0, v) * 1000, true); };
  u.over.addEventListener('pointerdown', (e) => {
    down = e.clientX; dragging = false;
    if (scrub) { u.over.setPointerCapture(e.pointerId); go(e); }
  });
  u.over.addEventListener('pointermove', (e) => {
    if (!scrub || down === null) return;
    dragging = true;
    last = e;
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; go(last); }); // one seek per frame
  });
  u.over.addEventListener('pointerup', (e) => {
    if (down !== null && !dragging && Math.abs(e.clientX - down) < 6) go(e);
    down = null; dragging = false;
  });
  u.over.addEventListener('pointercancel', () => { down = null; dragging = false; });
  if (scrub) u.over.style.cursor = 'ew-resize';
}

// Horizontal zoom on the stroke rate and split plot (S.ovView = [from, to] s, or
// null for the whole session). Ctrl + scroll zooms around the pointer (a touchpad
// pinch arrives as Ctrl + scroll too), two fingers pinch on a touch screen,
// Shift + scroll or a sideways scroll pans. Double-click or "Whole session" resets.
const MIN_VIEW = 30; // s
function setOvView(v, end) {
  if (v) {
    let [a, b] = v; const w = Math.min(end, Math.max(MIN_VIEW, b - a));
    if (w >= end) v = null;
    else { a = Math.max(0, Math.min(end - w, a)); v = [a, a + w]; }
  }
  S.ovView = v;
  $('ov-reset').hidden = !v;
  S.plots.overview.setScale('x', v ? { min: v[0], max: v[1] } : { min: 0, max: end });
}
function zoomable(u, end) {
  const view = () => S.ovView || [0, end];
  const xAt = (clientX) => u.posToVal(clientX - u.over.getBoundingClientRect().left, 'x');
  const zoomAt = (x, f) => { const [a, b] = view(); setOvView([x - (x - a) * f, x + (b - x) * f], end); };
  const pan = (ds) => { const [a, b] = view(); if (S.ovView) setOvView([a + ds, b + ds], end); };
  u.over.addEventListener('wheel', (e) => {
    const px = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoomAt(xAt(e.clientX), Math.exp(e.deltaY * px * 0.002));
    } else if (S.ovView && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
      e.preventDefault();
      const [a, b] = view(), d = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      pan(d * px * (b - a) / u.over.clientWidth);
    }
  }, { passive: false });
  // two-finger pinch (and pan) on touch screens
  const pts = new Map(); let pinch = null;
  u.over.style.touchAction = 'pan-y';
  u.over.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    pts.set(e.pointerId, e.clientX);
    if (pts.size === 2) {
      const [x1, x2] = [...pts.values()];
      u.pinching = true;
      pinch = { d: Math.max(20, Math.abs(x2 - x1)), x: xAt((x1 + x2) / 2), view: view() };
    }
  });
  u.over.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, e.clientX);
    if (!pinch || pts.size !== 2) return;
    const [x1, x2] = [...pts.values()];
    const f = pinch.d / Math.max(20, Math.abs(x2 - x1));
    const [a, b] = pinch.view, w = (b - a) * f;
    // keep the point between the fingers under the fingers
    const r = u.over.getBoundingClientRect(), frac = ((x1 + x2) / 2 - r.left) / r.width;
    setOvView([pinch.x - frac * w, pinch.x - frac * w + w], end);
  });
  const up = (e) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = null; if (!pts.size) u.pinching = false; };
  u.over.addEventListener('pointerup', up);
  u.over.addEventListener('pointercancel', up);
  u.over.addEventListener('dblclick', () => setOvView(null, end));
  $('ov-reset').onclick = () => setOvView(null, end);
}
// While playing, a zoomed view moves along so the playhead stays in sight.
function followOverview() {
  const v = S.ovView; if (!v) return;
  const t = S.at / 1000, w = v[1] - v[0];
  if (t < v[0] || t > v[1]) setOvView([t - w * 0.1, t + w * 0.9], S.plots.overview.data[0].length - 1);
}

// Stroke rate and split under the timeline, by their axes: at the mouse while it is over
// the plot, else at the playhead.
function ovReadout() {
  const u = S.plots.overview; if (!u) return;
  const hover = u.cursor.idx !== null && u.cursor.idx !== undefined && u.cursor.left >= 0;
  const i = hover ? u.cursor.idx : Math.min(u.data[0].length - 1, Math.round(S.at / 1000));
  const r = u.data[1][i], sp = u.data[2][i];
  $('ov-rate').textContent = Number.isFinite(r) ? String(Math.round(r)) : '--';
  $('ov-split').textContent = split(Number.isFinite(sp) ? sp : null);
}
// Click an entry to hide or show its line, like a legend.
for (const [id, i] of [['ov-k-rate', 1], ['ov-k-split', 2]]) $(id).addEventListener('click', () => {
  const u = S.plots.overview; if (!u) return;
  const show = !u.series[i].show;
  u.setSeries(i, { show });
  $(id).setAttribute('aria-pressed', String(show));
});

function buildPlots() {
  for (const p of Object.values(S.plots)) p.destroy();
  S.plots = {};

  // per-second grids for the whole-session plots
  const n = Math.floor((S.t1 - S.t0) / 1000) + 1;
  const sec = Array.from({ length: n }, (_, i) => i);
  const refGrid = sec.map((s) => {
    const t = S.t0 + s * 1000;
    const k = lastAtOrBefore(S.ref.t, t + 2500);
    return k >= 0 && Number.isFinite(S.ref.spm[k]) && Math.abs(S.ref.t[k] - t) <= 2500 ? S.ref.spm[k] : null;
  });
  const tunedGrid = rateGrid(S.tuned);
  // the split axis: fewer labels on a short plot, so they never run into each other
  const splitAxis = axis({ scale: 'split', side: 1, grid: { show: false }, size: 52, label: '/500m', labelSize: 18, splits: (u) => { const h = u.bbox.height / devicePixelRatio; return h >= 110 ? [90, 120, 150, 180, 210] : h >= 55 ? [90, 150, 210] : [150]; }, values: (u, v) => v.map((x) => split(x).replace(/\.\d$/, '')) });

  // Session tab: what you rowed, stroke rate and split over the whole session
  const ov = $('overview');
  S.plots.overview = new uPlot({
    width: width(ov), height: plotHeight(ov, 'overview'),
    legend: { show: false }, // the readout under the plot names the lines (ovReadout)
    cursor: { drag: { x: false, y: false }, points: { size: 8 } }, // dots on the lines under the mouse
    scales: { x: { time: false, range: () => S.ovView || [0, n - 1] }, y: { range: [10, 45] }, split: { range: [90, 210], dir: -1 } },
    series: [
      {},
      { label: 'Stroke rate (spm, left)', stroke: C.fg, width: 1.25 },
      { label: 'Split (/500m, right)', stroke: C.speed, width: 1, scale: 'split' },
    ],
    axes: [xAxis(), axis({ label: 'spm', labelSize: 18, size: 44 }), splitAxis],
    hooks: { draw: [playheadHook], setCursor: [() => ovReadout()] },
  }, [sec, tunedGrid, splitGrid(n)], ov);
  S.ovView = null; $('ov-reset').hidden = true;
  clickToSeek(S.plots.overview, true);
  zoomable(S.plots.overview, n - 1);

  // Session tab: the average stroke around the playhead
  const cy = $('cycle');
  S.plots.cycle = new uPlot({
    width: width(cy), height: plotHeight(cy, 'cycle'),
    padding: [null, 8, null, null], // no room kept on the right for a tick label at the very end
    legend: { show: false },
    cursor: { show: false },
    scales: { x: { time: false }, y: { range: (u, lo, hi) => { const a = Math.max(2, Math.ceil(Math.max(-lo, hi))); return [-a, a]; } } },
    series: [{}, { stroke: 'rgba(244,247,224,.35)', width: 1 }, { stroke: 'rgba(244,247,224,.35)', width: 1 }, { stroke: C.fg, width: 2.5 }],
    bands: [{ series: [1, 2], fill: 'rgba(244,247,224,.13)' }],
    axes: [axis({ size: 30, ticks: { stroke: C.grid, width: 1, size: 6 }, gap: 4, values: (u, v) => v.map((x) => x.toFixed(1) + ' s') }), axis({ size: 30 })], // the quantity and unit are in the card's caption
    hooks: { drawAxes: [drawCycleBands] },
  }, [[0], [null], [null], [null]], cy);
  cycleKey = null;

  // Stroke detection tab: the detectors' rate against an independent reference
  const cm = $('compare');
  S.plots.compare = new uPlot({
    width: width(cm), height: plotHeight(cm, 'overview'),
    legend: { live: false },
    cursor: { drag: { x: false, y: false }, points: { show: false } },
    scales: { x: { time: false, range: () => [0, n - 1] }, y: { range: [10, 45] } },
    series: [
      {},
      { label: 'Old detector (before PR 12)', stroke: C.old, width: 1, alpha: 0.35 },
      { label: 'Reference (offline, 20 s windows)', stroke: C.ref, width: 1.5, dash: [4, 3] },
      { label: 'Detector with these settings', stroke: C.fg, width: 1.25 },
    ],
    axes: [xAxis(), axis({ label: 'spm', labelSize: 18, size: 44 })],
    hooks: {
      draw: [(u) => {
        // the window shown below, shaded
        const d = S.plots.detail;
        if (d && d.scales.x.min !== undefined) {
          const a = u.valToPos(d.scales.x.min, 'x', true), b = u.valToPos(d.scales.x.max, 'x', true);
          u.ctx.save(); u.ctx.fillStyle = 'rgba(234,255,0,0.10)';
          u.ctx.fillRect(a, u.bbox.top, Math.max(2, b - a), u.bbox.height); u.ctx.restore();
        }
        playheadHook(u);
      }],
    },
  }, [sec, rateGrid(S.old), refGrid, tunedGrid], cm);
  clickToSeek(S.plots.compare, true);

  // detail: fore-aft signal, thresholds, strokes
  const det = $('detail');
  const old = nulls(S.old.x);
  S.plots.detail = new uPlot({
    width: width(det), height: plotHeight(det, 'detail'),
    cursor: { sync: { key: 'detail' }, drag: { x: true, y: false } },
    scales: { x: { time: false }, y: { range: zeroMid } },
    legend: { live: true },
    series: [
      { label: 'time', value: timeVal },
      { value: accVal, label: 'raw', stroke: C.raw, width: 1, show: true },
      { value: accVal, label: 'smoothed', stroke: C.fg, width: 2 },
      { value: accVal, label: 'threshold +', stroke: 'rgba(234,255,0,.55)', width: 1, dash: [5, 4] },
      { value: accVal, label: 'threshold −', stroke: 'rgba(234,255,0,.55)', width: 1, dash: [5, 4] },
      { value: accVal, label: 'old signal', stroke: C.old, width: 1, show: false },
    ],
    axes: [xAxis(), axis({ label: 'm/s²', labelSize: 18, size: 44 })],
    hooks: {
      drawAxes: [drawPhases],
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
    width: width(rp), height: plotHeight(rp, 'raw'),
    cursor: { sync: { key: 'detail' }, drag: { x: false, y: false } },
    scales: { x: { time: false }, y: lin ? { range: zeroMid } : {} },
    series: [
      { label: 'time', value: timeVal },
      { value: accVal, label: lin ? 'x' : 'x (with gravity)', stroke: C.x, width: 1 },
      { value: accVal, label: lin ? 'y' : 'y (with gravity)', stroke: C.y, width: 1 },
      { value: accVal, label: lin ? 'z' : 'z (with gravity)', stroke: C.z, width: 1 },
    ],
    axes: [xAxis(), axis({ label: 'm/s²', labelSize: 18, size: 44 })],
    hooks: { draw: [playheadHook] },
  }, [S.xs, nulls(lin ? m.lx : m.gx), nulls(lin ? m.ly : m.gy), nulls(lin ? m.lz : m.gz)], rp);
  clickToSeek(S.plots.raw);
}

// Tuned strokes as dots on the smoothed signal, old strokes as ticks at the bottom.
// Drive (catch to release) as a band under the lines, with catch and release marked.
function drawPhases(u) {
  if (!S.cyc) return;
  const { min, max } = u.scales.x, c = u.ctx, dpr = devicePixelRatio, top = u.bbox.top, h = u.bbox.height;
  const labels = (u.bbox.width / dpr) / (max - min) > 70; // room for words: under ~15 s in view
  c.save(); c.beginPath(); c.rect(u.bbox.left, top, u.bbox.width, h); c.clip();
  c.font = `${10 * dpr}px Barlow, system-ui`; c.textBaseline = 'bottom';
  const yl = top + h - 18 * dpr, yw = top + h - 30 * dpr; // words low down, clear of the rate labels
  for (const p of S.cyc.phases) {
    const a = (p.catch - S.t0) / 1000, b = (p.release - S.t0) / 1000;
    if (b < min || a > max) continue;
    const xa = u.valToPos(a, 'x', true), xb = u.valToPos(b, 'x', true);
    c.fillStyle = 'rgba(60,200,255,.13)'; c.fillRect(xa, top, xb - xa, h);
    c.fillStyle = '#3cc8ff'; c.fillRect(xa - 0.75 * dpr, top, 1.5 * dpr, h);
    c.fillStyle = 'rgba(60,200,255,.5)'; c.fillRect(xb - 0.5 * dpr, top, dpr, h);
    if (labels) {
      c.fillStyle = '#3cc8ff'; c.textAlign = 'left'; c.fillText('catch', xa + 3 * dpr, yl);
      c.textAlign = 'center'; c.fillText('drive', (xa + xb) / 2, yw);
      c.fillStyle = 'rgba(60,200,255,.8)'; c.textAlign = 'left'; c.fillText('release', xb + 3 * dpr, yl);
      if (Number.isFinite(p.next)) { const xn = u.valToPos((p.next - S.t0) / 1000, 'x', true); c.fillStyle = 'rgba(154,160,128,.9)'; c.textAlign = 'center'; c.fillText('recovery', (xb + xn) / 2, yw); }
    }
  }
  c.restore();
}

// The stroke at the playhead (yellow), only when the detector counted one there,
// against a band of the 20 strokes around it (10th to 90th percentile, each
// stretched to their median length). Drive shading and the numbers: the band's.
let cycleKey = null;
function renderCycle() {
  if (!S.cyc || !S.plots.cycle) return;
  const ph = S.cyc.phases, t = S.t0 + S.at;
  // the stroke under the playhead: catch at or before it, next catch after it
  let k = 0; while (k < ph.length - 1 && ph[k + 1].catch <= t) k++;
  const cur = ph.length && ph[k].catch <= t && Number.isFinite(ph[k].next) && t < ph[k].next ? ph[k] : null;
  const lo = Math.max(0, k - 10), hi = Math.min(ph.length, lo + 21);
  const key = lo + ':' + hi + ':' + (cur ? k : -1);
  const u = S.plots.cycle;
  if (key !== cycleKey) {
    cycleKey = key;
    const sel = ph.slice(lo, hi).filter((p) => p !== cur && Math.abs(p.catch - t) < 90000);
    const r = rhythm(sel);
    const first = cycleBand(S.cyc, sel, [0]);
    const dur = cur ? (cur.next - cur.catch) / 1000 : 0;
    // the axis ends at the next catch: this stroke's when there is one, else the band's typical one
    const X = (cur ? dur : first ? first.T : 0) || 1, N = 160;
    const xs = Array.from({ length: N }, (_, j) => X * j / (N - 1));
    const band = first ? cycleBand(S.cyc, sel, xs) : null;
    S.cycle = band && { T: band.T, release: band.release, cur: cur && { T: dur, release: (cur.release - cur.catch) / 1000 } };
    if (!band && !cur) { u.setData([[0], [null], [null], [null]]); $('rhythm').textContent = 'No rowing around here.'; S.cycleAt = null; return; }
    u.setData([xs, band ? band.hi : xs.map(() => null), band ? band.lo : xs.map(() => null), cur ? strokeTrace(S.cyc, cur, xs) : xs.map(() => null)], false);
    u.setScale('x', { min: 0, max: X });
    const f = (v) => (Number.isFinite(v) ? v.toFixed(2) + ' s' : '–');
    $('rhythm').textContent = '';
    // metres per stroke: GPS distance from catch to next catch, median over the same strokes
    const dAt = (t) => S.speed.dist[stepAt(t)];
    const per = sel.filter((p) => Number.isFinite(p.next)).map((p) => dAt(p.next) - dAt(p.catch)).filter((d) => Number.isFinite(d) && d > 0).sort((a, b) => a - b);
    const mps = per.length ? per[per.length >> 1] : NaN;
    for (const [v, l] of [[Number.isFinite(mps) ? mps.toFixed(1) : '–', 'm/stroke'], [Number.isFinite(r.ratio) ? '1 : ' + r.ratio.toFixed(1) : '–', 'drive : recovery'], [f(r.drive), 'drive'], [band && Number.isFinite(band.T) ? (60 / band.T).toFixed(1) : '–', 'rate spm']]) {
      const d = document.createElement('div'); d.className = 'stat';
      const b = document.createElement('b'); b.textContent = v;
      const sp = document.createElement('span'); sp.textContent = l;
      d.append(b, sp); $('rhythm').append(d);
    }
  }
  // where the playhead is in this stroke
  const at = cur ? (t - cur.catch) / 1000 : null;
  if (at !== S.cycleAt) { S.cycleAt = at; u.redraw(false, false); }
}

function drawCycleBands(u) {
  if (!S.cycle) return;
  const p = S.cycle.cur || S.cycle; // the stroke at the playhead, else the band's typical stroke
  const c = u.ctx, dpr = devicePixelRatio, top = u.bbox.top, h = u.bbox.height;
  const x0 = u.valToPos(0, 'x', true), xr = u.valToPos(p.release, 'x', true), x1 = u.valToPos(p.T, 'x', true);
  c.save();
  c.fillStyle = 'rgba(60,200,255,.13)'; c.fillRect(x0, top, xr - x0, h);
  c.fillStyle = '#3cc8ff'; c.fillRect(x0, top, 1.5 * dpr, h); c.fillRect(x1 - 1.5 * dpr, top, 1.5 * dpr, h);
  c.fillStyle = 'rgba(60,200,255,.6)'; c.fillRect(xr - 0.5 * dpr, top, dpr, h);
  if (Number.isFinite(S.cycleAt)) { // the playhead
    const xp = u.valToPos(S.cycleAt, 'x', true);
    c.strokeStyle = '#f4f7e0'; c.lineWidth = dpr; c.setLineDash([3 * dpr, 3 * dpr]);
    c.beginPath(); c.moveTo(xp, top); c.lineTo(xp, top + h); c.stroke(); c.setLineDash([]);
  }
  c.font = `600 ${11 * dpr}px Barlow, system-ui`; c.textBaseline = 'middle';
  const label = (t, x, y, align, color) => { c.fillStyle = color; c.textAlign = align; c.fillText(t, x, y); };
  const blue = '#3cc8ff', y1 = top + 10 * dpr, y2 = top + 24 * dpr, yb = top + h - 10 * dpr;
  label('CATCH', x0 + 5 * dpr, y1, 'left', blue);
  label('RELEASE', xr + 5 * dpr, y1, 'left', blue);
  label('NEXT', x1 - 5 * dpr, y1, 'right', blue); label('CATCH', x1 - 5 * dpr, y2, 'right', blue);
  label('DRIVE', (x0 + xr) / 2, yb, 'center', blue);
  label('RECOVERY', (xr + x1) / 2, yb, 'center', '#9aa080');
  c.restore();
}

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
// Vector tiles from OpenFreeMap: free, no account or key. Where they can't be
// reached (offline, or a page that blocks other sites) the track is drawn on
// a plain background instead.
const STYLE_URL = 'https://tiles.openfreemap.org/styles/dark';
const BLANK = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#16180c' } }] };
// Viridis from 0.3 to 1: perceptually uniform, lightness rising with the value,
// readable for color-blind people, and its dark end still shows on a dark map.
const VIRIDIS = ['#355f8d', '#21918c', '#44bf70', '#a0da39', '#fde725'];
const RAMPS = {
  rate: { key: 'rate', stops: [16, VIRIDIS[0], 20, VIRIDIS[1], 24, VIRIDIS[2], 28, VIRIDIS[3], 32, VIRIDIS[4]], label: (v) => v + ' spm' },
  speed: { key: 'speed', stops: [2.5, VIRIDIS[0], 3, VIRIDIS[1], 3.5, VIRIDIS[2], 4, VIRIDIS[3], 4.5, VIRIDIS[4]], label: (v) => split(500 / v).replace(/\.\d$/, '') },
};

async function mapStyle() {
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 4000);
    const res = await fetch(STYLE_URL, { signal: ctl.signal });
    clearTimeout(timer);
    if (res.ok) return await res.json();
  } catch (e) {}
  return BLANK;
}

async function buildMap() {
  if (S.map) { S.map.remove(); S.map = null; }
  S.mapReady = false;
  const sess = S.sess, fixes = sess.gps;
  const good = fixes.filter((f) => f.accuracy === null || f.accuracy <= 25);
  const pts = good.length ? good : fixes;
  const style = await mapStyle();
  if (S.sess !== sess) return; // another session was opened, or the list, while the style loaded
  const map = S.map = new MLMap({ container: 'map', style, center: pts.length ? [pts[0].lon, pts[0].lat] : [5, 52], zoom: pts.length ? 13 : 6, attributionControl: false });
  map.addControl(new NavigationControl({ showCompass: false }), 'top-right');
  // OpenStreetMap's credit comes with the style itself (not repeated here). Compact: it shows
  // when the map opens and folds into the (i) once the map is touched, as OSM's guidelines allow.
  map.addControl(new AttributionControl({ compact: true, customAttribution: style === BLANK ? 'No background map here' : undefined }));
  if (!pts.length) return;
  let w = Infinity, so = Infinity, e = -Infinity, n = -Infinity;
  for (const f of pts) { w = Math.min(w, f.lon); e = Math.max(e, f.lon); so = Math.min(so, f.lat); n = Math.max(n, f.lat); }
  S.fit = () => { if (!S.userMoved) map.fitBounds([[w, so], [e, n]], { padding: 30, animate: false }); };
  S.userMoved = false;
  S.fit();
  // until the map is moved by hand, keep the whole track in view when the card resizes
  map.on('movestart', (ev) => { if (ev.originalEvent) S.userMoved = true; });
  map.on('load', () => {
    if (S.map !== map) return;
    map.addSource('track', { type: 'geojson', data: trackData(), tolerance: 0 }); // short segments would be simplified away when zoomed out
    map.addSource('strokes', { type: 'geojson', data: strokeData() });
    map.addSource('head', { type: 'geojson', data: headData() });
    map.addLayer({ id: 'track-casing', type: 'line', source: 'track', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#000', 'line-width': 7, 'line-opacity': 0.6 } });
    map.addLayer({ id: 'track', type: 'line', source: 'track', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': trackColor(), 'line-width': 4 } });
    map.addLayer({ id: 'strokes', type: 'circle', source: 'strokes', minzoom: 15, paint: { 'circle-radius': 2, 'circle-color': '#000', 'circle-opacity': 0.7 } });
    map.addLayer({ id: 'head', type: 'circle', source: 'head', paint: { 'circle-radius': 7, 'circle-color': '#fff', 'circle-stroke-color': '#000', 'circle-stroke-width': 2 } });
    map.on('click', 'track', (ev) => {
      let best = null, bd = Infinity;
      for (const f of pts) {
        const d = (f.lat - ev.lngLat.lat) ** 2 + (f.lon - ev.lngLat.lng) ** 2;
        if (d < bd) { bd = d; best = f; }
      }
      if (best) seek(best.t - S.t0, true);
    });
    map.on('mouseenter', 'track', () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', 'track', () => { map.getCanvas().style.cursor = ''; });
    S.mapReady = true;
    renderKey();
    renderDisplay();
  });
}

// The track as short segments, each with the rate and speed the app showed there.
function trackData() {
  const f = S.sess.gps.filter((x) => x.accuracy === null || x.accuracy <= 25);
  const features = [];
  for (let i = 1; i < f.length; i++) {
    if (f[i].t - f[i - 1].t > 5000) continue;
    const t = (f[i].t + f[i - 1].t) / 2;
    const r = rateAt(S.tuned, t);
    const v = S.speed.speed[stepAt(t)];
    features.push({ type: 'Feature', properties: { rate: r === null ? -1 : r, speed: Number.isFinite(v) ? v : -1, t }, geometry: { type: 'LineString', coordinates: [[f[i - 1].lon, f[i - 1].lat], [f[i].lon, f[i].lat]] } });
  }
  return { type: 'FeatureCollection', features };
}
function strokeData() {
  const features = [];
  for (const t of S.tuned.strokes) {
    const p = posAt(t);
    if (p) features.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p[1], p[0]] } });
  }
  return { type: 'FeatureCollection', features };
}
function headData() {
  const p = posAt(S.t0 + S.at);
  return { type: 'FeatureCollection', features: p ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p[1], p[0]] } }] : [] };
}
function trackColor() {
  const ramp = RAMPS[$('color-by').value] || RAMPS.speed;
  return ['case', ['<', ['get', ramp.key], 0], '#666666', ['interpolate-lab', ['linear'], ['get', ramp.key], ...ramp.stops]];
}
function renderKey() {
  const ramp = RAMPS[$('color-by').value] || RAMPS.speed;
  const st = ramp.stops;
  $('key-ramp').style.background = `linear-gradient(90deg in oklab, ${st.filter((_, i) => i % 2).join(', ')})`;
  $('key-lo').textContent = ramp.label(st[0]);
  $('key-hi').textContent = ramp.label(st[st.length - 2]);
  fitKey(); // its width changed
}
$('color-by').addEventListener('change', () => {
  renderKey();
  if (S.mapReady) S.map.setPaintProperty('track', 'line-color', trackColor());
});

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
  if (!S.mapReady) return;
  S.map.getSource('strokes').setData(strokeData());
  S.map.getSource('track').setData(trackData());
}

// ---------------- playhead ----------------
function seek(ms, fromClick) {
  S.at = Math.max(0, Math.min(S.t1 - S.t0, ms));
  follow(fromClick);
}

function follow(fromClick) {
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

// ---------------- the app, embedded ----------------
// The real app page in replay mode: it shows what we send it, in any of its
// layouts and colors. Same site, so messages go to and come from that frame only.
const PHONE = { portrait: [390, 844], landscape: [844, 390] };
const appWin = () => $('appframe').contentWindow;
function sizeFrame() {
  const f = $('frame'), [w, h] = PHONE[f.dataset.orient] || PHONE.portrait;
  // One-screen session tab: the phone takes the height its card has left under the card's title.
  const card = f.closest('.c-display');
  if (FILL.matches && card.closest('#tab-session')) {
    const pad = parseFloat(getComputedStyle(card).paddingBottom) + parseFloat(getComputedStyle(card).borderBottomWidth);
    const room = card.getBoundingClientRect().bottom - pad - f.getBoundingClientRect().top - 6; // 6: the frame's borders
    // once the app column has been given a width, the phone also fits that width
    const cs = getComputedStyle(card), across = $('tab-session').style.getPropertyValue('--rw')
      ? card.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - 6 : Infinity;
    const fw = Math.max(120, Math.min(across, f.dataset.orient === 'landscape' ? Math.min(innerWidth * 0.44, room * w / h) : room * w / h)) + 6;
    if (Math.abs(parseFloat(f.style.width || 0) - fw) > 0.5) f.style.width = fw + 'px';
  } else if (f.style.width) f.style.width = '';
  const k = f.clientWidth / w;
  // the corners scale with the phone, like a real one (about 9% of its short side)
  f.style.borderRadius = Math.max(8, Math.round(Math.min(w, h) * k * 0.09)) + 'px';
  Object.assign($('appframe').style, { width: w + 'px', height: h + 'px', transform: `scale(${k})` });
}
new ResizeObserver(sizeFrame).observe($('frame'));
new ResizeObserver(sizeFrame).observe(document.querySelector('.c-display'));
FILL.addEventListener('change', sizeFrame);
// The app says when it's ready; if it loaded before this script ran, its load event tells us instead.
const onAppLoad = () => {
  S.appReady = true; S.lastCount = -1;
  renderDisplay();
};
$('appframe').addEventListener('load', onAppLoad);
try { if ($('appframe').contentDocument?.readyState === 'complete' && $('appframe').contentWindow.location.search.includes('replay')) onAppLoad(); } catch (e) {}
window.addEventListener('message', (e) => {
  if (e.source !== appWin() || !e.data) return;
  if (e.data.type === 'strokerate-ready') onAppLoad();
});
// Rotate the phone: portrait or landscape, remembered.
function setOrient(o) {
  $('frame').dataset.orient = o;
  store(KEYS.orient, o);
  sizeFrame();
}
$('rotate').addEventListener('click', () => setOrient($('frame').dataset.orient === 'portrait' ? 'landscape' : 'portrait'));
{ const o = stored(KEYS.orient, null); if (PHONE[o]) $('frame').dataset.orient = o; }

// the session time sits centred under the slider's dot, kept inside the slider's ends;
// placed again whenever the slider changes width (panel resized)
function placeClock() {
  if (!S.sess) return;
  const ck = $('clock'), w = ck.parentElement.clientWidth, cw = ck.offsetWidth;
  const x = 8 + Math.min(1, S.at / Math.max(1, S.t1 - S.t0)) * (w - 16); // the dot's centre (16 px thumb)
  ck.style.left = Math.max(0, Math.min(w - cw, x - cw / 2)) + 'px';
}
new ResizeObserver(placeClock).observe(document.querySelector('.scrub'));

function renderDisplay() {
  if (!S.sess) return;
  renderTables();
  ovReadout();
  const t = S.t0 + S.at;
  $('clock').textContent = clock(S.at / 1000);
  placeClock();
  const count = lastAtOrBefore(S.tuned.strokes, t) + 1;
  const k = stepAt(S.t0 + S.at);
  const v = Number.isFinite(S.speed.speed[k]) ? S.speed.speed[k] : null;
  if (S.appReady) {
    appWin().postMessage({
      type: 'strokerate-replay', elapsed: S.at / 1000, rate: rateAt(S.tuned, t), speed: v,
      dist: S.speed.dist[k], strokes: count, catch: S.play && count === S.lastCount + 1,
    }, '*');
  }
  S.lastCount = count;
  if (S.mapReady) {
    const hd = headData();
    S.map.getSource('head').setData(hd);
    const c = hd.features[0]?.geometry.coordinates;
    if (c && S.play && !$('tab-session').hidden && !S.map.getBounds().contains(c)) S.map.panTo(c, { animate: false });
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
function loadParams() {
  let saved = stored(KEYS.params, null);
  if (!saved || typeof saved !== 'object') return;
  // before the catch detector, the peak detector's values were saved flat
  if (!saved.catch && !saved.peak) saved = { peak: saved, linear: saved.linear };
  for (const kind of Object.keys(KINDS)) {
    const from = saved[kind];
    if (!from || typeof from !== 'object') continue;
    for (const [key, , , min, max] of KINDS[kind].PARAMS) {
      const v = from[key];
      if (typeof v === 'number' && v >= min && v <= max) S.saved[kind][key] = v;
    }
  }
  if (saved.kind in KINDS) S.kind = saved.kind;
  if (saved.linear === false) S.linear = false;
}
function saveParams() {
  store(KEYS.params, { kind: S.kind, catch: S.saved.catch, peak: S.saved.peak, linear: S.linear });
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
  if (disp.parentElement !== aside) { S.appReady = false; aside.prepend(disp); } // moving the frame reloads the app
  // playback sits in the session tab's dock; elsewhere it goes under the display
  const home = $('tab-' + name).querySelector('.player-home') || disp;
  if ($('player').parentElement !== home) home.append($('player'));
  if (S.sess) requestAnimationFrame(() => follow());
}
window.addEventListener('hashchange', showTab);

function buildParams() {
  const box = $('params'); box.textContent = '';
  const { PARAMS, DEFAULTS } = K();
  for (const b of document.querySelectorAll('#kind button')) b.setAttribute('aria-pressed', String(b.dataset.kind === S.kind));
  $('kind-help').textContent = S.kind === 'catch'
    ? 'Counts every stroke at the catch: the sharp dip when the boat brakes as you reach full slide. Which way is forward comes from the timing (the dip is followed quickly by the push of the drive), and stays put.'
    : 'Counts a stroke at the clearest peak of the fore-aft signal. That can be the catch or the push of the drive, and it switches between the two when the other gets clearer.';
  for (const [key, label, help, min, max, step] of PARAMS) {
    const row = document.createElement('div'); row.className = 'param';
    const lab = document.createElement('label'); lab.htmlFor = 'p-' + key;
    lab.textContent = label;
    const sm = document.createElement('small'); sm.textContent = `${key} · default ${DEFAULTS[key]} · ${help}`; lab.append(sm);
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
  S.saved[S.kind] = { ...K().DEFAULTS }; S.linear = true;
  buildParams(); saveParams(); retune();
});
for (const b of document.querySelectorAll('#kind button')) b.addEventListener('click', () => {
  if (S.kind === b.dataset.kind) return;
  S.kind = b.dataset.kind;
  buildParams(); saveParams(); if (S.sess) retune();
});
$('copy').addEventListener('click', async () => {
  const { PARAMS, DEFAULTS } = K();
  const changed = PARAMS.filter(([k]) => S.params[k] !== DEFAULTS[k]).map(([k]) => `${k}: ${S.params[k]} (default ${DEFAULTS[k]})`);
  const s = S.tuned ? score(S.tuned, S.ref, S.speed.dist[S.speed.dist.length - 1]) : null;
  const text = [
    S.kind === 'catch' ? 'Detector: at the catch (stroke-catch.js).' : 'Detector: at the peak (stroke.js, PR 12).',
    changed.length ? changed.join('\n') : 'Default values.',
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
// Plots and map follow the size of their cards (window resize, rotation, layout change).
let resizeT = null;
function fitPlots() {
  for (const [k, el, h] of [['overview', 'overview', 'overview'], ['compare', 'compare', 'overview'], ['cycle', 'cycle', 'cycle'], ['detail', 'detail', 'detail'], ['raw', 'rawplot', 'raw']]) {
    const p = S.plots[k], w = width($(el)), ht = plotHeight($(el), h);
    if (p && (p.width !== w || p.height !== ht)) p.setSize({ width: w, height: ht });
  }
  if (S.map) { S.map.resize(); if (S.fit) S.fit(); }
  fitKey();
}
// The map's color key on one line while it fits 12 px left of the Map | Tables switch,
// else as a small legend (picker, ramp, its ends under it). Only where the switch floats over the map.
function fitKey() {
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
function fitCycle() {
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
new ResizeObserver(fitCycle).observe(document.querySelector('.c-cycle'));
const ro = new ResizeObserver(() => { clearTimeout(resizeT); resizeT = setTimeout(fitPlots, 100); });
for (const id of ['overview', 'compare', 'cycle', 'detail', 'rawplot', 'map']) ro.observe($(id));

// opening files
// The date in the top bar is a menu of sessions: this browser's, newest first, then
// the example, then a file. A file can also be dropped anywhere on the page.
const openMenu = $('open-menu');
function setOpenMenu(open) {
  openMenu.hidden = !open; $('open').setAttribute('aria-expanded', String(open));
  if (open) fillOpenMenu();
}
async function fillOpenMenu() {
  const { rec: list, kept } = await sessionsHere();
  const box = $('open-list'), ex = $('open-example'); box.textContent = ''; ex.textContent = '';
  const item = (title, sub, current, fn, to = box, file) => {
    const b = document.createElement('button'); b.type = 'button';
    b.append(title);
    for (const t of [sub, file]) if (t) { const sm = document.createElement('small'); sm.textContent = t; b.append(sm); }
    if (current) b.setAttribute('aria-current', 'true');
    b.onclick = () => { setOpenMenu(false); fn(); };
    to.append(b);
  };
  const head = (t) => { const h = document.createElement('h3'); h.textContent = t; box.append(h); };
  if (list.length || kept.length) head('In this browser');
  for (const x of list) item(when(new Date(x.startedAt)), sessionLine(x), S.key === x.id, () => openDevice(x));
  for (const x of kept) item(keptTitle(x), keptLine(x), S.key === 'file:' + x.id, () => openKept(x.id), box, x.name);
  if (exampleOk) item('Example session', null, S.key === 'example', openExample, ex);
}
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

// One tidy GeoParquet file per session. The writer loads only when asked for.
// Where the browser can (desktop Chrome and Edge), it asks where to save; it has
// to ask straight after the click, so before the file is written. Elsewhere
// (Firefox, Safari, phones, or inside a frame) it is a normal download.
async function saveParquet(files) {
  let handle = null;
  const name = (S.sess?.name || 'strokerate-session').replace(/\.parquet$/i, '') + '.parquet';
  if (window.showSaveFilePicker) {
    try {
      handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'GeoParquet session', accept: { 'application/vnd.apache.parquet': ['.parquet'] } }] });
    } catch (e) {
      if (e.name === 'AbortError') return; // cancelled
      handle = null;                       // not allowed here: download instead
    }
  }
  try {
    status('Writing Parquet…'); await tick();
    const { sessionParquetFile } = await import('../js/parquet.js');
    const file = await sessionParquetFile(files);
    if (handle) {
      const w = await handle.createWritable(); await w.write(file); await w.close();
      toast('Saved ' + handle.name);
    } else {
      download([file]);
      toast('Saved ' + file.name + ' to your downloads');
    }
  } catch (e) {
    console.error(e);
    toast('Saving failed: ' + e.message, 8000);
  }
}

// The two summary tables as CSV, with the numbers the tables show (the detector
// as tuned on the Stroke detection tab). Plain numbers in their units, so a
// spreadsheet can work with them; splits also as m:ss.s to read.
// Slower than 10:00 /500 m the app shows -:--.-, so the CSV leaves those empty too.
const splitSec = (v) => (Number.isFinite(v) && v < 600 ? v : NaN);
const splitText = (v) => (Number.isFinite(splitSec(v)) ? split(v) : '');
const STROKE_CSV = [
  ['stroke', (r) => r.n], ['time_s', (r) => r.sec, 2], ['rate_spm', (r) => r.rate, 1],
  ['split_s_per_500m', (r) => splitSec(r.split), 1], ['split', (r) => splitText(r.split)],
  ['distance_m', (r) => r.dist, 1], ['m_per_stroke', (r) => r.mPerStroke, 2],
  ['drive_s', (r) => r.drive, 2], ['recovery_s', (r) => r.rec, 2], ['recovery_per_drive', (r) => r.ratio, 2],
];
const PIECE_CSV = [
  ['from_m', (r) => r.from, 0], ['to_m', (r) => r.to, 0], ['start_s', (r) => r.start, 2], ['elapsed_s', (r) => r.sec, 2],
  ['split_s_per_500m', (r) => splitSec(r.split), 1], ['split', (r) => splitText(r.split)], ['rate_spm', (r) => r.rate, 1],
  ['strokes', (r) => r.strokes], ['m_per_stroke', (r) => r.mPerStroke, 2],
  ['drive_s', (r) => r.drive, 2], ['recovery_s', (r) => r.recovery, 2], ['recovery_per_drive', (r) => r.ratio, 2],
];
function saveCsv(kind) {
  const base = S.sess.example ? 'strokerate-example' : (S.sess.name || 'strokerate-session').replace(/\.parquet$/i, '');
  const name = base + (kind === 'strokes' ? '-per-stroke.csv' : '-per-500m.csv');
  const text = kind === 'strokes' ? toCsv(STROKE_CSV, strokeRows()) : toCsv(PIECE_CSV, pieceRows());
  download([new File([text], name, { type: 'text/csv' })]);
  toast('Saved ' + name + ' to your downloads');
}
const saveMenu = $('save-menu');
function setSaveMenu(open) {
  saveMenu.hidden = !open; $('parquet').setAttribute('aria-expanded', String(open));
  // It hangs from the button's right edge; on a phone, where the button sits further
  // left, it moves right just enough to stay on screen.
  saveMenu.style.right = '';
  if (open) { const r = saveMenu.getBoundingClientRect(); if (r.left < 8) saveMenu.style.right = (r.left - 8) + 'px'; }
}
$('parquet').addEventListener('click', (e) => { e.stopPropagation(); setSaveMenu(saveMenu.hidden); });
document.addEventListener('click', (e) => { if (!saveMenu.hidden && !saveMenu.contains(e.target)) setSaveMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !saveMenu.hidden) { setSaveMenu(false); $('parquet').focus(); } });
for (const b of saveMenu.querySelectorAll('button')) b.addEventListener('click', () => {
  setSaveMenu(false);
  if (!S.sess) return;
  if (b.dataset.get === 'parquet') saveParquet(S.files); else saveCsv(b.dataset.get);
});

// Sessions in this browser: recorded with strokerate.app on this device, and
// .parquet files opened here before. The home screen lists them, then the example.
const sessionLine = (x) => (x.endedAt ? totals({ distance_m: x.distance_m, sec: (Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 1000 }) : 'not finished') || '0:00';
const keptTitle = (x) => (x.startedAt ? when(new Date(x.startedAt)) : x.name);
const keptLine = (x) => totals({ distance_m: x.distance_m, sec: x.sec });
async function sessionsHere() {
  let rec = [], kept = [];
  try { rec = await listSessions(); } catch (e) {}
  try { kept = await listFiles(); } catch (e) {}
  return { rec, kept };
}
async function openDevice(x, opts = {}) {
  setPlay(false);
  const n = navSeq;
  status('Reading…');
  const files = await sessionFiles(x);
  if (n !== navSeq) return;
  loadFiles(files, { ...opts, query: '?session=' + encodeURIComponent(x.id), key: x.id });
}
async function openKept(id, opts = {}) {
  setPlay(false);
  let f = null;
  try { f = await getFile(id); } catch (e) {}
  if (!f) { toast('That file is no longer in this browser. Open it again from where you saved it.', 8000); if (opts.fromAddress) showHome(); return; }
  openFile([f], opts);
}
let armed = null; // a Delete tapped once: tap again to delete
async function renderHome() {
  const { rec, kept } = await sessionsHere();
  const ul = $('session-list'); ul.textContent = '';
  $('list-head').hidden = !(rec.length || kept.length);
  const row = (title, sub, view, del, file) => {
    const li = document.createElement('li');
    const sp = document.createElement('span');
    const b = document.createElement('b'); b.textContent = title;
    sp.append(b, sub || ''); // the date over its totals
    if (file) { const f = document.createElement('small'); f.className = 'file'; f.textContent = file; sp.append(f); }
    li.append(sp);
    if (del) {
      const d = document.createElement('button'); d.type = 'button'; d.className = 'ghost';
      d.textContent = armed === del.id ? 'Tap again to delete' : 'Delete';
      d.onclick = async () => {
        if (armed !== del.id) { armed = del.id; renderHome(); return; }
        armed = null; await del.fn(); renderHome();
      };
      li.append(d);
    }
    const v = document.createElement('button'); v.type = 'button'; v.className = 'primary'; v.textContent = 'View';
    v.onclick = () => view();
    li.append(v); ul.append(li);
  };
  for (const x of rec) row(when(new Date(x.startedAt)), sessionLine(x), () => openDevice(x), { id: x.id, fn: () => deleteSession(x.id) });
  for (const x of kept) row(keptTitle(x), keptLine(x), () => openKept(x.id), { id: x.id, fn: () => forgetFile(x.id) }, x.name);
  if (exampleOk) row('Example session', '11.88 km · 1:11:10 · 2:59.8 /500m', openExample, null, 'A real outing on the water, to try the dashboard');
}

// The example session, published with the site: always on offer, also offline
// once fetched (the browser's cache). Its row hides if the file isn't there.
const EXAMPLE_URL = '../public/example-session.parquet';
let exampleOk = false;
async function openExample(opts = {}) {
  setPlay(false);
  try {
    status('Fetching the example…'); await tick();
    const res = await fetch(EXAMPLE_URL);
    if (!res.ok) throw new Error('the example is not available (' + res.status + ')');
    await openFile([new File([await res.blob()], 'strokerate-example.parquet')], { ...opts, query: '?example', example: true });
  } catch (e) {
    console.error(e);
    toast('Could not open the example: ' + e.message, 8000);
  }
}
fetch(EXAMPLE_URL, { method: 'HEAD' }).then((r) => { exampleOk = r.ok; if (!S.sess) renderHome(); }, () => {});

// The address says what is open: ?session=<id> (the app's View button), ?file=<id>,
// ?example, or nothing for the list. Read on load and on the browser's Back and Forward.
async function route() {
  const q = new URLSearchParams(location.search);
  const want = q.has('example') ? 'example' : q.has('session') ? q.get('session') : q.has('file') ? 'file:' + q.get('file') : null;
  if (S.sess && want === S.key) return; // only the tab (#…) changed
  const opts = { fromAddress: true };
  if (want === null) return showHome();
  if (want === 'example') return openExample(opts);
  if (q.has('file')) return openKept(q.get('file'), opts);
  const x = (await sessionsHere()).rec.find((s) => s.id === want);
  if (x) return openDevice(x, opts);
  toast('That session is not in this browser. Sessions stay on the phone they were rowed with.', 8000);
  showHome();
}
window.addEventListener('popstate', route);

// the menu under strokerate.app / dash: the views and the way back to the app
const menu = $('menu'), menuBtn = $('menu-btn');
function setMenu(open) { menu.hidden = !open; menuBtn.setAttribute('aria-expanded', String(open)); }
menuBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(menu.hidden); });
document.addEventListener('click', (e) => { if (!menu.hidden && (!menu.contains(e.target) || e.target.closest('a'))) setMenu(false); });

// the middle of the session tab: the map or every 500 m
for (const b of document.querySelectorAll('#view button')) b.addEventListener('click', () => {
  for (const x of document.querySelectorAll('#view button')) x.setAttribute('aria-pressed', String(x === b));
  $('map-wrap').hidden = b.dataset.v !== 'map';
  $('tables-card').hidden = b.dataset.v !== 'tables';
  nowRow = null; renderTables();
});
for (const b of document.querySelectorAll('#tables-tabs button')) b.addEventListener('click', () => setTable(b.dataset.t));
setTable(stored(KEYS.table, 'strokes'), true);

// Drag the gutters to resize the session tab's columns and the timeline; remembered here.
// Double-click (or Escape while focused) resets one. Arrow keys move a focused gutter.
function applySizes() {
  const tab = $('tab-session');
  for (const k of ['lw', 'rw', 'dock']) {
    if (Number.isFinite(S.sizes[k])) tab.style.setProperty('--' + k, S.sizes[k] + 'px'); else tab.style.removeProperty('--' + k);
  }
  sizeFrame();
}
function saveSizes() { store(KEYS.sizes, S.sizes); }
const GUTTERS = {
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
  const play = document.querySelector('#tab-session .c-play');
  return play.offsetParent ? play.offsetHeight + 12 + strokeCardMin() : 300; // 300 with the left column hidden, for the map and the app
};
const current = { lw: () => document.querySelector('#tab-session .right').offsetWidth, rw: () => $('tab-session').querySelector('aside').offsetWidth, dock: () => document.querySelector('.dock').offsetHeight };
function setSize(key, v, r) {
  const g = Object.values(GUTTERS).find((x) => x.key === key);
  S.sizes[key] = Math.round(Math.max(g.min, Math.min(g.max(r), v)));
  applySizes();
}
for (const [id, g] of Object.entries(GUTTERS)) {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault(); el.setPointerCapture(e.pointerId); el.classList.add('on');
    const r = $('tab-session').getBoundingClientRect();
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
    const r = $('tab-session').getBoundingClientRect();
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

// The top bar in up to four steps, the first that fits: one line; the date and
// the totals beside the menu, one above the other; the totals in two rows of
// three; the whole block below the menu. JS, because whether it fits depends on
// the session's date and totals (and the font), not on a fixed width.
function fitHeader() {
  const h = document.querySelector('header'), sum = h.querySelector('.summary');
  h.classList.remove('stacked', 'three', 'wrapped');
  const a = h.querySelector('.dd').getBoundingClientRect(), b = sum.getBoundingClientRect();
  const one = b.top < a.bottom - 4 && b.height <= 52; // same line, and the totals didn't wrap
  if (one) return;
  // next: the block beside the menu with the totals on one line under the date,
  // then the totals in two rows of three, and last the block below the menu
  const fits = () => sum.scrollWidth <= sum.clientWidth + 1 && sum.getBoundingClientRect().right <= h.getBoundingClientRect().right + 1;
  h.classList.add('stacked'); if (fits()) return;
  h.classList.add('three'); if (fits()) return;
  h.classList.add('wrapped');
}
let headerW = 0;
new ResizeObserver(() => { if (innerWidth !== headerW) { headerW = innerWidth; fitHeader(); } }).observe(document.body);
document.fonts?.ready.then(fitHeader); // the web font changes the text widths it measured

// The (i) buttons: their note shows on hover and on click or tap (which keeps it
// open until a click elsewhere, Escape, or another click on the same button).
const tip = $('tip');
let tipFor = null, tipPinned = false;
function showTip(btn, pin) {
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
function hideTip() {
  tipFor?.setAttribute('aria-expanded', 'false');
  tipFor = null; tipPinned = false; tip.hidden = true;
}
for (const b of document.querySelectorAll('.info')) {
  b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse' && !tipPinned) showTip(b, false); });
  b.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !tipPinned && tipFor === b) hideTip(); });
  b.addEventListener('click', (e) => { e.stopPropagation(); if (tipFor === b && tipPinned) hideTip(); else showTip(b, true); });
  b.addEventListener('focus', () => { if (!tipFor) showTip(b, false); });
  b.addEventListener('blur', () => { if (tipFor === b && !tipPinned) hideTip(); });
}
document.addEventListener('click', (e) => { if (tipFor && !tip.contains(e.target)) hideTip(); });
addEventListener('scroll', () => { if (tipFor) hideTip(); }, true);

// Hide or show the three panels around the map: drag a handle past the panel's
// smallest size, or Shift + [ \\ ]; a hidden panel leaves a rail to get it back.
// A hidden panel's column or row takes no room, so the map grows. Remembered here.
const RAILS = { left: { id: 'g-left', label: 'Playback & the stroke', key: '[' }, right: { id: 'g-right', label: 'The app', key: ']' }, dock: { id: 'g-dock', label: 'Stroke rate and split', key: '\\' } };
for (const r of Object.values(RAILS)) $(r.id).dataset.resize = $(r.id).getAttribute('aria-label');
function applyPanels() {
  const tab = $('tab-session');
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
function togglePanel(p, hide = !S.hidden[p]) {
  if (hide) S.hidden[p] = true; else delete S.hidden[p];
  store(KEYS.panels, S.hidden);
  applyPanels();
}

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
  if (!S.sess || e.target.closest('input, select, textarea')) return;
  // arrows step 1 s, with Shift 10 s, with Ctrl (Option on a Mac) 1 min. Each system
  // keeps the other one for itself: Alt+← is Back on Windows, Ctrl+← switches desktops on a Mac.
  const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  const big = MAC ? e.altKey && !e.ctrlKey : e.ctrlKey && !e.altKey;
  if (dir && !e.metaKey && (big || !(e.ctrlKey || e.altKey))) { e.preventDefault(); seek(S.at + dir * (big ? 60000 : e.shiftKey ? 10000 : 1000)); return; }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const panel = e.shiftKey && PANEL_KEYS[e.code];
  if (panel) { if (!$('tab-session').hidden) { e.preventDefault(); togglePanel(panel); } }
  else if (e.code === 'Space') { e.preventDefault(); setPlay(!S.play); }
  else if (e.key === '[') jumpStroke(-1);
  else if (e.key === ']') jumpStroke(1);
  else if (e.key === 'r' || e.key === 'R') $('rotate').click();
});
applyPanels();
