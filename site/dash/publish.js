// The Publish menu: an anonymized copy of the open outing goes to the public
// bucket (r2.eu.strokerate.app) through the publish Worker (worker/), either
// listed in the open dataset or unlisted, for anyone with the link.
//
// Nobody has an account. The Worker answers with the outing's id and a delete
// token; this browser keeps both (IndexedDB, files.js), which is what lets it
// show "Published", copy the link, add an unlisted outing to open data, and
// Unpublish. Clear the site's data and that is gone (the outing stays up).
import { anonymizedParquetFile } from '../js/anonymize.js';
import { forgetPublished, getPublished, keepPublished } from './files.js';
import { status, tick, toast } from './open.js';
import { $, S, stored } from './state.js';
import { outingStats } from './outing.js';
import { totals } from '../js/format.js';

// Where things live. The publish service can be pointed elsewhere for testing:
// localStorage['strokerate-publish-api'] = 'http://localhost:8787' (and strokerate-publish-data for the bucket)
export const API = stored('strokerate-publish-api', 'https://publish.strokerate.app');
export const DATA = stored('strokerate-publish-data', 'https://r2.eu.strokerate.app');
// Cloudflare Turnstile's public site key (the secret is in the Worker). While it is
// empty, Publish stays hidden, unless the API is pointed elsewhere for testing.
const TURNSTILE_SITEKEY = '';
export const LICENCE = { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', credit: 'strokerate.app contributors' };
const enabled = () => Boolean(TURNSTILE_SITEKEY) || API !== 'https://publish.strokerate.app';

export const shareLink = (id) => new URL('./?pub=' + encodeURIComponent(id), location.href.split('?')[0]).href;

const menu = $('publish-menu'), btn = $('publish');
let pub = null;  // this outing's publication: { id, token, listed, url }, or null
let busy = false;

// Called whenever an outing opens: shows the button (not for the example or a
// published outing opened by its link) and whether this one is published.
export async function showPublish() {
  const own = S.outing && !S.outing.example && !String(S.key || '').startsWith('pub:');
  btn.hidden = !own || !enabled();
  pub = null;
  if (own && S.key) { try { pub = (await getPublished(S.key)) || null; } catch (e) {} }
  mark();
}
function mark() {
  btn.classList.toggle('on', Boolean(pub));
  const t = pub ? (pub.listed ? 'Published to open data' : 'Shared by link') : 'Publish this outing';
  btn.title = t; btn.setAttribute('aria-label', t);
}

export function setPublishMenu(open) {
  if (open) fillMenu();
  menu.hidden = !open; btn.setAttribute('aria-expanded', String(open));
  menu.style.right = '';
  if (open) { const r = menu.getBoundingClientRect(); if (r.left < 8) menu.style.right = (r.left - 8) + 'px'; }
}
let armed = false; // Unpublish tapped once: tap again to unpublish
function fillMenu() {
  menu.textContent = '';
  const item = (title, sub, fn, cls) => {
    const b = document.createElement('button'); b.type = 'button';
    if (cls) b.className = cls;
    b.append(title);
    if (sub) { const s = document.createElement('small'); s.textContent = sub; b.append(s); }
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
    menu.append(b);
  };
  if (!pub) {
    armed = false;
    item('Publish to open data', 'Anonymized, public and listed in the open dataset', () => { setPublishMenu(false); confirmPublish(true); });
    item('Share by link', 'Anonymized and public, but only for people with the link', () => { setPublishMenu(false); confirmPublish(false); });
    return;
  }
  const h = document.createElement('h3'); h.textContent = pub.listed ? 'Published to open data' : 'Shared by link'; menu.append(h);
  item('Copy link', 'Opens this outing on strokerate.app/dash', () => { setPublishMenu(false); copy(shareLink(pub.id), 'Link copied'); });
  if (!pub.listed) item('Add to open data', 'List it in the open dataset too', () => { setPublishMenu(false); addToOpenData(); });
  item(armed ? 'Tap again to unpublish' : 'Unpublish', 'Deletes it from strokerate.app. Copies people already downloaded stay theirs', (b) => {
    if (!armed) { armed = true; fillMenu(); return; }
    armed = false; setPublishMenu(false); unpublish();
  }, 'danger');
}

async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch (e) { toast(text, 12000); } // no clipboard here: show it to copy by hand
}

// The confirm step: what gets published, the licence, and Turnstile's check.
const dlg = $('publish-dialog');
let wantListed = true, turnstileToken = '', widget = null;
function confirmPublish(listed) {
  wantListed = listed;
  $('pd-title').textContent = listed ? 'Publish to open data' : 'Share by link';
  $('pd-where').textContent = listed
    ? 'It is listed in the open dataset, where anyone can find, download and analyze it.'
    : 'It is not listed anywhere. Anyone with the link can open it, so share the link only with people you want to.';
  $('pd-go').textContent = listed ? 'Publish' : 'Make link';
  $('pd-go').disabled = Boolean(TURNSTILE_SITEKEY);
  turnstileToken = '';
  dlg.showModal();
  if (TURNSTILE_SITEKEY) renderTurnstile();
}
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true; s.onload = () => res(window.turnstile); s.onerror = () => rej(new Error('Could not load the check that you are a person. Are you online?'));
    document.head.append(s);
  });
}
async function renderTurnstile() {
  try {
    const ts = await loadTurnstile();
    if (widget !== null) { ts.reset(widget); return; }
    widget = ts.render('#pd-check', {
      sitekey: TURNSTILE_SITEKEY, theme: 'dark', action: 'publish',
      callback: (t) => { turnstileToken = t; $('pd-go').disabled = false; },
      'expired-callback': () => { turnstileToken = ''; $('pd-go').disabled = true; },
    });
  } catch (e) { toast(e.message, 8000); }
}
$('pd-cancel').addEventListener('click', () => dlg.close());
$('pd-go').addEventListener('click', () => { dlg.close(); publish(wantListed, turnstileToken); });

async function call(method, path, { body, token, check } = {}) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (check) headers['CF-Turnstile-Token'] = check;
  let res;
  try { res = await fetch(API + path, { method, body, headers }); }
  catch (e) { throw new Error('Could not reach strokerate.app. Are you online?'); }
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || 'the server said ' + res.status);
  return out;
}

async function publish(listed, check) {
  if (busy || !S.outing || !S.key) return;
  busy = true;
  const key = S.key;
  try {
    status('Anonymizing…'); await tick();
    const file = await anonymizedParquetFile(S.files);
    status('Publishing ' + (file.size / 1e6).toFixed(1) + ' MB…');
    const out = await call('POST', '/outings?listed=' + (listed ? 1 : 0), { body: file, check });
    // what the list shows if the outing later leaves this browser
    const st = outingStats(S.tuned.strokes, S.speed, S.t0, S.t1);
    const rec = { id: out.id, token: out.token, listed: out.listed, url: out.url, at: new Date().toISOString(),
      startedAt: S.outing.meta.startedAt || new Date(S.t0).toISOString(), line: totals({ distance_m: st.dist, sec: st.sec }) };
    await keepPublished(key, rec);
    if (S.key === key) { pub = rec; mark(); }
    if (listed) toast('Published to open data');
    else await copy(shareLink(out.id), 'Shared. The link is copied');
  } catch (e) {
    console.error(e);
    toast('Publishing failed: ' + e.message, 8000);
  } finally {
    busy = false;
    if (widget !== null && window.turnstile) window.turnstile.reset(widget);
  }
}

async function addToOpenData() {
  if (!pub || busy) return;
  busy = true;
  const key = S.key, p = pub;
  try {
    status('Adding to open data…');
    await call('POST', '/outings/' + p.id + '/list', { token: p.token });
    const rec = { ...p, listed: true };
    await keepPublished(key, rec);
    if (S.key === key) { pub = rec; mark(); }
    toast('Added to open data');
  } catch (e) { toast('That did not work: ' + e.message, 8000); }
  finally { busy = false; }
}

function unpublish() { if (pub) unpublishRecord(S.key, pub); }

// Also used by the home list, for outings published from here that are no longer
// in this browser. Returns true once it is gone.
export async function unpublishRecord(key, p) {
  if (busy) return false;
  busy = true;
  try {
    status('Unpublishing…');
    await call('DELETE', '/outings/' + p.id, { token: p.token });
    await forgetPublished(key);
    if (S.key === key) { pub = null; mark(); }
    toast('Unpublished. The link no longer works');
    return true;
  } catch (e) { toast('Unpublishing failed: ' + e.message, 8000); return false; }
  finally { busy = false; }
}
export const copyLink = (id) => copy(shareLink(id), 'Link copied');

btn.addEventListener('click', (e) => { e.stopPropagation(); setPublishMenu(menu.hidden); });
document.addEventListener('click', (e) => { if (!menu.hidden && !menu.contains(e.target)) setPublishMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !menu.hidden) { setPublishMenu(false); btn.focus(); } });
