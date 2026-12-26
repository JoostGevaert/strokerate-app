// The Publish menu on /dash. The publishing itself, the records this browser keeps
// and the confirm step are shared with the app: ../js/publish.js.
import { WHY, addToOpenData as addToOpen, askPublish, filesBoat, openDataCheck, openDataText, copyText, enabled, getPublished, publishOuting, shareLink, unpublishOuting } from '../js/publish.js';
import { showMeta, status, toast } from './open.js';
import { withBoat } from '../js/boats.js';
import { $, S } from './state.js';
import { outingStats } from '../js/outing.js';
import { totals } from '../js/format.js';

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
  const t = pub ? (pub.listed ? 'Published as open data' : 'Shared with an unlisted link') : 'Publish this outing';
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
    for (const t of [].concat(sub || [])) { const s = document.createElement('small'); s.textContent = t; b.append(s); } // a list: one line each
    b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
    menu.append(b);
  };
  if (!pub) {
    armed = false;
    item('Publish as open data', [WHY, 'Anonymized, public and listed in the open data catalog'], () => { setPublishMenu(false); confirmPublish(true); });
    item('Get unlisted share link', 'Anonymized and public, but only for people with the link', () => { setPublishMenu(false); confirmPublish(false); });
    return;
  }
  const h = document.createElement('h3'); h.textContent = pub.listed ? 'Published as open data' : 'Shared with an unlisted link'; menu.append(h);
  if (pub.listed) { const p = document.createElement('p'); p.className = 'thanks'; p.textContent = 'Thank you: this outing helps tune stroke detection.'; menu.append(p); }
  item('Copy link', 'Opens this outing on strokerate.app/dash', () => { setPublishMenu(false); copy(shareLink(pub.id), 'Link copied'); });
  if (!pub.listed) item('Also publish as open data', [WHY, 'Lists it in the open data catalog too'], () => { setPublishMenu(false); addToOpenData(); });
  item(armed ? 'Tap again to unpublish' : 'Unpublish', 'Deletes it from strokerate.app. Copies people already downloaded stay theirs', (b) => {
    if (!armed) { armed = true; fillMenu(); return; }
    armed = false; setPublishMenu(false); unpublish();
  }, 'danger');
}

async function copy(text, done) {
  if (await copyText(text)) toast(done); else toast(text, 12000); // no clipboard here: show it to copy by hand
}

async function confirmPublish(listed) {
  if (listed && S.files) {
    const bad = await openDataCheck(S.files).catch(() => []);
    if (bad.length) { toast(openDataText(bad), 9000); return; }
  }
  let ok;
  try { ok = await askPublish(listed, { boat: S.files ? await filesBoat(S.files, S.key) : null }); } catch (e) { toast(e.message, 8000); return; }
  if (ok) publish(listed, ok.check, ok.boat);
}

async function publish(listed, check, boat) {
  if (busy || !S.run || !S.key) return;
  busy = true;
  const key = S.key;
  try {
    // what the list shows if the outing later leaves this browser
    const st = outingStats(S.run.strokes, S.speed, S.t0, S.t1);
    const info = { startedAt: S.outing.meta.startedAt || new Date(S.t0).toISOString(), line: totals({ distance_m: st.dist, sec: st.sec, split_s: st.split }) };
    const rec = await publishOuting({ key, files: S.files, listed, check, boat, info, onStep: status });
    if (S.key === key) {
      pub = rec; mark();
      // a boat picked (or changed) just now: this outing has it from here on
      if (boat && boat !== S.outing.meta.boat) { S.outing.meta.boat = boat; S.files = await withBoat(S.files, boat); showMeta(); }
    }
    await copy(shareLink(rec.id), listed ? 'Published as open data. Thank you! The link is copied' : 'Shared. The link is copied');
  } catch (e) {
    console.error(e);
    toast('Publishing failed: ' + e.message, 8000);
  } finally { busy = false; }
}

async function addToOpenData() {
  if (!pub || busy) return;
  busy = true;
  const key = S.key;
  try {
    status('Publishing as open data…');
    const rec = await addToOpen(key, pub);
    if (S.key === key) { pub = rec; mark(); }
    toast('Published as open data. Thank you!');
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
    await unpublishOuting(key, p);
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
