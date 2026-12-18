// The share link of a published outing: share.strokerate.app/<id>.
//
// Link previews (WhatsApp, Signal, Slack, iMessage…) read Open Graph tags from a
// page's HTML and don't run JavaScript, so the static /dash page can only ever
// show the same card for every outing. This Worker knows each outing's summary
// (stored with the file when it was published), so it serves a tiny page with
// that outing's own title, numbers and picture, which sends people straight on
// to the outing on strokerate.app/dash.
//
//   GET  /<id>                 the share page (404 page once unpublished)
//   GET  /<id>/card.png        the card picture (the generic one if it has none)
//   POST /outings/<id>/card    header Authorization: Bearer <token>, body: a 1200×630 PNG
//
// The picture is drawn in the publisher's browser (site/js/card.js) from the
// anonymized track and summary, and only checked here (size, PNG header), so
// the Worker needs no image library and stays well inside its CPU time.
import { clock, split } from '../../site/js/format.js';
import { boatText } from '../../site/js/boats.js';

export const SITE = 'https://strokerate.app';
export const CARD_W = 1200, CARD_H = 630;
export const MAX_CARD_BYTES = 512 * 1024;
export const cardKey = (id) => '.cards/' + id + '.png';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fin = Number.isFinite;

// "1x · 11.9 km in 1:11:10" and "Avg split 2:59 /500m · 20.2 spm · 1,188 strokes · 10.0 m per stroke".
// info: the summary the Worker stored with the file (publish.js summary()).
export function shareText(info = {}) {
  const km = fin(info.distance_m) && info.distance_m > 0 ? (info.distance_m / 1000).toFixed(info.distance_m < 10000 ? 2 : 1) + ' km' : '';
  const t = fin(info.sec) && info.sec > 0 ? clock(info.sec) : '';
  const boat = boatText(info.boat);
  const title = [boat, [km, t].filter(Boolean).join(' in ')].filter(Boolean).join(' · ') || 'A rowing outing';
  const sp = fin(info.split_s_per_500m) ? info.split_s_per_500m : info.distance_m > 0 && info.sec > 0 ? info.sec / (info.distance_m / 500) : NaN;
  const nums = [
    fin(sp) && sp < 600 ? 'Avg split ' + split(sp).replace(/\.\d$/, '') + ' /500m' : '',
    fin(info.rate_spm) ? info.rate_spm.toFixed(1) + ' spm' : '',
    fin(info.strokes) ? info.strokes.toLocaleString('en-US') + ' strokes' : '',
    fin(info.m_per_stroke) ? info.m_per_stroke.toFixed(1) + ' m per stroke' : '',
  ].filter(Boolean).join(' · ');
  return { title, description: nums ? nums + '. Map, rate, split and every stroke on strokerate.app.' : 'Map, rate, split and every stroke on strokerate.app.' };
}

const page = ({ title, description, url, image, alt, to, status }) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · strokerate.app</title>
<meta name="description" content="${esc(description)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="strokerate.app">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:image" content="${esc(image)}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="${CARD_W}">
<meta property="og:image:height" content="${CARD_H}">
<meta property="og:image:alt" content="${esc(alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#000000">
${to ? `<meta http-equiv="refresh" content="0; url=${esc(to)}">
<link rel="canonical" href="${esc(to)}">` : '<meta name="robots" content="noindex">'}
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#000;color:#f3ece5;font:18px/1.5 system-ui,sans-serif;text-align:center}a{color:#eaff00}</style>
</head><body>
<p>${status}</p>
${to ? `<script>location.replace(${JSON.stringify(to)})</script>` : ''}
</body></html>`;

const HTML = { 'Content-Type': 'text/html; charset=utf-8' };

// GET /<id>: the share page.
// fileKey: where the outing's .parquet is (catalog.js); origin: this Worker's address.
export async function sharePage(env, id, { fileKey, origin }) {
  const head = await env.BUCKET.head(fileKey(id));
  const url = origin + '/' + encodeURIComponent(id);
  if (!head) {
    return new Response(page({
      title: 'Outing no longer shared', description: 'This rowing outing was unpublished.', url,
      image: SITE + '/share.png', alt: 'The strokerate.app logo', status: `This outing is no longer shared. <a href="${SITE}/dash/">Open strokerate.app/dash</a>`,
    }), { status: 404, headers: { ...HTML, 'Cache-Control': 'public, max-age=60' } });
  }
  let info = {}; try { info = JSON.parse(head.customMetadata?.summary || '{}'); } catch (e) {}
  const { title, description } = shareText(info);
  const to = SITE + '/dash/?pub=' + encodeURIComponent(id);
  const card = await env.BUCKET.head(cardKey(id));
  return new Response(page({
    title, description, url, to,
    // the card's version in its address, so a new picture isn't hidden by caches
    image: card ? url + '/card.png?v=' + encodeURIComponent(card.etag || '1') : SITE + '/share.png',
    alt: card ? 'The outing\'s track and numbers: ' + description : 'The strokerate.app logo',
    status: `Opening the outing on <a href="${esc(to)}">strokerate.app</a>…`,
  }), { headers: { ...HTML, 'Cache-Control': 'public, max-age=300' } });
}

// GET /<id>/card.png
export async function cardImage(env, id) {
  const obj = await env.BUCKET.get(cardKey(id));
  if (!obj) return Response.redirect(SITE + '/share.png', 302);
  return new Response(await obj.arrayBuffer(), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' } });
}

// Why these bytes aren't a card picture ('' when they are): a PNG of 1200×630, not too big.
export function cardProblem(buf) {
  if (!buf || buf.byteLength < 33) return 'That is not a PNG.';
  if (buf.byteLength > MAX_CARD_BYTES) return 'That picture is too big.';
  const b = new Uint8Array(buf), v = new DataView(buf);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((x, i) => b[i] === x) || String.fromCharCode(...b.slice(12, 16)) !== 'IHDR') return 'That is not a PNG.';
  if (v.getUint32(16) !== CARD_W || v.getUint32(20) !== CARD_H) return `The picture must be ${CARD_W}×${CARD_H}.`;
  return '';
}
