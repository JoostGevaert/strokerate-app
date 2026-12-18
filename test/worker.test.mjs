// The publish Worker (worker/src/index.js) against an in-memory R2 bucket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../worker/src/publish.js';
import { sessionParquet } from '../site/js/parquet.js';
import { anonymize } from '../site/js/anonymize.js';

const T0 = Date.parse('2026-12-16T10:00:00Z');
const MOTION_HEAD = 't_ms,interval_ms,ax,ay,az,gx,gy,gz,rot_alpha,rot_beta,rot_gamma';
const GPS_HEAD = 't_ms,recv_ms,lat,lon,accuracy_m,altitude_m,altitude_accuracy_m,speed_mps,heading_deg';
const motion = MOTION_HEAD + '\n' + Array.from({ length: 600 }, (_, i) => `${(T0 + i * 16.7).toFixed(1)},16.7,0.1,0.2,0.3,-4.3,7.2,6.1,1,2,3`).join('\n') + '\n';
const gps = GPS_HEAD + '\n' + Array.from({ length: 10 }, (_, i) => `${T0 + i * 1000},${T0 + i * 1000 + 5},${52 + i * 1e-4},${4.5 + i * 1e-4},4,-1.5,3,3.9,45`).join('\n') + '\n';
const meta = { id: '2026-12-16T10:00:00.000Z', startedAt: '2026-12-16T10:00:00.000Z', endedAt: '2026-12-16T10:00:10.000Z', ua: 'Mozilla/5.0 (Linux; Android 10; SM-G973F)', strokes: 3, distance_m: 120 };
const full = () => sessionParquet({ motion, gps, meta });
const anon = () => sessionParquet(anonymize({ motion, gps, meta }));

function bucket() {
  const objs = new Map();
  let n = 0;
  const obj = (k) => { const o = objs.get(k); return o && { key: k, etag: o.etag, httpMetadata: o.httpMetadata, customMetadata: o.customMetadata }; };
  return {
    objs,
    async head(k) { return obj(k) || null; },
    async get(k) {
      const o = objs.get(k); if (!o) return null;
      return { ...obj(k), arrayBuffer: async () => o.data, json: async () => JSON.parse(new TextDecoder().decode(o.data)) };
    },
    async put(k, data, opts = {}) {
      const old = objs.get(k);
      if (opts.onlyIf?.etagMatches && (!old || old.etag !== opts.onlyIf.etagMatches)) return null;
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data).buffer : data;
      objs.set(k, { data: bytes, etag: 'e' + ++n, httpMetadata: opts.httpMetadata, customMetadata: opts.customMetadata || {} });
      return obj(k);
    },
    async delete(k) { objs.delete(k); },
  };
}
const env = () => ({ BUCKET: bucket(), ALLOWED_ORIGINS: 'https://strokerate.app,http://localhost:8000' });
const req = (method, path, body, headers = {}) => new Request('https://publish.strokerate.app' + path, { method, body, headers: { Origin: 'https://strokerate.app', ...headers } });
const index = async (e) => (await e.BUCKET.get('index.json'))?.json();

test('an anonymized outing is published, listed in index.json, and can be unpublished with its token', async () => {
  const e = env();
  const res = await handle(req('POST', '/outings?listed=1', anon()), e);
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://strokerate.app');
  const out = await res.json();
  assert.match(out.id, /^[A-Za-z0-9_-]{16}$/);
  assert.equal(out.url, 'https://r2.eu.strokerate.app/outings/' + out.id + '.parquet');
  assert.ok(e.BUCKET.objs.has('outings/' + out.id + '.parquet'));
  const stored = e.BUCKET.objs.get('outings/' + out.id + '.parquet');
  assert.notEqual(stored.customMetadata.tokenHash, out.token, 'only a hash of the token is kept');
  const idx = await index(e);
  assert.equal(idx.outings.length, 1);
  assert.equal(idx.outings[0].id, out.id);
  assert.equal(idx.outings[0].strokes, 3);
  assert.equal(idx.outings[0].phone, 'Android');

  assert.equal((await handle(req('DELETE', '/outings/' + out.id, null, { Authorization: 'Bearer wrong' }), e)).status, 403);
  assert.equal((await handle(req('DELETE', '/outings/' + out.id, null, { Authorization: 'Bearer ' + out.token }), e)).status, 200);
  assert.ok(!e.BUCKET.objs.has('outings/' + out.id + '.parquet'));
  assert.equal((await index(e)).outings.length, 0);
});

test('an unlisted outing stays out of index.json until it is added to open data', async () => {
  const e = env();
  const out = await (await handle(req('POST', '/outings?listed=0', anon()), e)).json();
  assert.equal(out.listed, false);
  assert.equal(await index(e), undefined);
  assert.equal((await handle(req('POST', '/outings/' + out.id + '/list', null, { Authorization: 'Bearer nope' }), e)).status, 403);
  assert.equal((await handle(req('POST', '/outings/' + out.id + '/list', null, { Authorization: 'Bearer ' + out.token }), e)).status, 200);
  assert.deepEqual((await index(e)).outings.map((s) => s.id), [out.id]);
  assert.equal(e.BUCKET.objs.get('outings/' + out.id + '.parquet').customMetadata.listed, '1');
});

test('an outing that is not anonymized is refused', async () => {
  const e = env();
  const res = await handle(req('POST', '/outings?listed=1', full()), e);
  assert.equal(res.status, 422);
  const out = await res.json();
  assert.ok(out.problems.includes('lat is not near Null Island'));
  assert.ok(out.problems.includes('time is not near 1 Jan 1970'));
  assert.equal(e.BUCKET.objs.size, 0);
});

test('not a parquet, too big, or rate limited is refused', async () => {
  const e = env();
  assert.equal((await handle(req('POST', '/outings', 'hello'), e)).status, 400);
  assert.equal((await handle(req('POST', '/outings', 'x', { 'Content-Length': String(64 * 1024 * 1024) }), e)).status, 413);
  e.PUBLISH_LIMIT = { limit: async () => ({ success: false }) };
  assert.equal((await handle(req('POST', '/outings', anon()), e)).status, 429);
  assert.equal(e.BUCKET.objs.size, 0);
});

test('Turnstile is checked when its secret is set', async () => {
  const e = { ...env(), TURNSTILE_SECRET: 's' };
  assert.equal((await handle(req('POST', '/outings', anon()), e)).status, 403);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ success: true }));
  try { assert.equal((await handle(req('POST', '/outings', anon(), { 'CF-Turnstile-Token': 't' }), e)).status, 201); }
  finally { globalThis.fetch = realFetch; }
});

test('two publishes at the same moment both end up in index.json', async () => {
  const e = env();
  const outs = await Promise.all([1, 2, 3].map(() => handle(req('POST', '/outings?listed=1', anon()), e).then((r) => r.json())));
  assert.deepEqual((await index(e)).outings.map((s) => s.id).sort(), outs.map((o) => o.id).sort());
});

test('CORS preflight answers for the site, and unknown paths are 404', async () => {
  const pre = await handle(req('OPTIONS', '/outings', null, { Origin: 'http://localhost:8000' }), env());
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8000');
  assert.equal((await handle(req('GET', '/nope'), env())).status, 404);
});
