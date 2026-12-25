// The tables (per stroke, per 500 m, raw sensor data) and the detector summary.
import { pieces, rhythm, outingStats, rateAt, lastAtOrBefore, matchStrokes, score } from './outing.js';
import { clock, split } from '../js/format.js';
import { splitSeconds } from '../js/speed.js';
import { stepAt } from './detect.js';
import { fitHeader } from './layout.js';
import { seek } from './playback.js';
import { $, C, KEYS, S, store } from './state.js';

// Every 500 m, with when it started (s since Start) and the median rhythm of its strokes.
export function pieceRows() {
  let at = 0;
  return pieces(S.tuned.strokes, S.speed, S.t0, S.t1, 500).map((r) => {
    const pa = S.t0 + at * 1000, pb = pa + r.sec * 1000;
    const rh = rhythm(S.cyc.phases.filter((p) => p.catch >= pa && p.catch < pb));
    const row = { ...r, start: at, drive: rh.drive, recovery: rh.recovery, ratio: rh.ratio };
    at += r.sec;
    return row;
  });
}

// The totals in the top bar. Distance, time and split need only the GPS, so they show
// while an outing opens; the stroke totals follow with the strokes.
export function renderTotals() {
  const st = outingStats(S.tuned?.strokes || [], S.speed, S.t0, S.t1);
  const tiles = [
    [(st.dist / 1000).toFixed(2), 'km', 'km'],
    [clock(st.sec), 'time', 'time'],
    [split(st.split), 'avg split /500m', '/500m'],
    [S.tuned && Number.isFinite(st.rate) ? st.rate.toFixed(1) : '–', 'avg rate spm', 'spm'],
    [S.tuned ? st.strokes.toLocaleString('en') : '–', 'strokes', 'strokes'],
    [S.tuned && Number.isFinite(st.mPerStroke) ? st.mPerStroke.toFixed(1) : '–', 'avg m/stroke', 'm/stroke'],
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
}

// The rower's numbers: outing summary and every 500 m, from the detector's strokes and the GPS.
export function renderRower() {
  renderTotals();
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
export function setTable(t, quiet) {
  if (!['raw', 'strokes', 'pieces'].includes(t)) return;
  S.table = t;
  for (const b of document.querySelectorAll('#tables-tabs button')) b.setAttribute('aria-pressed', String(b.dataset.t === t));
  for (const w of document.querySelectorAll('#tables-card .table-wrap')) w.hidden = w.dataset.t !== t;
  $('table-hint').hidden = t === 'raw';
  if (!quiet) store(KEYS.table, t);
  nowRow = null; rawKey = ''; renderTables();
}
const tablesShown = () => S.tuned && !$('tables-card').hidden && !$('tab-outing').hidden;
const cell = (t, cls) => { const c = document.createElement('td'); c.textContent = t; if (cls) c.className = cls; return c; };
const fix = (v, n) => (Number.isFinite(v) ? v.toFixed(n) : '–');

// One row per counted stroke: the rate and split the app showed with it, and
// drive and recovery from the stroke's phases where they could be told apart.
export function strokeRows() {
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
  const m = S.outing.motion, g = S.outing.gps, t = S.t0 + S.at, a = t - 2500, b = t + 2500;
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
    tr.onclick = () => seek(tt - S.t0, true);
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
export function renderTables() {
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

export const atCatch = (run) => (run.strokes.length ? matchStrokes(run.strokes, S.catches, 350).both / run.strokes.length : NaN);

export function renderSummary() {
  if (!S.ref) { $('sum').textContent = ''; const tr = document.createElement('tr'); const td = cell('Comparing detectors…'); td.colSpan = 5; tr.append(td); $('sum').append(tr); return; }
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
  const ph = S.outing.meta;
  if (ph.strokes !== undefined) {
    const tr = document.createElement('tr');
    tr.append(cell('On the phone'), cell(ph.strokes.toLocaleString('en')), cell(ph.distance_m ? (ph.distance_m / ph.strokes).toFixed(1) : '–'), cell(''), cell(''));
    tb.append(tr);
  }
}

// the middle of the outing tab: the map or every 500 m
for (const b of document.querySelectorAll('#view button')) b.addEventListener('click', () => {
  for (const x of document.querySelectorAll('#view button')) x.setAttribute('aria-pressed', String(x === b));
  $('map-wrap').hidden = b.dataset.v !== 'map';
  $('tables-card').hidden = b.dataset.v !== 'tables';
  nowRow = null; renderTables();
});
