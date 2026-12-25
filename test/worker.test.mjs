// The publish Worker (worker/src/index.js) against an in-memory R2 bucket.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../worker/src/publish.js';
import { outingParquet } from '../site/js/parquet.js';
import { anonymize } from '../site/js/anonymize.js';
import { collectionTotals, linkItem } from '../worker/src/catalog.js';

const T0 = Date.parse('2026-12-16T10:00:00Z');
const MOTION_HEAD = 't_ms,interval_ms,ax,ay,az,gx,gy,gz,rot_alpha,rot_beta,rot_gamma';
const GPS_HEAD = 't_ms,recv_ms,lat,lon,accuracy_m,altitude_m,altitude_accuracy_m,speed_mps,heading_deg';
const motion = MOTION_HEAD + '\n' + Array.from({ length: 600 }, (_, i) => `${(T0 + i * 500).toFixed(1)},16.7,0.1,0.2,0.3,-4.3,7.2,6.1,1,2,3`).join('\n') + '\n';
const gps = GPS_HEAD + '\n' + Array.from({ length: 10 }, (_, i) => `${T0 + i * 30000},${T0 + i * 30000 + 5},${52 + i * 1e-4},${4.5 + i * 1e-4},4,-1.5,3,3.9,45`).join('\n') + '\n';
const meta = { id: '2026-12-16T10:00:00.000Z', startedAt: '2026-12-16T10:00:00.000Z', endedAt: '2026-12-16T10:05:00.000Z', ua: 'Mozilla/5.0 (Linux; Android 10; SM-G973F)', distance_m: 1200, boat: '1x',
  summary: { distance_m: 1200, duration_s: 300, split_s_per_500m: 125, strokes: 90, rate_spm: 18, m_per_stroke: 13.3, stroke_detector: '1.0' } };
const full = () => outingParquet({ motion, gps, meta });
const anon = (extra = {}) => outingParquet(anonymize({ motion, gps, meta: { ...meta, ...extra } }));

function bucket() {
  const objs = new Map();
  let n = 0;
  const obj = (k) => { const o = objs.get(k); return o && { key: k, etag: o.etag, httpMetadata: o.httpMetadata, customMetadata: o.customMetadata }; };
  return {
    objs,
    async head(k) { return obj(k) || null; },
    async get(k) {
      const o = objs.get(k); if (!o) return null;
      return { ...obj(k), arrayBuffer: async () => o.data, text: async () => new TextDecoder().decode(o.data), json: async () => JSON.parse(new TextDecoder().decode(o.data)) };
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
const collection = async (e) => (await e.BUCKET.get('outings/collection.json'))?.json();
const listed = async (e) => ((await collection(e))?.links || []).filter((l) => l.rel === 'item').map((l) => l.href.split('/')[1]);
const file = (id) => 'outings/' + id + '/' + id + '.parquet';
const item = (id) => 'outings/' + id + '/' + id + '.json';

test('an anonymized outing is published, listed in the catalog, and can be unpublished with its token', async () => {
  const e = env();
  const res = await handle(req('POST', '/outings?listed=1', anon()), e);
  assert.equal(res.status, 201);
  assert.equal(res.headers.get('Access-Control-Allow-Origin'), 'https://strokerate.app');
  const out = await res.json();
  assert.match(out.id, /^[A-Za-z0-9_.-]+_[A-Za-z0-9_-]{11}$/);
  assert.equal(out.url, 'https://data.strokerate.app/' + file(out.id));
  const stored = e.BUCKET.objs.get(file(out.id));
  assert.notEqual(stored.customMetadata.tokenHash, out.token, 'only a hash of the token is kept');
  for (const k of ['catalog.json', 'README.md', 'AGENTS.md', 'outings/README.md', 'outings/AGENTS.md']) assert.ok(e.BUCKET.objs.has(k), k);
  assert.deepEqual(await listed(e), [out.id]);
  const it = await (await e.BUCKET.get(item(out.id))).json();
  assert.equal(it.properties['strokerate:strokes'], 90);
  assert.equal(it.properties['strokerate:phone'], 'Android');
  assert.equal(it.assets.data.href, './' + out.id + '.parquet');
  assert.ok(it.bbox.every((v) => Math.abs(v) < 0.01), 'the bbox is around Null Island');

  assert.equal((await handle(req('DELETE', '/outings/' + out.id, null, { Authorization: 'Bearer wrong' }), e)).status, 403);
  assert.equal((await handle(req('DELETE', '/outings/' + out.id, null, { Authorization: 'Bearer ' + out.token }), e)).status, 200);
  assert.ok(!e.BUCKET.objs.has(file(out.id)));
  assert.ok(!e.BUCKET.objs.has(item(out.id)));
  assert.deepEqual(await listed(e), []);
});

test('an unlisted outing stays out of the catalog until it is added to open data, at the same address', async () => {
  const e = env();
  const out = await (await handle(req('POST', '/outings?listed=0', anon()), e)).json();
  assert.equal(out.listed, false);
  assert.equal(await collection(e), undefined);
  assert.ok(e.BUCKET.objs.has(file(out.id)));
  assert.ok(!e.BUCKET.objs.has(item(out.id)));
  assert.equal((await handle(req('POST', '/outings/' + out.id + '/list', null, { Authorization: 'Bearer nope' }), e)).status, 403);
  assert.equal((await handle(req('POST', '/outings/' + out.id + '/list', null, { Authorization: 'Bearer ' + out.token }), e)).status, 200);
  assert.deepEqual(await listed(e), [out.id]);
  assert.ok(e.BUCKET.objs.has(item(out.id)));
  assert.equal(e.BUCKET.objs.get(file(out.id)).customMetadata.listed, '1');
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

test('two publishes at the same moment both end up in collection.json', async () => {
  const e = env();
  const outs = await Promise.all([1, 2, 3].map((i) => handle(req('POST', '/outings?listed=1', anon({ distance_m: 1200 + i })), e).then((r) => r.json())));
  assert.deepEqual((await listed(e)).sort(), outs.map((o) => o.id).sort());
});

test('open data refuses outings below the bar and the same outing twice; an unlisted share link takes them', async () => {
  const e = env();
  const short = outingParquet(anonymize({ motion, gps, meta: { ...meta, distance_m: 120 } }));
  const r = await handle(req('POST', '/outings?listed=1', short), e);
  assert.equal(r.status, 422);
  assert.match((await r.json()).error, /shorter than 500 m/);
  assert.equal((await handle(req('POST', '/outings?listed=0', short), e)).status, 201);
  assert.equal((await handle(req('POST', '/outings?listed=1', anon()), e)).status, 201);
  const dup = await handle(req('POST', '/outings?listed=1', anon()), e);
  assert.equal(dup.status, 409);
  const noBoat = outingParquet(anonymize({ motion, gps, meta: { ...meta, boat: undefined } }));
  const nb = await handle(req('POST', '/outings?listed=1', noBoat), e);
  assert.equal(nb.status, 422);
  assert.match((await nb.json()).error, /no boat class/);
  const un = await (await handle(req('POST', '/outings?listed=0', anon()), e)).json();
  assert.equal((await handle(req('POST', '/outings/' + un.id + '/list', null, { Authorization: 'Bearer ' + un.token }), e)).status, 409);
});

test('CORS preflight answers for the site, and unknown paths are 404', async () => {
  const pre = await handle(req('OPTIONS', '/outings', null, { Origin: 'http://localhost:8000' }), env());
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8000');
  assert.equal((await handle(req('GET', '/nope'), env())).status, 404);
});

test('collection.json adds up the open data: outings, distance and time', async () => {
  const e = env();
  await Promise.all([1, 2].map((i) => handle(req('POST', '/outings?listed=1', anon({ distance_m: 1200 + i })), e)));
  await handle(req('POST', '/outings?listed=0', anon({ distance_m: 1300 })), e); // by link only: not counted
  const c = await collection(e);
  assert.equal(c['strokerate:totals'].outings, 2);
  assert.equal(c['strokerate:totals'].distance_m, 2403);
  assert.ok(c['strokerate:totals'].duration_s > 0);
  for (const l of c.links.filter((x) => x.rel === 'item')) assert.ok(l['strokerate:distance_m'] > 1200);
});

test('links written before the totals existed are read back from their titles', () => {
  assert.deepEqual(linkItem({ href: './abc/abc.json', title: '1x · 11.90 km · 1:11:10 · published 2026-12-18' }), { id: 'abc', title: '1x · 11.90 km · 1:11:10 · published 2026-12-18', distance_m: 11900, sec: 4270 });
  assert.deepEqual(linkItem({ href: './abc/abc.json', title: '0.80 km · 4:05' }), { id: 'abc', title: '0.80 km · 4:05', distance_m: 800, sec: 245 });
  assert.equal(linkItem({ href: './abc/abc.json', title: 'x', 'strokerate:distance_m': 5, 'strokerate:duration_s': 6 }).distance_m, 5);
  assert.deepEqual(collectionTotals([{ distance_m: 1000, sec: 60 }, { distance_m: 500.4 }, {}]), { outings: 3, distance_m: 1500, duration_s: 60 });
});

test('a server error says what went wrong, briefly', async () => {
  const e = env();
  const out = await (await handle(req('POST', '/outings?listed=1', anon()), e)).json();
  e.BUCKET.get = async () => { throw new Error('R2 is down'); };
  const res = await handle(req('DELETE', '/outings/' + out.id, null, { Authorization: 'Bearer ' + out.token }), e);
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /\(R2 is down\)/);
});
