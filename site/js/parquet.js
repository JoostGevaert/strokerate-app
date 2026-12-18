// Turns one recorded outing into a single tidy GeoParquet file.
//
// One row per motion sample, in time order. A GPS fix is put on the first
// motion sample at or after the moment it arrived (within MATCH_MS), so the
// GPS columns are filled on about one row in 60 and empty (null) elsewhere;
// a fix with no motion sample close enough gets a row of its own. Nothing
// recorded is dropped: gps_time keeps each fix's own arrival time.
//
// The fix position is also written as a `geometry` point column, with both the
// Parquet GEOMETRY logical type (GeoParquet 2.0 / Parquet 2.11 native) and the
// GeoParquet 1.1 'geo' metadata, so DuckDB, GDAL/QGIS and GeoPandas all read it
// as geometry. Outing info (start, end, phone, ...) goes in the file's
// key-value metadata under 'strokerate'.
//
// Works on the CSV text the phone stores, so the same code serves outings
// from IndexedDB and dropped .zip files. No DOM here: it runs in Node tests.

import { outingFileName } from './names.js';
import { parquetWriteBuffer, parquetReadObjects, parquetMetadata } from '../vendor/hyparquet/hyparquet.js';

export const FORMAT_VERSION = 1;
export const MATCH_MS = 100;

const MOTION = ['interval_ms', 'ax', 'ay', 'az', 'gx', 'gy', 'gz', 'rot_alpha', 'rot_beta', 'rot_gamma'];
const GPS = ['accuracy_m', 'altitude_m', 'altitude_accuracy_m', 'speed_mps', 'heading_deg'];

// CSV text -> { name: Float64Array } for the wanted columns (NaN when empty).
export function csvColumns(text, wanted) {
  const nl = text.indexOf('\n');
  const head = (nl < 0 ? text : text.slice(0, nl)).trim().split(',');
  const idx = wanted.map((w) => head.indexOf(w));
  const cols = wanted.map(() => []);
  let p = nl < 0 ? text.length : nl + 1;
  while (p < text.length) {
    let e = text.indexOf('\n', p);
    if (e < 0) e = text.length;
    const line = text.slice(p, e).trim();
    if (line) {
      const c = line.split(',');
      for (let k = 0; k < idx.length; k++) {
        const v = idx[k] >= 0 ? c[idx[k]] : undefined;
        cols[k].push(v === undefined || v === '' ? NaN : +v);
      }
    }
    p = e + 1;
  }
  const out = {};
  wanted.forEach((w, k) => { out[w] = Float64Array.from(cols[k]); });
  out.rows = cols.length ? cols[0].length : 0;
  out.has = (w) => idx[wanted.indexOf(w)] >= 0;
  return out;
}

// Only plain values from outing.json travel into the file's metadata, plus
// the summary object (itself plain values, see summary.js).
function plainMeta(meta, nested = true) {
  const out = {};
  if (!meta || typeof meta !== 'object') return out;
  for (const [k, v] of Object.entries(meta)) {
    if (typeof v === 'string') out[k] = v.slice(0, 500);
    else if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
    else if (nested && k === 'summary' && v && typeof v === 'object') out[k] = plainMeta(v, false);
  }
  return out;
}

const fin = (x) => (Number.isFinite(x) ? x : null);
const micros = (ms) => (Number.isFinite(ms) ? BigInt(Math.round(ms * 1000)) : null);

// Builds the tidy rows. Exported for tests.
export function tidyRows(motionText, gpsText) {
  const m = csvColumns(motionText || 't_ms\n', ['t_ms', ...MOTION]);
  const g = csvColumns(gpsText || 't_ms\n', ['t_ms', 'recv_ms', 'lat', 'lon', ...GPS]);

  // motion samples in time order (stable, rows with no time dropped)
  const mi = [];
  for (let i = 0; i < m.rows; i++) if (Number.isFinite(m.t_ms[i])) mi.push(i);
  mi.sort((a, b) => m.t_ms[a] - m.t_ms[b] || a - b);

  // fixes in arrival order; the phone's own clock (recv_ms) when there is one
  const fixes = [];
  for (let j = 0; j < g.rows; j++) {
    const t = Number.isFinite(g.recv_ms[j]) ? g.recv_ms[j] : g.t_ms[j];
    if (Number.isFinite(t)) fixes.push({ j, t });
  }
  fixes.sort((a, b) => a.t - b.t || a.j - b.j);

  // rows: { t, m: motion index or -1, g: gps index or -1 }
  const rows = mi.map((i) => ({ t: m.t_ms[i], m: i, g: -1 }));
  const extra = [];
  let k = 0;
  for (const f of fixes) {
    while (k < rows.length && rows[k].t < f.t) k++;
    if (k < rows.length && rows[k].g < 0 && rows[k].t - f.t <= MATCH_MS) rows[k].g = f.j;
    else extra.push({ t: f.t, m: -1, g: f.j });
  }
  if (extra.length) {
    rows.push(...extra);
    rows.sort((a, b) => a.t - b.t || (a.m < 0) - (b.m < 0));
  }
  return { rows, m, g };
}

// Returns an ArrayBuffer with the .parquet file.
export function outingParquet({ motion, gps, meta } = {}) {
  const { rows, m, g } = tidyRows(motion, gps);
  const n = rows.length;
  const col = (fn) => { const a = new Array(n); for (let r = 0; r < n; r++) a[r] = fn(rows[r]); return a; };
  const mcol = (name) => col((r) => (r.m < 0 ? null : fin(m[name][r.m])));
  const gcol = (name) => col((r) => (r.g < 0 ? null : fin(g[name][r.g])));
  const hasPos = (r) => r.g >= 0 && Math.abs(g.lat[r.g]) <= 90 && Math.abs(g.lon[r.g]) <= 180;

  let bbox = null;
  const geometry = col((r) => {
    if (!hasPos(r)) return null;
    const lon = g.lon[r.g], lat = g.lat[r.g];
    if (!bbox) bbox = [lon, lat, lon, lat];
    else { bbox[0] = Math.min(bbox[0], lon); bbox[1] = Math.min(bbox[1], lat); bbox[2] = Math.max(bbox[2], lon); bbox[3] = Math.max(bbox[3], lat); }
    return { type: 'Point', coordinates: [lon, lat] };
  });

  const ts = { type: 'INT64', repetition_type: 'OPTIONAL', logical_type: { type: 'TIMESTAMP', isAdjustedToUTC: true, unit: 'MICROS' } };
  const f32 = { type: 'FLOAT', repetition_type: 'OPTIONAL' };
  const f64 = { type: 'DOUBLE', repetition_type: 'OPTIONAL' };
  const columns = [
    ['time', { ...ts, repetition_type: 'REQUIRED' }, col((r) => micros(r.t))],
    ...MOTION.map((c) => [c, f32, mcol(c)]),
    ['gps_time', ts, col((r) => (r.g < 0 ? null : micros(Number.isFinite(g.recv_ms[r.g]) ? g.recv_ms[r.g] : g.t_ms[r.g])))],
    ['gps_fix_time', ts, col((r) => (r.g < 0 ? null : micros(g.t_ms[r.g])))],
    ['lat', f64, col((r) => (hasPos(r) ? g.lat[r.g] : null))],
    ['lon', f64, col((r) => (hasPos(r) ? g.lon[r.g] : null))],
    ...GPS.map((c) => [c, f32, gcol(c)]),
    ['geometry', { type: 'BYTE_ARRAY', repetition_type: 'OPTIONAL', logical_type: { type: 'GEOMETRY' } }, geometry],
  ];

  const geo = {
    version: '1.1.0',
    primary_column: 'geometry',
    columns: { geometry: { encoding: 'WKB', geometry_types: ['Point'], ...(bbox ? { bbox } : {}) } },
  };
  const info = {
    format: 'strokerate-outing',
    format_version: FORMAT_VERSION,
    outing: plainMeta(meta),
    rows: n,
    motion_samples: rows.reduce((s, r) => s + (r.m >= 0), 0),
    gps_fixes: rows.reduce((s, r) => s + (r.g >= 0), 0),
    units: { time: 'UTC', interval_ms: 'ms', ax: 'm/s2 without gravity', gx: 'm/s2 with gravity', rot_alpha: 'deg/s', accuracy_m: 'm', speed_mps: 'm/s', heading_deg: 'deg' },
  };

  return parquetWriteBuffer({
    columnData: columns.map(([name, , data]) => ({ name, data })),
    schema: [{ name: 'root', num_children: columns.length }, ...columns.map(([name, el]) => ({ name, ...el }))],
    kvMetadata: [
      { key: 'geo', value: JSON.stringify(geo) },
      { key: 'strokerate', value: JSON.stringify(info) },
    ],
    createdBy: 'strokerate.app',
    rowGroupSize: 100_000,
  });
}

// Same, from an outing's files ({ name, text() }: motion.csv, gps.csv,
// outing.json, as in the zip or from IndexedDB). Returns a File.
export async function outingParquetFile(files) {
  let motion = null, gps = null, meta = {};
  for (const f of files) {
    const name = f.name || '';
    if (/\.json$/i.test(name)) { try { meta = JSON.parse(await f.text()); } catch (e) { meta = {}; } continue; }
    if (!/\.csv$/i.test(name)) continue;
    const text = await f.text();
    if (/-motion\.csv$/i.test(name) || /^t_ms,interval_ms,/.test(text)) motion = text;
    else if (/-gps\.csv$/i.test(name) || /^t_ms,recv_ms,lat/.test(text)) gps = text;
  }
  if (!motion && !gps) throw new Error('No motion.csv or gps.csv found');
  const summary = await (await import('./summary.js')).outingSummary({ motion, gps }).catch(() => null);
  if (summary) meta = { ...meta, summary };
  const buf = outingParquet({ motion, gps, meta });
  return new File([buf], outingFileName(meta), { type: 'application/vnd.apache.parquet' });
}

// The other way: a .parquet from outingParquet back to the outing's files
// (motion.csv, gps.csv, outing.json text), so the dashboard reads it like a zip.
const MOTION_COLS = ['t_ms', ...MOTION];
const GPS_COLS = ['t_ms', 'recv_ms', 'lat', 'lon', ...GPS];
export async function parquetOutingFiles(file) {
  const buf = await file.arrayBuffer();
  // The messages are for people: they name what is wrong with the file, not the reader's internals.
  let md;
  try { md = parquetMetadata(buf); }
  catch (e) { throw new Error('This file is not a readable .parquet. It may be damaged, or cut off in the download'); }
  let info = {};
  for (const kv of md.key_value_metadata || []) {
    if (kv.key === 'strokerate') { try { info = JSON.parse(kv.value); } catch (e) { info = {}; } }
  }
  // Files saved before outings were called outings (Dec 2026) say 'session'.
  if (info.format === 'strokerate-session') info = { ...info, format: 'strokerate-outing', outing: info.session };
  if (info.format !== 'strokerate-outing') throw new Error('This is not an outing .parquet from strokerate.app');
  if (info.format_version > FORMAT_VERSION) throw new Error('This outing was saved by a newer strokerate.app. Reload the page to update it, then try again');
  const have = new Set((md.schema || []).map((c) => c.name));
  const missing = ['time', 'gx', 'gy', 'gz'].filter((c) => !have.has(c));
  if (missing.length) throw new Error('This strokerate outing is missing the ' + missing.join(', ') + ' column' + (missing.length > 1 ? 's' : '') + ', so it cannot be shown');
  let rows;
  try { rows = await parquetReadObjects({
    file: buf,
    columns: ['time', 'interval_ms', 'ax', 'ay', 'az', 'gx', 'gy', 'gz', 'rot_alpha', 'rot_beta', 'rot_gamma', 'gps_time', 'gps_fix_time', 'lat', 'lon', ...GPS].filter((c) => have.has(c)),
    parsers: { timestampFromMicroseconds: (us) => Number(us) / 1000, timestampFromMilliseconds: (ms) => Number(ms) },
  }); }
  catch (e) { throw new Error('This strokerate outing could not be read. Part of the file may be damaged'); }
  const v = (x, n) => (x === null || x === undefined || !Number.isFinite(x) ? '' : n === undefined ? String(Math.round(x * 1e4) / 1e4) : x.toFixed(n));
  const m = [MOTION_COLS.join(',')], g = [GPS_COLS.join(',')];
  for (const r of rows) {
    if (r.gx != null || r.ax != null || r.interval_ms != null) m.push([v(r.time, 1), ...MOTION.map((c) => v(r[c]))].join(','));
    if (r.gps_time != null) g.push([v(r.gps_fix_time, 0), v(r.gps_time, 0), v(r.lat, 7), v(r.lon, 7), ...GPS.map((c) => v(r[c]))].join(','));
  }
  const base = (file.name || 'strokerate-outing.parquet').replace(/\.parquet$/i, '');
  const text = (t) => async () => t;
  return [
    { name: base + '-motion.csv', text: text(m.join('\n') + '\n') },
    { name: base + '-gps.csv', text: text(g.join('\n') + '\n') },
    { name: base + '-outing.json', text: text(JSON.stringify(info.outing || {})) },
  ];
}
