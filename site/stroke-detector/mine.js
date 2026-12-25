// "Try your own detector": a stroke detector from a .js file, run on the open outing
// next to the app's, and scored the same way. For trying one before it is a pull request.
//
// The file is someone's code, so it never runs on this page: it runs in a sandboxed
// frame (no allow-same-origin, so a separate, empty origin) that can't reach the
// outings stored in this browser, the publish keys or the network (its Content
// Security Policy allows no connections). It is handed only the open outing's motion
// samples, and hands back the stroke times. Like the app, only strokes while the boat
// moves count (js/moving.js), and the rate is the app's: from the kept strokes.
//
// The file: an ES module exporting a class (StrokeDetector, the default export, or any
// class with a push method). new StrokeDetector() then push(sample) for every sample,
// { t (ms), ax, ay, az (with gravity, m/s²), lx, ly, lz (without, when the phone gives
// it) }, returning the catch time (ms) of a stroke it has just found, else null; when
// it finds several at once it lists them all in .added. As site/js/stroke-detector.js.
// It may import ./rate.js; anything else must be in the one file.
import { keepMoving } from '../js/moving.js';
import { $, S } from './state.js';

const LIMIT = 180000; // ms a detector may take on an outing
let frame = null, helpers = null;

const RUNNER = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:">
<script type="module">
const blob = (text) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }));
addEventListener('message', async ({ data }) => {
  try {
    const rate = blob(data.helpers['rate.js']);
    const code = data.code.replace(/(from\\s*|import\\s*\\(\\s*)(['"])(?:\\.\\.?\\/)+(?:js\\/)?rate\\.js\\2/g, (m, a, q) => a + q + rate + q);
    const mod = await import(blob(code));
    const D = mod.StrokeDetector || mod.default || Object.values(mod).find((v) => typeof v === 'function' && v.prototype && typeof v.prototype.push === 'function');
    if (typeof D !== 'function') throw new Error('no detector in it: export a class StrokeDetector with a push(sample) method');
    const d = new D(), m = data.motion, strokes = [], found = [];
    for (let i = 0; i < m.n; i++) {
      if (!Number.isFinite(m.gx[i])) continue;
      const s = { t: m.t[i], ax: m.gx[i], ay: m.gy[i], az: m.gz[i] };
      if (m.lx && Number.isFinite(m.lx[i])) { s.lx = m.lx[i]; s.ly = m.ly[i]; s.lz = m.lz[i]; }
      const hit = d.push(s);
      if (hit !== null && hit !== undefined) for (const h of (d.added && d.added.length ? d.added : [hit])) { strokes.push(+h); found.push(s.t); }
      if (i % 20000 === 19999) { parent.postMessage({ progress: i / m.n }, '*'); await new Promise((r) => setTimeout(r)); }
    }
    parent.postMessage({ strokes, found }, '*');
  } catch (e) { parent.postMessage({ error: String((e && e.message) || e) }, '*'); }
});
parent.postMessage({ ready: true }, '*');
<\/script>`;

function stop() { if (frame) { frame.remove(); frame = null; } }

// Runs code (the file's text) on the open outing's motion. Resolves to { strokes, found }.
function runSandboxed(code, motion, linear) {
  stop();
  return new Promise(async (resolve, reject) => {
    helpers ||= { 'rate.js': await (await fetch('../js/rate.js')).text() };
    const f = frame = document.createElement('iframe');
    f.sandbox = 'allow-scripts';
    f.hidden = true;
    f.srcdoc = RUNNER;
    const done = (fn, x) => { clearTimeout(timer); removeEventListener('message', onMsg); stop(); fn(x); };
    const timer = setTimeout(() => done(reject, new Error(`it took longer than ${LIMIT / 60000} minutes`)), LIMIT);
    const onMsg = ({ source, data }) => {
      if (source !== f.contentWindow || !data || typeof data !== 'object') return;
      if (data.ready) {
        const { t, gx, gy, gz, lx, ly, lz, n } = motion;
        f.contentWindow.postMessage({ code, helpers, motion: { t, gx, gy, gz, n, ...(linear ? { lx, ly, lz } : {}) } }, '*');
      } else if (Number.isFinite(data.progress)) setStatus(`Running your detector… ${Math.round(data.progress * 100)}%`);
      else if (data.error) done(reject, new Error(String(data.error).slice(0, 300)));
      else if (Array.isArray(data.strokes) && Array.isArray(data.found) && data.strokes.length === data.found.length) {
        const ok = data.strokes.every(Number.isFinite) && data.found.every(Number.isFinite);
        if (!ok) done(reject, new Error('push() returned something that is not a time in ms'));
        else done(resolve, { strokes: data.strokes, found: data.found });
      }
    };
    addEventListener('message', onMsg);
    document.body.append(f);
  });
}

function setStatus(text) { $('mine-status').textContent = text; }

// Runs the picked detector (S.mine) on the open outing, then calls refresh.
export async function runMine(refresh) {
  if (!S.mine || !S.outing) return;
  const outing = S.outing, mine = S.mine;
  mine.run = null; mine.error = null;
  setStatus('Running your detector…');
  refresh();
  try {
    const r = await runSandboxed(mine.code, outing.motion, S.linear);
    if (outing !== S.outing || mine !== S.mine) return;
    const order = r.strokes.map((_, i) => i).sort((a, b) => r.strokes[a] - r.strokes[b]);
    const run = { strokes: Float64Array.from(order, (i) => r.strokes[i]), found: Float64Array.from(order, (i) => r.found[i]), rates: new Float32Array(order.length), maxGap: 6, rateStrokes: 3 };
    mine.run = keepMoving(run, outing.gps);
    setStatus('');
  } catch (e) {
    if (mine !== S.mine) return;
    mine.error = e.message;
    setStatus('Your detector stopped: ' + e.message);
  }
  refresh();
}

// The file picker and the Remove button. refresh: redraw what shows the detector.
export function setupMine(refresh) {
  const pick = (file) => file.text().then((code) => {
    S.mine = { name: file.name, code, run: null, error: null };
    $('mine-clear').hidden = false;
    runMine(refresh);
  });
  $('mine-pick').addEventListener('click', () => $('mine-file').click());
  $('mine-file').addEventListener('change', () => { const f = $('mine-file').files[0]; if (f) pick(f); $('mine-file').value = ''; });
  $('mine-clear').addEventListener('click', () => { stop(); S.mine = null; $('mine-clear').hidden = true; setStatus(''); refresh(); });
  return pick;
}
