// Keeps every raw sample of an outing on the phone (IndexedDB), and exports an
// outing as one .parquet file.


const DB_NAME = 'strokerate-recorder';
const FLUSH_MS = 2000;
export const MOTION_HEAD = 't_ms,interval_ms,ax,ay,az,gx,gy,gz,rot_alpha,rot_beta,rot_gamma';
export const GPS_HEAD = 't_ms,recv_ms,lat,lon,accuracy_m,altitude_m,altitude_accuracy_m,speed_mps,heading_deg';

// Version 2 renamed sessions to outings: the 'sessions' store became
// 'outings', and each chunk's 'session' field became 'outing'.
let dbp = null;
export function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 2);
    r.onupgradeneeded = (e) => {
      const d = r.result, tx = r.transaction;
      if (e.oldVersion < 1) {
        d.createObjectStore('outings', { keyPath: 'id' });
        d.createObjectStore('chunks', { autoIncrement: true }).createIndex('outing', 'outing');
        return;
      }
      const outings = d.createObjectStore('outings', { keyPath: 'id' });
      tx.objectStore('sessions').getAll().onsuccess = (ev) => {
        for (const x of ev.target.result) outings.put(x);
        d.deleteObjectStore('sessions');
      };
      const chunks = tx.objectStore('chunks');
      chunks.deleteIndex('session');
      chunks.createIndex('outing', 'outing');
      chunks.openCursor().onsuccess = (ev) => {
        const c = ev.target.result;
        if (!c) return;
        const { session, ...rest } = c.value;
        c.update({ ...rest, outing: session });
        c.continue();
      };
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const done = (tx) => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// Chunks are stored gzipped (about a third of the CSV text: ~4 MB an hour of
// rowing instead of ~11) where the browser can (CompressionStream: Chrome 80,
// Safari 16.4, Firefox 113); else, and in outings saved before, as plain text.
const GZ = typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
async function chunk(outing, kind, text) {
  if (!GZ) return { outing, kind, text };
  try {
    const gz = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    return { outing, kind, gz };
  } catch (e) { return { outing, kind, text }; }
}
const unzipChunk = (c) => (c.gz ? new Response(new Blob([c.gz]).stream().pipeThrough(new DecompressionStream('gzip'))).blob() : c.text);

export const num = (x, n) => (x === null || x === undefined || Number.isNaN(x)) ? '' : (n === undefined ? String(x) : x.toFixed(n));

export class Recorder {
  constructor(onError) { this.onError = onError || (() => {}); this.s = null; this.m = []; this.g = []; this.chain = Promise.resolve(); }

  async start(extra) {
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
    const now = new Date();
    this.s = Object.assign({ id: now.toISOString(), startedAt: now.toISOString(), endedAt: null, motion: 0, gps: 0, ua: navigator.userAgent }, extra);
    this.m = []; this.g = [];
    const d = await db(); const tx = d.transaction('outings', 'readwrite'); tx.objectStore('outings').put(this.s); await done(tx);
    this.timer = setInterval(() => this.flush(), FLUSH_MS);
    return this.s;
  }
  motion(row) { if (this.s) { this.m.push(row); this.s.motion++; } }
  gps(row) { if (this.s) { this.g.push(row); this.s.gps++; } }

  flush() {
    if (!this.s) return this.chain;
    const m = this.m, g = this.g, snap = Object.assign({}, this.s);
    this.m = []; this.g = [];
    this.chain = this.chain.then(async () => {
      const mc = m.length ? await chunk(snap.id, 'motion', m.join('\n')) : null;
      const gc = g.length ? await chunk(snap.id, 'gps', g.join('\n')) : null;
      const d = await db();
      const tx = d.transaction(['chunks', 'outings'], 'readwrite');
      if (mc) tx.objectStore('chunks').add(mc);
      if (gc) tx.objectStore('chunks').add(gc);
      tx.objectStore('outings').put(snap);
      await done(tx);
    }).catch((e) => this.onError(e));
    return this.chain;
  }

  async stop(extra) {
    if (!this.s) return null;
    clearInterval(this.timer);
    Object.assign(this.s, extra, { endedAt: new Date().toISOString() });
    await this.flush();
    const s = this.s; this.s = null;
    return s;
  }
}

export async function listOutings() {
  const d = await db();
  const all = await req(d.transaction('outings').objectStore('outings').getAll());
  return all.sort((a, b) => b.id.localeCompare(a.id));
}

// Outings saved before the app kept the average split at Stop get it once,
// from their GPS. Returns whether any changed (so a list can redraw).
export async function addAvgSplits() {
  const todo = (await listOutings()).filter((x) => x.endedAt && !('avg_split_s' in x));
  if (!todo.length) return false;
  const { avgSplitFromGps } = await import('./speed.js');
  const d = await db();
  for (const x of todo) {
    const gps = (await outingFiles(x)).find((f) => /-gps\.csv$/i.test(f.name || ''));
    const v = gps ? avgSplitFromGps(await gps.text()) : null;
    const tx = d.transaction('outings', 'readwrite');
    tx.objectStore('outings').put({ ...x, avg_split_s: v === null ? null : Math.round(v * 10) / 10 });
    await done(tx);
  }
  return true;
}

// While recording, an outing is saved as a small chunk every 2 s: an hour is
// ~3,600 gzipped pieces, and opening it had to unzip every one (seconds on a
// phone). Once it has ended, it becomes one .parquet (the same file Download
// gives), kept as a single chunk of kind 'parquet' in place of the pieces, so
// /dash opens it like a picked file: GPS columns first.
// The swap is one transaction that first checks the pieces are still the ones
// it converted, so two pages converting at once can't keep two copies.
// The work runs in a Web Worker (compact-worker.js) where the browser can, so the
// .parquet writer (seconds on a phone, right after Stop) never freezes the page.
// Which outings are being converted right now (lists show it), here or in the
// worker: onConverting(fn) calls fn() whenever that changes.
export const converting = new Set();
export const CONVERTING = 'Converting to .parquet…'; // what the lists say meanwhile
const watchers = new Set();
export const onConverting = (fn) => { watchers.add(fn); return () => watchers.delete(fn); };
let busyHook = null; // the worker reports to the page through this
export const setBusyHook = (fn) => { busyHook = fn; };
function setBusy(id, on) {
  if (on) converting.add(id); else converting.delete(id);
  if (busyHook) busyHook(id, on);
  for (const fn of watchers) { try { fn(); } catch (e) {} }
}
let worker = null, jobs = 0;
const waiting = new Map();
function inWorker(msg) {
  if (worker === null) {
    try {
      worker = new Worker(new URL('./compact-worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = (e) => {
        if (e.data.busy !== undefined) { setBusy(e.data.busy, e.data.on); return; }
        const w = waiting.get(e.data.n); waiting.delete(e.data.n); if (w) e.data.err ? w.rej(new Error(e.data.err)) : w.res(e.data.r); };
      worker.onerror = () => { for (const w of waiting.values()) w.rej(new Error('compact worker failed')); waiting.clear(); worker = false; };
    } catch (e) { worker = false; }
  }
  if (!worker) return null;
  const n = ++jobs;
  return new Promise((res, rej) => { waiting.set(n, { res, rej }); worker.postMessage({ ...msg, n }); });
}
const HAS_WORKER = typeof window !== 'undefined' && typeof Worker === 'function';
export function compactOuting(outing) {
  return (HAS_WORKER && inWorker({ outing })) || compactHere(outing);
}
// One conversion per outing at a time in this page (the lists and View can ask together).
// An outing that could not be converted is tried once per page, never in a loop:
// the lists redraw when a conversion ends, and asked again each time.
const running = new Map(), failed = new Set();
export function compactHere(outing) {
  if (!outing || !outing.endedAt) return Promise.resolve(false);
  if (failed.has(outing.id)) return Promise.resolve(false);
  if (!running.has(outing.id)) running.set(outing.id, convert(outing).catch(async (e) => {
    failed.add(outing.id);
    await noteFailure(outing.id, e).catch(() => {});
    throw e;
  }).finally(() => running.delete(outing.id)));
  return running.get(outing.id);
}
// Kept on the outing, so the background doesn't try again on every visit; a new
// CONVERT version (a fix) tries again. The outing still opens from its pieces.
const CONVERT = 2;
async function noteFailure(id, e) {
  const d = await db();
  const tx = d.transaction('outings', 'readwrite'), store = tx.objectStore('outings');
  store.get(id).onsuccess = (ev) => { const x = ev.target.result; if (x) store.put({ ...x, convert_failed: CONVERT, convert_error: String((e && e.message) || e).slice(0, 300) }); };
  await done(tx);
}
// How many chunks an outing has: 1 once converted, more while it is in pieces.
const chunkCount = async (d, id) => req(d.transaction('chunks').objectStore('chunks').index('outing').count(IDBKeyRange.only(id)));
// Whether an outing still has its recording pieces (so opening it waits for the conversion).
export async function needsConverting(outing) {
  return Boolean(outing && outing.endedAt) && (await chunkCount(await db(), outing.id)) > 1;
}
async function convert(outing) {
  const d = await db();
  const range = IDBKeyRange.only(outing.id);
  const idx = () => d.transaction('chunks').objectStore('chunks').index('outing');
  const keys = await req(idx().getAllKeys(range));
  const chunks = await req(idx().getAll(range));
  // nothing to do, changed while read, or already (or half) converted by another copy: leave it alone
  if (!chunks.length || keys.length !== chunks.length || chunks.some((c) => c.kind === 'parquet')) return false;
  setBusy(outing.id, true);
  try { return await swapIn(d, outing, range, keys, chunks); }
  finally { setBusy(outing.id, false); }
}
async function swapIn(d, outing, range, keys, chunks) {
  const { outingParquetFile } = await import('./parquet.js');
  const files = await chunkFiles(outing, chunks);
  const file = await outingParquetFile(files);
  // Check before the pieces go: the .parquet reads back with every motion sample
  // and GPS fix. If not, or if saving fails (storage full, app closed), the
  // pieces stay: the swap below is one transaction, all or nothing.
  // "Every" as the pieces read: the same samples and fixes the CSV reader finds in them.
  const { parquetOutingReader, blobBuffer } = await import('./parquet.js');
  const { parseMotion, parseGps } = await import('./outing.js');
  const back = await parquetOutingReader(blobBuffer(file));
  const [m, g] = await Promise.all([back.motion(), back.gps()]);
  const pm = parseMotion(await files[0].text());
  let mWant = 0; for (let i = 0; i < pm.n; i++) if (Number.isFinite(pm.gx[i]) || Number.isFinite(pm.lx[i])) mWant++;
  let gWant = 0; try { gWant = parseGps(await files[1].text()).length; } catch (e) {} // no GPS at all: fine
  if (m.n < mWant || g.length < gWant) throw new Error(`the converted outing did not read back whole (${m.n}/${mWant} samples, ${g.length}/${gWant} fixes)`);
  // stored as plain bytes, not a Blob: Safari has refused Blobs in IndexedDB in some versions
  const bytes = await file.arrayBuffer();
  const tx = d.transaction('chunks', 'readwrite'), store = tx.objectStore('chunks');
  let swapped = false;
  store.index('outing').getAllKeys(range).onsuccess = (e) => {
    const now = e.target.result;
    if (now.length !== keys.length || now.some((k, i) => k !== keys[i])) return; // changed meanwhile: leave it
    for (const k of keys) store.delete(k);
    store.add({ outing: outing.id, kind: 'parquet', name: file.name, bytes });
    swapped = true;
  };
  await done(tx);
  if (swapped && outing.convert_failed) await clearFailure(outing.id).catch(() => {});
  return swapped;
}
async function clearFailure(id) {
  const d = await db();
  const tx = d.transaction('outings', 'readwrite'), store = tx.objectStore('outings');
  store.get(id).onsuccess = (ev) => { const x = ev.target.result; if (x) { const { convert_failed, convert_error, ...rest } = x; store.put(rest); } };
  await done(tx);
}
// Converts every ended outing that still has its recording pieces (in the
// background, from the outing lists). Returns whether any changed.
let compacting = null;
export function compactOutings() {
  return (HAS_WORKER && inWorker({ all: true })) || compactAllHere();
}
export function compactAllHere() {
  if (!compacting) compacting = compactAll().finally(() => { compacting = null; });
  return compacting;
}
async function compactAll() {
  const d = await db();
  let any = false;
  for (const x of await listOutings()) {
    if (!x.endedAt || x.convert_failed === CONVERT) continue;
    try { if ((await chunkCount(d, x.id)) > 1 && await compactHere(x)) any = true; }
    catch (e) { console.warn('Could not convert outing', x.id, e); }
  }
  return any;
}
// The outing's .parquet once it has been converted (a File, read from disk only
// in the parts asked for), else null.
// The File of a 'parquet' chunk (bytes since the Safari fix, a Blob before).
const parquetOf = (c) => c.blob || new File([c.bytes], c.name || 'outing.parquet', { type: 'application/vnd.apache.parquet' });
export async function outingParquet(outing) {
  const d = await db();
  const chunks = await req(d.transaction('chunks').objectStore('chunks').index('outing').getAll(IDBKeyRange.only(outing.id)));
  return chunks.length === 1 && chunks[0].kind === 'parquet' ? parquetOf(chunks[0]) : null;
}

export async function deleteOuting(id) {
  const d = await db();
  const tx = d.transaction(['outings', 'chunks'], 'readwrite');
  tx.objectStore('outings').delete(id);
  tx.objectStore('chunks').index('outing').openKeyCursor(IDBKeyRange.only(id)).onsuccess = (e) => {
    const c = e.target.result;
    if (c) { tx.objectStore('chunks').delete(c.primaryKey); c.continue(); }
  };
  await done(tx);
}

// The outing's files, built from the stored chunks as Blob parts so a long
// outing's motion data never has to become one giant string.
export async function outingFiles(outing) {
  const d = await db();
  const chunks = await req(d.transaction('chunks').objectStore('chunks').index('outing').getAll(IDBKeyRange.only(outing.id)));
  const pq = chunks.find((c) => c.kind === 'parquet');
  if (pq) return (await import('./parquet.js')).parquetOutingFiles(parquetOf(pq));
  return chunkFiles(outing, chunks);
}
async function chunkFiles(outing, chunks) {
  const plain = await Promise.all(chunks.map(unzipChunk)); // Blobs or strings, in order
  const parts = (head, k) => {
    const out = [head];
    chunks.forEach((c, i) => { if (c.kind === k) out.push('\n', plain[i]); });
    out.push('\n');
    return out;
  };
  const stamp = outingStamp(outing);
  return [
    new File(parts(MOTION_HEAD, 'motion'), `strokerate-${stamp}-motion.csv`, { type: 'text/csv' }),
    new File(parts(GPS_HEAD, 'gps'), `strokerate-${stamp}-gps.csv`, { type: 'text/csv' }),
    new File([JSON.stringify(outing, null, 2) + '\n'], `strokerate-${stamp}-outing.json`, { type: 'application/json' }),
  ];
}

export const outingStamp = (outing) => outing.id.replace(/:/g, '-').replace(/\..*$/, '');

export function download(files) {
  files.forEach((file, i) => setTimeout(() => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = file.name;
    document.body.append(a); a.click(); a.remove();
    // Big files take a while to copy on a phone; keep the link alive long enough.
    setTimeout(() => URL.revokeObjectURL(a.href), 5 * 60 * 1000);
  }, i * 400));
}
