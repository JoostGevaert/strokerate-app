// /stroke-detector's handling of a detector's PARAMETERS (site/stroke-detector/params.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PARAMETERS } from '../site/js/stroke-detector.js';
import { findParameters, flatParams, formatParameters, parsePasted, putIntoCode, readParameters } from '../site/stroke-detector/params.js';

const code = readFileSync(new URL('../site/js/stroke-detector.js', import.meta.url), 'utf8');

test('the app detector\'s PARAMETERS are JSON, laid out as Copy values writes them', () => {
  const at = findParameters(code);
  assert.ok(at);
  assert.equal(code.slice(...at), formatParameters(readParameters(PARAMETERS)));
});

test('Put into the code changes only the values', () => {
  const out = putIntoCode(code, { MIN_SWING: 0.7 });
  assert.match(out, /"MIN_SWING": \{ "value": 0.7,/);
  assert.equal(out.replace('"value": 0.7,', '"value": 0.6,'), code);
});

test('a file with flat numbers gets one group with guessed ranges', () => {
  const [g] = readParameters({ A: 2, B: { value: -1 } });
  assert.equal(g.title, 'Parameters');
  assert.deepEqual(flatParams([g]).map((p) => [p.key, p.min, p.max]), [['A', 0, 6], ['B', -3, 0]]);
  assert.deepEqual(readParameters('nope'), []);
});

test('pasted values: JSON in either shape, or NAME: value lines', () => {
  assert.deepEqual(parsePasted('{"MIN_SWING": 0.7}'), { MIN_SWING: 0.7 });
  assert.equal(parsePasted(formatParameters(readParameters(PARAMETERS), { TILT_HOLD: 1.5 })).TILT_HOLD, 1.5);
  assert.deepEqual(parsePasted('MIN_SWING: 0.7 (default 0.6)\nTAU_BASE = 2'), { MIN_SWING: 0.7, TAU_BASE: 2 });
  assert.throws(() => parsePasted('{nope'));
});
