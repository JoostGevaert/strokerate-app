// Packs files into one .zip, compressed with the browser's own deflate
// (CompressionStream). Works on Blobs and streams, so a 30 MB motion file
// never has to be held as one big string. No library, no build step.

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes, crc = 0) {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

async function crcOf(blob) {
  let crc = 0;
  const r = blob.stream().getReader();
  for (;;) {
    const { done, value } = await r.read();
    if (done) return crc;
    crc = crc32(value, crc);
  }
}

async function deflate(blob) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    return await new Response(blob.stream().pipeThrough(new CompressionStream('deflate-raw'))).blob();
  } catch (e) { return null; }
}

function dosTime(d) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

// files: Blob/File objects with a .name. Returns a Blob of type application/zip.
export async function zip(files, when = new Date()) {
  const enc = new TextEncoder();
  const { time, date } = dosTime(when);
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = await crcOf(f);
    const packed = await deflate(f);
    const method = packed && packed.size < f.size ? 8 : 0;
    const body = method ? packed : f;
    if (f.size >= 0xffffffff || offset >= 0xffffffff) throw new Error('File too big for zip');
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true);
    h.setUint16(8, method, true); h.setUint16(10, time, true); h.setUint16(12, date, true);
    h.setUint32(14, crc, true); h.setUint32(18, body.size, true); h.setUint32(22, f.size, true);
    h.setUint16(26, name.length, true); h.setUint16(28, 0, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, method, true); c.setUint16(12, time, true); c.setUint16(14, date, true);
    c.setUint32(16, crc, true); c.setUint32(20, body.size, true); c.setUint32(24, f.size, true);
    c.setUint16(28, name.length, true); c.setUint32(42, offset, true);
    parts.push(h.buffer, name, body);
    central.push(c.buffer, name);
    offset += 30 + name.length + body.size;
  }
  const size = central.reduce((n, p) => n + p.byteLength, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, size, true); e.setUint32(16, offset, true);
  return new Blob([...parts, ...central, e.buffer], { type: 'application/zip' });
}
