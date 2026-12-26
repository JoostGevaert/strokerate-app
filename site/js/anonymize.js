// Anonymizing an outing before it leaves the phone, and checking that an outing
// .parquet is anonymized (the publish Worker runs the same check).
//
// What anonymize() changes, on the outing's CSV text and outing info:
// - Time: every timestamp moves so the outing starts at 1970-01-01 00:00:00 UTC
//   (Unix time 0). The GPS fix times go onto the same clock as the motion data,
//   which also removes any offset between the phone's clock and the GPS.
// - Place: the track moves so it starts at 0° N 0° E (Null Island), with its
//   shape, size and direction kept: each fix keeps its distance east and north
//   of the start, measured on the ground. Heading and speed stay as they were.
// - Height: altitude is dropped (a lake or river's height above sea level can
//   tell where it is).
// - Outing info keeps only start, end, strokes, distance and whether the phone
//   was an Android or an iPhone. The id, the full user agent and anything
//   else go.
// The motion data (accelerometer, rotation rate) stays as recorded.
// No DOM here: it runs in Node tests and in the Worker.

import { BOAT_CODES } from './boats.js';
import { outingFileName } from './names.js';

export const ANON_ID = 'anonymized';

// The bar for open data (listed outings; unlisted share links have none). Kept low at
// first (joost, 2026-12-18): enough to keep out taps on the jetty and car rides.
export const OPEN_DATA = { minM: 500, minSec: 180, minStrokes: 20, maxMps: 8 }; // an eight's world best is ~6.3 m/s; current and wind add a bit
// info: { distance_m, sec, moving_s, strokes, boat }. Returns what is wrong, for people.
// The boat is checked only when info has the key: the Worker passes it, the
// browser leaves it out because the publish dialog asks for a missing boat.
export function openDataProblems(info = {}) {
  const { distance_m: m, sec, moving_s: mv, strokes } = info;
  const bad = [];
  if ('boat' in info && !BOAT_CODES.includes(info.boat)) bad.push('no boat class');
  if (!(m >= OPEN_DATA.minM)) bad.push(Number.isFinite(m) ? 'shorter than 500 m' : 'no GPS distance');
  if (!(sec >= OPEN_DATA.minSec)) bad.push('shorter than 3 minutes');
  if (Number.isFinite(strokes) && strokes < OPEN_DATA.minStrokes) bad.push('fewer than 20 strokes');
  const t = mv > 0 ? mv : sec; // the average while moving, where known
  if (m > 0 && t > 0 && m / t > OPEN_DATA.maxMps) bad.push('faster on average than any rowing boat');
  return bad;
}
export const MAX_DEG = 2;               // a published track stays within 2° (~220 km) of Null Island
export const MAX_MS = 2 * 86400_000;    // and within 2 days of 1 Jan 1970
export const ANON_META_KEYS = ['id', 'startedAt', 'endedAt', 'ua', 'source', 'strokes', 'distance_m', 'moving_s', 'boat', 'summary'];
// outing.summary (summary.js): six numbers and the detector's name
const SUMMARY_KEYS = ['distance_m', 'duration_s', 'split_s_per_500m', 'strokes', 'rate_spm', 'm_per_stroke', 'stroke_detector'];
const summaryOk = (x) => x && typeof x === 'object' && Object.entries(x).every(([k, v]) => SUMMARY_KEYS.includes(k) && (k === 'stroke_detector' ? typeof v === 'string' && v.length < 40 : v === null || Number.isFinite(v)));
const ANON_UA = ['', 'Android', 'iOS'];

const table = (text) => {
  const lines = (text || '').trim().split('\n');
  return { head: lines[0] ? lines[0].trim().split(',') : [], rows: lines.slice(1).filter((l) => l.trim()).map((l) => l.trim().split(',')) };
};
const csv = (t) => [t.head.join(','), ...t.rows.map((r) => r.join(','))].join('\n') + '\n';
const num = (v) => (v === undefined || v === '' ? NaN : +v);
const min = (a) => a.reduce((x, y) => Math.min(x, y), Infinity);
const max = (a) => a.reduce((x, y) => Math.max(x, y), -Infinity);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const platform = (ua) => (/Android/i.test(ua || '') ? 'Android' : /iPhone|iPad|iOS/i.test(ua || '') ? 'iOS' : '');

// Seconds spent moving (GPS speed of at least 1 m/s between fixes up to 10 s
// apart), from the GPS CSV text: for the average speed while moving.
export function movingSeconds(gpsText) {
  const g = table(gpsText || '');
  const gi = Object.fromEntries(g.head.map((h, i) => [h, i]));
  let sec = 0, p = null;
  for (const r of g.rows) {
    const t = Number.isFinite(num(r[gi.recv_ms])) ? num(r[gi.recv_ms]) : num(r[gi.t_ms]);
    const la = num(r[gi.lat]), lo = num(r[gi.lon]);
    if (!Number.isFinite(t) || !Number.isFinite(la) || !Number.isFinite(lo)) continue;
    if (p) {
      const dt = (t - p[0]) / 1000, rad = Math.PI / 180;
      const d = Math.hypot((lo - p[2]) * rad * Math.cos((la + p[1]) / 2 * rad), (la - p[1]) * rad) * 6371000;
      if (dt > 0 && dt <= 10 && d / dt >= 1) sec += dt;
    }
    p = [t, la, lo];
  }
  return Math.round(sec);
}

// { motion, gps: CSV text, meta: outing info } -> the same, anonymized.
export function anonymize({ motion, gps, meta = {} }) {
  const m = table(motion || 't_ms\n'), g = table(gps || 't_ms,recv_ms,lat,lon\n');
  const mi = Object.fromEntries(m.head.map((h, i) => [h, i]));
  const gi = Object.fromEntries(g.head.map((h, i) => [h, i]));
  const recv = (r) => (Number.isFinite(num(r[gi.recv_ms])) ? num(r[gi.recv_ms]) : num(r[gi.t_ms]));

  const times = [...m.rows.map((r) => num(r[mi.t_ms])), ...g.rows.map(recv)].filter(Number.isFinite);
  const t0 = times.length ? min(times) : 0;
  // GPS fix time minus arrival time on the phone's clock: ~0 normally, but it can be minutes
  const fixOffset = median(g.rows.map((r) => num(r[gi.t_ms]) - num(r[gi.recv_ms])).filter(Number.isFinite));

  const ms = (x, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '');
  for (const r of m.rows) r[mi.t_ms] = ms(num(r[mi.t_ms]) - t0);

  const start = g.rows.find((r) => Math.abs(num(r[gi.lat])) <= 90 && Math.abs(num(r[gi.lon])) <= 180);
  const lat0 = start ? num(start[gi.lat]) : 0, lon0 = start ? num(start[gi.lon]) : 0;
  const k = Math.cos(lat0 * Math.PI / 180); // a degree east is this much shorter than at the equator
  const deg = (x) => (Number.isFinite(x) ? String(Math.round(x * 1e7) / 1e7) : '');
  for (const r of g.rows) {
    const t = num(r[gi.t_ms]), rv = num(r[gi.recv_ms]);
    if (gi.t_ms !== undefined) r[gi.t_ms] = ms(Number.isFinite(rv) ? t - fixOffset - t0 : t - t0, 0);
    if (gi.recv_ms !== undefined) r[gi.recv_ms] = ms(rv - t0, 0);
    const lat = num(r[gi.lat]), lon = num(r[gi.lon]);
    const ok = Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    const dLon = ((lon - lon0 + 540) % 360) - 180; // across the date line too
    if (gi.lat !== undefined) r[gi.lat] = ok ? deg(lat - lat0) : '';
    if (gi.lon !== undefined) r[gi.lon] = ok ? deg(dLon * k) : '';
    for (const c of ['altitude_m', 'altitude_accuracy_m']) if (gi[c] !== undefined) r[gi[c]] = '';
  }

  const last = [...m.rows.map((r) => num(r[mi.t_ms])), ...g.rows.map((r) => num(r[gi.recv_ms]))].filter(Number.isFinite);
  const info = {
    id: ANON_ID,
    startedAt: new Date(0).toISOString(),
    endedAt: new Date(Math.round(last.length ? max(last) : 0)).toISOString(),
    ua: platform(meta.ua),
    source: ANON_ID,
  };
  // no top-level strokes: that was the app's live count, maybe from an older
  // detector; summary.strokes is the count, with the detector that made it
  if (Number.isFinite(meta.distance_m)) info.distance_m = meta.distance_m;
  const mv = movingSeconds(gps);
  if (mv > 0) info.moving_s = mv;
  if (BOAT_CODES.includes(meta.boat)) info.boat = meta.boat;
  if (summaryOk(meta.summary)) info.summary = meta.summary;
  return { motion: csv(m), gps: csv(g), meta: info };
}

// The outing's files ({ name, text() }: motion.csv, gps.csv, outing.json) -> an
// anonymized outing .parquet (a File), named like 1x_11.9km_1h11m_2m59split_anonymized_outing.parquet (names.js).
export async function anonymizedParquetFile(files) {
  let motion = null, gps = null, meta = {};
  for (const f of files) {
    const name = f.name || '';
    if (/\.json$/i.test(name)) { try { meta = JSON.parse(await f.text()); } catch (e) { meta = {}; } continue; }
    if (!/\.csv$/i.test(name)) continue;
    const text = await f.text();
    if (/-motion\.csv$/i.test(name) || /^t_ms,interval_ms,/.test(text)) motion = text;
    else if (/-gps\.csv$/i.test(name) || /^t_ms,recv_ms,lat/.test(text)) gps = text;
  }
  const { outingParquet } = await import('./parquet.js');
  // the summary from the outing as rowed (moving it to Null Island changes nothing in it)
  const summary = await (await import('./summary.js')).outingSummary({ motion, gps }).catch(() => null);
  const buf = outingParquet(anonymize({ motion, gps, meta: summary ? { ...meta, summary } : meta }));
  return new File([buf], outingFileName(summary ? { ...meta, summary } : meta, 'outing', { anon: true }), { type: 'application/vnd.apache.parquet' });
}

// Checks an outing .parquet's metadata (hyparquet's parquetMetadata()) without
// reading its data: the column statistics hold each column's lowest and highest
// value. Returns a list of problems, empty when it is a strokerate outing that
// anonymize() could have written. It guards against mistakes (a full outing
// sent by accident), not against someone who forges statistics on purpose.
export const ANON_COLUMNS = ['time', 'interval_ms', 'ax', 'ay', 'az', 'gx', 'gy', 'gz', 'rot_alpha', 'rot_beta', 'rot_gamma',
  'gps_time', 'gps_fix_time', 'lat', 'lon', 'accuracy_m', 'altitude_m', 'altitude_accuracy_m', 'speed_mps', 'heading_deg', 'geometry'];
const TIME_COLUMNS = ['time', 'gps_time', 'gps_fix_time'];
export function anonymityProblems(md) {
  const bad = [];
  const kv = Object.fromEntries((md.key_value_metadata || []).map((x) => [x.key, x.value]));
  const extraKeys = Object.keys(kv).filter((k) => k !== 'geo' && k !== 'strokerate');
  if (extraKeys.length) bad.push('unexpected file metadata: ' + extraKeys.join(', '));
  let info = null;
  try { info = JSON.parse(kv.strokerate); } catch (e) {}
  if (!info || !['strokerate-outing', 'strokerate-session'].includes(info.format)) return [...bad, 'not a strokerate outing'];
  const s = info.outing || info.session || {};
  const extra = Object.keys(s).filter((k) => !ANON_META_KEYS.includes(k));
  if (extra.length) bad.push('outing info has ' + extra.join(', '));
  if (s.id !== ANON_ID || s.source !== ANON_ID) bad.push('not marked anonymized');
  if (s.startedAt !== new Date(0).toISOString()) bad.push('does not start on 1 Jan 1970');
  if (!(Date.parse(s.endedAt) >= 0 && Date.parse(s.endedAt) < MAX_MS)) bad.push('ends later than 2 Jan 1970');
  if (!ANON_UA.includes(s.ua ?? '')) bad.push('outing info names the phone');
  if (s.boat !== undefined && !BOAT_CODES.includes(s.boat)) bad.push('unknown boat');
  if (s.summary !== undefined && !summaryOk(s.summary)) bad.push('unexpected summary');

  const names = (md.schema || []).slice(1).map((c) => c.name);
  if (names.join() !== ANON_COLUMNS.join()) bad.push('columns differ from a strokerate outing');

  const rows = md.row_groups || [];
  for (const rg of rows) {
    for (const c of rg.columns) {
      const name = c.meta_data?.path_in_schema?.join('.');
      const st = c.meta_data?.statistics;
      const n = Number(rg.num_rows), nulls = st ? Number(st.null_count) : NaN;
      if (!st) { bad.push(name + ' has no statistics'); continue; }
      if (name === 'altitude_m' || name === 'altitude_accuracy_m') { if (nulls !== n) bad.push(name + ' is not empty'); continue; }
      if (nulls === n) continue; // all empty
      const lo = st.min_value, hi = st.max_value;
      if (lo === undefined || hi === undefined) { if (name !== 'geometry') bad.push(name + ' has no min/max'); continue; }
      if (TIME_COLUMNS.includes(name)) {
        const a = +new Date(lo), b = +new Date(hi);
        if (!(a >= 0 && b < MAX_MS)) bad.push(name + ' is not near 1 Jan 1970');
      }
      if ((name === 'lat' || name === 'lon') && !(Math.abs(lo) <= MAX_DEG && Math.abs(hi) <= MAX_DEG)) bad.push(name + ' is not near Null Island');
    }
  }
  let geo = null;
  try { geo = JSON.parse(kv.geo || 'null'); } catch (e) { bad.push('geo metadata is not JSON'); }
  const bbox = geo?.columns?.geometry?.bbox;
  if (bbox && !bbox.every((v) => Math.abs(v) <= MAX_DEG)) bad.push('geo bbox is not near Null Island');
  return [...new Set(bad)];
}
