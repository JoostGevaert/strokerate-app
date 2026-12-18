// The download menu: the outing as .parquet (full or anonymized), or per stroke and per 500 m as CSV.
import { download } from '../js/recorder.js';
import { split } from '../js/format.js';
import { outingStats, toCsv } from './outing.js';
import { outingFileName } from '../js/names.js';
import { status, tick, toast } from './open.js';
import { $, S } from './state.js';
import { pieceRows, strokeRows } from './tables.js';

// One tidy GeoParquet file per outing. The writer loads only when asked for.
// Where the browser can (desktop Chrome and Edge), it asks where to save; it has
// to ask straight after the click, so before the file is written. Elsewhere
// (Firefox, Safari, phones, or inside a frame) it is a normal download.
// anon: the anonymized copy (anonymize.js), as Publish would send it.
// What the file names are made of (names.js): the outing's own info where it has
// it, else what the dashboard measured.
function nameInfo() {
  const m = S.outing?.meta || {};
  let st = {};
  try { st = outingStats(S.tuned.strokes, S.speed, S.t0, S.t1); } catch (e) {}
  const timed = Number.isFinite(Date.parse(m.endedAt) - Date.parse(m.startedAt));
  return { startedAt: m.startedAt, endedAt: m.endedAt, sec: timed ? undefined : st.sec, boat: m.boat, distance_m: Number.isFinite(m.distance_m) ? m.distance_m : st.dist, split_s: st.split };
}
export async function saveParquet(files, anon = false) {
  let handle = null;
  const name = outingFileName(nameInfo(), 'outing', { anon });
  if (window.showSaveFilePicker) {
    try {
      handle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: 'GeoParquet outing', accept: { 'application/vnd.apache.parquet': ['.parquet'] } }] });
    } catch (e) {
      if (e.name === 'AbortError') return; // cancelled
      handle = null;                       // not allowed here: download instead
    }
  }
  try {
    status(anon ? 'Anonymizing…' : 'Writing Parquet…'); await tick();
    let file;
    if (anon) file = await (await import('../js/anonymize.js')).anonymizedParquetFile(files);
    else file = await (await import('../js/parquet.js')).outingParquetFile(files);
    file = new File([file], name, { type: file.type });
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
  ['from_m', (r) => r.from, 0], ['to_m', (r) => r.to, 0], ['start_s', (r) => r.start, 2], ['elapsed_s', (r) => r.sec, 2], ['rowing_s', (r) => r.rowSec, 2],
  ['split_s_per_500m', (r) => splitSec(r.split), 1], ['split', (r) => splitText(r.split)], ['rate_spm', (r) => r.rate, 1],
  ['strokes', (r) => r.strokes], ['m_per_stroke', (r) => r.mPerStroke, 2],
  ['drive_s', (r) => r.drive, 2], ['recovery_s', (r) => r.recovery, 2], ['recovery_per_drive', (r) => r.ratio, 2],
];
export function saveCsv(kind) {
  const name = outingFileName(nameInfo(), kind === 'strokes' ? 'stroke' : '500m-split');
  const text = kind === 'strokes' ? toCsv(STROKE_CSV, strokeRows()) : toCsv(PIECE_CSV, pieceRows());
  download([new File([text], name, { type: 'text/csv' })]);
  toast('Saved ' + name + ' to your downloads');
}
export const saveMenu = $('save-menu');
export function setSaveMenu(open) {
  saveMenu.hidden = !open; $('parquet').setAttribute('aria-expanded', String(open));
  // It hangs from the button's right edge; on a phone, where the button sits further
  // left, it moves right just enough to stay on screen.
  saveMenu.style.right = '';
  if (open) { const r = saveMenu.getBoundingClientRect(); if (r.left < 8) saveMenu.style.right = (r.left - 8) + 'px'; }
}
