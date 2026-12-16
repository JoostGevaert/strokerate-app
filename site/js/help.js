// Tells the rower where to allow location and motion for this site.
// A web page cannot open the browser's site settings itself, so the best it
// can do is name the exact taps for the phone it runs on.

export function platform(ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '')) {
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && typeof document !== 'undefined' && 'ontouchend' in document)) return 'ios';
  return 'other';
}

const STEPS = {
  location: {
    android: 'In Chrome, tap the icon left of the address bar, then Permissions, and set Location to Allow. In the installed app: open Chrome, then ⋮ > Settings > Site settings > Location. Also check Android Settings > Apps > Chrome > Permissions > Location: "Allow while using the app" with precise location on.',
    ios: 'On iPhone: Settings > Privacy & Security > Location Services > Safari Websites (or the browser you use): "While Using the App" with Precise Location on. Then reload this page.',
    other: 'Allow location for strokerate.app in your browser settings.',
  },
  motion: {
    android: 'In Chrome, tap the icon left of the address bar, then Permissions, and set Motion sensors to Allow. In the installed app: open Chrome, then ⋮ > Settings > Site settings > Motion sensors, and check strokerate.app is not blocked.',
    ios: 'On iPhone: close the app, reopen it and tap Allow when asked.',
    other: 'Allow motion sensors for strokerate.app in your browser settings.',
  },
};

export function howToAllow(kind, p = platform()) {
  return STEPS[kind][p] || STEPS[kind].other;
}
