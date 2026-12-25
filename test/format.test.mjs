import { test } from 'node:test';
import assert from 'node:assert/strict';
import { when, totals } from '../site/js/format.js';

test('dates: day before month, 24-hour, same on every phone', () => {
  const d = new Date(2026, 11, 16, 9, 5);
  assert.equal(when(d), 'Wed 16 Dec, 09:05');
  assert.equal(when(d, { year: true }), 'Wed 16 Dec 2026, 09:05');
  assert.equal(when(new Date(2026, 11, 16, 21, 40)), 'Wed 16 Dec, 21:40');
  assert.equal(when('nonsense'), '');
});

test('an outing in a list: km, time and the average split', () => {
  assert.equal(totals({ distance_m: 11875, sec: 4270 }), '11.88 km · 1:11:10 · 2:59.8 /500m');
  assert.equal(totals({ distance_m: 0, sec: 25 }), '0.00 km · 0:25');
  assert.equal(totals({ sec: 25 }), '0:25');
  assert.equal(totals({}), '');
  assert.equal(totals({ distance_m: 11875, sec: 4270, split_s: 125 }), '11.88 km · 1:11:10 · 2:05.0 /500m', 'the split while rowing, where known');
});

import { distance, count } from '../site/js/format.js';
test('distance: meters below 1 km, then km with 2 decimals rounded down', () => {
  assert.deepEqual(distance(0), { text: '0', unit: 'm' });
  assert.deepEqual(distance(999.9), { text: '999', unit: 'm' });
  assert.deepEqual(distance(1000), { text: '1.00', unit: 'km' });
  assert.deepEqual(distance(11889), { text: '11.88', unit: 'km' });
  assert.deepEqual(distance(105432), { text: '105.43', unit: 'km' });
});
test('count: narrow space between thousands', () => {
  assert.equal(count(0), '0');
  assert.equal(count(999), '999');
  assert.equal(count(1188), '1\u202f188');
  assert.equal(count(1234567), '1\u202f234\u202f567');
});
