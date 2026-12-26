// Wires the sensors to the display: an outing starts on a tap of Start and
// stops on a one-second hold. During an outing every raw sample is recorded,
// strokes are detected from the accelerometer and speed comes from GPS.
import { StrokeDetector } from './stroke-detector.js';
import { SpeedTracker, LiveSpeed, strokeSpeed, splitSeconds, avgSplitSeconds } from './speed.js';
import { MovingGate } from './moving.js';
import { clock, split, when, totals, distance, count } from './format.js';
import { howToAllow } from './help.js';
import { Recorder, num, listOutings, deleteOuting, addAvgSplits, compactOutings, converting, onConverting, CONVERTING } from './recorder.js';
import { outingTools } from './outing-tools.js';
import { afterOuting } from './after-outing.js';
import { BOATS, BOAT_CODES, boatOf, boatText, withBoat } from './boats.js';

const $ = (id) => document.getElementById(id);
const P = (s) => s.replace(/([:.])/g, '<span class="p">$1</span>');
const ORIGIN = performance.timeOrigin || (Date.now() - performance.now());
const now = () => ORIGIN + performance.now();
const HOLD_MS = 1000;

const recorder = new Recorder((e) => toast('Could not save data: ' + e.message + '. Is the phone full?'));
let detector = null, tracker = null, live = null, gate = null, startedAt = null, watchId = null, wake = null, ticker = null;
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
  recorder.motion([num(t, 1), num(e.interval, 2), num(a.x, 4), num(a.y, 4), num(a.z, 4), num(g.x, 4), num(g.y, 4), num(g.z, 4), num(r.alpha, 3), num(r.beta, 3), num(r.gamma, 3)].join(','));
  if (g.x === null || g.x === undefined) return;
  gotMotion = true;
  const s = { t, ax: g.x, ay: g.y, az: g.z };
  if (a.x !== null && a.x !== undefined) Object.assign(s, { lx: a.x, ly: a.y, lz: a.z });
  // the first strokes of an outing can arrive together; they count once the boat moves (moving.js)
  if (detector.push(s) !== null) for (const at of detector.added) counted(gate.stroke(at, t));
}

function counted(added) {
  if (!added.length) return;
  strokes = gate.count;
  setStrokes(strokes);
  flashCatch();
}

function onGps(p) {
  const c = p.coords;
  recorder.gps([num(p.timestamp, 0), num(now(), 0), num(c.latitude, 7), num(c.longitude, 7), num(c.accuracy, 1), num(c.altitude, 1), num(c.altitudeAccuracy, 1), num(c.speed, 3), num(c.heading, 1)].join(','));
  // Use our own clock, not p.timestamp: on some phones the GPS time runs
  // minutes off the system clock (16 min ahead on a test phone), which
  // would stop the 5 s dropout rule from ever firing.
  const t = now();
  tracker.push({ t, lat: c.latitude, lon: c.longitude, accuracy: c.accuracy, speed: c.speed });
  counted(gate.check(t));
}

function onGpsErr(err) {
  if (err.code === 1) warn('Location is blocked: no split or distance.', 'location');
}

function render() {
  const t = now();
  const { times, maxGap } = gate.rater;
  // without motion data no stroke can count, so the splits come from GPS alone
  const speed = gotMotion ? live.at(times, t, maxGap) : strokeSpeed(tracker, times, t, maxGap);
  const avg = strokes || !gotMotion ? avgSplitSeconds(tracker.rowSec, tracker.rowDist) : null;
  show({ elapsed: (t - startedAt) / 1000, rate: gate.rate(t), speed, dist: tracker.distance, avg });
}

// Each number is as wide as the tile allows (see .val in app.css). --w is its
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
function setStrokes(n) { const el = $('v-strokes'); el.textContent = count(n); fitVal(el); }

// The two splits change a tenth with nearly every GPS fix, which is too busy to
// read on the water, so they refresh once a second (wall clock, so a fast replay
// is calm too). Losing or regaining GPS, or a jump in time (a seek), shows at once,
// and the newest values always land within a second.
const SPLIT_EVERY = 1000;
let splitShown = 0, splitElapsed = -1, splitKnown = null, splitTimer = 0, splitLatest = null;
function showSplits() {
  const { elapsed, speed, avg } = splitLatest;
  clearTimeout(splitTimer); splitTimer = 0;
  splitShown = performance.now(); splitElapsed = elapsed; splitKnown = speed !== null;
  $('v-speed').innerHTML = P(split(avg));  // the "speed" tile shows the average split while rowing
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
function show({ elapsed, rate, speed, dist, avg = null }) {
  $('v-time').innerHTML = P(clock(elapsed));
  $('v-rate').textContent = rate === null ? '--' : Math.round(rate);
  updateSplits({ elapsed, speed, avg });
  const d = distance(dist);
  $('v-dist').textContent = d.text;
  const unit = document.querySelector('.m-dist .u');
  if (unit.textContent !== d.unit) unit.textContent = d.unit;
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
  if (!boat) { askBoat(); return; } // every outing has its boat
  after.hide();
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    let res = 'denied';
    try { res = await DeviceMotionEvent.requestPermission(); } catch (e) {}
    if (res !== 'granted') warn('Motion is blocked: no stroke rate.', 'motion');
  }
  detector = new StrokeDetector();
  tracker = new SpeedTracker(); tracker.counting = true;
  live = new LiveSpeed(tracker);
  gate = new MovingGate(tracker, { maxGap: detector.p.MAX_GAP, strokes: detector.p.RATE_STROKES });
  strokes = 0; gotMotion = false;
  setStrokes(0);
  startedAt = now();
  try { await recorder.start({ source: 'app', ...(boat ? { boat } : {}) }); }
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
  const avg = avgSplitSeconds(tracker.rowSec, tracker.rowDist);
  const summary = { strokes, distance_m: Math.round(tracker.distance), ...(avg ? { avg_split_s: Math.round(avg * 10) / 10 } : {}) };
  startedAt = null;
  try { if (wake) await wake.release(); } catch (e) {}
  wake = null;
  setBtn(false);
  let kept = null;
  try { kept = await recorder.stop(summary); toast('Outing kept. View it from the settings panel.'); }
  catch (e) { toast('Could not save the outing: ' + e.message, 0); }
  await renderOutings();
  if (kept) after.ask({ ...kept, boat: kept.boat || boat });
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

// ---------- the boat ----------
// Saved with each outing (and kept when it is published). Remembered for the
// next outing; changing it while recording changes the outing being recorded.
// Start asks for it the first time: an outing always has a boat.
let boat = null;
const REPLAY_BOAT = window.parent !== window && new URLSearchParams(location.search).has('replay');
try { if (!REPLAY_BOAT) boat = localStorage.getItem('strokerate-boat'); } catch (e) {}
if (!BOAT_CODES.includes(boat)) boat = null;
function drawBoats() {
  const box = $('boats'); box.textContent = '';
  for (const [code, name] of BOATS) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'btn';
    b.setAttribute('aria-pressed', String(code === boat));
    b.disabled = REPLAY_BOAT; // replaying on /dash: the outing's own boat, not changeable
    b.append(code === 'other' ? 'Other' : code);
    if (name && code !== 'other') { const sm = document.createElement('small'); sm.textContent = name; b.append(sm); }
    b.onclick = (e) => {
      e.stopPropagation();
      boat = code;
      try { localStorage.setItem('strokerate-boat', boat); } catch (err) {}
      if (recorder.s) recorder.s.boat = boat;
      $('boats').classList.remove('ask');
      drawBoats();
    };
    box.append(b);
  }
}
drawBoats();
function askBoat() {
  if ($('sheet').hidden) $('gear').click();
  $('boats').classList.add('ask');
  $('boats').scrollIntoView({ block: 'center', behavior: 'smooth' });
  toast('Pick your boat first, then tap Start', 5000);
}

// ---------- outings in the settings sheet ----------
// Each finished outing: View (on the dashboard) on the left; Download, Publish and
// Delete as icons on the right (outing-tools.js, the same as on /dash). The
// publishing code loads only when the list is drawn, so the rowing screen never waits for it.
const tools = outingTools({ toast });
let armed = null;
const after = afterOuting({ $, loadPub: tools.loadPub, toast, redraw: () => renderOutings() });

// How much is in open data (when online): what publishing adds to.
async function showTotals(lib) {
  const t = lib ? lib.totalsText(await lib.openDataTotals()) : '', el = $('open-totals');
  el.hidden = !t;
  if (!t) return;
  const b = document.createElement('b'); b.textContent = t;
  el.replaceChildren(b, '.', document.createElement('br'), 'Publishing yours helps make stroke detection more accurate.');
}

onConverting(() => renderOutings()); // a list line says while an outing converts
async function renderOutings() {
  let list = [];
  try { list = await listOutings(); } catch (e) { return; }
  // older outings: work out their average split while rowing once, then show it
  if (!startedAt && list.some((x) => x.endedAt && !('avg_split_s' in x))) addAvgSplits().then((ch) => ch && renderOutings()).catch(() => {});
  // ended outings: turn their 2-second recording pieces into one .parquet, so /dash opens them fast
  if (!startedAt) compactOutings().catch(() => {});
  const lib = await tools.loadPub();
  const on = lib && lib.enabled();
  if (on && !startedAt) showTotals(lib);
  let pubs = [];
  if (on) { try { pubs = await lib.listPublished(); } catch (e) {} }
  const pubOf = new Map(pubs.map((p) => [p.key, p]));
  const ids = new Set(list.map((x) => x.id));
  const gone = pubs.filter((p) => !ids.has(p.key) && !p.key.startsWith('file:')).sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''));
  tools.closePop();
  const ul = $('outings'); ul.textContent = '';
  const item = (title, line, status) => {
    const li = document.createElement('li');
    const head = document.createElement('div');
    const b = document.createElement('b'); b.textContent = title;
    const meta = document.createElement('div'); meta.className = 'meta'; meta.append(...[].concat(line));
    head.append(b, meta);
    if (status) { const st = document.createElement('div'); st.className = 'meta pub'; st.textContent = status; head.append(st); }
    const row = document.createElement('div'); row.className = 'actions';
    li.append(head, row); ul.append(li);
    return row;
  };
  const viewLink = (href) => { const a = document.createElement('a'); a.className = 'btn'; a.textContent = 'View'; a.href = href; return a; };
  const box = () => { const t = document.createElement('div'); t.className = 'tools'; return t; };
  for (const x0 of list) {
    const x = { ...x0, boat: boatOf(x0.id, x0.boat) }; // a boat picked (or changed) when publishing wins
    const st = new Date(x.startedAt);
    const rec = pubOf.get(x.id);
    const rest = totals({ distance_m: x.distance_m, sec: (Date.parse(x.endedAt) - st) / 1000, split_s: x.avg_split_s }) || '0:00';
    const line = x.endedAt ? [boatText(x.boat), rest].filter(Boolean).join(' · ') : '';
    // the boat is a button: tap it to change it
    const shown = x.endedAt ? [tools.boat({ key: x.id, code: x.boat, published: Boolean(rec), changed: renderOutings }), ' ' + rest] : (startedAt ? 'recording' : 'interrupted');
    const row = item(when(st), shown,
      [converting.has(x.id) ? CONVERTING : '', on ? lib.thanksText(rec) : ''].filter(Boolean).join(' · '));
    if (startedAt && !x.endedAt) continue;
    // View opens the outing in the dashboard (same site, so it reads the same phone storage)
    row.append(viewLink('dash/?outing=' + encodeURIComponent(x.id)));
    const t = box(); row.append(t);
    const getFiles = async () => withBoat(await (await import('./recorder.js')).outingFiles(x0), x.boat);
    t.append(tools.download({ getFiles }));
    if (on) t.append(tools.publish(lib, { key: x.id, rec, getFiles, info: { startedAt: x.startedAt, line }, redraw: renderOutings }));
    t.append(tools.bin({ armed: armed === x.id, published: Boolean(rec),
      arm: () => { armed = x.id; renderOutings(); },
      remove: async () => { armed = null; await deleteOuting(x.id); renderOutings(); } }));
  }
  // published from this phone, then deleted here: the public copy is all that is left
  for (const p of gone) {
    const row = item(p.startedAt ? when(new Date(p.startedAt)) : 'Published outing', p.line || '', lib.publishedText(p) + ' · no longer on this phone');
    row.append(viewLink('dash/?pub=' + encodeURIComponent(p.id)));
    const t = box(); row.append(t);
    t.append(tools.publish(lib, { key: p.key, rec: p, redraw: renderOutings }));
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
    show({ elapsed: finite(d.elapsed) ?? 0, rate: finite(d.rate), speed: finite(d.speed), dist: finite(d.dist) ?? 0, avg: finite(d.avg) });
    setStrokes(finite(d.strokes) ?? 0);
    if (d.catch === true) flashCatch();
    const b = BOAT_CODES.includes(d.boat) ? d.boat : null;
    if (b !== boat) { boat = b; drawBoats(); }
  });
  window.parent.postMessage({ type: 'strokerate-ready' }, '*');
} else {
  renderOutings();
  after.showSetting();
}
