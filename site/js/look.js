// The display's look (layout and colors) and the settings panel. A plain script, not a
// module: it runs before the first paint, so the display never flashes the default look.

// iOS Safari ignores user-scalable=no, so stop its pinch gestures here.
for (const t of ['gesturestart', 'gesturechange', 'gestureend']) {
  document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
}
(() => {
  const $ = (id) => document.getElementById(id);
  const app = $('app');

  const LAYOUTS = ['classic', 'split', 'four', 'duo', 'full'];
  const SKINS = {
    'night-orange': { bg: '#000000', fg: '#ff8a1f' },
    'night-white':  { bg: '#000000', fg: '#ffffff' },
    'dawn-red':     { bg: '#000000', fg: '#ff3b2f' },
    'fluo-yellow':  { bg: '#000000', fg: '#eaff00' },
    'fluo-green':   { bg: '#000000', fg: '#39ff14' },
    'fluo-pink':    { bg: '#000000', fg: '#ff40c8' },
    'daylight':     { bg: '#ffffff', fg: '#000000' },
    'lcd':          { bg: '#c3cbb8', fg: '#121611' },
    'hi-vis':       { bg: '#ffd60a', fg: '#000000' },
  };

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  };

  function apply(layout, skin, push = true) {
    app.dataset.layout = layout;
    app.dataset.skin = skin;
    document.querySelectorAll('[data-layout].btn').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.layout === layout)));
    document.querySelectorAll('.sw').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.skin === skin)));
    const s = SKINS[skin];
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = s.bg;
    store.set('sr-layout', layout);
    store.set('sr-skin', skin);
    if (push) { try { history.replaceState(null, '', `#${layout}-${skin}`); } catch {} }
    if (REPLAY) window.parent.postMessage({ type: 'strokerate-look', layout, skin }, '*');
  }
  // The dashboard shows this page in replay mode and can pick the look too.
  const REPLAY = window.parent !== window && new URLSearchParams(location.search).has('replay');
  if (REPLAY) window.addEventListener('message', (e) => {
    if (e.source !== window.parent || !e.data || e.data.type !== 'strokerate-look') return;
    apply(LAYOUTS.includes(e.data.layout) ? e.data.layout : app.dataset.layout, SKINS[e.data.skin] ? e.data.skin : app.dataset.skin);
  });

  // start from #layout-skin, then saved choice, then defaults
  const fromHash = location.hash.slice(1);
  let layout = LAYOUTS.find((l) => fromHash.startsWith(l + '-')) || store.get('sr-layout');
  let skin = layout && fromHash.startsWith(layout + '-') ? fromHash.slice(layout.length + 1) : store.get('sr-skin');
  if (!LAYOUTS.includes(layout)) layout = 'classic';
  if (!SKINS[skin]) skin = 'fluo-yellow';
  apply(layout, skin, false);

  $('layouts').addEventListener('click', (e) => {
    const b = e.target.closest('[data-layout]');
    if (b) apply(b.dataset.layout, app.dataset.skin);
  });
  ['skins', 'skins-light'].forEach((id) => $(id).addEventListener('click', (e) => {
    const b = e.target.closest('[data-skin]');
    if (b) apply(app.dataset.layout, b.dataset.skin);
  }));

  // settings sheet
  const sheet = $('sheet'), gear = $('gear');
  const showSheet = (on) => { sheet.hidden = !on; gear.hidden = on; };
  $('screen').addEventListener('click', () => showSheet(sheet.hidden));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) showSheet(false); });
  gear.addEventListener('click', () => showSheet(true));
})();
