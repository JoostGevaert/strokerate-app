// A small PNG encoder for pictures with few colors, such as the link preview
// card (link-preview.js): black with yellow, white and grey text and lines.
//
// The browser's own canvas PNG keeps every shade the anti-aliasing and glow
// make, in full RGBA, so a card is ~100 KB. Mapping each pixel to the nearest
// of a few dozen colors (ramps from black to each color the card uses) and
// writing an 8-bit palette PNG makes it ~20 KB, which a phone on poor signal
// downloads in time for WhatsApp to show the large preview.

// Ramps from black to each color: `steps` shades each, black first.
export function rampPalette(colors, steps = 12) {
  const out = [[0, 0, 0]], seen = new Set(['0,0,0']);
  for (const hex of colors) {
    const c = [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
    for (let i = 1; i <= steps; i++) {
      const rgb = c.map((v) => Math.round((v * i) / steps)), key = rgb.join();
      if (!seen.has(key)) { seen.add(key); out.push(rgb); }
    }
  }
  return out.slice(0, 256);
}

// rgba: RGBA bytes (ImageData.data) -> palette index per pixel (alpha is ignored:
// the card is opaque).
export function quantize(rgba, palette) {
  const n = rgba.length >> 2, idx = new Uint8Array(n), cache = new Map();
  for (let p = 0, o = 0; p < n; p++, o += 4) {
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2], key = (r << 16) | (g << 8) | b;
    let best = cache.get(key);
    if (best === undefined) {
      let d = Infinity;
      for (let i = 0; i < palette.length; i++) {
        const [pr, pg, pb] = palette[i];
        // weighted like the eye: green counts most
        const e = 3 * (r - pr) ** 2 + 4 * (g - pg) ** 2 + 2 * (b - pb) ** 2;
        if (e < d) { d = e; best = i; }
      }
      cache.set(key, best);
    }
    idx[p] = best;
  }
  return idx;
}

const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  out.set([...type].map((ch) => ch.charCodeAt(0)), 4);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

// zlib-compressed bytes (CompressionStream 'deflate' is the zlib format PNG wants).
async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// An 8-bit palette PNG (Uint8Array) of width×height from palette indexes.
export async function palettePng(width, height, indexes, palette) {
  const ihdr = new Uint8Array(13), v = new DataView(ihdr.buffer);
  v.setUint32(0, width); v.setUint32(4, height);
  ihdr.set([8, 3, 0, 0, 0], 8); // 8 bits, palette, deflate, no filter method extras, not interlaced
  const raw = new Uint8Array(height * (width + 1));
  for (let y = 0; y < height; y++) raw.set(indexes.subarray(y * width, (y + 1) * width), y * (width + 1) + 1); // filter 0 per row
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('PLTE', Uint8Array.from(palette.flat())),
    chunk('IDAT', await deflate(raw)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  parts.reduce((o, p) => (out.set(p, o), o + p.length), 0);
  return out;
}
