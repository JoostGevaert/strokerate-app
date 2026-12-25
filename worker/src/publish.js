// What the publish Worker (index.js) does. The service behind /dash's Publish button (publish.strokerate.app).
//
// The site is static and can't hold keys to the bucket, so this Worker does the
// writing. Outings are anonymized in the browser first; this checks that again
// from the file's metadata, then stores it in the public R2 bucket
// (data.strokerate.app):
//
//   POST   /outings?listed=1|0        body: the anonymized outing .parquet
//                                      header CF-Turnstile-Token: <token from the widget>
//          -> 201 { id, token, url, listed }
//   POST   /outings/<id>/list         header Authorization: Bearer <token>   (unlisted -> open data)
//   DELETE /outings/<id>              header Authorization: Bearer <token>   (unpublish)
//   POST   /outings/<id>/card         header Authorization: Bearer <token>, body: the link preview's PNG
//   GET    /<id>, /<id>/card.png      the share link and its picture (share.js)
//
// Nobody has an account. Publishing returns a random delete token, which only the
// publisher's browser keeps; the bucket keeps only its SHA-256 hash, next to the
// file. The bucket is a Portolan (STAC) catalog, written by catalog.js: listed
// outings get a STAC item and a link in outings/collection.json. Unlisted ones
// are only reachable by their (random, unguessable) id: a public R2 bucket on a
// custom domain can't be listed.
import { parquetMetadata } from '../../site/vendor/hyparquet/hyparquet.js';
import { anonymityProblems, openDataProblems } from '../../site/js/anonymize.js';
import { outingFileName, outingSlug } from '../../site/js/names.js';
import { cardImage, cardKey, cardProblem, sharePage } from './share.js';
import { CATALOG_AGENTS, CATALOG_README, COLLECTION, COLLECTION_AGENTS, COLLECTION_README, catalogJson, collectionJson, collectionKey, fileKey, itemJson, itemKey, itemTitle, linkItem, multihash } from './catalog.js';

const MAX_BYTES = 32 * 1024 * 1024; // a 3-hour outing is ~13 MB
// <boat>_<km>_<time>_<split>_<random> (names.js outingSlug), or older 16-character random ids
const ID_RE = /^[A-Za-z0-9_.-]{8,100}$/;

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = (n) => b64url(crypto.getRandomValues(new Uint8Array(n)));
async function sha256(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function cors(req, env) {
  const origin = req.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || 'https://strokerate.app').split(',').map((s) => s.trim());
  return {
    'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
    'Access-Control-Allow-Methods': 'POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, CF-Turnstile-Token',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}
const json = (body, status, headers) => new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });

async function turnstileOk(req, env) {
  if (!env.TURNSTILE_SECRET) return true; // not set up (local development)
  const token = req.headers.get('CF-Turnstile-Token');
  if (!token) return false;
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET);
  form.append('response', token);
  const ip = req.headers.get('CF-Connecting-IP');
  if (ip) form.append('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
  const out = await res.json().catch(() => ({}));
  return out.success === true;
}

const base = (env) => env.DATA_URL || 'https://data.strokerate.app';
const JSON_META = { contentType: 'application/json', cacheControl: 'public, max-age=60' };
const MD_META = { contentType: 'text/markdown; charset=utf-8', cacheControl: 'public, max-age=3600' };

// The catalog's fixed files, written once (catalog.js). opts.thumbnail: the PNG bytes.
async function ensureCatalog(env, opts) {
  if (await env.BUCKET.head('catalog.json')) return;
  const b = base(env);
  await Promise.all([
    env.BUCKET.put('README.md', CATALOG_README(b), { httpMetadata: MD_META }),
    env.BUCKET.put('AGENTS.md', CATALOG_AGENTS(b), { httpMetadata: MD_META }),
    env.BUCKET.put(COLLECTION + '/README.md', COLLECTION_README(b), { httpMetadata: MD_META }),
    env.BUCKET.put(COLLECTION + '/AGENTS.md', COLLECTION_AGENTS(b), { httpMetadata: MD_META }),
    opts.thumbnail && env.BUCKET.put(COLLECTION + '/thumbnail.png', opts.thumbnail, { httpMetadata: { contentType: 'image/png', cacheControl: 'public, max-age=86400' } }),
  ]);
  if (!(await env.BUCKET.head(collectionKey))) await env.BUCKET.put(collectionKey, JSON.stringify(collectionJson([], { licence: env.LICENCE, thumb: await thumbInfo(opts) }), null, 1), { httpMetadata: JSON_META });
  await env.BUCKET.put('catalog.json', JSON.stringify(catalogJson(b), null, 1), { httpMetadata: JSON_META });
}

// collection.json lists the listed outings as item links. It is rewritten from
// catalog.js each time (so it follows the code), with a conditional write so two
// publishes at the same moment don't lose each other.
let thumb = null; // the thumbnail's size and checksum, worked out once
async function thumbInfo(opts) {
  if (!thumb && opts.thumbnail) thumb = { size: opts.thumbnail.byteLength, checksum: await multihash(opts.thumbnail) };
  return thumb;
}
async function updateCollection(env, change, opts = {}) {
  for (let i = 0; i < 8; i++) {
    const obj = await env.BUCKET.get(collectionKey);
    let items = [];
    if (obj) {
      const old = await obj.json();
      items = (old.links || []).filter((l) => l.rel === 'item').map(linkItem);
    }
    items = change(items);
    const put = await env.BUCKET.put(collectionKey, JSON.stringify(collectionJson(items, { licence: env.LICENCE, thumb: await thumbInfo(opts) }), null, 1), {
      httpMetadata: JSON_META,
      ...(obj ? { onlyIf: { etagMatches: obj.etag } } : {}),
    });
    if (put) return;
    await new Promise((r) => setTimeout(r, 50 + Math.random() * 200));
  }
  throw new Error('collection.json is busy');
}

async function addItem(env, info, opts) {
  await ensureCatalog(env, opts);
  await env.BUCKET.put(itemKey(info.id), JSON.stringify(itemJson(info), null, 1), { httpMetadata: { ...JSON_META, contentType: 'application/geo+json' } });
  await updateCollection(env, (items) => [...items.filter((x) => x.id !== info.id), { id: info.id, title: itemTitle(info), distance_m: info.distance_m, sec: info.sec }], opts);
  if (info.checksum) await env.BUCKET.put(dedupeKey(info.checksum), info.id);
}

async function removeItem(env, id, opts) {
  await updateCollection(env, (items) => items.filter((x) => x.id !== id), opts);
  await env.BUCKET.delete(itemKey(id));
}

// What the list shows about an outing, from the file's own outing info.
function summary(id, md, bytes, env) {
  let s = {};
  try { s = JSON.parse(md.key_value_metadata.find((x) => x.key === 'strokerate').value); s = s.outing || s.session || {}; } catch (e) {}
  const sec = (Date.parse(s.endedAt) - Date.parse(s.startedAt)) / 1000;
  // the track's bounding box, from the column statistics
  const st = (name, k) => {
    const v = md.row_groups.map((rg) => rg.columns.find((c) => c.meta_data?.path_in_schema?.join('.') === name)?.meta_data?.statistics?.[k]).filter((x) => typeof x === 'number');
    return v.length ? (k === 'min_value' ? Math.min(...v) : Math.max(...v)) : NaN;
  };
  const bbox = [st('lon', 'min_value'), st('lat', 'min_value'), st('lon', 'max_value'), st('lat', 'max_value')];
  return {
    id,
    published: new Date().toISOString().slice(0, 10),
    endedAt: typeof s.endedAt === 'string' ? s.endedAt.replace(/\.000Z$/, 'Z') : null,
    bbox: bbox.every(Number.isFinite) ? bbox : null,
    distance_m: Number.isFinite(s.distance_m) ? s.distance_m : null,
    sec: Number.isFinite(sec) ? Math.round(sec) : null,
    strokes: Number.isFinite(s.summary?.strokes) ? s.summary.strokes : null,
    rate_spm: s.summary?.rate_spm ?? null,
    split_s_per_500m: s.summary?.split_s_per_500m ?? null,
    m_per_stroke: s.summary?.m_per_stroke ?? null,
    stroke_detector: typeof s.summary?.stroke_detector === 'string' ? s.summary.stroke_detector : null,
    phone: s.ua || '',
    boat: typeof s.boat === 'string' ? s.boat : null,
    moving_s: Number.isFinite(s.moving_s) ? s.moving_s : null,
    bytes,
  };
}

async function publish(req, env, h, opts) {
  const listed = new URL(req.url).searchParams.get('listed') === '1';
  const len = +req.headers.get('Content-Length');
  if (len > MAX_BYTES) return json({ error: 'That outing is too big to publish (over 32 MB).' }, 413, h);
  if (env.PUBLISH_LIMIT) {
    const { success } = await env.PUBLISH_LIMIT.limit({ key: req.headers.get('CF-Connecting-IP') || 'unknown' });
    if (!success) return json({ error: 'Too many outings published from here just now. Try again in a minute.' }, 429, h);
  }
  if (!(await turnstileOk(req, env))) return json({ error: 'The check that you are a person failed. Try again.' }, 403, h);
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) return json({ error: 'That outing is too big to publish (over 32 MB).' }, 413, h);
  let md;
  try { md = parquetMetadata(buf); } catch (e) { return json({ error: 'That is not a readable .parquet file.' }, 400, h); }
  const problems = anonymityProblems(md);
  if (problems.length) return json({ error: 'That outing is not anonymized: ' + problems.join('; ') + '.', problems }, 422, h);

  const pre = summary('', md, buf.byteLength, env);
  const checksum = await multihash(buf);
  if (listed) { const no = await openDataNo(env, pre, checksum, h); if (no) return no; }
  const token = random(32);
  const id = [outingSlug(pre), random(8)].filter(Boolean).join('_');
  const info = { ...pre, id, checksum };
  await env.BUCKET.put(fileKey(id), buf, {
    httpMetadata: { contentType: 'application/vnd.apache.parquet', contentDisposition: 'attachment; filename="' + outingFileName(info, 'outing', { anon: true }) + '"', cacheControl: 'public, max-age=3600' },
    customMetadata: { tokenHash: await sha256(token), listed: listed ? '1' : '0', summary: JSON.stringify(info) },
  });
  if (listed) await addItem(env, info, opts);
  return json({ id, token, listed, url: base(env) + '/' + fileKey(id) }, 201, h);
}

// Open data takes only outings that pass the bar (anonymize.js openDataProblems),
// and each outing once: .dedupe/<checksum> names the listed outing with that file.
const dedupeKey = (checksum) => '.dedupe/' + checksum;
async function openDataNo(env, info, checksum, h, self) {
  const bad = openDataProblems(info);
  if (bad.length) return json({ error: 'This outing can\'t be published as open data: ' + bad.join(', ') + '. An unlisted share link still works.', problems: bad }, 422, h);
  const dup = checksum && await env.BUCKET.get(dedupeKey(checksum));
  if (dup) {
    const other = await dup.text();
    if (other !== self && await env.BUCKET.head(fileKey(other))) return json({ error: 'This outing is already published as open data.', id: other }, 409, h);
  }
  return null;
}

// The outing's stored object, if the token is its delete token.
async function owned(req, env, id) {
  if (!ID_RE.test(id)) return { status: 404 };
  const head = await env.BUCKET.head(fileKey(id));
  if (!head) return { status: 404 };
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token || (await sha256(token)) !== head.customMetadata?.tokenHash) return { status: 403 };
  return { head };
}

async function list(req, env, h, id, opts) {
  const { head, status } = await owned(req, env, id);
  if (!head) return json({ error: status === 404 ? 'That outing is not published.' : 'That delete token does not match.' }, status, h);
  if (head.customMetadata.listed !== '1') {
    // R2 can't change an object's metadata in place: write it again
    const obj = await env.BUCKET.get(fileKey(id));
    let info; try { info = JSON.parse(head.customMetadata.summary); } catch (e) { info = { id }; }
    const no = await openDataNo(env, info, info.checksum, h, id); if (no) return no;
    info.published = new Date().toISOString().slice(0, 10);
    await env.BUCKET.put(fileKey(id), await obj.arrayBuffer(), { httpMetadata: head.httpMetadata, customMetadata: { ...head.customMetadata, listed: '1', summary: JSON.stringify(info) } });
    await addItem(env, info, opts);
  }
  return json({ id, listed: true }, 200, h);
}

async function unpublish(req, env, h, id, opts) {
  const { head, status } = await owned(req, env, id);
  if (status === 404) return json({ id, deleted: true }, 200, h); // already gone
  if (!head) return json({ error: 'That delete token does not match.' }, status, h);
  if (head.customMetadata.listed === '1') {
    await removeItem(env, id, opts);
    let info = {}; try { info = JSON.parse(head.customMetadata.summary); } catch (e) {}
    const dup = info.checksum && await env.BUCKET.get(dedupeKey(info.checksum));
    if (dup && (await dup.text()) === id) await env.BUCKET.delete(dedupeKey(info.checksum));
  }
  await env.BUCKET.delete(fileKey(id));
  await env.BUCKET.delete(cardKey(id));
  return json({ id, deleted: true }, 200, h);
}

// The picture link previews show for this outing (share.js), drawn by the publisher's browser.
async function putCard(req, env, h, id) {
  const { head, status } = await owned(req, env, id);
  if (!head) return json({ error: status === 404 ? 'That outing is not published.' : 'That delete token does not match.' }, status, h);
  const buf = await req.arrayBuffer();
  const bad = cardProblem(buf);
  if (bad) return json({ error: bad }, 400, h);
  await env.BUCKET.put(cardKey(id), buf, { httpMetadata: { contentType: 'image/png', cacheControl: 'public, max-age=86400' } });
  return json({ id, card: true }, 200, h);
}

export async function handle(req, env, opts = {}) {
  const h = cors(req, env);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
  const path = new URL(req.url).pathname.replace(/\/+$/, '');
  try {
    if (req.method === 'POST' && path === '/outings') return await publish(req, env, h, opts);
    let m = path.match(/^\/outings\/([^/]+)\/list$/);
    if (req.method === 'POST' && m) return await list(req, env, h, m[1], opts);
    m = path.match(/^\/outings\/([^/]+)\/card$/);
    if (req.method === 'POST' && m) return await putCard(req, env, h, m[1]);
    m = path.match(/^\/outings\/([^/]+)$/);
    if (req.method === 'DELETE' && m) return await unpublish(req, env, h, m[1], opts);
    if (req.method === 'GET' && (path === '' || path === '/')) return json({ service: 'strokerate.app publish', data: env.DATA_URL || 'https://data.strokerate.app' }, 200, h);
    // the share link, share.strokerate.app/<id> (share.js)
    m = path.match(/^\/([^/]+?)(\/card\.png)?$/);
    if ((req.method === 'GET' || req.method === 'HEAD') && m && m[1] !== 'outings' && ID_RE.test(decodeURIComponent(m[1]))) {
      const id = decodeURIComponent(m[1]);
      return m[2] ? await cardImage(env, id) : await sharePage(env, id, { fileKey, origin: env.SHARE_URL || new URL(req.url).origin });
    }
    return json({ error: 'Not found' }, 404, h);
  } catch (e) {
    console.error(req.method, path, e);
    // the cause goes along (short), so a failure seen in the app can be traced
    const why = String(e && e.message || e).replace(/\s+/g, ' ').slice(0, 160);
    return json({ error: 'Something went wrong on the server (' + why + '). Try again later.' }, 500, h);
  }
}

