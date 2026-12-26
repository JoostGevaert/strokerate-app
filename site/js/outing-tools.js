// The boat button and the Download, Publish and Delete icons on an outing row,
// shared by the app's outing list and the /dash home list. Download and Publish open a small menu
// under the icon; the bin asks once ("Delete?") before it deletes.
// The page hands in its own toast(text, ms).
import { boatChip, boatGrid, boatText, rememberBoat } from './boats.js';
const ICON = {
  download: '<path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/>',
  publish: '<path d="M7 18.5H6a4 4 0 0 1-.5-7.97A6 6 0 0 1 17.3 9 4.5 4.5 0 0 1 18 18.5h-1"/><path d="M12 20v-8m-3.5 3.5L12 12l3.5 3.5"/>',
  bin: '<path d="M4 7h16M10 11v6m4-6v6M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12M9 7V4h6v3"/>',
};

export function outingTools({ toast, cls = 'btn icon' }) {
  let openPop = null, pubLib = null;
  const loadPub = () => (pubLib ||= import('./publish.js').catch(() => null));
  const closePop = () => { if (openPop) { openPop.remove(); openPop = null; } };
  document.addEventListener('click', (e) => { if (openPop && !openPop.contains(e.target)) closePop(); });

  const iconBtn = (name, label) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.title = label; b.setAttribute('aria-label', label);
    b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[name] + '</svg>';
    return b;
  };
  // A menu under an icon: items [title, small text, fn, class] or a heading string.
  function pop(anchor, items) {
    closePop();
    const m = document.createElement('div'); m.className = 'pop';
    for (const it of items) {
      if (it instanceof Node) { m.append(it); continue; }
      if (typeof it === 'string') { const h = document.createElement('h3'); h.textContent = it; m.append(h); continue; }
      if (it.thanks) { const p = document.createElement('p'); p.className = 'thanks'; p.textContent = it.thanks; m.append(p); continue; }
      const [title, sub, fn, c] = it;
      const b = document.createElement('button'); b.type = 'button'; if (c) b.className = c;
      b.append(title);
      for (const t of [].concat(sub || [])) { const sm = document.createElement('small'); sm.textContent = t; b.append(sm); } // a list: one line each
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

  // getFiles(): the outing's files (motion.csv, gps.csv, outing.json);
  // original(): its .parquet File, if there already is one (a file opened on /dash).
  function download({ getFiles, original }) {
    const b = iconBtn('download', 'Download');
    const save = async (anon) => {
      closePop();
      toast(anon ? 'Anonymizing…' : 'Writing Parquet…', 0);
      try {
        const { download: dl } = await import('./recorder.js');
        const file = !anon && original ? await original()
          : anon ? await (await import('./anonymize.js')).anonymizedParquetFile(await getFiles())
          : await (await import('./parquet.js')).outingParquetFile(await getFiles());
        dl([file]);
        toast('Saved ' + file.name + ' to your downloads', 5000);
      } catch (e) { toast('Saving failed: ' + e.message); }
    };
    b.onclick = (e) => { e.stopPropagation(); pop(b, [
      ['Outing .parquet', 'Every sample and GPS fix, one GeoParquet file', () => save(false)],
      ['Anonymized outing .parquet', 'The same, moved to Null Island on 1 Jan 1970', () => save(true)],
    ]); };
    return b;
  }

  // key: where the publication is kept; rec: it, or null; getFiles/info: to publish
  // (not needed once published); redraw(): draws the list again.
  function publish(lib, { key, rec, getFiles, info, redraw }) {
    const b = iconBtn('publish', rec ? lib.publishedText(rec) : 'Publish');
    b.classList.toggle('on', Boolean(rec));
    async function publishIt(listed) {
      closePop();
      if (listed) {
        const bad = await lib.openDataCheck(await getFiles()).catch(() => []);
        if (bad.length) { toast(lib.openDataText(bad), 9000); return; }
      }
      const files = await getFiles();
      const ok = await lib.askPublish(listed, { boat: await lib.filesBoat(files, key) });
      if (!ok) return;
      try {
        const r = await lib.publishOuting({ key, files, listed, check: ok.check, boat: ok.boat, info, onStep: (t) => toast(t, 0) });
        await copyLink(lib, r.id, listed ? 'Published as open data. Thank you! The link is copied' : 'Shared. The link is copied');
        redraw();
      } catch (e) { toast('Publishing failed: ' + e.message); }
    }
    b.onclick = (e) => {
      e.stopPropagation();
      if (!rec) return pop(b, [
        ['Publish as open data', [lib.WHY, 'Anonymized, public and listed in the open data catalog'], () => publishIt(true)],
        ['Get unlisted share link', 'Anonymized and public, but only for people with the link', () => publishIt(false)],
      ]);
      let sure = false;
      const items = () => [lib.publishedText(rec), ...(rec.listed ? [{ thanks: 'Thank you: this outing helps tune stroke detection.' }] : []),
        ['Copy link', 'Opens this outing on strokerate.app/dash', () => { closePop(); copyLink(lib, rec.id); }],
        ...(rec.listed ? [] : [['Also publish as open data', [lib.WHY, 'Lists it in the open data catalog too'], async () => {
          closePop(); toast('Publishing as open data…', 0);
          try { await lib.addToOpenData(key, rec); toast('Published as open data. Thank you!', 4000); redraw(); } catch (err) { toast('That did not work: ' + err.message); }
        }]]),
        [sure ? 'Tap again to unpublish' : 'Unpublish', 'Deletes it from strokerate.app. Copies people already downloaded stay theirs', async () => {
          if (!sure) { sure = true; pop(b, items()); return; }
          closePop(); toast('Unpublishing…', 0);
          try { await lib.unpublishOuting(key, rec); toast('Unpublished. The link no longer works', 5000); redraw(); } catch (err) { toast('Unpublishing failed: ' + err.message); }
        }, 'danger']];
      pop(b, items());
    };
    return b;
  }

  // The outing's boat, to change it: a grid under the row, as at Start. key:
  // where the change is kept; published: whether it is published from here
  // (that copy keeps its boat); changed(code): draws the list again.
  function boat({ key, code, published, changed }) {
    const b = boatChip(code);
    b.onclick = (e) => {
      e.stopPropagation();
      if (openPop && openPop.dataset.boat === key) return closePop();
      pop(b, [code ? 'Which boat was it?' : 'Which boat was this outing in?', boatGrid(code, (c) => {
        closePop();
        if (c === code) return;
        rememberBoat(key, c);
        if (published) toast('Changed to ' + boatText(c) + '. The published copy keeps ' + (boatText(code) || 'no boat') + ': unpublish and publish again to change it', 9000);
        changed(c);
      }), ...(published ? [{ thanks: 'The published copy keeps its boat. To change that too, unpublish and publish again (the link changes).' }] : [])]);
      openPop.dataset.boat = key;
    };
    return b;
  }

  // The bin: armed() says whether it was tapped once; arm() and remove() act.
  function bin({ armed, published, arm, remove }) {
    const b = iconBtn('bin', 'Delete');
    if (armed) { b.classList.add('armed'); b.textContent = published ? 'Delete? It stays published' : 'Delete?'; }
    b.onclick = (e) => { e.stopPropagation(); if (!armed) arm(); else remove(); };
    return b;
  }

  return { loadPub, closePop, boat, download, publish, bin };
}
