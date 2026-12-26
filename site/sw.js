// Offline support and self-updating. The worker caches the app shell when it
// is installed. After that:
// - the page itself (and its scripts and stylesheets, so they always match it) is fetched from the network first, so a launch while the
//   phone is online always shows the newest deployed version; when the network
//   is off, or too slow to answer within NETWORK_TIMEOUT, the cached copy is
//   used instead;
// - the other files of the app are served from the cache at once and refreshed
//   in the background, so a changed icon or manifest arrives on the next launch;
// - the web fonts are kept from the first time they are fetched.
// Nothing here needs bumping when a new version is deployed.
const CACHE = 'strokerate-app';
// A .parquet shared to the installed app (Share > strokerate.app on Android; the
// manifest's share_target) arrives here as a POST. It waits in this cache until
// /dash picks it up (dash/open.js openShared).
const SHARED = 'strokerate-shared';
const SHARE_ACTION = 'dash/?share-target';
const NETWORK_TIMEOUT = 2500;
const SHELL = [
  './',
  'index.html',
  'app.css',
  'js/look.js',
  'js/install.js',
  'js/app.js',
  'js/stroke-detector.js',
  'js/stroke-rate.js',
  'js/moving.js',
  'js/speed.js',
  'js/format.js',
  'js/recorder.js',
  'js/compact-worker.js',
  'js/zip.js',
  'js/parquet.js',
  'js/anonymize.js',
  'js/publish.js',
  'js/boats.js',
  'js/names.js',
  'js/summary.js',
  'js/outing-tools.js',
  'js/after-outing.js',
  'js/files.js',
  'js/outing.js',
  'vendor/hyparquet/hyparquet.js',
  'js/help.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'icons/apple-touch-icon.png',
  'icons/icon.svg',
  'favicon.ico',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== SHARED).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const fromCache = (req) => caches.match(req, { ignoreSearch: true });

// Fetch, and keep a copy in the cache when it succeeds. fresh: ask the server
// whether the file changed (a quick 304 when it didn't), instead of taking the
// browser's HTTP cache copy: GitHub Pages lets browsers keep files for 10 minutes,
// so without this a new version could take that long to show.
async function fetchAndCache(req, fresh = false) {
  const res = await fetch(fresh ? new Request(req, { cache: 'no-cache' }) : req);
  if (res.ok || res.type === 'opaque') {
    const c = await caches.open(CACHE);
    c.put(req, res.clone());
  }
  return res;
}

// Keeps the shared file, then sends the app to /dash, which opens it. 303: the
// browser follows with a GET, so a reload doesn't share the file again.
async function receiveShare(req) {
  try {
    const form = await req.formData();
    const f = form.getAll('outing').find((x) => typeof x === 'object' && x.size > 0);
    if (f) {
      await (await caches.open(SHARED)).put(new URL('dash/shared', location).href, new Response(f, { headers: {
        'content-type': f.type || 'application/octet-stream',
        'x-name': encodeURIComponent(f.name || 'shared.parquet'),
        'x-last-modified': String(f.lastModified || Date.now()),
      } }));
    }
  } catch (err) {}
  return Response.redirect(new URL('dash/?shared', location).href, 303);
}

// Pages that came from the cache because the network was off or slow. Their scripts and
// stylesheets come from the cache too, at once: waiting NETWORK_TIMEOUT for each round of
// them would keep the display black for many seconds on weak reception.
const fromCachePages = new Set();

const APP_PAGES = [new URL('./', location).pathname, new URL('index.html', location).pathname];
const isAppPage = (req) => req.mode === 'navigate' && APP_PAGES.includes(new URL(req.url).pathname);

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method === 'POST' && req.url === new URL(SHARE_ACTION, location).href) {
    e.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET') return;

  // Scripts and stylesheets go with the page: a new page with last deploy's
  // dash.css showed The stroke's numbers in the old 2 x 2 grid.
  const isCode = new URL(req.url).origin === location.origin && (req.destination === 'script' || req.destination === 'style');
  if (isCode && fromCachePages.has(e.clientId)) {
    const network = fetchAndCache(req, true).catch(() => undefined);
    e.waitUntil(network);
    e.respondWith((async () => (await fromCache(req)) || (await network) || Response.error())());
    return;
  }
  if (req.mode === 'navigate' || isCode) {
    // The page: network first, cache after a failure or NETWORK_TIMEOUT. A slow
    // fetch carries on in the background and still refreshes the cache.
    const network = fetchAndCache(req, true).catch(() => undefined);
    e.waitUntil(network);
    e.respondWith((async () => {
      const timeout = new Promise((resolve) => setTimeout(resolve, NETWORK_TIMEOUT, undefined));
      const res = await Promise.race([network, timeout]);
      // A redirect (GitHub Pages sends /dash to /dash/) comes back as an
      // 'opaqueredirect'; hand it to the browser so it follows it. Treating it
      // as a failure used to show the app instead of the dashboard.
      if (res && (res.ok || res.type === 'opaqueredirect')) return res;
      // Offline: this page's own cached copy. Only the app's own page falls back
      // to the app, so /dash or /stroke-detector never turn into the rowing screen.
      fromCachePages.add(e.resultingClientId || e.clientId);
      return (await fromCache(req)) || (isAppPage(req) ? await fromCache('./') : undefined) || (await network) || Response.error();
    })());
    return;
  }

  // Part of a file (/dash reads an outing .parquet in parts): straight from the
  // network. The cache can't keep parts, and refreshing it would fetch each part twice.
  if (req.headers.has('range')) return;

  if (new URL(req.url).origin === location.origin) {
    // Our own files: cache first, refreshed in the background.
    const fresh = fetchAndCache(req).catch(() => undefined);
    e.waitUntil(fresh);
    e.respondWith(fromCache(req).then((hit) => hit || fresh.then((res) => res || Response.error())));
    return;
  }

  // Published sessions, the publish service and Turnstile: always the network,
  // so the list of open data and an unpublished file are never served stale.
  const host = new URL(req.url).hostname;
  if (/(^|\.)strokerate\.app$/.test(host) || host === 'challenges.cloudflare.com') return;

  // Other origins (the web fonts, map tiles): cache first.
  e.respondWith(fromCache(req).then((hit) => hit || fetchAndCache(req)));
});
