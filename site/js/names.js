// File names for an outing, so it is easy to find back in a downloads folder:
//   2026-12-16T10-18_1x_11.9km_1h11m_2m59split_outing.parquet   (start in local time)
//   2026-12-16T10-18_1x_11.9km_1h11m_2m59split_stroke.csv
//   2026-12-16T10-18_1x_11.9km_1h11m_2m59split_500m-split.csv
//   1x_11.9km_1h11m_2m59split_anonymized_outing.parquet          (no date or time)
// Only what does not depend on stroke detection: boat, GPS distance, time from
// Start to Stop, and the average split while rowing (split_s; from the strokes),
// or else from distance and time. Missing fields are left out.
// No colons: Windows does not allow them.
import { BOAT_CODES, boatSlug } from './boats.js';

const pad = (n) => String(n).padStart(2, '0');
function stamp(iso) {
  const d = new Date(iso);
  if (isNaN(d) || d.getFullYear() < 1971) return ''; // the example and anonymized outings start in 1970
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}-${pad(d.getMinutes())}`;
}
function duration(sec) {
  const m = Math.floor(sec / 60);
  return m >= 60 ? `${Math.floor(m / 60)}h${pad(m % 60)}m` : m ? `${m}m` : `${Math.floor(sec)}s`;
}

// info: { startedAt, endedAt or sec, boat, distance_m, split_s }; the split may
// also come as split_s_per_500m or summary.split_s_per_500m (a file's or the Worker's info).; kind: 'outing', 'stroke' or '500m-split'.
export function outingFileName(info = {}, kind = 'outing', { anon = false } = {}) {
  const sec = Number.isFinite(info.sec) ? info.sec : (Date.parse(info.endedAt) - Date.parse(info.startedAt)) / 1000;
  const m = info.distance_m;
  const sp = [info.split_s, info.split_s_per_500m, info.summary?.split_s_per_500m].find((x) => Number.isFinite(x) && x > 0);
  const parts = [
    anon ? '' : stamp(info.startedAt || info.id),
    BOAT_CODES.includes(info.boat) ? info.boat : '',
    Number.isFinite(m) && m > 0 ? (m / 1000).toFixed(1) + 'km' : '',
    Number.isFinite(sec) && sec > 0 ? duration(sec) : '',
    Number.isFinite(m) && m > 0 && sec > 0 ? (() => { const s = Math.floor(sp ?? sec / (m / 500)); return s < 600 ? `${Math.floor(s / 60)}m${pad(s % 60)}split` : ''; })() : '',
    anon ? 'anonymized' : '',
    kind,
  ].filter(Boolean);
  return parts.join('_') + (kind === 'outing' ? '.parquet' : '.csv');
}

// The readable part of a published outing's id (the Worker adds a random part):
// 4xplus_11.9km_1h11m_2m59split. No date, as in the anonymized file name.
export function outingSlug(info = {}) {
  const base = outingFileName({ ...info, boat: undefined }, 'x', { anon: true }).replace(/_?anonymized_x\.csv$/, '');
  return [boatSlug(info.boat), base].filter(Boolean).join('_');
}
