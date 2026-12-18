import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withBoat, filesBoat } from '../site/js/boats.js';

const files = (meta) => [
  { name: 'x-motion.csv', text: async () => 't_ms\n' },
  { name: 'x-outing.json', text: async () => JSON.stringify(meta) },
];

test('a boat picked later goes into outing.json, but never over the recorded one', async () => {
  const add = await withBoat(files({ id: 'a' }), '4x+');
  assert.equal(await filesBoat(add), '4x+');
  assert.equal(JSON.parse(await add[1].text()).id, 'a');
  const kept = await withBoat(files({ boat: '1x' }), '2x');
  assert.equal(await filesBoat(kept), '1x');
  assert.equal(await filesBoat(files({})), null);
  assert.equal(await withBoat(files({}), 'canoe').then(filesBoat), null);
});
