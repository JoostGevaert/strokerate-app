// Outing .parquet files opened on the dashboard (dropped or picked), kept in
// this browser (IndexedDB) so they show up with the recorded outings next time.
// The file itself is stored as it was, plus a few numbers for the list.

const DB_NAME = 'strokerate-dash';

let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 2);
    r.onupgradeneeded = () => {
      const names = r.result.objectStoreNames;
      if (!names.contains('files')) r.result.createObjectStore('files', { keyPath: 'id' });
      // sessions this browser published (publish.js): { key, id, token, listed, url, at },
      // keyed by the session's key (its recording id, or "file:<id>")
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
  const { parquetOutingFiles } = await import('../js/parquet.js');
  const { avgSplitFromGps } = await import('../js/speed.js');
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
