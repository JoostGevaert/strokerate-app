// The plots (rate against the reference, fore-aft acceleration with the strokes and
// thresholds, raw accelerometer) and the detectors' scores.
import { lastAtOrBefore, rateAt, score } from '../dash/outing.js';
import { accVal, axis, clickToSeek, hideCursorOnTouch, mouseOnly, nulls, playheadHook, plotHeight, timeVal, width, xAxis, zeroMid } from '../dash/plot-kit.js';
import uPlot from '../dash/vendor/uplot/uPlot.esm.js';
import { follow, seek, setWin, winAround } from './playback.js';
import { atCatch, dist } from './run.js';
import { $, C, changed, S } from './state.js';

const playhead = playheadHook(() => S.at);
const cell = (t) => { const c = document.createElement('td'); c.textContent = t; return c; };

// Rate the app would show with a run, every second.
const rateGrid = (run) => Array.from({ length: Math.floor((S.t1 - S.t0) / 1000) + 1 }, (_, i) => rateAt(run, S.t0 + i * 1000));
const maybeGrid = (run) => (run ? rateGrid(run) : Array.from({ length: Math.floor((S.t1 - S.t0) / 1000) + 1 }, () => null));
// The reference rate per second of the outing (null where it has none).
function refGrid(sec) {
  if (!S.ref) return sec.map(() => null);
  return sec.map((s) => {
    const t = S.t0 + s * 1000;
    const k = lastAtOrBefore(S.ref.t, t + 2500);
    return k >= 0 && Number.isFinite(S.ref.spm[k]) && Math.abs(S.ref.t[k] - t) <= 2500 ? S.ref.spm[k] : null;
  });
}

export function buildPlots() {
  for (const p of Object.values(S.plots)) p.destroy();
  S.plots = {};
  const n = Math.floor((S.t1 - S.t0) / 1000) + 1;
  const sec = Array.from({ length: n }, (_, i) => i);
  const refs = refGrid(sec), tunedGrid = rateGrid(S.tuned);

  // the detectors' rate against an independent reference
  const cm = $('compare');
  S.plots.compare = new uPlot({
    width: width(cm), height: plotHeight(cm, 'overview'),
    legend: { live: false },
    cursor: { bind: mouseOnly, drag: { x: false, y: false }, points: { show: false } },
    scales: { x: { time: false, range: () => [0, n - 1] }, y: { range: [10, 45] } },
    series: [
      {},
      { label: 'Old detector (before PR 12)', stroke: C.old, width: 1, alpha: 0.35, show: S.older },
      { label: 'Reference (offline, 20 s windows)', stroke: C.ref, width: 1.5, dash: [4, 3] },
      { label: 'Your version', stroke: C.fg, width: 1.25 },
      { label: 'The app', stroke: C.app, width: 1.25 },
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
        playhead(u);
      }],
    },
  }, [sec, maybeGrid(S.old), refs, tunedGrid, maybeGrid(S.app)], cm);
  hideCursorOnTouch(S.plots.compare); clickToSeek(S.plots.compare, seek, true);

  // detail: fore-aft signal, thresholds, strokes
  const det = $('detail');
  const old = S.old ? nulls(S.old.x) : new Array(S.xs.length).fill(null);
  S.plots.detail = new uPlot({
    width: width(det), height: plotHeight(det, 'detail'),
    cursor: { bind: mouseOnly, sync: { key: 'detail' }, drag: { x: true, y: false } },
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
      draw: [drawStrokes, playhead],
      setSelect: [(u) => {
        if (u.select.width < 4) return;
        const min = u.posToVal(u.select.left, 'x'), max = u.posToVal(u.select.left + u.select.width, 'x');
        u.setSelect({ left: 0, width: 0, top: 0, height: 0 }, false);
        setWin(Math.max(2, max - min));
        S.at = ((min + max) / 2) * 1000;
        follow();
      }],
    },
  }, [S.xs, nulls(S.tuned.raw), nulls(S.tuned.x), nulls(S.tuned.thrPos), nulls(S.tuned.thrNeg), old], det);
  hideCursorOnTouch(S.plots.detail); clickToSeek(S.plots.detail, seek);

  // raw accelerometer
  const m = S.outing.motion;
  const lin = Number.isFinite(m.lx[Math.floor(m.n / 2)]);
  const rp = $('rawplot');
  S.plots.raw = new uPlot({
    width: width(rp), height: plotHeight(rp, 'raw'),
    cursor: { bind: mouseOnly, sync: { key: 'detail' }, drag: { x: false, y: false } },
    scales: { x: { time: false }, y: lin ? { range: zeroMid } : {} },
    series: [
      { label: 'time', value: timeVal },
      { value: accVal, label: lin ? 'x' : 'x (with gravity)', stroke: C.x, width: 1 },
      { value: accVal, label: lin ? 'y' : 'y (with gravity)', stroke: C.y, width: 1 },
      { value: accVal, label: lin ? 'z' : 'z (with gravity)', stroke: C.z, width: 1 },
    ],
    axes: [xAxis(), axis({ label: 'm/s²', labelSize: 18, size: 44 })],
    hooks: { draw: [playhead] },
  }, [S.xs, nulls(lin ? m.lx : m.gx), nulls(lin ? m.ly : m.gy), nulls(lin ? m.lz : m.gz)], rp);
  hideCursorOnTouch(S.plots.raw); clickToSeek(S.plots.raw, seek);
  olderLegends();
}

// The tuned detector ran again: its line, its strokes, its score.
export function refreshTuned() {
  $('lagnote').textContent = S.tuned.lag ? `, drawn ${(S.tuned.lag / 1000).toFixed(1)} s earlier to undo the smoothing's delay` : '';
  const d = S.plots.detail, c = S.plots.compare;
  d.setData([S.xs, nulls(S.tuned.raw), nulls(S.tuned.x), nulls(S.tuned.thrPos), nulls(S.tuned.thrNeg), d.data[5]], false);
  d.setScale('x', d.scales.x.min !== undefined ? { min: d.scales.x.min, max: d.scales.x.max } : winAround(S.at));
  c.setData([c.data[0], c.data[1], c.data[2], rateGrid(S.tuned), c.data[4]], false); c.redraw();
  renderSummary();
}
// The comparison is in: the old detector and the reference in the plots, the scores.
export function refreshComparison() {
  const c = S.plots.compare, d = S.plots.detail;
  if (c) { c.setData([c.data[0], rateGrid(S.old), refGrid(c.data[0]), c.data[3], rateGrid(S.app)], false); c.redraw(); }
  if (d) { d.setData([...d.data.slice(0, 5), nulls(S.old.x)], false); d.redraw(); }
  renderSummary();
}


// Tuned strokes as dots on the smoothed signal, old strokes as ticks at the bottom,
// your detector's as ticks at the top.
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

function drawStrokes(u) {
  const { min, max } = u.scales.x;
  const c = u.ctx, dpr = devicePixelRatio, bottom = u.bbox.top + u.bbox.height;
  c.save();
  c.beginPath();
  c.rect(u.bbox.left, u.bbox.top, u.bbox.width, u.bbox.height);
  c.clip();
  const m = S.outing.motion;
  const draw = (run, fn) => {
    let i = Math.max(0, lastAtOrBefore(run.strokes, S.t0 + min * 1000));
    for (; i < run.strokes.length && run.strokes[i] <= S.t0 + max * 1000; i++) fn(run.strokes[i], i);
  };
  // ticks at the bottom: the app's strokes, and above them the old detector's
  c.fillStyle = C.app;
  if (S.app) draw(S.app, (t) => {
    const x = u.valToPos((t - S.t0) / 1000, 'x', true);
    c.fillRect(x - 1.5 * dpr, bottom - 14 * dpr, 3 * dpr, 14 * dpr);
  });
  c.fillStyle = C.old;
  if (S.old && S.older) draw(S.old, (t) => {
    const x = u.valToPos((t - S.t0) / 1000, 'x', true);
    c.fillRect(x - 1.5 * dpr, bottom - 30 * dpr, 3 * dpr, 14 * dpr);
  });
  // rate labels only when strokes are far enough apart on screen (~2.5 s each)
  const labelRoom = (u.bbox.width / dpr) / (max - min) * 2.2 > 34;
  draw(S.tuned, (t, i) => {
    const x = u.valToPos((t - S.t0) / 1000, 'x', true);
    const j = lastAtOrBefore(m.t, t);
    const y = u.valToPos(Number.isFinite(S.tuned.x[j]) ? S.tuned.x[j] : 0, 'y', true);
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

// Your version's name in the table: what differs from the app's.
function yours() {
  const what = [S.code === null ? '' : S.codeName ? S.codeName : 'edited code', changed().length ? `${changed().length} changed` : ''].filter(Boolean);
  return 'Your version' + (what.length ? ` (${what.join(', ')})` : '');
}

export function renderSummary() {
  if (!S.ref) { $('sum').textContent = ''; const tr = document.createElement('tr'); const td = cell('Comparing stroke detectors…'); td.colSpan = 5; tr.append(td); $('sum').append(tr); return; }
  const rows = [
    ['The app', C.app, S.appScore],
    [yours(), C.fg, S.codeError ? null : { ...score(S.tuned, S.ref, dist()), atCatch: atCatch(S.tuned) }],
    ...(S.older ? [
      ['At the peak (PR 12)', '#7d8a00', S.base],
      ['Old detector', C.old, { ...score(S.old, S.ref, dist()), atCatch: atCatch(S.old) }],
    ] : []),
  ];
  const tb = $('sum'); tb.textContent = '';
  for (const [name, col, s] of rows) {
    const tr = document.createElement('tr');
    const first = cell(name);
    const sw = document.createElement('i'); sw.className = 'sw'; sw.style.background = col; first.prepend(sw);
    if (!s) { const td = cell('Stopped: see the code'); td.colSpan = 4; tr.append(first, td); tb.append(tr); continue; }
    tr.append(first, cell(s.strokes.toLocaleString('en')), cell(s.mPerStroke.toFixed(1)), cell(Math.round(s.within * 100) + '%'), cell(Math.round(s.atCatch * 100) + '%'));
    tb.append(tr);
  }
  const ph = S.outing.meta;
  if (S.older && ph.strokes !== undefined) {
    const tr = document.createElement('tr');
    tr.append(cell('On the phone'), cell(ph.strokes.toLocaleString('en')), cell(ph.distance_m ? (ph.distance_m / ph.strokes).toFixed(1) : '–'), cell(''), cell(''));
    tb.append(tr);
  }
}


// The older detectors shown or hidden (S.older): the rows, the line, the ticks.
export function showOlder() {
  document.body.classList.toggle('older', S.older);
  olderLegends();
  if (S.plots.compare) S.plots.compare.setSeries(1, { show: S.older });
  if (S.plots.detail) S.plots.detail.redraw();
  renderSummary();
}
// their entries in the plots' legends, too
function olderLegends() {
  for (const [k, i] of [['compare', 1], ['detail', 5]]) {
    const row = S.plots[k]?.root.querySelectorAll('.u-legend .u-series')[i];
    if (row) row.style.display = S.older ? '' : 'none';
  }
}
