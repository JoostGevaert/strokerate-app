import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tidyRows, outingParquet, outingParquetFile, parquetOutingFiles, MATCH_MS } from '../site/js/parquet.js';
import { readFiles } from '../site/dash/outing.js';

const T0 = Date.parse('2026-12-16T10:00:00Z');
const MOTION_HEAD = 't_ms,interval_ms,ax,ay,az,gx,gy,gz,rot_alpha,rot_beta,rot_gamma';
const GPS_HEAD = 't_ms,recv_ms,lat,lon,accuracy_m,altitude_m,altitude_accuracy_m,speed_mps,heading_deg';
const motion = (n, step = 16.7) => MOTION_HEAD + '\n' + Array.from({ length: n }, (_, i) => `${(T0 + i * step).toFixed(1)},16.7,0.1,,0.3,-4.3,7.2,6.1,,,`).join('\n') + '\n';
const fix = (recv, lat = 52, lon = 4.5) => `${recv + 960000},${recv},${lat},${lon},4.0,,,3.9,45`;

test('a fix lands on the first motion sample at or after it arrived', () => {
  const { rows } = tidyRows(motion(200), GPS_HEAD + '\n' + fix(T0 + 1000) + '\n' + fix(T0 + 2005) + '\n');
  assert.equal(rows.length, 200);
  const withFix = rows.filter((r) => r.g >= 0);
  assert.equal(withFix.length, 2);
  assert.ok(withFix[0].t >= T0 + 1000 && withFix[0].t - (T0 + 1000) < 16.7);
  assert.ok(withFix[1].t >= T0 + 2005 && withFix[1].t - (T0 + 2005) < 16.7);
});

test('a fix with no motion sample close by keeps a row of its own, in time order', () => {
  const gps = GPS_HEAD + '\n' + fix(T0 - 5000) + '\n' + fix(T0 + 200 * 16.7 + MATCH_MS + 50) + '\n';
  const { rows } = tidyRows(motion(200), gps);
  assert.equal(rows.length, 202);
  assert.equal(rows[0].m, -1); assert.equal(rows[0].g, 0);
  assert.equal(rows[201].m, -1); assert.equal(rows[201].g, 1);
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i].t >= rows[i - 1].t);
});

test('GPS only, or motion only, still makes a file', () => {
  assert.equal(tidyRows('', GPS_HEAD + '\n' + fix(T0) + '\n').rows.length, 1);
  assert.equal(tidyRows(motion(5), GPS_HEAD + '\n').rows.length, 5);
});

test('the file is Parquet with GeoParquet and outing metadata', () => {
  const buf = new Uint8Array(outingParquet({ motion: motion(300), gps: GPS_HEAD + '\n' + fix(T0 + 1000) + '\n', meta: { id: 'x', ua: 'phone', nested: { no: 1 } } }));
  const ascii = (a, b) => String.fromCharCode(...buf.subarray(a, b));
  assert.equal(ascii(0, 4), 'PAR1');
  assert.equal(ascii(buf.length - 4, buf.length), 'PAR1');
  const tail = new TextDecoder('latin1').decode(buf.subarray(buf.length - 4000));
  assert.match(tail, /"primary_column":"geometry"/);
  assert.match(tail, /"format":"strokerate-outing"/);
  assert.match(tail, /"ua":"phone"/);
  assert.doesNotMatch(tail, /nested/);
});

test('files from a zip or IndexedDB become <start>_..._outing.parquet', async () => {
  const f = (name, text) => ({ name, text: async () => text });
  const out = await outingParquetFile([
    f('strokerate-2026-12-16T10-00-00-motion.csv', motion(10)),
    f('strokerate-2026-12-16T10-00-00-gps.csv', GPS_HEAD + '\n'),
    f('strokerate-2026-12-16T10-00-00-outing.json', JSON.stringify({ id: '2026-12-16T10:00:00.000Z' })),
  ]);
  assert.match(out.name, /^2026-12-16T\d\d-00_outing\.parquet$/);
  assert.ok(out.size > 100);
  await assert.rejects(outingParquetFile([f('notes.txt', 'hi')]));
});

test('a .parquet reads back as the same outing', async () => {
  const gps = GPS_HEAD + '\n' + fix(T0 - 3000) + '\n' + fix(T0 + 1000, 52.1234567, 4.7654321) + '\n';
  const file = await outingParquetFile([
    { name: 's-motion.csv', text: async () => motion(400) },
    { name: 's-gps.csv', text: async () => gps },
    { name: 's-outing.json', text: async () => JSON.stringify({ id: '2026-12-16T10:00:00.000Z', strokes: 3 }) },
  ]);
  const back = await readFiles(await parquetOutingFiles(file));
  const orig = await readFiles([{ name: 'a-motion.csv', text: async () => motion(400) }, { name: 'a-gps.csv', text: async () => gps }]);
  assert.equal(back.motion.n, 400);
  assert.deepEqual(Array.from(back.motion.t), Array.from(orig.motion.t));
  assert.deepEqual(Array.from(back.motion.gx), Array.from(orig.motion.gx));
  assert.deepEqual(back.gps, orig.gps);
  assert.equal(back.meta.strokes, 3);
  await assert.rejects(parquetOutingFiles(new File([outingParquet({ motion: motion(2) }).slice(0, 10)], 'x.parquet')));
});

test('a .parquet the dashboard cannot use gets a message a person can read', async () => {
  const { parquetWriteBuffer } = await import('../site/vendor/hyparquet/hyparquet.js');
  const meta = (o) => [{ key: 'strokerate', value: JSON.stringify(o) }];
  const write = (cols, kv) => new File([parquetWriteBuffer({ columnData: cols, kvMetadata: kv })], 'x.parquet');
  await assert.rejects(parquetOutingFiles(new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])], 'x.parquet')), /not a readable \.parquet/);
  await assert.rejects(parquetOutingFiles(write([{ name: 'a', data: [1, 2], type: 'DOUBLE' }], [])), /not an outing \.parquet/);
  await assert.rejects(parquetOutingFiles(write([{ name: 'time', data: [1, 2], type: 'DOUBLE' }], meta({ format: 'strokerate-outing', format_version: 1 }))), /missing the gx, gy, gz columns/);
  await assert.rejects(parquetOutingFiles(write([{ name: 'time', data: [1, 2], type: 'DOUBLE' }], meta({ format: 'strokerate-outing', format_version: 99 }))), /newer strokerate\.app/);
});

// The dashboard reads a .parquet in parts: GPS first, then motion (parquetOutingReader).
test('read in parts, a .parquet gives the same outing, with its time span from the footer', async () => {
  const { parquetOutingReader, blobBuffer } = await import('../site/js/parquet.js');
  const gps = GPS_HEAD + '\n' + fix(T0 - 3000) + '\n' + fix(T0 + 1000, 52.1234567, 4.7654321) + '\n';
  const file = await outingParquetFile([
    { name: 's-motion.csv', text: async () => motion(400) },
    { name: 's-gps.csv', text: async () => gps },
    { name: 's-outing.json', text: async () => JSON.stringify({ id: '2026-12-16T10:00:00.000Z', strokes: 3 }) },
  ]);
  const whole = await readFiles(await parquetOutingFiles(file));
  const r = await parquetOutingReader(blobBuffer(file));
  assert.equal(r.meta.strokes, 3);
  const fixes = await r.gps();
  assert.equal(fixes.length, whole.gps.length);
  fixes.forEach((f, i) => { for (const k of Object.keys(f)) assert.ok(Math.abs(f[k] - whole.gps[i][k]) < 1e-6, k); }); // speed is a float32
  const m = await r.motion();
  assert.equal(m.n, 400);
  for (const k of ['t', 'lx', 'lz', 'gx', 'gy', 'gz']) assert.deepEqual(Array.from(m[k]), Array.from(whole.motion[k]), k);
  assert.ok(m.ly.every(Number.isNaN)); // empty in the CSV
  assert.ok(Math.abs(r.span.t1 - m.t[m.n - 1]) < 1); // the footer keeps whole ms
  assert.equal(r.span.t0, T0 - 3000); // the GPS fix on a row of its own comes first
  await assert.rejects(parquetOutingReader(blobBuffer(new Blob([new Uint8Array(20)]))), /not a readable \.parquet/);
});

test('a .parquet on a server is read with range requests, only the parts asked for', async () => {
  const { parquetOutingReader, urlBuffer } = await import('../site/js/parquet.js');
  const big = MOTION_HEAD + '\n' + Array.from({ length: 20000 }, (_, i) => `${(T0 + i * 16.7).toFixed(1)},16.7,${Math.sin(i / 9).toFixed(4)},${Math.cos(i / 7).toFixed(4)},0.3,-4.3,7.2,6.1,,,`).join('\n') + '\n';
  const bytes = new Uint8Array(await (await outingParquetFile([{ name: 's-motion.csv', text: async () => big }, { name: 's-gps.csv', text: async () => GPS_HEAD + '\n' + fix(T0 + 1000) + '\n' }])).arrayBuffer());
  let sent = 0;
  const server = (ranges) => async (url, { headers = {} } = {}) => {
    const m = ranges && /bytes=(\d*)-(\d*)/.exec(headers.Range || '');
    if (!m) { sent += bytes.length; return new Response(bytes, { status: 200 }); }
    const a = m[1] === '' ? bytes.length - Number(m[2]) : Number(m[1]), b = m[1] === '' || m[2] === '' ? bytes.length - 1 : Number(m[2]);
    const part = bytes.slice(Math.max(0, a), b + 1); sent += part.length;
    return new Response(part, { status: 206, headers: { 'Content-Range': `bytes ${Math.max(0, a)}-${b}/${bytes.length}` } });
  };
  const r = await parquetOutingReader(await urlBuffer('x', { fetch: server(true), tail: 8192 }));
  const fixes = await r.gps();
  assert.equal(fixes.length, 1);
  assert.ok(sent < bytes.length / 4, `GPS took ${sent} of ${bytes.length} bytes`);
  assert.equal((await r.motion()).n, 20000);
  // a server that ignores ranges: the whole file once, read from memory
  sent = 0;
  const r2 = await parquetOutingReader(await urlBuffer('x', { fetch: server(false) }));
  assert.equal((await r2.motion()).n, 20000);
  assert.equal(sent, bytes.length);
  await assert.rejects(urlBuffer('x', { fetch: async () => new Response('', { status: 404 }) }), (e) => e.status === 404);
});

test('a recording in this browser reads GPS first too, with its span from the first and last line', async () => {
  const { csvOutingReader } = await import('../site/dash/outing.js');
  const r = await csvOutingReader([{ name: 'a-motion.csv', text: async () => motion(100) }, { name: 'a-gps.csv', text: async () => GPS_HEAD + '\n' + fix(T0 + 500) + '\n' }, { name: 'a-outing.json', text: async () => '{"strokes":4}' }]);
  assert.equal(r.meta.strokes, 4);
  assert.deepEqual(r.span, { t0: T0, t1: +(T0 + 99 * 16.7).toFixed(1) });
  assert.equal((await r.gps()).length, 1);
  assert.equal((await r.motion()).n, 100);
});
