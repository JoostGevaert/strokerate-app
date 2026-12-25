// Opening an outing (a file, the example, or this browser's recordings), the home list,
// the outings menu under the date, and routing between the home list and an outing.
import { fileId, keepFile, listFiles, getFile, forgetFile, getPublished, listPublished, addFileSplits } from './files.js';
import { csvOutingReader, outingStats, parseMeta, replaySpeed } from './outing.js';
import { when, totals } from '../js/format.js';
import { listOutings, outingFiles, deleteOuting, addAvgSplits, compactOuting, compactOutings, outingParquet, converting, onConverting, needsConverting } from '../js/recorder.js';
import { refreshStrokes, runStrokes } from './detect.js';
import { fitPlots } from './layout.js';
import { buildMap } from './map.js';
import { seek, setPlay } from './playback.js';
import { buildPlots } from './plots.js';
import { showPublish } from './publish.js';
import { outingTools } from '../js/outing-tools.js';
import { boatChip, boatGrid, boatOf, boatText, rememberBoat, rememberedBoat, withBoat } from '../js/boats.js';
import { publishedSource, openDataTotals, publishedText, thanksText, totalsText } from '../js/publish.js';
import { $, S } from './state.js';
import { renderTotals } from './tables.js';

// #status is a small toast at the bottom of the screen: status() shows work in
// progress until the next call, toast() a result that fades out by itself.
let statusTimer = 0;
export const status = (t) => { clearTimeout(statusTimer); const el = $('status'); el.classList.remove('out'); el.textContent = t || ''; };
export const toast = (t, ms = 4000) => {
  status(t);
  statusTimer = setTimeout(() => { $('status').classList.add('out'); statusTimer = setTimeout(() => status(''), 400); }, ms);
};
export const tick = () => new Promise((r) => setTimeout(r, 30));

// An outing file downloaded from here (or from the app's old Save button): one .parquet.
// Unless it is the example, it is kept in this browser and listed with the
// recorded outings, and gets an address (?file=…) that Back and reload return to.
export async function openFile(list, opts = {}) {
  const f = [...list].find((x) => /\.parquet$/i.test(x.name));
  if (!f) { toast('That is not an outing .parquet. Open one downloaded from this dashboard.'); return; }
  // Read whole, once, into memory: a file picked from a phone's storage can be slow
  // to read in parts (each part may read the file again from its start).
  status('Reading…'); await tick();
  let mem;
  try { mem = new File([await f.arrayBuffer()], f.name, { type: f.type, lastModified: f.lastModified }); }
  catch (e) { toast('Could not read that file: ' + e.message, 8000); return; }
  const { blobBuffer } = await import('../js/parquet.js');
  return openParquet(blobBuffer(mem), mem.name, opts, mem);
}

// An outing .parquet, in this browser (blobBuffer, with the File) or on a server
// (urlBuffer). Only the parts on screen are read, the GPS first: see loadReader.
async function openParquet(buf, name, opts = {}, file = null) {
  try {
    const n = navSeq;
    status('Reading…'); await tick();
    const { parquetOutingReader, parquetOutingFiles } = await import('../js/parquet.js');
    const reader = await parquetOutingReader(buf);
    if (n !== navSeq) return; // Back while this was read
    reader.name = name.replace(/\.parquet$/i, '');
    reader.src = file ? { blob: file } : buf.url ? { url: buf.url } : { blob: new Blob([await buf.whole()]) };
    // what Save and Publish work from: the outing's files (outing.js readFiles), made
    // from the whole .parquet only once one of them is asked for
    const whole = file ? async () => file : async () => new File([await buf.whole()], name);
    let all = null;
    const csv = (i, suffix) => ({ name: reader.name + suffix, text: async () => (await (all ||= parquetOutingFiles(await whole())))[i].text() });
    const json = JSON.stringify(reader.meta);
    const files = [csv(0, '-motion.csv'), csv(1, '-gps.csv'), { name: reader.name + '-outing.json', text: async () => json }];
    if (opts.example || opts.pub || opts.rec || !file) { await loadReader(reader, files, opts); return; }
    const id = fileId(file);
    if (!(await loadReader(reader, files, { ...opts, key: 'file:' + id, query: '?file=' + encodeURIComponent(id) }))) return;
    const st = outingStats(S.run.strokes, S.speed, S.t0, S.t1);
    keepFile(file, { startedAt: S.outing.meta.startedAt || new Date(S.t0).toISOString(), distance_m: Math.round(st.dist), sec: st.sec, split_s: Number.isFinite(st.split) ? Math.round(st.split * 10) / 10 : undefined, strokes: st.strokes, motion: S.outing.motion.n, boat: S.outing.meta.boat })
      .catch((e) => console.warn('Could not keep the file in this browser', e));
  } catch (e) {
    console.error(e);
    toast('Could not open that: ' + e.message, 8000);
  }
}

// Opens an outing in two steps, so something shows as soon as it can:
// 1. the GPS fixes (small, read first): the header, the map and the speed;
// 2. the motion data and the app's stroke detector: strokes, rate, plots, playback.
// reader: parquet.js parquetOutingReader or outing.js csvOutingReader. files: what
// Save and Publish work from. opts.query is what the address bar gets (?outing=…,
// ?file=… or ?example), so a reload opens the same outing, and the browser's Back
// returns to the list. opts.fromAddress: opened because of the address (a reload,
// Back), so no new history entry. Resolves to true once the outing is fully shown.
let navSeq = 0; // counts openings and returns to the list, so a slow read that was left behind stops
async function loadReader(reader, files, opts = {}) {
  const n = ++navSeq;
  try {
    status('Reading…'); await tick();
    const gps = await reader.gps();
    if (n !== navSeq) return false; // Back (or another outing) while this was read
    const outing = { meta: parseMeta(JSON.stringify(reader.meta || {})), gps, motion: null, name: reader.name || '' };
    if (opts.example || outing.meta?.source === 'example' || outing.meta?.id === 'example') outing.example = true;
    S.key = opts.key || (outing.example ? 'example' : null);
    // a boat picked for it since (recorded before boats existed, or changed when publishing)
    let later = rememberedBoat(S.key);
    if (later === outing.meta.boat) later = null;
    if (later) outing.meta.boat = later;
    S.files = later ? await withBoat(files, later) : files;
    const url = location.pathname + (opts.query || '') + location.hash;
    if (opts.fromAddress) history.replaceState(null, '', url); else history.pushState(null, '', url);
    showGps(outing, reader.span);
    status('Detecting strokes…');
    // read and run in the background (detect.js), so the map draws and moves meanwhile
    const { motion, run, phases } = await runStrokes(reader.src);
    if (n !== navSeq || S.outing !== outing) return false;
    outing.motion = motion;
    showMotion(outing, run, phases);
    return true;
  } catch (e) {
    console.error(e);
    toast('Could not open that: ' + e.message, 8000);
    return false;
  }
}
// Back to the list of outings: the menu's All outings, or the browser's Back.
const goHome = () => { history.pushState(null, '', location.pathname); showHome(); };
function showHome() {
  navSeq++;
  status('');
  setPlay(false);
  S.outing = null; S.key = null; S.files = null; S.run = null;
  if (S.map) { S.map.remove(); S.map = null; S.mapReady = false; }
  for (const id of ['dash', 'save', 'pick', 'stats']) $(id).hidden = true;
  $('empty').hidden = false;
  setOpenMenu(false);
  renderHome();
  showTotals();
}
// How much is in open data, under the intro: what publishing adds to.
// Fetched each time the home list shows; hidden offline.
async function showTotals() {
  const t = totalsText(await openDataTotals()), el = $('open-totals');
  el.hidden = !t;
  if (!t) return;
  const b = document.createElement('b'); b.textContent = t;
  el.replaceChildren(b, '.', document.createElement('br'), 'Publish yours to help make stroke detection more accurate.');
}

// Step 1: what the GPS alone can show. span: the outing's first and last motion
// time where the file says (else the fixes' own); step 2 puts in the exact one.
function showGps(outing, span) {
  setPlay(false);
  for (const p of Object.values(S.plots)) p.destroy();
  S.plots = {};
  S.outing = outing;
  S.run = S.cyc = null;
  const g = outing.gps;
  S.t0 = span ? span.t0 : g.length ? g[0].t : 0;
  S.t1 = span ? span.t1 : g.length ? g[g.length - 1].t : S.t0 + 1000;
  S.at = 0;
  $('scrub').max = (S.t1 - S.t0) / 1000; $('scrub').value = 0;
  S.speed = replaySpeed(g, S.t0, S.t1);
  $('empty').hidden = true;
  for (const id of ['dash', 'save', 'pick', 'stats']) $(id).hidden = false;
  $('dash').classList.add('loading');
  showMeta();
  renderTotals();
  showPublish();
  buildMap();
}

// Step 2: the motion data is in, with the stroke detector's run: everything
// that shows strokes is drawn.
function showMotion(outing, run, phases) {
  const m = outing.motion;
  S.t0 = m.t[0]; S.t1 = m.t[m.n - 1];
  $('scrub').max = (S.t1 - S.t0) / 1000;
  S.run = run; S.cyc = phases;
  S.speed = replaySpeed(outing.gps, S.t0, S.t1);
  $('dash').classList.remove('loading');
  showMeta();
  buildPlots();
  refreshStrokes(); // also puts the strokes and rates on the map
  seek(S.at);
  status('');
  requestAnimationFrame(fitPlots); // now that the legends are in, fill plots fit their cards
}

export function showMeta() {
  const { meta, gps, motion, name } = S.outing;
  const start = meta.startedAt ? new Date(meta.startedAt) : new Date(S.t0);
  const el = $('meta'); el.textContent = '';
  const b = document.createElement('b');
  b.textContent = S.outing.example ? 'Example outing'
    : String(S.key).startsWith('pub:') ? 'Published outing'
    : meta.id === 'anonymized' ? 'Anonymized outing'
    : when(start, { year: true }) || name;
  const sec = (S.t1 - S.t0) / 1000;
  el.append(b);
  // the boat, next to the date: a button to change it, except where there is
  // nothing to keep the change for (the example, an outing opened from its link)
  const slot = $('boat-slot'); slot.textContent = ''; setBoatMenu(false);
  if (S.outing.example || String(S.key).startsWith('pub:') || !S.key) {
    const boat = boatText(meta.boat);
    if (boat) { const k = document.createElement('span'); k.className = 'boat'; k.textContent = boat; slot.append(k); }
  } else {
    const chip = boatChip(meta.boat); chip.id = 'boat';
    chip.onclick = (e) => { e.stopPropagation(); setOpenMenu(false); setBoatMenu($('boat-menu').hidden); };
    slot.append(chip);
  }
  // the technical details stay one hover away
  const hz = motion ? motion.n / sec : 0, phone = (meta.ua || '').match(/Android [\d.]+|iPhone OS [\d_]+/);
  el.title = [motion ? motion.n.toLocaleString('en') + ' motion samples (' + hz.toFixed(0) + ' Hz)' : null, gps.length.toLocaleString('en') + ' GPS fixes', phone ? phone[0].replace(/_/g, '.') : null].filter(Boolean).join(' · ');
}

// The boat menu under the boat button: the grid, as at Start.
export function setBoatMenu(open) {
  const m = $('boat-menu'), chip = $('boat'), W = document.documentElement.clientWidth;
  m.style.left = '0px'; m.hidden = !open; if (chip) chip.setAttribute('aria-expanded', String(open));
  if (!open) return;
  m.textContent = '';
  const h = document.createElement('h3'); h.textContent = 'Which boat was it?';
  m.append(h, boatGrid(S.outing.meta.boat, (c) => { setBoatMenu(false); changeBoat(c); }));
  // like every menu here: its left edge under its button, moved left only as far as it takes to stay on screen
  // (worked out before it is placed: a menu past the edge would widen the page on a phone)
  const box = m.offsetParent.getBoundingClientRect(), room = W - 8 - box.left - m.offsetWidth;
  m.style.left = Math.min(chip ? chip.offsetLeft : 0, room) + 'px';
}
// A boat changed here sticks for this outing in this browser (boats.js), also
// in its downloads. A copy published before keeps its own boat.
async function changeBoat(code) {
  const key = S.key, was = S.outing.meta.boat;
  if (!key || code === was) return;
  rememberBoat(key, code);
  S.outing.meta.boat = code;
  S.files = await withBoat(S.files, code);
  showMeta();
  const pub = await getPublished(key).catch(() => null);
  if (pub) toast('Changed to ' + boatText(code) + '. The published copy keeps ' + (boatText(was) || 'no boat') + ': unpublish and publish again to change it', 9000);
}
document.addEventListener('click', (e) => { if (!$('boat-menu').hidden && !$('boat-menu').contains(e.target)) setBoatMenu(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('boat-menu').hidden) { setBoatMenu(false); $('boat')?.focus(); } });

// opening files
// The date in the top bar is a menu of outings: this browser's, newest first, then
// the example, then a file. A file can also be dropped anywhere on the page.
export const openMenu = $('open-menu');
export function setOpenMenu(open) {
  openMenu.hidden = !open; $('open').setAttribute('aria-expanded', String(open));
  if (open) fillOpenMenu();
}
async function fillOpenMenu() {
  const { rec: list, kept } = await outingsHere();
  const box = $('open-list'), ex = $('open-example'); box.textContent = ''; ex.textContent = '';
  const item = (title, sub, current, fn, to = box, file) => {
    const b = document.createElement('button'); b.type = 'button';
    b.append(title);
    for (const t of [sub, file]) if (t) { const sm = document.createElement('small'); sm.textContent = t; b.append(sm); }
    if (current) b.setAttribute('aria-current', 'true');
    b.onclick = () => { setOpenMenu(false); fn(); };
    to.append(b);
  };
  const head = (t) => { const h = document.createElement('h3'); h.textContent = t; box.append(h); };
  item('All outings', 'Back to the list', false, goHome);
  if (list.length || kept.length) head('In this browser');
  // at most five outings show; more scroll inside the menu
  const sc = document.createElement('div'); sc.className = 'scroll5'; box.append(sc);
  for (const x0 of list) { const x = { ...x0, boat: boatOf(x0.id, x0.boat) }; item(when(new Date(x.startedAt)), outingLine(x), S.key === x.id, () => openDevice(x), sc); }
  for (const x0 of kept) { const x = { ...x0, boat: boatOf('file:' + x0.id, x0.boat) }; item(keptTitle(x), keptLine(x), S.key === 'file:' + x.id, () => openKept(x.id), sc, x.name); }
  if (exampleOk) item('Example outing', null, S.key === 'example', openExample, ex);
}

// Outings in this browser: recorded with strokerate.app on this device, and
// .parquet files opened here before. The home screen lists them, then the example.
const outingRest = (x) => (x.endedAt ? totals({ distance_m: x.distance_m, sec: (Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 1000, split_s: x.avg_split_s }) : 'not finished') || '0:00';
const outingLine = (x) => [boatText(x.boat), outingRest(x)].filter(Boolean).join(' · ');
const keptTitle = (x) => (x.startedAt ? when(new Date(x.startedAt)) : x.name);
// the same, with the boat as a button to change it (outing-tools.js)
const chipLine = (key, x, rest, published) => {
  const sp = document.createElement('span'); sp.className = 'line';
  sp.append(tools.boat({ key, code: x.boat, published, changed: renderHome }), ' ', rest);
  return sp;
};
const keptRest = (x) => totals({ distance_m: x.distance_m, sec: x.sec, split_s: x.split_s });
const keptLine = (x) => [boatText(x.boat), keptRest(x)].filter(Boolean).join(' · ');
async function outingsHere() {
  let rec = [], kept = [];
  try { rec = await listOutings(); } catch (e) {}
  try { kept = await listFiles(); } catch (e) {}
  return { rec, kept };
}
// Shown while an ended outing's recording pieces become one .parquet (compactOuting).
const CONVERTING = 'Converting to .parquet…';
onConverting(() => { if (!$('empty').hidden) renderHome(); });
async function openDevice(x, opts = {}) {
  setPlay(false);
  const n = navSeq;
  status('Reading…');
  try {
    const where = { ...opts, query: '?outing=' + encodeURIComponent(x.id), key: x.id, rec: true };
    // an ended outing becomes one .parquet (see compactOuting): slow once, then
    // opened like a picked file, the GPS first
    if (await needsConverting(x).catch(() => false)) { status(CONVERTING); await tick(); }
    try { await compactOuting(x); } catch (e) { console.error(e); }
    status('Reading…');
    const pq = await outingParquet(x);
    if (n !== navSeq) return;
    if (pq) {
      const { blobBuffer } = await import('../js/parquet.js');
      return openParquet(blobBuffer(pq), pq.name || 'outing.parquet', where, pq);
    }
    const files = await outingFiles(x); // still being recorded, or could not be converted
    const reader = await csvOutingReader(files);
    if (n !== navSeq) return;
    loadReader(reader, files, where);
  } catch (e) {
    console.error(e);
    toast('Could not open that: ' + e.message, 8000);
  }
}
async function openKept(id, opts = {}) {
  setPlay(false);
  let f = null;
  try { f = await getFile(id); } catch (e) {}
  if (!f) { toast('That file is no longer in this browser. Open it again from where you saved it.', 8000); if (opts.fromAddress) showHome(); return; }
  openFile([f], opts);
}
// Each outing: Download, Publish and Delete icons, then View (as in the app's list).
const tools = outingTools({ toast, cls: 'tool' });
let armed = null; // a bin tapped once: tap again to delete
async function renderHome() {
  const { rec, kept } = await outingsHere();
  // older outings: work out their average split while rowing once, then show it
  if (rec.some((x) => x.endedAt && !('avg_split_s' in x)) || kept.some((x) => !('split_s' in x))) {
    Promise.all([addAvgSplits().catch(() => false), addFileSplits().catch(() => false)]).then(([a, b]) => { if ((a || b) && !$('empty').hidden) renderHome(); });
  }
  // ended outings: turn their 2-second recording pieces into one .parquet, so they open fast
  compactOutings().catch(() => {});
  const lib = await tools.loadPub();
  const on = lib && lib.enabled();
  let pubs = [];
  try { pubs = await listPublished(); } catch (e) {}
  const pubOf = new Map(pubs.map((p) => [p.key, p]));
  // published from this browser, but no longer in it: the public copy is all that is left
  const here = new Set([...rec.map((x) => x.id), ...kept.map((x) => 'file:' + x.id)]);
  const gone = pubs.filter((p) => !here.has(p.key)).sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
  tools.closePop();
  const ul = $('outing-list'); ul.textContent = '';
  $('list-head').hidden = !(rec.length || kept.length || gone.length);
  const row = (title, sub, view, note, icons = []) => {
    const li = document.createElement('li');
    const sp = document.createElement('span');
    const b = document.createElement('b'); b.textContent = title;
    sp.append(b, sub || ''); // the date over its totals
    if (note) { const f = document.createElement('small'); f.className = 'file'; f.textContent = note; sp.append(f); }
    li.append(sp);
    if (icons.length) { const t = document.createElement('div'); t.className = 'tools'; t.append(...icons); li.append(t); }
    const v = document.createElement('button'); v.type = 'button'; v.className = 'primary'; v.textContent = 'View';
    v.onclick = () => view();
    li.append(v); ul.append(li);
  };
  const icons = ({ key, files: raw, original, info, remove }) => {
    const p = pubOf.get(key);
    const files = async () => withBoat(await raw(), rememberedBoat(key));
    return [
      tools.download({ getFiles: files, original }),
      ...(on ? [tools.publish(lib, { key, rec: p, getFiles: files, info, redraw: renderHome })] : []),
      tools.bin({ armed: armed === key, published: Boolean(p),
        arm: () => { armed = key; renderHome(); },
        remove: async () => { armed = null; await remove(); renderHome(); } }),
    ];
  };
  for (const x0 of rec) {
    const x = { ...x0, boat: boatOf(x0.id, x0.boat) };
    row(when(new Date(x.startedAt)), chipLine(x.id, x, outingRest(x), pubOf.has(x.id)), () => openDevice(x), [converting.has(x.id) ? CONVERTING : '', thanksText(pubOf.get(x.id))].filter(Boolean).join(' · '),
      icons({ key: x.id, files: () => outingFiles(x), info: { startedAt: x.startedAt, line: outingLine(x) }, remove: () => deleteOuting(x.id) }));
  }
  for (const x0 of kept) {
    const x = { ...x0, boat: boatOf('file:' + x0.id, x0.boat) };
    const original = async () => { const f = await getFile(x.id); if (!f) throw new Error('it is no longer in this browser'); return f; };
    row(keptTitle(x), chipLine('file:' + x.id, x, keptRest(x), pubOf.has('file:' + x.id)), () => openKept(x.id), [x.name, thanksText(pubOf.get('file:' + x.id))].filter(Boolean).join(' · '),
      icons({ key: 'file:' + x.id, original, files: async () => (await import('../js/parquet.js')).parquetOutingFiles(await original()),
        info: { startedAt: x.startedAt, line: keptLine(x) }, remove: () => forgetFile(x.id) }));
  }
  for (const p of gone) {
    row(p.startedAt ? when(new Date(p.startedAt)) : 'Published outing', p.line || '', () => openPublished(p.id),
      publishedText(p) + ' · no longer in this browser', on ? [tools.publish(lib, { key: p.key, rec: p, redraw: renderHome })] : []);
  }
  if (exampleOk) row('Example outing', '1x · 11.88 km · 1:11:10 · 2:35.1 /500m', openExample, 'A real outing on the water, to try the dashboard');
}

// The example outing, published with the site: always on offer, also offline
// once fetched (the browser's cache). Its row hides if the file isn't there.
const EXAMPLE_URL = '../public/example-outing.parquet';
let exampleOk = false;
async function openExample(opts = {}) {
  setPlay(false);
  try {
    status('Fetching the example…'); await tick();
    const { urlBuffer } = await import('../js/parquet.js');
    let buf;
    try { buf = await urlBuffer(EXAMPLE_URL); } catch (e) { throw new Error('the example is not available (' + (e.status || e.message) + ')'); }
    await openParquet(buf, 'strokerate-example.parquet', { ...opts, query: '?example', example: true });
  } catch (e) {
    console.error(e);
    toast('Could not open the example: ' + e.message, 8000);
  }
}
// A published outing, by the link Publish copies (?pub=<id>): fetched from the
// public bucket each time, and not kept in this browser.
async function openPublished(id, opts = {}) {
  setPlay(false);
  try {
    status('Fetching the outing…'); await tick();
    const { urlBuffer, blobBuffer } = await import('../js/parquet.js');
    const src = await publishedSource(id); // a URL, or a Blob where publishing is only pretend (tests)
    let buf;
    if (typeof src === 'string') {
      try { buf = await urlBuffer(src); } catch (e) { throw new Error(e.status === 404 ? 'it is no longer published' : 'strokerate.app said ' + (e.status || e.message)); }
    } else buf = Object.assign(blobBuffer(src), { whole: () => src.arrayBuffer() });
    await openParquet(buf, 'strokerate-' + id + '.parquet', { ...opts, query: '?pub=' + encodeURIComponent(id), key: 'pub:' + id, pub: true });
  } catch (e) {
    console.error(e);
    toast('Could not open that outing: ' + e.message, 8000);
    if (opts.fromAddress) showHome();
  }
}
fetch(EXAMPLE_URL, { method: 'HEAD' }).then((r) => { exampleOk = r.ok; if (!S.outing) renderHome(); }, () => {});

// The address says what is open: ?outing=<id> (the app's View button), ?file=<id>,
// ?example, ?pub=<id> (a published outing), or nothing for the list. Read on load and on the browser's Back and Forward.
export async function route() {
  const q = new URLSearchParams(location.search);
  const want = q.has('example') ? 'example' : q.has('pub') ? 'pub:' + q.get('pub') : q.has('outing') ? q.get('outing') : q.has('file') ? 'file:' + q.get('file') : null;
  if (S.outing && want === S.key) return; // only the tab (#…) changed
  const opts = { fromAddress: true };
  if (want === null) return showHome();
  if (want === 'example') return openExample(opts);
  if (q.has('pub')) return openPublished(q.get('pub'), opts);
  if (q.has('file')) return openKept(q.get('file'), opts);
  const x = (await outingsHere()).rec.find((s) => s.id === want);
  if (x) return openDevice(x, opts);
  toast('That outing is not in this browser. Outings stay on the phone they were rowed with.', 8000);
  showHome();
}
