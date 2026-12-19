import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBoat, filesBoat, lineWithBoat } from '../site/js/boats.js';

const files = (meta) => [
  { name: 'x-motion.csv', text: async () => 't_ms\n' },
  { name: 'x-outing.json', text: async () => JSON.stringify(meta) },
];

test('a boat picked later goes into outing.json, also over the recorded one', async () => {
  const add = await withBoat(files({ id: 'a' }), '4x+');
  assert.equal(await filesBoat(add), '4x+');
  assert.equal(JSON.parse(await add[1].text()).id, 'a');
  const changed = await withBoat(files({ boat: '1x' }), '2x');
  assert.equal(await filesBoat(changed), '2x');
  assert.equal(await withBoat(files({ boat: '1x' }), 'canoe').then(filesBoat), '1x');
  assert.equal(await filesBoat(files({})), null);
  assert.equal(await withBoat(files({}), 'canoe').then(filesBoat), null);
});

test('a list line gets the changed boat', () => {
  assert.equal(lineWithBoat('1x · 11.88 km · 1:11:10', '4x+'), '4x+ · 11.88 km · 1:11:10');
  assert.equal(lineWithBoat('Other boat · 5.00 km', '8+'), '8+ · 5.00 km');
  assert.equal(lineWithBoat('11.88 km · 1:11:10', '2-'), '2- · 11.88 km · 1:11:10');
  assert.equal(lineWithBoat('', '2-'), '');
  assert.equal(lineWithBoat('1x · 5.00 km', 'canoe'), '1x · 5.00 km');
});
