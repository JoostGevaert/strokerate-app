// Outing .parquet files opened on /dash or /stroke-detector (dropped or picked), kept in
// this browser (IndexedDB) so they show up with the recorded outings next time.
// The file itself is stored as it was, plus a few numbers for the list.

import { outingStats } from './outing.js';

const DB_NAME = 'strokerate-dash';

let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 2);
    r.onupgradeneeded = () => {
      const names = r.result.objectStoreNames;
      if (!names.contains('files')) r.result.createObjectStore('files', { keyPath: 'id' });
      // outings this browser published (publish.js): { key, id, token, listed, url, at },
      // keyed by the outing's key (its recording id, or "file:<id>")
      if (!names.contains('published')) r.result.createObjectStore('published', { keyPath: 'key' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const store = async (mode, name = 'files') => (await db()).transaction(name, mode).objectStore(name);

// The same file opened twice is kept once: its name, size and date make the id.
export const fileId = (f) => [f.name, f.size, f.lastModified || 0].join(':');

// Keeps the file with what the list shows (startedAt, distance_m, strokes). Returns its id.
export async function keepFile(file, info = {}) {
  const id = fileId(file);
  const s = await store('readwrite');
  const old = await req(s.get(id));
  await req(s.put({ ...info, id, name: file.name, size: file.size, lastModified: file.lastModified || 0, addedAt: old?.addedAt || new Date().toISOString(), blob: file }));
  return id;
}

// Keeps a file just opened (on /dash or /stroke-detector), with its numbers for the
// list from the open outing ({ meta, motion }), the detector's run and the speed.
export function keepOpened(file, { meta, motion }, run, speed, t0, t1) {
  const st = outingStats(run.strokes, speed, t0, t1);
  return keepFile(file, { startedAt: meta.startedAt || new Date(t0).toISOString(), distance_m: Math.round(st.dist), sec: st.sec, split_s: Number.isFinite(st.split) ? Math.round(st.split * 10) / 10 : undefined, strokes: st.strokes, motion: motion.n, boat: meta.boat })
    .catch((e) => console.warn('Could not keep the file in this browser', e));
}

// Newest outing first; without the files themselves.
export async function listFiles() {
  const all = await req((await store('readonly')).getAll());
  return all.map(({ blob, ...x }) => x).sort((a, b) => (b.startedAt || b.addedAt).localeCompare(a.startedAt || a.addedAt));
}

// Files kept before the list showed the average split while rowing get it once.
// Returns whether any changed.
export async function addFileSplits() {
  const all = (await req((await store('readonly')).getAll())).filter((x) => !('split_s' in x) && x.blob);
  if (!all.length) return false;
  const { parquetOutingFiles } = await import('./parquet.js');
  const { avgSplitFromGps } = await import('./speed.js');
  for (const x of all) {
    let v = null;
    try { v = avgSplitFromGps(await (await parquetOutingFiles(x.blob))[1].text()); } catch (e) {}
    await req((await store('readwrite')).put({ ...x, split_s: v === null ? null : Math.round(v * 10) / 10 }));
  }
  return true;
}

export async function getFile(id) {
  const x = await req((await store('readonly')).get(id));
  return x ? new File([x.blob], x.name, { lastModified: x.lastModified }) : null;
}

export async function forgetFile(id) {
  await req((await store('readwrite')).delete(id));
}

// Publications: the id and delete token the publish service gave for a session.
export async function getPublished(key) { return req((await store('readonly', 'published')).get(key)); }
export async function keepPublished(key, rec) { await req((await store('readwrite', 'published')).put({ ...rec, key })); }
export async function forgetPublished(key) { await req((await store('readwrite', 'published')).delete(key)); }
export async function listPublished() { return req((await store('readonly', 'published')).getAll()); }
