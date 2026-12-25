// Loaded first on every page of a pull request preview (strokerate.app/pr/<n>/, see
// .github/workflows/pages.yml), where __PR__ becomes the number.
//
// A preview runs at the same address as the live site, so it would see, and could
// change, the outings kept in this browser: a pull request that changes how they are
// stored would convert or delete the real ones. So here every IndexedDB database gets
// a copy of its own, "pr<n>:<name>", made from the real one the first time the preview
// opens it. The preview works on the copy; the real outings are only ever read.
// Outings recorded or kept in a preview stay in the preview.
(() => {
  const P = 'pr__PR__:';
  const idb = window.indexedDB;
  if (!idb) return;
  const open = idb.open.bind(idb), del = idb.deleteDatabase.bind(idb);
  const done = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const txDone = (tx) => new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });

  async function copy(name) {
    const flag = P + 'copied:' + name;
    if (localStorage.getItem(flag)) return;
    const list = idb.databases ? await idb.databases() : [];
    if (list.some((d) => d.name === name)) { // opening one that isn't there would create it
      const src = await done(open(name));
      const stores = [...src.objectStoreNames].map((s) => {
        const os = src.transaction(s).objectStore(s);
        return { s, keyPath: os.keyPath, autoIncrement: os.autoIncrement, indexes: [...os.indexNames].map((i) => { const x = os.index(i); return { i, keyPath: x.keyPath, unique: x.unique, multiEntry: x.multiEntry }; }) };
      });
      await new Promise((res) => { const r = del(P + name); r.onsuccess = r.onerror = r.onblocked = res; });
      const up = open(P + name, src.version);
      up.onupgradeneeded = () => {
        for (const st of stores) {
          const os = up.result.createObjectStore(st.s, { keyPath: st.keyPath, autoIncrement: st.autoIncrement });
          for (const x of st.indexes) os.createIndex(x.i, x.keyPath, { unique: x.unique, multiEntry: x.multiEntry });
        }
      };
      const dst = await done(up);
      for (const st of stores) {
        // a few records at a time: recorded outings can be many megabytes each
        const keys = await done(src.transaction(st.s).objectStore(st.s).getAllKeys());
        for (let i = 0; i < keys.length; i += 50) {
          const part = keys.slice(i, i + 50);
          const vals = await Promise.all(part.map((k) => done(src.transaction(st.s).objectStore(st.s).get(k))));
          const tx = dst.transaction(st.s, 'readwrite'), os = tx.objectStore(st.s);
          vals.forEach((v, j) => (st.keyPath === null ? os.put(v, part[j]) : os.put(v)));
          await txDone(tx);
        }
      }
      src.close(); dst.close();
    }
    localStorage.setItem(flag, '1');
  }
  const copies = {};

  // indexedDB.open(name) answers at once with a request; this one is answered by
  // the copy's own once the copy is made, with the same events and fields.
  idb.open = function (name, version) {
    const fake = new EventTarget();
    let real = null;
    for (const k of ['result', 'error', 'transaction', 'readyState', 'source']) Object.defineProperty(fake, k, { get: () => (real ? real[k] : k === 'readyState' ? 'pending' : null) });
    (copies[name] ||= copy(name).catch((e) => console.warn('Preview: could not copy', name, e))).then(() => {
      real = version === undefined ? open(P + name) : open(P + name, version);
      for (const type of ['upgradeneeded', 'success', 'error', 'blocked']) {
        real.addEventListener(type, (e) => {
          const ev = new Event(type);
          Object.defineProperty(ev, 'target', { value: fake });
          for (const k of ['oldVersion', 'newVersion']) if (k in e) Object.defineProperty(ev, k, { value: e[k] });
          const h = fake['on' + type];
          if (h) h.call(fake, ev);
          fake.dispatchEvent(ev);
        });
      }
    });
    return fake;
  };
  idb.deleteDatabase = (name) => del(P + name);
})();
