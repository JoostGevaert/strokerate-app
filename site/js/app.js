// Wires the sensors to the display: an outing starts on a tap of Start and
// stops on a one-second hold. During an outing every raw sample is recorded,
// strokes are detected from the accelerometer and speed comes from GPS.
import { CatchDetector } from './stroke-catch.js';
import { SpeedTracker, strokeSpeed, splitSeconds, avgSplitSeconds } from './speed.js';
import { clock, split, when, totals } from './format.js';
import { howToAllow } from './help.js';
import { Recorder, num, listOutings, deleteOuting } from './recorder.js';

const $ = (id) => document.getElementById(id);
const P = (s) => s.replace(/([:.])/g, '<span class="p">$1</span>');
const ORIGIN = performance.timeOrigin || (Date.now() - performance.now());
const now = () => ORIGIN + performance.now();
const HOLD_MS = 1000;

const recorder = new Recorder((e) => toast('Could not save data: ' + e.message + '. Is the phone full?'));
let detector = null, tracker = null, startedAt = null, watchId = null, wake = null, ticker = null;
let strokes = 0, gotMotion = false;

function toast(text, ms = 7000) {
  const t = $('toast');
  t.textContent = text; t.hidden = !text; toast.opens = false;
  clearTimeout(toast.timer);
  if (text && ms) toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}

// A sensor that is blocked: a short message over the numbers that fades, and the
// steps to fix it in the settings panel, where they don't cover anything. Tapping
// the message opens the panel.
const warnings = {};
function warn(problem, kind) {
  const fix = $('fix');
  warnings[kind] = problem + '\n' + howToAllow(kind); // the problem on its own line
  fix.textContent = Object.values(warnings).join('\n\n');
  fix.hidden = false;
  toast(problem + ' Tap here for how to fix it.', 10000);
  toast.opens = true;
}

// Tapping a message hides it (or opens the steps of a warning).
$('toast').addEventListener('click', (e) => {
  e.stopPropagation(); $('toast').hidden = true;
  if (toast.opens && $('sheet').hidden) $('gear').click();
});

function onMotion(e) {
  const t = ORIGIN + e.timeStamp;
  const a = e.acceleration || {}, g = e.accelerationIncludingGravity || {}, r = e.rotationRate || {};
  gotMotion = true;
  recorder.motion([num(t, 1), num(e.interval, 2), num(a.x, 4), num(a.y, 4), num(a.z, 4), num(g.x, 4), num(g.y, 4), num(g.z, 4), num(r.alpha, 3), num(r.beta, 3), num(r.gamma, 3)].join(','));
  if (g.x === null || g.x === undefined) return;
  const s = { t, ax: g.x, ay: g.y, az: g.z };
  if (a.x !== null && a.x !== undefined) Object.assign(s, { lx: a.x, ly: a.y, lz: a.z });
  if (detector.push(s) !== null) {
    strokes = detector.count;   // the first strokes of an outing can arrive together
    setStrokes(strokes);
    flashCatch();
  }
}

function onGps(p) {
  const c = p.coords;
  recorder.gps([num(p.timestamp, 0), num(now(), 0), num(c.latitude, 7), num(c.longitude, 7), num(c.accuracy, 1), num(c.altitude, 1), num(c.altitudeAccuracy, 1), num(c.speed, 3), num(c.heading, 1)].join(','));
  // Use our own clock, not p.timestamp: on some phones the GPS time runs
  // minutes off the system clock (16 min ahead on a test phone), which
  // would stop the 5 s dropout rule from ever firing.
  tracker.push({ t: now(), lat: c.latitude, lon: c.longitude, accuracy: c.accuracy, speed: c.speed });
}

function onGpsErr(err) {
  if (err.code === 1) warn('Location is blocked: no split or distance.', 'location');
}

function render() {
  const t = now();
  show({ elapsed: (t - startedAt) / 1000, rate: detector.rate(t), speed: strokeSpeed(tracker, detector.rater.times, t, detector.rater.maxGap), dist: tracker.distance });
}

// Each number is as wide as the tile allows (see .val in index.html). --w is its
// width in em: measured from what it shows, in whatever font the phone has (the
// condensed web font, or a wider fallback offline), so 1:01:12 or 1188 strokes
// still fit. Never below the tile's own --w, so short values don't jump in size.
// Digits are tabular, so the width in em only changes when the value's shape
// does (9:59 -> 10:00, 999 -> 1000) or the font does: only then is it measured,
// not on every frame. The layout and the tile's size don't change it either.
let fitShapes = new WeakMap();
function fitVal(el) {
  const shape = el.innerHTML.replace(/\d/g, '0');
  if (fitShapes.get(el) === shape || !el.offsetParent) return; // unchanged, or not shown in this layout
  const base = parseFloat(getComputedStyle(el.closest('.m')).getPropertyValue('--w')) || 1;
  const px = parseFloat(getComputedStyle(el).fontSize);
  if (!px) return;
  const em = el.getBoundingClientRect().width / px;
  const now = parseFloat(el.style.getPropertyValue('--w')) || base;
  const want = Math.max(base, Math.ceil(em * 20) / 20); // in steps of 0.05 em, so it settles
  if (Math.abs(want - now) >= 0.05) el.style.setProperty('--w', want.toFixed(2));
  fitShapes.set(el, shape);
}
const FIT_IDS = ['v-time', 'v-dist', 'v-speed', 'v-split', 'v-strokes'];
// the web font arriving (or failing) changes every width
document.fonts?.addEventListener('loadingdone', () => { fitShapes = new WeakMap(); for (const id of FIT_IDS) fitVal($(id)); });
function setStrokes(n) { const el = $('v-strokes'); el.textContent = n; fitVal(el); }

// The two splits change a tenth with nearly every GPS fix, which is too busy to
// read on the water, so they refresh once a second (wall clock, so a fast replay
// is calm too). Losing or regaining GPS, or a jump in time (a seek), shows at once,
// and the newest values always land within a second.
const SPLIT_EVERY = 1000;
let splitShown = 0, splitElapsed = -1, splitKnown = null, splitTimer = 0, splitLatest = null;
function showSplits() {
  const { elapsed, speed, dist } = splitLatest;
  clearTimeout(splitTimer); splitTimer = 0;
  splitShown = performance.now(); splitElapsed = elapsed; splitKnown = speed !== null;
  $('v-speed').innerHTML = P(split(avgSplitSeconds(elapsed, dist)));  // the "speed" tile shows the average split
  $('v-split').innerHTML = P(split(splitSeconds(speed)));
  fitVal($('v-speed')); fitVal($('v-split'));
}
function updateSplits(v) {
  splitLatest = v;
  const jumped = v.elapsed < splitElapsed || v.elapsed - splitElapsed > 5;
  if (jumped || (v.speed !== null) !== splitKnown || performance.now() - splitShown >= SPLIT_EVERY) showSplits();
  else if (!splitTimer) splitTimer = setTimeout(showSplits, SPLIT_EVERY - (performance.now() - splitShown));
}

// The numbers on screen. rate and speed are null when unknown.
function show({ elapsed, rate, speed, dist }) {
  $('v-time').innerHTML = P(clock(elapsed));
  $('v-rate').textContent = rate === null ? '--' : Math.round(rate);
  updateSplits({ elapsed, speed, dist });
  $('v-dist').textContent = Math.floor(dist);
  fitVal($('v-time')); fitVal($('v-dist'));
}

function flashCatch() {
  const c = $('catch');
  c.classList.remove('on'); void c.offsetWidth; c.classList.add('on');
}

async function keepAwake() {
  try { if ('wakeLock' in navigator) { wake = await navigator.wakeLock.request('screen'); return true; } } catch (e) {}
  return false;
}

async function start() {
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    let res = 'denied';
    try { res = await DeviceMotionEvent.requestPermission(); } catch (e) {}
    if (res !== 'granted') warn('Motion is blocked: no stroke rate.', 'motion');
  }
  detector = new CatchDetector();
  tracker = new SpeedTracker(); tracker.counting = true;
  strokes = 0; gotMotion = false;
  setStrokes(0);
  startedAt = now();
  try { await recorder.start({ source: 'app' }); }
  catch (e) { toast('This browser blocks storage here, so the outing will not be saved.', 0); }
  window.addEventListener('devicemotion', onMotion);
  if ('geolocation' in navigator) watchId = navigator.geolocation.watchPosition(onGps, onGpsErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  if (!(await keepAwake())) toast('This phone may lock the screen during the outing. Set auto-lock to Never while you row.');
  ticker = setInterval(render, 250);
  render();
  setBtn(true);
  setTimeout(() => { if (startedAt && !gotMotion) warn('No motion data: no stroke rate.', 'motion'); }, 3000);
}

async function stop() {
  window.removeEventListener('devicemotion', onMotion);
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  clearInterval(ticker);
  render();
  const summary = { strokes, distance_m: Math.round(tracker.distance) };
  startedAt = null;
  try { if (wake) await wake.release(); } catch (e) {}
  wake = null;
  setBtn(false);
  try { await recorder.stop(summary); toast('Outing kept. View it from the settings panel.'); }
  catch (e) { toast('Could not save the outing: ' + e.message, 0); }
  renderOutings();
}

document.addEventListener('visibilitychange', () => {
  if (!startedAt) return;
  if (document.visibilityState === 'visible') keepAwake();
  else recorder.flush();
});
window.addEventListener('pagehide', () => { if (startedAt) recorder.flush(); });

// ---------- the button: tap to start, hold to stop ----------
const go = $('go'), stopBtn = $('stop');
let holdT = null, holdStart = 0, raf = 0;
function setBtn(on) {
  $('app').classList.toggle('recording', on);
  $('stopbox').hidden = !on;
  $('stop-fill').style.width = '0';
}
// Stop lives in the settings panel, so nothing covers the numbers while rowing,
// and it takes a one-second hold so a stray tap can't end an outing.
function holdAnim() {
  $('stop-fill').style.width = Math.min(100, (performance.now() - holdStart) / HOLD_MS * 100) + '%';
  if (holdT) raf = requestAnimationFrame(holdAnim);
}
function cancelHold() { clearTimeout(holdT); holdT = null; cancelAnimationFrame(raf); $('stop-fill').style.width = '0'; }
stopBtn.addEventListener('pointerdown', () => {
  if (!startedAt) return;
  holdStart = performance.now();
  holdT = setTimeout(() => { holdT = null; cancelAnimationFrame(raf); stop(); }, HOLD_MS);
  raf = requestAnimationFrame(holdAnim);
});
['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => stopBtn.addEventListener(ev, cancelHold));
stopBtn.addEventListener('contextmenu', (e) => e.preventDefault());
go.addEventListener('click', (e) => { e.stopPropagation(); if (!startedAt) start(); });

// ---------- outings in the settings sheet ----------
// Each finished outing: View (on the dashboard) on the left; Download, Publish and
// Delete as icons on the right. Download and Publish open a small menu under the
// icon, as on /dash; the publishing itself is shared with /dash (publish.js),
// loaded only when the list is drawn so the rowing screen never waits for it.
const ICON = {
  download: '<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>',
  publish: '<path d="M7 18.5H6a4 4 0 0 1-.5-7.97A6 6 0 0 1 17.3 9 4.5 4.5 0 0 1 18 18.5h-1"/><path d="M12 20v-8m-3.5 3.5L12 12l3.5 3.5"/>',
  bin: '<path d="M4 7h16M10 11v6m4-6v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3"/>',
};
const iconBtn = (name, label) => {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'btn icon'; b.title = label; b.setAttribute('aria-label', label);
  b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[name] + '</svg>';
  return b;
};
let armed = null, openPop = null, pubLib = null;
const loadPub = () => (pubLib ||= import('./publish.js').catch(() => null));
function closePop() { if (openPop) { openPop.remove(); openPop = null; } }
document.addEventListener('click', (e) => { if (openPop && !openPop.contains(e.target)) closePop(); });
// A menu under an icon: items [title, small text, fn] or a heading string.
function pop(anchor, items) {
  closePop();
  const m = document.createElement('div'); m.className = 'pop';
  for (const it of items) {
    if (typeof it === 'string') { const h = document.createElement('h3'); h.textContent = it; m.append(h); continue; }
    const [title, sub, fn, cls] = it;
    const b = document.createElement('button'); b.type = 'button'; if (cls) b.className = cls;
    b.append(title);
    if (sub) { const sm = document.createElement('small'); sm.textContent = sub; b.append(sm); }
    b.onclick = (e) => { e.stopPropagation(); fn(b); };
    m.append(b);
  }
  anchor.closest('li').append(m);
  openPop = m;
  m.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
async function copyLink(lib, id, done = 'Link copied') {
  if (await lib.copyText(lib.shareLink(id))) toast(done, 4000); else toast(lib.shareLink(id), 15000);
}

async function downloadOuting(x, anon) {
  closePop();
  toast(anon ? 'Anonymizing…' : 'Writing Parquet…', 0);
  try {
    const { outingFiles, download } = await import('./recorder.js');
    const files = await outingFiles(x);
    const file = anon ? await (await import('./anonymize.js')).anonymizedParquetFile(files) : await (await import('./parquet.js')).outingParquetFile(files);
    download([file]);
    toast('Saved ' + file.name + ' to your downloads', 5000);
  } catch (e) { toast('Saving failed: ' + e.message); }
}

function publishMenu(lib, btn, key, rec, x, redraw) {
  if (!rec) {
    pop(btn, [
      ['Publish to open data', 'Anonymized, public and listed in the open data catalog', () => publishIt(true)],
      ['Share by link', 'Anonymized and public, but only for people with the link', () => publishIt(false)],
    ]);
  } else {
    let sure = false;
    const items = () => [lib.publishedText(rec),
      ['Copy link', 'Opens this outing on strokerate.app/dash', () => { closePop(); copyLink(lib, rec.id); }],
      ...(rec.listed ? [] : [['Add to open data', 'List it in the open data catalog too', async () => {
        closePop(); toast('Adding to open data…', 0);
        try { await lib.addToOpenData(key, rec); toast('Added to open data', 4000); redraw(); } catch (e) { toast('That did not work: ' + e.message); }
      }]]),
      [sure ? 'Tap again to unpublish' : 'Unpublish', 'Deletes it from strokerate.app. Copies people already downloaded stay theirs', async () => {
        if (!sure) { sure = true; pop(btn, items()); return; }
        closePop(); toast('Unpublishing…', 0);
        try { await lib.unpublishOuting(key, rec); toast('Unpublished. The link no longer works', 5000); redraw(); } catch (e) { toast('Unpublishing failed: ' + e.message); }
      }, 'danger']];
    pop(btn, items());
  }
  async function publishIt(listed) {
    closePop();
    const check = await lib.askPublish(listed);
    if (check === null) return;
    try {
      const { outingFiles } = await import('./recorder.js');
      const files = await outingFiles(x);
      const info = { startedAt: x.startedAt, line: totals({ distance_m: x.distance_m, sec: (Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 1000 }) };
      const r = await lib.publishOuting({ key, files, listed, check, info, onStep: (t) => toast(t, 0) });
      if (listed) toast('Published to open data', 4000); else await copyLink(lib, r.id, 'Shared. The link is copied');
      redraw();
    } catch (e) { toast('Publishing failed: ' + e.message); }
  }
}

async function renderOutings() {
  let list = [];
  try { list = await listOutings(); } catch (e) { return; }
  const lib = await loadPub();
  const on = lib && lib.enabled();
  let pubs = [];
  if (on) { try { pubs = await lib.listPublished(); } catch (e) {} }
  const pubOf = new Map(pubs.map((p) => [p.key, p]));
  const ids = new Set(list.map((x) => x.id));
  const gone = pubs.filter((p) => !ids.has(p.key) && !p.key.startsWith('file:')).sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
  closePop();
  const ul = $('outings'); ul.textContent = '';
  $('no-outings').hidden = list.length + gone.length > 0;
  const item = (title, line, status) => {
    const li = document.createElement('li');
    const head = document.createElement('div');
    const b = document.createElement('b'); b.textContent = title;
    const meta = document.createElement('div'); meta.className = 'meta'; meta.textContent = line;
    head.append(b, meta);
    if (status) { const st = document.createElement('div'); st.className = 'meta pub'; st.textContent = status; head.append(st); }
    const row = document.createElement('div'); row.className = 'actions';
    li.append(head, row); ul.append(li);
    return row;
  };
  const viewLink = (href) => { const a = document.createElement('a'); a.className = 'btn'; a.textContent = 'View'; a.href = href; return a; };
  const tools = () => { const t = document.createElement('div'); t.className = 'tools'; return t; };
  for (const x of list) {
    const st = new Date(x.startedAt);
    const rec = pubOf.get(x.id);
    const row = item(when(st), x.endedAt ? totals({ distance_m: x.distance_m, sec: (Date.parse(x.endedAt) - st) / 1000 }) || '0:00' : (startedAt ? 'recording' : 'interrupted'), on ? lib.publishedText(rec) : '');
    if (startedAt && !x.endedAt) continue;
    // View opens the outing in the dashboard (same site, so it reads the same phone storage)
    row.append(viewLink('dash/?outing=' + encodeURIComponent(x.id)));
    const t = tools(); row.append(t);
    const dl = iconBtn('download', 'Download');
    dl.onclick = (e) => { e.stopPropagation(); pop(dl, [
      ['Outing .parquet', 'Every sample and GPS fix, one GeoParquet file', () => downloadOuting(x, false)],
      ['Anonymized outing .parquet', 'The same, moved to Null Island on 1 Jan 1970', () => downloadOuting(x, true)],
    ]); };
    t.append(dl);
    if (on) {
      const pb = iconBtn('publish', rec ? lib.publishedText(rec) : 'Publish');
      pb.classList.toggle('on', Boolean(rec));
      pb.onclick = (e) => { e.stopPropagation(); publishMenu(lib, pb, x.id, rec, x, renderOutings); };
      t.append(pb);
    }
    const del = iconBtn('bin', 'Delete');
    if (armed === x.id) { del.classList.add('armed'); del.textContent = rec ? 'Delete? It stays published' : 'Delete?'; }
    del.onclick = async (e) => {
      e.stopPropagation();
      if (armed !== x.id) { armed = x.id; renderOutings(); return; }
      armed = null; await deleteOuting(x.id); renderOutings();
    };
    t.append(del);
  }
  // published from this phone, then deleted here: the public copy is all that is left
  for (const p of gone) {
    const row = item(p.startedAt ? when(new Date(p.startedAt)) : 'Published outing', p.line || '', lib.publishedText(p) + ' · no longer on this phone');
    row.append(viewLink('dash/?pub=' + encodeURIComponent(p.id)));
    const t = tools(); row.append(t);
    const pb = iconBtn('publish', lib.publishedText(p)); pb.classList.add('on');
    pb.onclick = (e) => { e.stopPropagation(); publishMenu(lib, pb, p.key, p, null, renderOutings); };
    t.append(pb);
  }
}

// Replay mode: inside the /dash page, which sends the numbers of a recorded
// outing instead of the sensors. Only numbers are taken from the message.
const REPLAY = window.parent !== window && new URLSearchParams(location.search).has('replay');
const finite = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
if (REPLAY) {
  document.documentElement.classList.add('replay');
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window.parent || !d || d.type !== 'strokerate-replay') return;
    show({ elapsed: finite(d.elapsed) ?? 0, rate: finite(d.rate), speed: finite(d.speed), dist: finite(d.dist) ?? 0 });
    setStrokes(finite(d.strokes) ?? 0);
    if (d.catch === true) flashCatch();
  });
  window.parent.postMessage({ type: 'strokerate-ready' }, '*');
} else {
  renderOutings();
}
