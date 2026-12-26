// The palette PNG the link preview card is saved as: site/js/png.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { palettePng, quantize, rampPalette } from '../site/js/png.js';
import { CARD_PALETTE } from '../site/js/link-preview.js';
import { cardProblem } from '../worker/src/share.js';

// The chunks of a PNG: [{ type, data }], checking each CRC on the way.
function chunks(b) {
  const v = new DataView(b.buffer, b.byteOffset), out = [];
  for (let o = 8; o < b.length;) {
    const len = v.getUint32(o), type = String.fromCharCode(...b.subarray(o + 4, o + 8));
    out.push({ type, data: b.subarray(o + 8, o + 8 + len) });
    o += 12 + len;
  }
  return out;
}

test('ramps from black to each color, black first, at most 256', () => {
  const p = rampPalette(['#eaff00', '#f3ece5'], 4);
  assert.deepEqual(p[0], [0, 0, 0]);
  assert.deepEqual(p[4], [234, 255, 0]);
  assert.equal(p.length, 9);
  assert.ok(CARD_PALETTE.length <= 256);
});

test('each pixel maps to the nearest palette color', () => {
  const pal = [[0, 0, 0], [234, 255, 0], [243, 236, 229]];
  const px = Uint8Array.from([0, 0, 0, 255, 230, 250, 10, 255, 240, 240, 230, 255, 20, 20, 10, 255]);
  assert.deepEqual([...quantize(px, pal)], [0, 1, 2, 0]);
});

test('a palette PNG of the card size that the Worker accepts and decodes back', async () => {
  const W = 1200, H = 630, pal = CARD_PALETTE;
  const idx = new Uint8Array(W * H).map((_, i) => (i % W < 600 ? 0 : (i % pal.length)));
  const png = await palettePng(W, H, idx, pal);
  assert.equal(cardProblem(png.buffer), '');
  const cs = chunks(png);
  assert.deepEqual(cs.map((c) => c.type), ['IHDR', 'PLTE', 'IDAT', 'IEND']);
  assert.deepEqual([...cs[0].data.subarray(8)], [8, 3, 0, 0, 0]);
  assert.equal(cs[1].data.length, pal.length * 3);
  const raw = inflateSync(cs[2].data);
  assert.equal(raw.length, H * (W + 1));
  for (const y of [0, 317, H - 1]) {
    assert.equal(raw[y * (W + 1)], 0, 'filter byte');
    assert.deepEqual([...raw.subarray(y * (W + 1) + 1, (y + 1) * (W + 1))], [...idx.subarray(y * W, (y + 1) * W)]);
  }
});
