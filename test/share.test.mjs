// Share links with the outing's own link preview: worker/src/share.js and site/js/card.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle } from '../worker/src/publish.js';
import { cardProblem, shareText } from '../worker/src/share.js';
import { cardNumbers, trackPoints } from '../site/js/card.js';
import { outingParquet } from '../site/js/parquet.js';
import { anonymize } from '../site/js/anonymize.js';

const T0 = Date.parse('2026-12-16T10:00:00Z');
const motion = 't_ms,interval_ms,ax,ay,az,gx,gy,gz,rot_alpha,rot_beta,rot_gamma\n' + Array.from({ length: 600 }, (_, i) => `${(T0 + i * 500).toFixed(1)},16.7,0.1,0.2,0.3,-4.3,7.2,6.1,1,2,3`).join('\n') + '\n';
const gps = 't_ms,recv_ms,lat,lon,accuracy_m,altitude_m,altitude_accuracy_m,speed_mps,heading_deg\n' + Array.from({ length: 10 }, (_, i) => `${T0 + i * 30000},${T0 + i * 30000 + 5},${52 + i * 1e-4},${4.5 + i * 1e-4},4,-1.5,3,3.9,45`).join('\n') + '\n';
const meta = { id: 'x', startedAt: '2026-12-16T10:00:00.000Z', endedAt: '2026-12-16T10:05:00.000Z', ua: 'Android 10', distance_m: 1200, boat: '4x+',
  summary: { distance_m: 1200, duration_s: 300, split_s_per_500m: 125, strokes: 90, rate_spm: 18, m_per_stroke: 13.3, stroke_detector: '1.0' } };
const anon = () => outingParquet(anonymize({ motion, gps, meta }));

function bucket() {
  const objs = new Map(); let n = 0;
  const obj = (k) => { const o = objs.get(k); return o && { key: k, etag: o.etag, httpMetadata: o.httpMetadata, customMetadata: o.customMetadata }; };
  return {
    objs,
    async head(k) { return obj(k) || null; },
    async get(k) { const o = objs.get(k); return o ? { ...obj(k), arrayBuffer: async () => o.data, text: async () => new TextDecoder().decode(o.data), json: async () => JSON.parse(new TextDecoder().decode(o.data)) } : null; },
    async put(k, data, opts = {}) {
      const old = objs.get(k);
      if (opts.onlyIf?.etagMatches && (!old || old.etag !== opts.onlyIf.etagMatches)) return null;
      objs.set(k, { data: typeof data === 'string' ? new TextEncoder().encode(data).buffer : data, etag: 'e' + ++n, httpMetadata: opts.httpMetadata, customMetadata: opts.customMetadata || {} });
      return obj(k);
    },
    async delete(k) { objs.delete(k); },
  };
}
const env = () => ({ BUCKET: bucket(), SHARE_URL: 'https://share.strokerate.app' });
const req = (method, url, body, headers = {}) => new Request(url, { method, body, headers: { Origin: 'https://strokerate.app', ...headers } });
const API = 'https://publish.strokerate.app', SHARE = 'https://share.strokerate.app';

// A PNG header of the given size (enough for the check; the bytes after it don't matter).
function png(w = 1200, h = 630, extra = 100) {
  const b = new Uint8Array(33 + extra), v = new DataView(b.buffer);
  b.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  v.setUint32(16, w); v.setUint32(20, h);
  return b.buffer;
}

test('the share page has the outing\'s own title, numbers and picture, and sends people on to /dash', async () => {
  const e = env();
  const out = await (await handle(req('POST', API + '/outings?listed=0', anon()), e)).json();
  let res = await handle(req('GET', SHARE + '/' + out.id), e);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /text\/html/);
  let html = await res.text();
  assert.match(html, /<meta property="og:title" content="4x\+ · 1.20 km · 5 min · 2:05 \/500m">/);
  assert.match(html, /og:description" content="18.0 spm · 90 strokes · 13.3 m per stroke\./);
  assert.match(html, /og:url" content="https:\/\/share.strokerate.app\//);
  assert.match(html, /og:image" content="https:\/\/strokerate.app\/share.png"/, 'no card yet: the generic picture');
  const to = 'https://strokerate.app/dash/?pub=' + out.id;
  assert.ok(html.includes('url=' + to) && html.includes('location.replace("' + to + '")'));

  // the publisher's browser adds the card
  const card = (body, token = out.token) => handle(req('POST', API + '/outings/' + out.id + '/card', body, { Authorization: 'Bearer ' + token }), e);
  assert.equal((await card(png(), 'wrong')).status, 403);
  assert.equal((await card(png(600, 315))).status, 400);
  assert.equal((await card(new TextEncoder().encode('<svg/>').buffer)).status, 400);
  assert.equal((await card(png())).status, 200);
  html = await (await handle(req('GET', SHARE + '/' + out.id), e)).text();
  assert.match(html, new RegExp('og:image" content="https://share.strokerate.app/' + out.id + '/card.png\\?v=e\\d+"'));
  res = await handle(req('GET', SHARE + '/' + out.id + '/card.png'), e);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Content-Type'), 'image/png');

  // unpublished: the page says so, the picture goes too
  await handle(req('DELETE', API + '/outings/' + out.id, null, { Authorization: 'Bearer ' + out.token }), e);
  res = await handle(req('GET', SHARE + '/' + out.id), e);
  assert.equal(res.status, 404);
  assert.match(await res.text(), /no longer shared/);
  assert.equal((await handle(req('GET', SHARE + '/' + out.id + '/card.png'), e)).status, 302);
  assert.ok(![...e.BUCKET.objs.keys()].some((k) => k.startsWith('.cards/')));
});

test('text in the summary is escaped, and odd paths are not share pages', async () => {
  const e = env();
  await e.BUCKET.put('outings/abcdefgh123/abcdefgh123.parquet', 'x', { customMetadata: { summary: JSON.stringify({ boat: '<b>', distance_m: 1000, sec: 240 }) } });
  const html = await (await handle(req('GET', SHARE + '/abcdefgh123'), e)).text();
  assert.ok(!html.includes('<b>'));
  assert.equal((await handle(req('GET', SHARE + '/outings'), e)).status, 404);
  assert.equal((await handle(req('GET', SHARE + '/a/b/c'), e)).status, 404);
});

test('shareText leaves out what is unknown', () => {
  assert.deepEqual(shareText({}), { title: 'A rowing outing', description: 'Map, rate, split and every stroke on strokerate.app.' });
  assert.equal(shareText({ distance_m: 11875, sec: 4270, boat: '1x' }).title, '1x · 11.9 km · 1:11 hr · 2:59 /500m');
  assert.equal(shareText({ distance_m: 11875, sec: 4270 }).description, 'Map, rate, split and every stroke on strokerate.app.');
});

test('cardProblem takes only a 1200×630 PNG that is not too big', () => {
  assert.equal(cardProblem(png()), '');
  assert.match(cardProblem(png(1200, 600)), /1200×630/);
  assert.match(cardProblem(png(1200, 630, 600 * 1024)), /too big/);
  assert.match(cardProblem(new ArrayBuffer(10)), /not a PNG/);
});

test('the card\'s numbers and track', () => {
  const n = cardNumbers(meta);
  assert.deepEqual([n.distance, n.time, n.split, n.rate, n.strokes, n.perStroke], ['1.20', '5', '2:05', '18.0', '90', '13.3']);
  assert.equal(cardNumbers({ distance_m: 1000, sec: 240 }).split, '2:00', 'split from distance and time without a summary');
  assert.equal(cardNumbers({}).rate, '–');
  assert.deepEqual([cardNumbers({ sec: 4270 }).time, cardNumbers({ sec: 4270 }).timeUnit], ['1:11', 'hr']);
  const pts = trackPoints(gps);
  assert.equal(pts.length, 10);
  assert.deepEqual([pts[0].x, pts[0].y], [0, 0]);
  assert.ok(pts[9].y > 100 && pts[9].x > 60, 'metres north and east of the start');
  assert.ok(Math.abs(pts[5].mps - Math.hypot(pts[1].x, pts[1].y) / 30) < 0.01, 'speed from the points around it');
  assert.deepEqual(trackPoints('t_ms,foo\n1,2'), []);
});
