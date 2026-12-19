// After Stop: ask, at the moment it makes sense, whether to publish the outing as
// open data, which is what stroke detection is tuned on. Only outings that can be
// published as open data are asked about (anonymize.js openDataProblems), so a
// false start or a test on the jetty never brings it up. Publishing always goes
// through the usual confirm dialog. The settings panel ("After each outing")
// can turn the question off; publishing from the outing list works either way.
import { outingFiles } from './recorder.js';
import { boatText, withBoat } from './boats.js';
import { totals } from './format.js';

const ASK_KEY = 'strokerate-ask-publish';
const get = (k, d) => { try { return localStorage.getItem(k) || d; } catch (e) { return d; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
export const asking = () => get(ASK_KEY, 'yes') !== 'no';
export const setAsking = (on) => set(ASK_KEY, on ? 'yes' : 'no');

// The list line kept with a publication: "1x · 11.88 km · 1:11:10 · 2:35.1 /500m".
const lineOf = (x) => [boatText(x.boat), totals({ distance_m: x.distance_m, sec: (Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 1000, split_s: x.avg_split_s }) || '0:00'].filter(Boolean).join(' · ');
const filesOf = async (x) => withBoat(await outingFiles(x), x.boat);

// loadPub(): the publishing module (or null); toast(text, ms); redraw(): the outing list.
export function afterOuting({ $, loadPub, toast, redraw }) {
  const card = $('after');
  let current = null; // the outing the card asks about

  function hide() { card.hidden = true; current = null; }

  // Called right after Stop, with the outing just kept.
  async function ask(x) {
    hide();
    const lib = await loadPub();
    if (!x || !lib || !lib.enabled() || !asking()) return;
    const bad = await lib.openDataCheck(await filesOf(x)).catch(() => ['?']);
    if (bad.length) return;
    current = x;
    card.hidden = false;
    card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  $('after-pub').addEventListener('click', async (e) => {
    e.stopPropagation();
    const x = current, lib = await loadPub();
    if (!x || !lib) return;
    const ok = await lib.askPublish(true, { boat: x.boat });
    if (!ok) return;
    hide();
    try {
      const rec = await lib.publishOuting({ key: x.id, files: await filesOf(x), listed: true, check: ok.check, boat: ok.boat,
        info: { startedAt: x.startedAt, line: lineOf(x) }, onStep: (t) => toast(t, 0) });
      const link = lib.shareLink(rec.id);
      if (await lib.copyText(link)) toast('Published as open data. Thank you! The link is copied', 5000);
      else toast('Published as open data. Thank you! Link: ' + link, 15000); // no clipboard here: to copy by hand
      redraw();
    } catch (err) { toast('Publishing failed: ' + err.message, 8000); }
  });
  $('after-no').addEventListener('click', (e) => {
    e.stopPropagation();
    hide();
  });

  // The setting in the panel. Shown only where publishing is on.
  function drawSetting() {
    const box = $('modes'); box.textContent = '';
    for (const [on, label] of [[true, 'Ask to publish'], [false, 'Don\'t ask']]) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'btn';
      b.textContent = label; b.setAttribute('aria-pressed', String(asking() === on));
      b.onclick = (e) => { e.stopPropagation(); setAsking(on); drawSetting(); };
      box.append(b);
    }
    $('modes-hint').textContent = asking()
      ? 'After Stop, the app asks whether to publish good outings as open data: at least 500 m, 3 minutes and 20 strokes.'
      : 'The app doesn\'t ask. You can still publish an outing from the list above.';
  }
  async function showSetting() {
    const lib = await loadPub();
    $('after-block').hidden = !(lib && lib.enabled());
    drawSetting();
  }

  return { ask, hide, showSetting };
}
