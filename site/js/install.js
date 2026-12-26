// Installing the app: the banner, Install app in the panel, the steps for browsers without
// an install prompt, and the service worker that keeps the app working offline. A plain
// script, not a module, so it is listening before the browser offers its install prompt.

(() => {
  const $ = (id) => document.getElementById(id);

  // Install: the browser's own install prompt where it has one (Chrome, Edge,
  // Samsung Internet); elsewhere, the steps. Gone once it runs as the installed app,
  // which is full screen by itself. Two ways in: the banner at the top (phones and
  // tablets, until it is closed) and Install app in the panel.
  let installEvt = null;
  const inst = $('install'), bar = $('install-bar');
  const installed = () => matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches || navigator.standalone;
  const BAR_KEY = 'strokerate-install-bar', BAR_DAYS = 30; // closed: back after a month
  const barClosed = () => { try { return Date.now() - Number(localStorage.getItem(BAR_KEY) || 0) < BAR_DAYS * 864e5; } catch (e) { return false; } };
  const replay = window.parent !== window; // inside /dash
  const showBar = () => { bar.hidden = installed() || barClosed() || replay || !matchMedia('(pointer: coarse)').matches; };
  const gone = () => { inst.hidden = true; bar.hidden = true; installEvt = null; };
  if (installed()) inst.hidden = true;
  showBar();
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; });
  addEventListener('appinstalled', gone);
  // The steps, for browsers without an install prompt. iPhone and iPad have none
  // at all (WebKit leaves installing to its own Share menu), so there they are
  // drawn with the icons people look for. [text, icon] pairs.
  const ICON = {
    share: '<path d="M12 3v12M8 7l4-4 4 4"/><path d="M8 10H6a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-2"/>',
    more: '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
    add: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/>',
    menu: '<circle cx="12" cy="5" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.6" fill="currentColor" stroke="none"/>',
    chev: '<path d="m6 9 6 6 6-6"/>',
    safari: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
  };
  // Each step: text, and [icon, label] for a button drawn as it looks in the browser.
  function steps() {
    const ua = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && 'ontouchend' in document);
    if (ios && /FBAN|FBAV|Instagram|LinkedInApp|Line\/|Snapchat|TikTok|GSA\//.test(ua)) // an app's own browser can't install
      return [['This app\'s browser can\'t install apps. Tap ', ['more'], ' and pick'], [['safari', 'Open in Safari']], ['Then tap Install again.']];
    if (ios && /CriOS|FxiOS|EdgiOS/.test(ua)) return [
      ['Tap ', ['share'], ' in the address bar'],
      ['Tap ', ['chev', 'View More'], ' to see all actions'],
      ['Select ', ['add', 'Add to Home Screen']],
      ['Tap ', ['', 'Add'], ' at the top right'],
    ];
    if (ios) return [
      ['Tap ', ['share'], ' in the address bar, or ', ['more'], ' and then ', ['share', 'Share']],
      ['Tap ', ['chev', 'View More'], ' to see all actions'],
      ['Select ', ['add', 'Add to Home Screen']],
      ['Tap ', ['', 'Add'], ' at the top right'],
    ];
    if (/Android/.test(ua)) return [['Open the browser menu ', ['menu']], ['Select ', ['add', 'Install app'], ' or ', ['add', 'Add to Home screen']]];
    return [['Use Install in the browser menu or the address bar. Not every browser can install web apps.']];
  }
  // The steps as a list, with the buttons drawn in.
  function stepsList() {
    const ol = document.createElement('ol'); ol.className = 'steps';
    for (const parts of steps()) {
      const li = document.createElement('li');
      for (const p of parts) {
        if (typeof p === 'string') { li.append(p); continue; }
        const [icon, label] = p;
        const k = document.createElement('span'); k.className = 'chip'; k.translate = false; // Safari's own words
        if (ICON[icon]) k.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[icon] + '</svg>';
        if (label) k.append(label); else k.setAttribute('aria-label', { share: 'Share', more: 'More', menu: 'Menu' }[icon] || icon);
        li.append(k);
      }
      ol.append(li);
    }
    return ol;
  }
  // Without the browser's prompt: a card with the steps (iPhone, iPad, Firefox…)
  const how = $('install-how');
  function showSteps() {
    const box = $('install-steps'); box.textContent = ''; box.append(stepsList());
    how.showModal();
  }
  $('install-close').addEventListener('click', () => how.close());
  how.addEventListener('click', (e) => { if (e.target === how) how.close(); }); // tap outside the card
  // true: the browser's prompt ran; false: no prompt here, show the steps
  async function install() {
    if (!installEvt) return false;
    const e = installEvt; installEvt = null;
    e.prompt();
    const { outcome } = await e.userChoice;
    if (outcome === 'accepted') gone();
    return true;
  }
  inst.addEventListener('click', async () => { if (!(await install())) showSteps(); });
  $('install-go').addEventListener('click', async () => { if (!(await install())) showSteps(); });
  $('install-x').addEventListener('click', () => {
    bar.hidden = true;
    try { localStorage.setItem(BAR_KEY, String(Date.now())); } catch (e) {}
  });
})();

if ('serviceWorker' in navigator && !new URLSearchParams(location.search).has('replay')) navigator.serviceWorker.register('sw.js');
