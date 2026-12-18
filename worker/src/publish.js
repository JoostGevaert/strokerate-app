// What the publish Worker (index.js) does. The service behind /dash's Publish button (publish.strokerate.app).
//
// The site is static and can't hold keys to the bucket, so this Worker does the
// writing. Outings are anonymized in the browser first; this checks that again
// from the file's metadata, then stores it in the public R2 bucket
// (r2.eu.strokerate.app):
//
//   POST   /outings?listed=1|0        body: the anonymized outing .parquet
//                                      header CF-Turnstile-Token: <token from the widget>
//          -> 201 { id, token, url, listed }
//   POST   /outings/<id>/list         header Authorization: Bearer <token>   (unlisted -> open data)
//   DELETE /outings/<id>              header Authorization: Bearer <token>   (unpublish)
//
// Nobody has an account. Publishing returns a random delete token, which only the
// publisher's browser keeps; the bucket keeps only its SHA-256 hash, next to the
// file. Listed outings go in index.json, the open dataset's list. Unlisted ones
// are only reachable by their (random, unguessable) id: a public R2 bucket on a
// custom domain can't be listed.
import { parquetMetadata } from '../../site/vendor/hyparquet/hyparquet.js';
import { anonymityProblems } from '../../site/js/anonymize.js';

const MAX_BYTES = 32 * 1024 * 1024; // a 3-hour outing is ~13 MB
const INDEX = 'index.json';
const key = (id) => 'outings/' + id + '.parquet';
const ID_RE = /^[A-Za-z0-9_-]{16}$/;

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

// The open dataset's list, changed with a conditional write so two publishes at
// the same moment don't lose each other.
async function updateIndex(env, change) {
  for (let i = 0; i < 8; i++) {
    const obj = await env.BUCKET.get(INDEX);
    const idx = obj ? await obj.json() : { outings: [] };
    change(idx.outings);
    idx.format = 'strokerate-open-data';
    idx.licence = env.LICENCE || 'CC-BY-4.0';
    idx.attribution = env.ATTRIBUTION || 'strokerate.app contributors';
    idx.base_url = env.DATA_URL || 'https://r2.eu.strokerate.app';
    const put = await env.BUCKET.put(INDEX, JSON.stringify(idx), {
      httpMetadata: { contentType: 'application/json', cacheControl: 'public, max-age=60' },
      ...(obj ? { onlyIf: { etagMatches: obj.etag } } : {}),
    });
    if (put) return;
    await new Promise((r) => setTimeout(r, 50 + Math.random() * 200));
  }
  throw new Error('index.json is busy');
}

// What the list shows about an outing, from the file's own outing info.
function summary(id, md, bytes, env) {
  let s = {};
  try { s = JSON.parse(md.key_value_metadata.find((x) => x.key === 'strokerate').value); s = s.outing || s.session || {}; } catch (e) {}
  const sec = (Date.parse(s.endedAt) - Date.parse(s.startedAt)) / 1000;
  return {
    id,
    path: key(id),
    published: new Date().toISOString().slice(0, 10),
    distance_m: Number.isFinite(s.distance_m) ? s.distance_m : null,
    sec: Number.isFinite(sec) ? Math.round(sec) : null,
    strokes: Number.isFinite(s.strokes) ? s.strokes : null,
    phone: s.ua || '',
    bytes,
  };
}

async function publish(req, env, h) {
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

  const id = random(12), token = random(32);
  const info = summary(id, md, buf.byteLength, env);
  await env.BUCKET.put(key(id), buf, {
    httpMetadata: { contentType: 'application/vnd.apache.parquet', contentDisposition: 'attachment; filename="strokerate-' + id + '.parquet"', cacheControl: 'public, max-age=3600' },
    customMetadata: { tokenHash: await sha256(token), listed: listed ? '1' : '0', summary: JSON.stringify(info) },
  });
  if (listed) await updateIndex(env, (list) => { list.push(info); });
  return json({ id, token, listed, url: (env.DATA_URL || 'https://r2.eu.strokerate.app') + '/' + key(id) }, 201, h);
}

// The outing's stored object, if the token is its delete token.
async function owned(req, env, id) {
  if (!ID_RE.test(id)) return { status: 404 };
  const head = await env.BUCKET.head(key(id));
  if (!head) return { status: 404 };
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token || (await sha256(token)) !== head.customMetadata?.tokenHash) return { status: 403 };
  return { head };
}

async function list(req, env, h, id) {
  const { head, status } = await owned(req, env, id);
  if (!head) return json({ error: status === 404 ? 'That outing is not published.' : 'That delete token does not match.' }, status, h);
  if (head.customMetadata.listed !== '1') {
    const obj = await env.BUCKET.get(key(id));
    let info; try { info = JSON.parse(head.customMetadata.summary); } catch (e) { info = { id, path: key(id) }; }
    info.published = new Date().toISOString().slice(0, 10);
    await env.BUCKET.put(key(id), await obj.arrayBuffer(), { httpMetadata: head.httpMetadata, customMetadata: { ...head.customMetadata, listed: '1', summary: JSON.stringify(info) } });
    await updateIndex(env, (l) => { if (!l.some((x) => x.id === id)) l.push(info); });
  }
  return json({ id, listed: true }, 200, h);
}

async function unpublish(req, env, h, id) {
  const { head, status } = await owned(req, env, id);
  if (status === 404) return json({ id, deleted: true }, 200, h); // already gone
  if (!head) return json({ error: 'That delete token does not match.' }, status, h);
  if (head.customMetadata.listed === '1') await updateIndex(env, (l) => { const i = l.findIndex((x) => x.id === id); if (i >= 0) l.splice(i, 1); });
  await env.BUCKET.delete(key(id));
  return json({ id, deleted: true }, 200, h);
}

export async function handle(req, env) {
  const h = cors(req, env);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
  const path = new URL(req.url).pathname.replace(/\/+$/, '');
  try {
    if (req.method === 'POST' && path === '/outings') return await publish(req, env, h);
    let m = path.match(/^\/outings\/([^/]+)\/list$/);
    if (req.method === 'POST' && m) return await list(req, env, h, m[1]);
    m = path.match(/^\/outings\/([^/]+)$/);
    if (req.method === 'DELETE' && m) return await unpublish(req, env, h, m[1]);
    if (req.method === 'GET' && (path === '' || path === '/')) return json({ service: 'strokerate.app publish', data: env.DATA_URL || 'https://r2.eu.strokerate.app' }, 200, h);
    return json({ error: 'Not found' }, 404, h);
  } catch (e) {
    console.error(e);
    return json({ error: 'Something went wrong on the server. Try again later.' }, 500, h);
  }
}

