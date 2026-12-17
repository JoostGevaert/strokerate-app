import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tidyRows, sessionParquet, sessionParquetFile, parquetSessionFiles, MATCH_MS } from '../site/js/parquet.js';
import { readFiles } from '../site/dash/session.js';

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

test('the file is Parquet with GeoParquet and session metadata', () => {
  const buf = new Uint8Array(sessionParquet({ motion: motion(300), gps: GPS_HEAD + '\n' + fix(T0 + 1000) + '\n', meta: { id: 'x', ua: 'phone', nested: { no: 1 } } }));
  const ascii = (a, b) => String.fromCharCode(...buf.subarray(a, b));
  assert.equal(ascii(0, 4), 'PAR1');
  assert.equal(ascii(buf.length - 4, buf.length), 'PAR1');
  const tail = new TextDecoder('latin1').decode(buf.subarray(buf.length - 4000));
  assert.match(tail, /"primary_column":"geometry"/);
  assert.match(tail, /"format":"strokerate-session"/);
  assert.match(tail, /"ua":"phone"/);
  assert.doesNotMatch(tail, /nested/);
});

test('files from a zip or IndexedDB become strokerate-<start>.parquet', async () => {
  const f = (name, text) => ({ name, text: async () => text });
  const out = await sessionParquetFile([
    f('strokerate-2026-12-16T10-00-00-motion.csv', motion(10)),
    f('strokerate-2026-12-16T10-00-00-gps.csv', GPS_HEAD + '\n'),
    f('strokerate-2026-12-16T10-00-00-session.json', JSON.stringify({ id: '2026-12-16T10:00:00.000Z' })),
  ]);
  assert.equal(out.name, 'strokerate-2026-12-16T10-00-00.parquet');
  assert.ok(out.size > 100);
  await assert.rejects(sessionParquetFile([f('notes.txt', 'hi')]));
});

test('a .parquet reads back as the same session', async () => {
  const gps = GPS_HEAD + '\n' + fix(T0 - 3000) + '\n' + fix(T0 + 1000, 52.1234567, 4.7654321) + '\n';
  const file = await sessionParquetFile([
    { name: 's-motion.csv', text: async () => motion(400) },
    { name: 's-gps.csv', text: async () => gps },
    { name: 's-session.json', text: async () => JSON.stringify({ id: '2026-12-16T10:00:00.000Z', strokes: 3 }) },
  ]);
  const back = await readFiles(await parquetSessionFiles(file));
  const orig = await readFiles([{ name: 'a-motion.csv', text: async () => motion(400) }, { name: 'a-gps.csv', text: async () => gps }]);
  assert.equal(back.motion.n, 400);
  assert.deepEqual(Array.from(back.motion.t), Array.from(orig.motion.t));
  assert.deepEqual(Array.from(back.motion.gx), Array.from(orig.motion.gx));
  assert.deepEqual(back.gps, orig.gps);
  assert.equal(back.meta.strokes, 3);
  await assert.rejects(parquetSessionFiles(new File([sessionParquet({ motion: motion(2) }).slice(0, 10)], 'x.parquet')));
});

test('a .parquet the dashboard cannot use gets a message a person can read', async () => {
  const { parquetWriteBuffer } = await import('../site/vendor/hyparquet/hyparquet.js');
  const meta = (o) => [{ key: 'strokerate', value: JSON.stringify(o) }];
  const write = (cols, kv) => new File([parquetWriteBuffer({ columnData: cols, kvMetadata: kv })], 'x.parquet');
  await assert.rejects(parquetSessionFiles(new File([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])], 'x.parquet')), /not a readable \.parquet/);
  await assert.rejects(parquetSessionFiles(write([{ name: 'a', data: [1, 2], type: 'DOUBLE' }], [])), /not a strokerate session/);
  await assert.rejects(parquetSessionFiles(write([{ name: 'time', data: [1, 2], type: 'DOUBLE' }], meta({ format: 'strokerate-session', format_version: 1 }))), /missing the gx, gy, gz columns/);
  await assert.rejects(parquetSessionFiles(write([{ name: 'time', data: [1, 2], type: 'DOUBLE' }], meta({ format: 'strokerate-session', format_version: 99 }))), /newer strokerate\.app/);
});
