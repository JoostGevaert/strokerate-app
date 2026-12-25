// Which outing to look at: the same ones as the dashboard's outings menu (recorded in
// this browser, .parquet files opened here before, the example), a dropped or picked
// .parquet, or a published outing by its link. They come from the same IndexedDB as
// /dash, since both pages are on the same site. The address says what is open
// (?outing=<id>, ?file=<id>, ?example, ?pub=<id>, as on /dash, plus ?t=<s> for the playhead).
import { fileId, getFile, keepFile, listFiles } from '../dash/files.js';
import { csvOutingReader, outingStats, parseMeta, replaySpeed } from '../dash/outing.js';
import { boatOf, boatText } from '../js/boats.js';
import { totals, when } from '../js/format.js';
import { publishedSource } from '../js/publish.js';
import { listOutings, outingFiles } from '../js/recorder.js';
import { firstRun, runComparison } from './run.js';
import { buildPlots, renderSummary } from './plots.js';
import { seek, setPlay } from './playback.js';
import { $, S } from './state.js';

let statusTimer = 0;
export const status = (t) => { clearTimeout(statusTimer); const el = $('status'); el.classList.remove('out'); el.textContent = t || ''; };
export const toast = (t, ms = 5000) => {
  status(t);
  statusTimer = setTimeout(() => { $('status').classList.add('out'); statusTimer = setTimeout(() => status(''), 400); }, ms);
};

const EXAMPLE_URL = new URL('../public/example-outing.parquet', import.meta.url).href;
let exampleOk = false;
fetch(EXAMPLE_URL, { method: 'HEAD' }).then((r) => { exampleOk = r.ok; if (!S.outing) renderList($('home-list')); }, () => {});

// What the lists show for each outing (as on /dash).
const recLine = (x) => [boatText(boatOf(x.id, x.boat)), x.endedAt ? totals({ distance_m: x.distance_m, sec: (Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 1000, split_s: x.avg_split_s }) : 'not finished'].filter(Boolean).join(' · ');
const keptLine = (x) => [boatText(boatOf('file:' + x.id, x.boat)), totals({ distance_m: x.distance_m, sec: x.sec, split_s: x.split_s })].filter(Boolean).join(' · ');
async function outingsHere() {
  let rec = [], kept = [];
  try { rec = await listOutings(); } catch (e) {}
  try { kept = await listFiles(); } catch (e) {}
  return { rec, kept };
}

// The list of outings, as buttons, into box (the outings menu or the start screen).
export async function renderList(box, onPick = () => {}) {
  const { rec, kept } = await outingsHere();
  box.textContent = '';
  const item = (title, sub, key, open, note) => {
    const b = document.createElement('button'); b.type = 'button';
    b.append(title);
    for (const t of [sub, note]) if (t) { const sm = document.createElement('small'); sm.textContent = t; b.append(sm); }
    if (S.key === key) b.setAttribute('aria-current', 'true');
    b.onclick = () => { onPick(); open(); };
    box.append(b);
  };
  const head = (t) => { const h = document.createElement('h3'); h.textContent = t; box.append(h); };
  if (rec.length || kept.length) head('In this browser');
  for (const x of rec) item(when(new Date(x.startedAt)), recLine(x), x.id, () => openRecorded(x));
  for (const x of kept) item(x.startedAt ? when(new Date(x.startedAt)) : x.name, keptLine(x), 'file:' + x.id, () => openKept(x.id), x.name);
  if (exampleOk) { head('Example'); item('Example outing', '1x · 11.88 km · 1:11:10 · 2:35.1 /500m', 'example', openExample); }
}

// Opening. Each source gives a reader (dash/outing.js csvOutingReader or js/parquet.js
// parquetOutingReader) and where the background threads read the motion data (src).
let navSeq = 0; // a newer opening (or Back) stops a slow one
async function openReader(reader, src, { key, query, fromAddress, t = 0, file = null }) {
  const n = ++navSeq;
  setPlay(false);
  status('Reading…');
  const gps = await reader.gps();
  const meta = parseMeta(JSON.stringify(reader.meta || {}));
  const url = location.pathname + (query || '');
  if (fromAddress) history.replaceState(null, '', location.pathname + location.search); else history.pushState(null, '', url);
  status('Running the stroke detectors…');
  const { motion, run, phases } = await firstRun(src, gps);
  if (n !== navSeq) return;
  for (const p of Object.values(S.plots)) p.destroy();
  S.plots = {};
  Object.assign(S, { outing: { meta, gps, motion, name: reader.name || '' }, key, src, tuned: run, cyc: phases, old: null, ref: null, catches: null, base: null, baseCatch: null });
  S.t0 = motion.t[0]; S.t1 = motion.t[motion.n - 1];
  S.xs = Float64Array.from(motion.t, (x) => (x - S.t0) / 1000);
  S.speed = replaySpeed(gps, S.t0, S.t1);
  $('empty').hidden = true; $('sd').hidden = false; $('pick').hidden = false; $('to-dash').hidden = false;
  $('scrub').max = (S.t1 - S.t0) / 1000;
  showMeta();
  buildPlots();
  renderSummary();
  seek(Math.min(t * 1000, S.t1 - S.t0));
  status('Comparing stroke detectors…');
  runComparison().then(() => { if (n === navSeq) status(''); }, (e) => { console.error(e); toast('Comparing detectors failed: ' + e.message, 8000); });
  if (file) { // a picked or dropped file stays listed with the outings here and on /dash
    const st = outingStats(run.strokes, S.speed, S.t0, S.t1);
    keepFile(file, { startedAt: meta.startedAt || new Date(S.t0).toISOString(), distance_m: Math.round(st.dist), sec: st.sec, split_s: Number.isFinite(st.split) ? Math.round(st.split * 10) / 10 : undefined, strokes: st.strokes, motion: motion.n, boat: meta.boat })
      .catch((e) => console.warn('Could not keep the file in this browser', e));
  }
}
const failed = (e) => { console.error(e); toast('Could not open that: ' + e.message, 8000); };

async function openRecorded(x, opts = {}) {
  try {
    status('Reading…');
    const reader = await csvOutingReader(await outingFiles(x));
    await openReader(reader, reader.src, { ...opts, key: x.id, query: '?outing=' + encodeURIComponent(x.id) });
  } catch (e) { failed(e); }
}
export async function openFile(list, opts = {}) {
  const f = [...list].find((x) => /\.parquet$/i.test(x.name));
  if (!f) { toast('That is not an outing .parquet. Open one downloaded from strokerate.app.'); return; }
  try {
    const { blobBuffer, parquetOutingReader } = await import('../js/parquet.js');
    const reader = await parquetOutingReader(blobBuffer(f));
    reader.name = f.name.replace(/\.parquet$/i, '');
    const id = fileId(f);
    await openReader(reader, { blob: f }, { ...opts, key: 'file:' + id, query: '?file=' + encodeURIComponent(id), file: opts.kept ? null : f });
  } catch (e) { failed(e); }
}
async function openKept(id, opts = {}) {
  let f = null;
  try { f = await getFile(id); } catch (e) {}
  if (!f) { toast('That file is no longer in this browser. Open it again from where you saved it.', 8000); return showHome(); }
  return openFile([f], { ...opts, kept: true });
}
async function openUrl(url, key, query, opts) {
  const { urlBuffer, parquetOutingReader } = await import('../js/parquet.js');
  const reader = await parquetOutingReader(await urlBuffer(url));
  await openReader(reader, { url }, { ...opts, key, query });
}
async function openExample(opts = {}) {
  try { status('Fetching the example…'); await openUrl(EXAMPLE_URL, 'example', '?example', opts); } catch (e) { failed(e); }
}
async function openPublished(id, opts = {}) {
  try {
    status('Fetching the outing…');
    const src = await publishedSource(id);
    if (typeof src !== 'string') throw new Error('publishing is not set up here');
    await openUrl(src, 'pub:' + id, '?pub=' + encodeURIComponent(id), opts);
  } catch (e) { failed(e); }
}

function showMeta() {
  const { meta, name } = S.outing;
  $('meta').textContent = S.key === 'example' ? 'Example outing'
    : String(S.key).startsWith('pub:') ? 'Published outing'
    : when(meta.startedAt ? new Date(meta.startedAt) : new Date(S.t0), { year: true }) || name;
  const boat = boatText(boatOf(S.key, meta.boat));
  $('boat-slot').textContent = boat;
  $('boat-slot').hidden = !boat;
}

export function showHome() {
  navSeq++;
  setPlay(false);
  for (const p of Object.values(S.plots)) p.destroy();
  S.plots = {}; S.outing = null; S.key = null; S.tuned = null;
  $('empty').hidden = false; $('sd').hidden = true; $('pick').hidden = true; $('to-dash').hidden = true;
  status('');
  renderList($('home-list'));
}

export async function route() {
  const q = new URLSearchParams(location.search), t = Math.max(0, +q.get('t') || 0);
  const want = q.has('example') ? 'example' : q.has('pub') ? 'pub:' + q.get('pub') : q.has('outing') ? q.get('outing') : q.has('file') ? 'file:' + q.get('file') : null;
  if (S.outing && want === S.key) return seek(t * 1000);
  const opts = { fromAddress: true, t };
  if (want === null) return showHome();
  if (want === 'example') return openExample(opts);
  if (q.has('pub')) return openPublished(q.get('pub'), opts);
  if (q.has('file')) return openKept(q.get('file'), opts);
  const x = (await outingsHere()).rec.find((s) => s.id === want);
  if (x) return openRecorded(x, opts);
  toast('That outing is not in this browser. Outings stay on the phone they were rowed with.', 8000);
  showHome();
}
