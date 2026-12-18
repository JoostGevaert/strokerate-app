// Publishing an outing, shared by the app's outing list and /dash: an anonymized
// copy goes to the public bucket (data.strokerate.app) through the publish Worker
// (worker/), either listed in the open data catalog or unlisted, for anyone with
// the link.
//
// Nobody has an account. The Worker answers with the outing's id and a delete
// token; this browser keeps both (IndexedDB, dash/files.js), keyed by the outing's
// key (its recording id, or "file:<id>" for a .parquet opened on /dash). That is
// what lets a page show "Published", copy the link, add an unlisted outing to
// open data, and Unpublish, also after the outing itself was deleted here.
// Clear the site's data and that is gone (the outing stays up).
import { anonymizedParquetFile, movingSeconds, openDataProblems } from './anonymize.js';
import { BOATS, filesBoat, rememberBoat, withBoat } from './boats.js';
import { forgetPublished, getPublished, keepPublished, listPublished } from '../dash/files.js';

export { getPublished, listPublished };

const stored = (k, d) => { try { return localStorage.getItem(k) || d; } catch (e) { return d; } };
// Where things live. Can be pointed elsewhere for testing:
// localStorage['strokerate-publish-api'] = 'http://localhost:8787' (and strokerate-publish-data for the bucket);
// 'demo' keeps everything in this browser, for trying the flow without a server.
export const API = stored('strokerate-publish-api', 'https://publish.strokerate.app');
export const DATA = stored('strokerate-publish-data', 'https://data.strokerate.app');
// Cloudflare Turnstile's public site key (the secret is in the Worker). While it is
// empty, Publish stays hidden, unless the API is pointed elsewhere for testing.
const TURNSTILE_SITEKEY = '0x4AAAAAAG2CyJ5Y7NQDrr00';
// The 'demo' service needs no check (and Turnstile only works on strokerate.app).
const CHECK_KEY = API === 'demo' ? '' : TURNSTILE_SITEKEY;
export const enabled = () => Boolean(TURNSTILE_SITEKEY) || API !== 'https://publish.strokerate.app';
export const fileUrl = (id) => DATA + '/outings/' + encodeURIComponent(id) + '/' + encodeURIComponent(id) + '.parquet';

// The link Copy link gives: share.strokerate.app/<id>, a page with the outing's
// own link preview (worker/src/share.js) that opens it on /dash. When testing
// against another service: the outing on /dash, wherever this page is.
export const SHARE = 'https://share.strokerate.app';
export const shareLink = (id) => (API === 'https://publish.strokerate.app'
  ? SHARE + '/' + encodeURIComponent(id)
  : new URL('../dash/?pub=' + encodeURIComponent(id), import.meta.url).href);
export const publishedText = (p) => (p ? (p.listed ? 'Published as open data' : 'Shared by link') : '');
// Why open data matters, said wherever people choose to publish.
export const WHY = 'Helps make stroke detection more accurate';
// The line under an outing that is in open data: what it gives back.
export const thanksText = (p) => (p && p.listed ? 'Published as open data · helping tune stroke detection' : publishedText(p));

// How much is in open data so far, from the catalog: { outings, distance_m,
// duration_s }, or null when it can't be reached (offline, or nothing yet).
export async function openDataTotals() {
  try {
    const res = await fetch(DATA + '/outings/collection.json', { cache: 'no-cache' });
    if (!res.ok) return null;
    const c = await res.json();
    if (c['strokerate:totals']) return c['strokerate:totals'];
    // a catalog written before the totals existed: the item titles say "11.88 km"
    const items = (c.links || []).filter((l) => l.rel === 'item');
    const km = items.reduce((a, l) => a + (parseFloat((/([\d.]+) km/.exec(l.title || '') || [])[1]) || 0), 0);
    return { outings: items.length, distance_m: Math.round(km * 1000) };
  } catch (e) { return null; }
}
// "12 outings, 84 km of rowing published as open data" (or '' when there is nothing to say).
export function totalsText(t) {
  if (!t || !t.outings) return '';
  const km = t.distance_m / 1000;
  return t.outings + (t.outings === 1 ? ' outing, ' : ' outings, ') + (km < 100 ? km.toFixed(1) : Math.round(km).toLocaleString('en')) + ' km of rowing published as open data';
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (e) { return false; }
}

// demo: a pretend service in this browser (sessionStorage), for previews.
const demo = API === 'demo';
const demoStore = () => { try { return JSON.parse(sessionStorage.getItem('strokerate-publish-demo') || '{}'); } catch (e) { return {}; } };
// The demo's published files, so View works too (IndexedDB, this browser only).
function demoFiles(mode, fn) {
  return new Promise((res, rej) => {
    const r = indexedDB.open('strokerate-publish-demo', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onerror = () => rej(r.error);
    r.onsuccess = () => {
      const q = fn(r.result.transaction('files', mode).objectStore('files'));
      q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
    };
  });
}
async function call(method, path, { body, token, check } = {}) {
  if (demo) {
    await new Promise((r) => setTimeout(r, 600));
    const db = demoStore(), m = path.match(/^\/outings\/([^/?]+)/);
    let out;
    if (method === 'POST' && path.startsWith('/outings?')) {
      const id = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
      db[id] = 1; out = { id, token: 'demo', listed: path.endsWith('=1'), url: fileUrl(id) };
      await demoFiles('readwrite', (st) => st.put(body, id));
    } else if (m && method === 'DELETE') {
      delete db[m[1]]; out = { id: m[1], deleted: true };
      await demoFiles('readwrite', (st) => st.delete(m[1]));
    }
    else out = { id: m && m[1], listed: true };
    sessionStorage.setItem('strokerate-publish-demo', JSON.stringify(db));
    return out;
  }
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

// A published outing's .parquet, as a Blob. Throws 'gone' when it is no longer published.
export async function fetchPublished(id) {
  if (demo) {
    const blob = await demoFiles('readonly', (st) => st.get(id));
    if (!blob) throw new Error('it is no longer published');
    return blob;
  }
  const res = await fetch(fileUrl(id));
  if (res.status === 404) throw new Error('it is no longer published');
  if (!res.ok) throw new Error('strokerate.app said ' + res.status);
  return res.blob();
}

// Why an outing can't go to open data (empty: it can). From its outing.json.
export async function openDataCheck(files) {
  const f = files.find((x) => /\.json$/i.test(x.name || ''));
  const g = files.find((x) => /-gps\.csv$/i.test(x.name || ''));
  let m = {}, moving_s;
  try { m = JSON.parse(await f.text()); } catch (e) {}
  try { moving_s = movingSeconds(await g.text()); } catch (e) {}
  return openDataProblems({ distance_m: m.distance_m, sec: (Date.parse(m.endedAt) - Date.parse(m.startedAt)) / 1000, moving_s, strokes: m.strokes });
}
export { filesBoat };
export const openDataText = (bad) => 'This outing can\'t be published as open data: ' + bad.join(', ') + '. Share by link still works.';

// Publishes the outing's files (motion.csv, gps.csv, outing.json). key: where the
// record is kept; info: { startedAt, line } for the list once the outing is gone.
// Returns the record. onStep(text) tells what it is doing. boat: the one picked
// in the dialog for an outing without one; it is kept for the outing too.
export async function publishOuting({ key, files, listed, check, boat, info = {}, onStep = () => {} }) {
  onStep('Anonymizing…');
  await new Promise((r) => setTimeout(r, 30));
  if (boat) { files = await withBoat(files, boat); rememberBoat(key, boat); }
  const file = await anonymizedParquetFile(files);
  onStep('Publishing ' + (file.size / 1e6).toFixed(1) + ' MB…');
  const out = await call('POST', '/outings?listed=' + (listed ? 1 : 0), { body: file, check });
  onStep('Making the link preview…');
  await putCard(out, file);
  const rec = { id: out.id, token: out.token, listed: out.listed, url: out.url, at: new Date().toISOString(), ...info };
  await keepPublished(key, rec);
  return { ...rec, key };
}
// The picture link previews show (card.js), from the anonymized file just
// published. Without it the share link still works, with the generic picture.
async function putCard(out, file) {
  if (demo) return;
  try {
    const [{ parquetOutingFiles }, { cardPng }] = await Promise.all([import('./parquet.js'), import('./card.js')]);
    const files = await parquetOutingFiles(file);
    const text = async (re) => { const f = files.find((x) => re.test(x.name)); return f ? f.text() : ''; };
    let meta = {}; try { meta = JSON.parse(await text(/\.json$/)); } catch (e) {}
    const png = await cardPng({ gps: await text(/gps\.csv$/), summary: meta.summary, distance_m: meta.distance_m, sec: (Date.parse(meta.endedAt) - Date.parse(meta.startedAt)) / 1000, boat: meta.boat });
    await call('POST', '/outings/' + encodeURIComponent(out.id) + '/card', { body: png, token: out.token });
  } catch (e) { console.warn('No link preview picture:', e); }
}
export async function addToOpenData(key, p) {
  await call('POST', '/outings/' + p.id + '/list', { token: p.token });
  const rec = { ...p, listed: true };
  await keepPublished(key, rec);
  return rec;
}
export async function unpublishOuting(key, p) {
  await call('DELETE', '/outings/' + p.id, { token: p.token });
  await forgetPublished(key);
}

// ---------- the confirm step ----------
// opts.boat: the outing's boat; without one the dialog asks for it.
// Resolves with { check: Turnstile's token ('' without Turnstile), boat }, or null if cancelled.
const CSS = `
.pub-dialog { max-width: min(480px, calc(100vw - 32px)); padding: 20px 22px; background: #0b0c04; color: #f4f7e0; border: 1px solid #2c3010; border-radius: 14px; box-shadow: 0 12px 40px rgba(0,0,0,.7); font: 15px/1.45 "Barlow", system-ui, sans-serif; }
.pub-dialog::backdrop { background: rgba(0,0,0,.6); }
.pub-dialog h2 { margin: 0 0 8px; font-size: 19px; color: #eaff00; letter-spacing: 0; text-transform: none; font-weight: 700; }
.pub-dialog p { margin: 0 0 10px; }
.pub-dialog ul { margin: 0 0 10px; padding-left: 20px; }
.pub-dialog li { margin-bottom: 3px; }
.pub-dialog a { color: #eaff00; }
.pub-dialog .pub-why { padding: 10px 12px; border-left: 3px solid #eaff00; background: #1a1d08; border-radius: 6px; }
.pub-dialog .pub-why:empty { display: none; }
.pub-dialog .pub-hint { color: #9aa080; font-size: 13px; }
.pub-dialog .pub-check:not(:empty) { margin: 12px 0 4px; min-height: 65px; }
.pub-dialog .pub-buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 14px; }
.pub-dialog button { font: 600 15px "Barlow", system-ui, sans-serif; padding: 8px 16px; border-radius: 8px; cursor: pointer; border: 1px solid #2c3010; background: none; color: #f4f7e0; }
.pub-dialog button.pub-go { background: #eaff00; color: #000; border-color: #eaff00; font-weight: 700; }
.pub-dialog button:disabled { opacity: .45; cursor: default; }
.pub-dialog .pub-boat:empty, .pub-dialog .pub-wait:empty { display: none; }
.pub-dialog .pub-wait { margin: 10px 0 0; text-align: right; }
.pub-dialog .pub-boat { margin: 12px 0 4px; }
.pub-float { position: fixed; left: 50%; bottom: 12px; transform: translateX(-50%); z-index: 1000; }
.pub-dialog .pub-boat p { margin: 0 0 6px; font-weight: 600; }
.pub-dialog .pub-boats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 6px; }
.pub-dialog .pub-boats button { padding: 6px 4px; font-size: 15px; display: flex; flex-direction: column; align-items: center; gap: 2px; }
.pub-dialog .pub-boats button small { font: 500 11px/1.1 "Barlow", system-ui, sans-serif; opacity: .75; }
.pub-dialog .pub-boats button[aria-pressed="true"] { border-color: #eaff00; color: #eaff00; }`;
let dlg = null, styled = false;
const widgets = new Map(); // Turnstile widget id per element it is drawn in
function styles() {
  if (styled) return;
  styled = true;
  const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
}
function dialog() {
  if (dlg) return dlg;
  styles();
  dlg = document.createElement('dialog'); dlg.className = 'pub-dialog';
  dlg.innerHTML = `<h2></h2>
    <p class="pub-why"></p>
    <p>An anonymized copy of this outing goes to strokerate.app. <span class="pub-where"></span></p>
    <ul>
      <li>The track is moved to start at 0° N 0° E (<a href="https://en.wikipedia.org/wiki/Null_Island" target="_blank" rel="noopener">Null Island</a>), with its shape and length kept.</li>
      <li>The time is reset to start at 00:00 on 1 Jan 1970, the <a href="https://en.wikipedia.org/wiki/Unix_time" target="_blank" rel="noopener">start of Unix time</a>.</li>
      <li>Height above sea level and data about your phone are left out.</li>
      <li>Strokes, speed and the motion sensors stay as recorded.</li>
    </ul>
    <p class="pub-hint">You publish it under <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>: anyone may use it, crediting strokerate.app contributors. You can unpublish it from this browser later, but copies people already downloaded stay theirs.</p>
    <div class="pub-boat"></div>
    <div class="pub-check"></div>
    <p class="pub-hint pub-wait" aria-live="polite"></p>
    <div class="pub-buttons"><button type="button" class="pub-cancel">Cancel</button><button type="button" class="pub-go">Publish</button></div>`;
  document.body.append(dlg);
  return dlg;
}
export function askPublish(listed, { boat = null } = {}) {
  const d = dialog(), go = d.querySelector('.pub-go');
  d.querySelector('h2').textContent = listed ? 'Publish as open data' : 'Share by link';
  d.querySelector('.pub-why').textContent = listed
    ? 'Thank you! Outings published as open data are what stroke detection is tested and tuned on, so yours helps make it more accurate for everyone.'
    : '';
  d.querySelector('.pub-where').textContent = listed
    ? 'It is listed in the open data catalog, where anyone can find, download and analyze it.'
    : 'It is not listed anywhere. Anyone with the link can open it, so share the link only with people you want to.';
  const label = listed ? 'Publish' : 'Make link';
  let token = '', pick = boat, failed = '';
  // Publish waits for the boat and for Cloudflare's check that this is a person
  // (it runs by itself, usually in a few seconds); the line above the buttons says which.
  const ready = () => {
    const checking = Boolean(CHECK_KEY) && !token;
    go.disabled = !pick || checking;
    go.textContent = checking && !failed ? 'Checking…' : label;
    d.querySelector('.pub-wait').textContent = failed ? 'The check that you are a person did not work: ' + failed + ' Cancel and try again.'
      : checking ? 'Checking that you are a person (Cloudflare). This takes a few seconds.'
      : !pick ? 'Pick the boat to publish.' : '';
  };
  // an outing recorded before boats existed: which boat was it?
  const box = d.querySelector('.pub-boat'); box.textContent = '';
  if (!boat) {
    const p = document.createElement('p'); p.textContent = 'Which boat was this outing in?';
    const grid = document.createElement('div'); grid.className = 'pub-boats';
    for (const [code, name] of BOATS) {
      const b = document.createElement('button'); b.type = 'button'; b.setAttribute('aria-pressed', 'false');
      b.append(code === 'other' ? 'Other' : code);
      if (name && code !== 'other') { const s = document.createElement('small'); s.textContent = name; b.append(s); }
      b.onclick = () => { pick = code; for (const x of grid.children) x.setAttribute('aria-pressed', String(x === b)); ready(); };
      grid.append(b);
    }
    box.append(p, grid);
  }
  ready();
  return new Promise((resolve) => {
    const done = (v) => { d.close(); go.onclick = null; d.querySelector('.pub-cancel').onclick = null; d.oncancel = null; resolve(v); };
    go.onclick = () => done({ check: token, boat: pick });
    d.querySelector('.pub-cancel').onclick = () => done(null);
    d.oncancel = () => done(null);
    d.showModal();
    if (CHECK_KEY) {
      renderTurnstile(d.querySelector('.pub-check'), (t) => { token = t; failed = ''; ready(); }, (why) => { token = ''; failed = why; ready(); })
        .catch((e) => { failed = e.message; ready(); });
    }
  });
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
// A widget is made once per place and reset for each later check, so its
// callbacks go through `on`, which each check points at itself.
const on = { token: () => {}, fail: () => {} };
async function renderTurnstile(el, onToken, onFail) {
  on.token = onToken; on.fail = onFail;
  const ts = await loadTurnstile();
  if (widgets.has(el)) { ts.reset(widgets.get(el)); return; }
  widgets.set(el, ts.render(el, {
    sitekey: CHECK_KEY, theme: 'dark', action: 'publish',
    appearance: 'interaction-only', // shows only when Cloudflare wants a click; usually nothing
    callback: (t) => on.token(t), 'expired-callback': () => on.token(''),
    'error-callback': () => { on.fail('Cloudflare could not finish it.'); return true; },
    'timeout-callback': () => on.fail('it took too long.'),
  }));
}

// The check that this is a person, without the dialog: for publishing by itself
// after an outing (publish every outing). Usually invisible; if Cloudflare wants
// a click, the box shows at the bottom of the screen. Resolves with its token.
let floatBox = null;
export function personCheck() {
  if (!CHECK_KEY) return Promise.resolve('');
  styles();
  if (!floatBox) { floatBox = document.createElement('div'); floatBox.className = 'pub-float'; document.body.append(floatBox); }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('the check that you are a person took too long')), 60000);
    renderTurnstile(floatBox, (t) => { if (t) { clearTimeout(timer); resolve(t); } }, (why) => { clearTimeout(timer); reject(new Error(why)); })
      .catch((e) => { clearTimeout(timer); reject(e); });
  });
}
