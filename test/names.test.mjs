import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outingFileName, outingSlug } from '../site/js/names.js';

const start = new Date(2026, 11, 16, 10, 18, 26); // local time
const info = { startedAt: start.toISOString(), endedAt: new Date(+start + 4270e3).toISOString(), boat: '1x', distance_m: 11880 };

test('outing files are named date_boat_distance_time_split_kind', () => {
  assert.equal(outingFileName(info), '2026-12-16T10-18_1x_11.9km_1h11m_2m59split_outing.parquet');
  assert.equal(outingFileName(info, 'stroke'), '2026-12-16T10-18_1x_11.9km_1h11m_2m59split_stroke.csv');
  assert.equal(outingFileName(info, '500m-split'), '2026-12-16T10-18_1x_11.9km_1h11m_2m59split_500m-split.csv');
});
test('anonymized names have no date, and missing fields are left out', () => {
  assert.equal(outingFileName(info, 'outing', { anon: true }), '1x_11.9km_1h11m_2m59split_anonymized_outing.parquet');
  assert.equal(outingFileName({ sec: 1500, distance_m: 4000, boat: '2-' }), '2-_4.0km_25m_3m07split_outing.parquet');
  assert.equal(outingFileName({ sec: 1500, distance_m: 4000, split_s: 125.9 }), '4.0km_25m_2m05split_outing.parquet', 'the split while rowing, where known');
  assert.equal(outingFileName({ sec: 1500, distance_m: 4000, summary: { split_s_per_500m: 125.9 } }), '4.0km_25m_2m05split_outing.parquet', "from a file's summary");
  assert.equal(outingSlug({ sec: 4270, distance_m: 11875, boat: '1x', split_s_per_500m: 155.1 }), '1x_11.9km_1h11m_2m35split', "the Worker's info");
  assert.equal(outingFileName({ startedAt: '1970-01-01T00:00:00Z', boat: 'yacht' }), 'outing.parquet');
});
