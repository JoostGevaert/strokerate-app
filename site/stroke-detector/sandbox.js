// Runs edited detector code on the open outing, walled off.
//
// The code may be someone else's (a file they shared), so it never runs on this page:
// it runs in a Web Worker started by a sandboxed frame (no allow-same-origin, so a
// separate, empty origin). From there it can't reach the outings stored in this
// browser, the publish keys or the network (its Content Security Policy allows no
// connections), and an endless loop doesn't freeze the page: removing the frame
// stops it. It is handed only the motion samples, and hands back its PARAMETERS and
// what runDetector (dash/outing.js) records of a run.
//
// The code: an ES module exporting a class (StrokeDetector, the default export, or any
// class with a push method), as site/js/stroke-detector.js. It may import ./stroke-rate.js (or ./rate.js, its old name);
// anything else must be in the one file.
import { runDetector } from '../dash/outing.js';

const LIMIT = 180000; // ms the code may take on an outing
let frame = null, helpers = null, cancel = null;

// The worker: imports the code, sends its PARAMETERS, runs it over the motion data.
const WORKER = `
const blob = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
${runDetector.toString()}
onmessage = async ({ data }) => {
  try {
    const rate = blob(data.helpers['stroke-rate.js']);
    const code = data.code.replace(/(from\\s*|import\\s*\\(\\s*)(['"])(?:\\.\\.?\\/)+(?:js\\/)?(?:stroke-)?rate\\.js\\2/g, (m, a, q) => a + q + rate + q);
    const mod = await import(blob(code));
    let parameters = null;
    try { parameters = JSON.parse(JSON.stringify(mod.PARAMETERS ?? mod.DEFAULTS ?? null)); } catch (e) {}
    postMessage({ parameters });
    const D = mod.StrokeDetector || mod.default || Object.values(mod).find((v) => typeof v === 'function' && v.prototype && typeof v.prototype.push === 'function');
    if (typeof D !== 'function') throw new Error('no stroke detector in it: export a class StrokeDetector with a push(sample) method');
    const m = data.motion;
    const r = runDetector(D, m, data.values, { linear: data.linear });
    postMessage({ run: r });
  } catch (e) { postMessage({ error: String((e && e.message) || e) }); }
};`;

// The frame: starts the worker and passes messages both ways.
const RUNNER = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:">
<script>
let w = null;
addEventListener('message', ({ data }) => {
  if (!w) {
    w = new Worker(URL.createObjectURL(new Blob([data.worker], { type: 'text/javascript' }))); // a classic worker: module workers don't start from an empty origin
    w.onmessage = (e) => parent.postMessage(e.data, '*');
    w.onerror = (e) => { e.preventDefault(); parent.postMessage({ error: e.message || 'the code has an error' }, '*'); };
  }
  w.postMessage(data.job);
});
parent.postMessage({ ready: true }, '*');
<\/script>`;

// Stops the code running, if it is; its run rejects with an error named 'stopped'.
export function stopSandbox() {
  if (frame) { frame.remove(); frame = null; }
  if (cancel) { const c = cancel; cancel = null; c(); }
}

const isArr = (a, T, n) => a instanceof T && (n === undefined || a.length === n);

// Checks what came back: times in ms, and the traces as long as the motion data.
function checkRun(r, n) {
  if (!r || !isArr(r.strokes, Float64Array) || !isArr(r.found, Float64Array) || r.strokes.length !== r.found.length) return null;
  if (!r.strokes.every(Number.isFinite)) return null;
  const order = [...r.strokes.keys()].sort((a, b) => r.strokes[a] - r.strokes[b]);
  const trace = (a) => (isArr(a, Float32Array, n) ? a : new Float32Array(n).fill(NaN));
  const inRange = (v, lo, hi, d) => (typeof v === 'number' && v >= lo && v <= hi ? v : d);
  return {
    strokes: Float64Array.from(order, (i) => r.strokes[i]), found: Float64Array.from(order, (i) => r.found[i]),
    rates: new Float32Array(order.length),
    x: trace(r.x), raw: trace(r.raw), thrPos: trace(r.thrPos), thrNeg: trace(r.thrNeg),
    sign: isArr(r.sign, Uint8Array, n) ? r.sign : new Uint8Array(n),
    lag: inRange(r.lag, 0, 2000, 0), atCatch: !!r.atCatch,
    maxGap: inRange(r.maxGap, 1, 60, 6), rateStrokes: Math.round(inRange(r.rateStrokes, 1, 20, 3)),
  };
}

// Runs code on the motion data with these slider values ({ NAME: value }).
// onParameters(parameters) is called as soon as the code's PARAMETERS are known.
// Resolves to runDetector's run.
export function runSandboxed(code, motion, { linear = true, values = {}, onParameters = () => {} } = {}) {
  stopSandbox();
  return new Promise(async (resolve, reject) => {
    helpers ||= { 'stroke-rate.js': await (await fetch('../js/stroke-rate.js')).text() };
    const f = frame = document.createElement('iframe');
    f.sandbox = 'allow-scripts';
    f.hidden = true;
    f.srcdoc = RUNNER;
    const done = (fn, x) => { clearTimeout(timer); removeEventListener('message', onMsg); if (frame === f) { cancel = null; stopSandbox(); } fn(x); };
    cancel = () => done(reject, Object.assign(new Error('stopped'), { name: 'stopped' }));
    const timer = setTimeout(() => done(reject, new Error(`it took longer than ${LIMIT / 60000} minutes`)), LIMIT);
    const onMsg = ({ source, data }) => {
      if (source !== f.contentWindow || !data || typeof data !== 'object') return;
      if (data.ready) {
        const { t, gx, gy, gz, lx, ly, lz, n } = motion;
        f.contentWindow.postMessage({ worker: WORKER, job: { code, helpers, linear, values, motion: { t, gx, gy, gz, lx, ly, lz, n } } }, '*');
      } else if ('parameters' in data) onParameters(data.parameters);
      else if (data.error) done(reject, new Error(String(data.error).slice(0, 300)));
      else if (data.run) {
        const run = checkRun(data.run, motion.n);
        if (run) done(resolve, run); else done(reject, new Error('push() returned something that is not a time in ms'));
      }
    };
    addEventListener('message', onMsg);
    document.body.append(f);
  });
}
