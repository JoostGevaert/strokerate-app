import { test } from 'node:test';
import assert from 'node:assert/strict';
import { when } from '../site/js/format.js';

test('dates: day before month, 24-hour, same on every phone', () => {
  const d = new Date(2026, 11, 16, 9, 5);
  assert.equal(when(d), 'Wed 16 Dec, 09:05');
  assert.equal(when(d, { year: true }), 'Wed 16 Dec 2026, 09:05');
  assert.equal(when(new Date(2026, 11, 16, 21, 40)), 'Wed 16 Dec, 21:40');
  assert.equal(when('nonsense'), '');
});
