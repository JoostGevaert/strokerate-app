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
import { parquetWriteBuffer, parquetReadObjects, parquetMetadata, parquetMetadataAsync, parquetRead } from '../vendor/hyparquet/hyparquet.js';

export const FORMAT_VERSION = 1;
export const MATCH_MS = 100;

const MOTION = ['interval_ms', 'ax', 'ay', 'az', 'gx', 'gy', 'gz', 'rot_alpha', 'rot_beta', 'rot_gamma'];
const DELTA = new Set(['time', 'gps_time', 'gps_fix_time']);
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
    // times rise by a few ms per row: stored as the steps between them (delta encoding),
    // they take a third of the space they take written out in full
    columnData: columns.map(([name, , data]) => ({ name, data, ...(DELTA.has(name) ? { encoding: 'DELTA_BINARY_PACKED' } : {}) })),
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

// What the file says about itself: the outing info, and which columns it has.
// Throws, with a message for people, when it is not an outing .parquet this page can show.
function outingInfo(md) {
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
  return { info, have };
}

// Reading an outing .parquet in parts, so the dashboard can show the map before
// the motion data is in. `file` is an AsyncBuffer ({ byteLength, slice(start, end) }
// resolving to an ArrayBuffer): blobBuffer() for a file in this browser, urlBuffer()
// for one on a server, where only the parts asked for are downloaded.
// Returns { info, meta (outing info), span: { t0, t1 } in ms or null, gps(), motion() }.
// gps() resolves to the fixes [{ t, lat, lon, accuracy, speed }] and reads only those
// columns (about 4% of the file); motion() to { n, t, lx, ly, lz, gx, gy, gz } as parseMotion gives.
const TS = { timestampFromMicroseconds: (us) => Number(us) / 1000, timestampFromMilliseconds: (ms) => Number(ms) };
export async function parquetOutingReader(file) {
  let md;
  try { md = await parquetMetadataAsync(file, { initialFetchSize: file.tail || 64 * 1024 }); } // urlBuffer has that much already
  catch (e) { throw new Error('This file is not a readable .parquet. It may be damaged, or cut off in the download'); }
  const { info, have } = outingInfo(md);
  // types: { column: Float32Array or Float64Array } to read those columns straight into
  // typed arrays (empty values as NaN); the others become plain arrays (empty: null).
  const read = async (names, types = {}) => {
    const rows = Number(md.num_rows);
    const cols = Object.fromEntries(names.filter((c) => have.has(c)).map((c) => [c, types[c] ? new types[c](rows) : new Array(rows)]));
    try {
      await parquetRead({ file, metadata: md, columns: Object.keys(cols), parsers: TS, onChunk: ({ columnName, columnData, rowStart }) => {
        const out = cols[columnName];
        if (types[columnName]) for (let i = 0; i < columnData.length; i++) { const v = columnData[i]; out[rowStart + i] = v == null ? NaN : v; }
        else for (let i = 0; i < columnData.length; i++) out[rowStart + i] = columnData[i];
      } });
    } catch (e) { throw new Error('This strokerate outing could not be read. Part of the file may be damaged'); }
    return cols;
  };
  return {
    info,
    meta: info.outing || {},
    span: timeSpan(md),
    async gps() {
      const c = await read(['gps_time', 'gps_fix_time', 'lat', 'lon', 'accuracy_m', 'speed_mps']);
      const fin = (a, i) => (a && Number.isFinite(a[i]) ? a[i] : null);
      const fixes = [];
      const n = c.lat ? c.lat.length : 0;
      for (let i = 0; i < n; i++) {
        const lat = c.lat[i], lon = c.lon?.[i];
        if (lat == null || lon == null) continue;
        const t = fin(c.gps_time, i) ?? fin(c.gps_fix_time, i);
        if (t === null || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) continue;
        if (fixes.length && t < fixes[fixes.length - 1].t) continue;
        fixes.push({ t, lat, lon, accuracy: fin(c.accuracy_m, i), speed: fin(c.speed_mps, i) });
      }
      return fixes;
    },
    async motion() {
      const F = Float32Array;
      const c = await read(['time', 'interval_ms', 'ax', 'ay', 'az', 'gx', 'gy', 'gz'], { time: Float64Array, interval_ms: F, ax: F, ay: F, az: F, gx: F, gy: F, gz: F });
      const rows = c.time.length, none = new F(rows).fill(NaN);
      const out = { t: c.time, lx: c.ax || none, ly: c.ay || none, lz: c.az || none, gx: c.gx, gy: c.gy, gz: c.gz };
      const iv = c.interval_ms || none;
      // keep the rows of motion samples (not a GPS fix on a row of its own), with time
      // going forward, moving them up in place
      let n = 0, last = -Infinity;
      for (let i = 0; i < rows; i++) {
        if (Number.isNaN(out.gx[i]) && Number.isNaN(out.lx[i]) && Number.isNaN(iv[i])) continue;
        const t = out.t[i];
        if (!Number.isFinite(t) || t < last) continue;
        last = t;
        if (n !== i) for (const k in out) out[k][n] = out[k][i];
        n++;
      }
      // each its own copy (also of `none`), of just the rows kept: it goes to another thread whole
      for (const k in out) out[k] = out[k].slice(0, n);
      return { n, ...out };
    },
  };
}
// First and last `time` from the footer's statistics (ms), or null where it has none.
function timeSpan(md) {
  let t0 = Infinity, t1 = -Infinity;
  const ms = (v) => (v instanceof Date ? v.getTime() : typeof v === 'bigint' ? Number(v) / 1000 : typeof v === 'number' ? v / 1000 : NaN);
  for (const rg of md.row_groups || []) {
    const st = rg.columns.find((c) => c.meta_data?.path_in_schema?.[0] === 'time')?.meta_data?.statistics;
    const a = ms(st?.min_value ?? st?.min), b = ms(st?.max_value ?? st?.max);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    t0 = Math.min(t0, a); t1 = Math.max(t1, b);
  }
  return t1 > t0 ? { t0, t1 } : null;
}

// A file in this browser as an AsyncBuffer: each read takes only its own bytes.
export const blobBuffer = (blob) => ({ byteLength: blob.size, slice: (a, b) => blob.slice(a, b).arrayBuffer() });

// A file on a server as an AsyncBuffer, read with HTTP range requests. The first
// request asks for the end of the file, where the footer is, and learns the size
// from it. A server (or cache) that ignores ranges sends the whole file at once,
// which is then read from memory.
export async function urlBuffer(url, { tail = 64 * 1024, fetch: get = fetch } = {}) {
  const res = await get(url, { headers: { Range: 'bytes=-' + tail } });
  if (res.status === 404) throw Object.assign(new Error('not found'), { status: 404 });
  if (!res.ok) throw Object.assign(new Error('the server said ' + res.status), { status: res.status });
  const body = await res.arrayBuffer();
  const total = res.status === 206 ? Number((res.headers.get('Content-Range') || '').split('/')[1]) : NaN;
  if (res.status !== 206 || !Number.isFinite(total)) { const whole = body; return { byteLength: whole.byteLength, slice: async (a, b) => whole.slice(a, b), whole: async () => whole, url: null }; }
  const tailStart = total - body.byteLength;
  const parts = new Map(); // the same range asked twice is fetched once
  const slice = (a, b = total) => {
    if (a >= tailStart) return Promise.resolve(body.slice(a - tailStart, b - tailStart));
    const k = a + '-' + b;
    if (!parts.has(k)) parts.set(k, get(url, { headers: { Range: `bytes=${a}-${b - 1}` } }).then(async (r) => {
      if (r.status !== 206) { const all = await r.arrayBuffer(); if (all.byteLength !== total) throw new Error('the file changed on the server'); return all.slice(a, b); }
      return r.arrayBuffer();
    }));
    return parts.get(k);
  };
  return { byteLength: total, slice, whole: () => slice(0, total), url: res.url || url, tail: body.byteLength };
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
  const { info, have } = outingInfo(md);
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
