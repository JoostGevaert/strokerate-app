// Wires the sensors to the display: a session starts on a tap of Start and
// stops on a one-second hold. During a session every raw sample is recorded,
// strokes are detected from the accelerometer and speed comes from GPS.
import { CatchDetector } from './stroke-catch.js';
import { SpeedTracker, splitSeconds, avgSplitSeconds } from './speed.js';
import { clock, split, when } from './format.js';
import { howToAllow } from './help.js';
import { Recorder, num, listSessions, deleteSession, saveSession } from './recorder.js';

const $ = (id) => document.getElementById(id);
const P = (s) => s.replace(/([:.])/g, '<span class="p">$1</span>');
const ORIGIN = performance.timeOrigin || (Date.now() - performance.now());
const now = () => ORIGIN + performance.now();
const HOLD_MS = 1000;
const FILL = 0.86;   // a number takes at most this share of its tile's width

// The CSS sizes each number from a guess of its width (--w), which depends on
// the font the phone has. Measure instead, and shrink a number that would come
// closer than (1 - FILL) / 2 of the tile to its sides. Only re-measured when
// the number gets more or fewer characters, or the tile changes size.
const fitted = new Map();
function fit(el) {
  const box = el.parentElement, key = el.textContent.length + '/' + box.clientWidth + 'x' + box.clientHeight;
  if (fitted.get(el) === key || !box.clientWidth) return;
  fitted.set(el, key);
  el.style.fontSize = '';
  const room = box.clientWidth * FILL, w = el.getBoundingClientRect().width;
  if (w > room) el.style.fontSize = (parseFloat(getComputedStyle(el).fontSize) * room / w).toFixed(1) + 'px';
}
const fitAll = () => document.querySelectorAll('.val').forEach(fit);
if ('ResizeObserver' in window) {
  const ro = new ResizeObserver(fitAll);   // the key holds the tile's size, so a resized tile is measured again
  document.querySelectorAll('.box').forEach((b) => ro.observe(b));
}

const recorder = new Recorder((e) => toast('Could not save data: ' + e.message + '. Is the phone full?'));
let detector = null, tracker = null, startedAt = null, watchId = null, wake = null, ticker = null;
let strokes = 0, gotMotion = false;

function toast(text, ms = 7000) {
  const t = $('toast');
  t.textContent = text; t.hidden = !text;
  clearTimeout(toast.timer);
  if (text && ms) toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}

// A message that stays up can be tapped away.
$('toast').addEventListener('click', (e) => { e.stopPropagation(); $('toast').hidden = true; });

function onMotion(e) {
  const t = ORIGIN + e.timeStamp;
  const a = e.acceleration || {}, g = e.accelerationIncludingGravity || {}, r = e.rotationRate || {};
  gotMotion = true;
  recorder.motion([num(t, 1), num(e.interval, 2), num(a.x, 4), num(a.y, 4), num(a.z, 4), num(g.x, 4), num(g.y, 4), num(g.z, 4), num(r.alpha, 3), num(r.beta, 3), num(r.gamma, 3)].join(','));
  if (g.x === null || g.x === undefined) return;
  const s = { t, ax: g.x, ay: g.y, az: g.z };
  if (a.x !== null && a.x !== undefined) Object.assign(s, { lx: a.x, ly: a.y, lz: a.z });
  if (detector.push(s) !== null) {
    strokes = detector.count;   // the first strokes of a session can arrive together
    $('v-strokes').textContent = strokes;
    fit($('v-strokes'));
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
  if (err.code === 1) toast('Location is blocked, so split and distance stay empty. ' + howToAllow('location'), 0);
}

function render() {
  const t = now();
  show({ elapsed: (t - startedAt) / 1000, rate: detector.rate(t), speed: tracker.speed(t), dist: tracker.distance });
}

// The numbers on screen. rate and speed are null when unknown.
function show({ elapsed, rate, speed, dist }) {
  $('v-time').innerHTML = P(clock(elapsed));
  $('v-rate').textContent = rate === null ? '--' : Math.round(rate);
  $('v-speed').innerHTML = P(split(avgSplitSeconds(elapsed, dist)));  // the "speed" tile shows the average split
  $('v-split').innerHTML = P(split(splitSeconds(speed)));
  $('v-dist').textContent = Math.floor(dist);
  fitAll();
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
    if (res !== 'granted') toast('Motion access was not allowed, so there is no stroke rate. ' + howToAllow('motion'), 0);
  }
  detector = new CatchDetector();
  tracker = new SpeedTracker(); tracker.counting = true;
  strokes = 0; gotMotion = false;
  $('v-strokes').textContent = '0';
  fit($('v-strokes'));
  startedAt = now();
  try { await recorder.start({ source: 'app' }); }
  catch (e) { toast('This browser blocks storage here, so the session will not be saved.', 0); }
  window.addEventListener('devicemotion', onMotion);
  if ('geolocation' in navigator) watchId = navigator.geolocation.watchPosition(onGps, onGpsErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  if (!(await keepAwake())) toast('This phone may lock the screen during the session. Set auto-lock to Never for the outing.');
  ticker = setInterval(render, 250);
  render();
  setBtn(true);
  setTimeout(() => { if (startedAt && !gotMotion) toast('No motion data is arriving, so there is no stroke rate. ' + howToAllow('motion'), 0); }, 3000);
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
  try { await recorder.stop(summary); toast('Session kept. Save it from the settings panel.'); }
  catch (e) { toast('Could not save the session: ' + e.message, 0); }
  renderSessions();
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
// and it takes a one-second hold so a stray tap can't end a session.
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

// ---------- sessions in the settings sheet ----------
let armed = null;
async function renderSessions() {
  let list = [];
  try { list = await listSessions(); } catch (e) { return; }
  const ul = $('sessions'); ul.textContent = '';
  $('no-sessions').hidden = list.length > 0;
  for (const x of list) {
    const li = document.createElement('li');
    const head = document.createElement('div');
    const b = document.createElement('b');
    const st = new Date(x.startedAt);
    b.textContent = when(st);
    const meta = document.createElement('div'); meta.className = 'meta';
    const dur = x.endedAt ? clock((Date.parse(x.endedAt) - st) / 1000) : (startedAt ? 'recording' : 'interrupted');
    meta.textContent = [dur, x.distance_m !== undefined ? x.distance_m + ' m' : null, x.strokes !== undefined ? x.strokes + ' strokes' : null, x.motion.toLocaleString('en') + ' motion samples', x.gps + ' GPS fixes'].filter(Boolean).join(' · ');
    head.append(b, meta);
    const row = document.createElement('div'); row.className = 'actions';
    const mk = (label, fn) => { const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'btn'; btn.textContent = label; btn.onclick = fn; row.append(btn); return btn; };
    if (!(startedAt && !x.endedAt)) {
      const save = mk('Save', async () => {
        save.disabled = true; save.textContent = 'Saving…';
        try { toast('Saved ' + await saveSession(x) + ' to Downloads'); }
        catch (e) { toast('Save failed: ' + e.message); }
        finally { save.disabled = false; save.textContent = 'Save'; }
      });
      mk(armed === x.id ? 'Tap again to delete' : 'Delete', async () => {
        if (armed !== x.id) { armed = x.id; renderSessions(); return; }
        armed = null; await deleteSession(x.id); renderSessions();
      });
    }
    li.append(head, row); ul.append(li);
  }
}

// Replay mode: inside the /dash page, which sends the numbers of a recorded
// session instead of the sensors. Only numbers are taken from the message.
const REPLAY = window.parent !== window && new URLSearchParams(location.search).has('replay');
const finite = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
if (REPLAY) {
  document.documentElement.classList.add('replay');
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== window.parent || !d || d.type !== 'strokerate-replay') return;
    show({ elapsed: finite(d.elapsed) ?? 0, rate: finite(d.rate), speed: finite(d.speed), dist: finite(d.dist) ?? 0 });
    $('v-strokes').textContent = finite(d.strokes) ?? 0;
    fit($('v-strokes'));
    if (d.catch === true) flashCatch();
  });
  window.parent.postMessage({ type: 'strokerate-ready' }, '*');
} else {
  renderSessions();
}
