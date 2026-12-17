// Session .parquet files opened on the dashboard (dropped or picked), kept in
// this browser (IndexedDB) so they show up with the recorded sessions next time.
// The file itself is stored as it was, plus a few numbers for the list.

const DB_NAME = 'strokerate-dash';

let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files', { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const store = async (mode) => (await db()).transaction('files', mode).objectStore('files');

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

// Newest session first; without the files themselves.
export async function listFiles() {
  const all = await req((await store('readonly')).getAll());
  return all.map(({ blob, ...x }) => x).sort((a, b) => (b.startedAt || b.addedAt).localeCompare(a.startedAt || a.addedAt));
}

export async function getFile(id) {
  const x = await req((await store('readonly')).get(id));
  return x ? new File([x.blob], x.name, { lastModified: x.lastModified }) : null;
}

export async function forgetFile(id) {
  await req((await store('readwrite')).delete(id));
}
