// After Stop: ask once, at the moment it makes sense, whether to publish the
// outing to open data, which is what stroke detection is tuned on. The answer can
// be remembered (settings panel, "After each outing"):
//   ask      show the card after each outing (the default)
//   publish  publish each outing to open data by itself, no questions
//   private  keep outings on this phone, don't ask
// Publishing needs the network; an outing that can't go yet waits in a queue
// that is tried again when the phone is online (here, or the next time the app opens).
import { outingFiles } from './recorder.js';
import { boatText, withBoat } from './boats.js';
import { totals } from './format.js';

const MODE_KEY = 'strokerate-after-outing', QUEUE_KEY = 'strokerate-publish-queue';
export const MODES = [['ask', 'Ask me'], ['publish', 'Publish'], ['private', 'Keep private']];
const get = (k, d) => { try { return localStorage.getItem(k) || d; } catch (e) { return d; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
export const mode = () => { const m = get(MODE_KEY, 'ask'); return MODES.some(([k]) => k === m) ? m : 'ask'; };
export const setMode = (m) => set(MODE_KEY, m);
const queue = () => { try { return JSON.parse(get(QUEUE_KEY, '[]')); } catch (e) { return []; } };
const setQueue = (q) => set(QUEUE_KEY, JSON.stringify(q));
export const waiting = (id) => queue().includes(id);

// The list line kept with a publication: "1x · 11.88 km · 1:11:10 · 2:35.1 /500m".
const lineOf = (x) => [boatText(x.boat), totals({ distance_m: x.distance_m, sec: (Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 1000, split_s: x.avg_split_s }) || '0:00'].filter(Boolean).join(' · ');
const filesOf = async (x) => withBoat(await outingFiles(x), x.boat);

// loadPub(): the publishing module (or null); toast(text, ms); redraw(): the outing list.
export function afterOuting({ $, loadPub, toast, redraw }) {
  const card = $('after'), remember = $('after-remember');
  let current = null; // the outing the card asks about

  function hide() { card.hidden = true; current = null; }

  async function publish(lib, x, { check, boat, quiet = false } = {}) {
    try {
      const rec = await lib.publishOuting({ key: x.id, files: await filesOf(x), listed: true, check, boat,
        info: { startedAt: x.startedAt, line: lineOf(x) }, onStep: quiet ? () => {} : (t) => toast(t, 0) });
      // the link, ready to paste (the clipboard may refuse when no tap started this)
      const copied = await lib.copyText(lib.shareLink(rec.id));
      toast('Published as open data. Thank you!' + (copied ? ' The link is copied' : ''), 5000);
      redraw();
      return true;
    } catch (e) {
      toast('Publishing failed: ' + e.message, 8000);
      return false;
    }
  }

  // Publish each outing: no dialog. Offline (or a failed try): it waits in the queue.
  async function auto(lib, x) {
    if (!navigator.onLine) { setQueue([...new Set([...queue(), x.id])]); toast('Outing kept. It gets published as open data once the phone is online.', 6000); redraw(); return; }
    toast('Publishing as open data…', 0);
    let check;
    try { check = await lib.personCheck(); } catch (e) { setQueue([...new Set([...queue(), x.id])]); toast('Not published yet: ' + e.message + '. It tries again later.', 8000); redraw(); return; }
    if (!(await publish(lib, x, { check }))) { setQueue([...new Set([...queue(), x.id])]); redraw(); }
  }

  // Outings waiting to be published, tried one at a time.
  let draining = false;
  async function drain(list) {
    if (draining || !navigator.onLine || mode() !== 'publish' || !queue().length) return;
    draining = true;
    try {
      const lib = await loadPub();
      if (!lib || !lib.enabled()) return;
      for (const id of queue()) {
        const x = list.find((o) => o.id === id && o.endedAt);
        const done = () => setQueue(queue().filter((q) => q !== id));
        if (!x || await lib.getPublished(id)) { done(); continue; }
        let check;
        try { check = await lib.personCheck(); } catch (e) { break; }
        if (await publish(lib, x, { check, quiet: true })) done(); else break;
      }
    } finally { draining = false; }
  }

  // Called right after Stop, with the outing just kept.
  async function ask(x) {
    hide();
    const lib = await loadPub();
    if (!x || !lib || !lib.enabled() || mode() === 'private') return;
    // too short for open data (a test, a false start): don't ask
    const bad = await lib.openDataCheck(await filesOf(x)).catch(() => ['?']);
    if (bad.length) return;
    if (mode() === 'publish') return auto(lib, x);
    current = x; remember.checked = false;
    card.hidden = false;
    card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  $('after-pub').addEventListener('click', async (e) => {
    e.stopPropagation();
    const x = current, lib = await loadPub();
    if (!x || !lib) return;
    const ok = await lib.askPublish(true, { boat: x.boat });
    if (!ok) return;
    if (remember.checked) { setMode('publish'); drawModes(); }
    hide();
    publish(lib, x, ok);
  });
  $('after-no').addEventListener('click', (e) => {
    e.stopPropagation();
    if (remember.checked) { setMode('private'); drawModes(); toast('Outings stay on this phone. Change it under After each outing.', 6000); }
    hide();
  });

  // The setting in the panel. Shown only where publishing is on.
  function drawModes() {
    const box = $('modes'); box.textContent = '';
    for (const [k, label] of MODES) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn';
      b.textContent = label; b.setAttribute('aria-pressed', String(mode() === k));
      b.onclick = (e) => { e.stopPropagation(); setMode(k); drawModes(); };
      box.append(b);
    }
    $('modes-hint').textContent = {
      ask: 'After Stop, the app asks whether to publish the outing.',
      publish: 'Each outing is published as open data, anonymized, once the phone is online. Outings under 500 m or 3 minutes stay on this phone.',
      private: 'Outings stay on this phone. You can still publish one from the list below.',
    }[mode()];
  }
  async function showModes() {
    const lib = await loadPub();
    $('after-block').hidden = !(lib && lib.enabled());
    drawModes();
  }

  return { ask, hide, drain, showModes };
}
