// Tells the rower where to allow location and motion for this site.
// A web page cannot open the browser's site settings itself, so the best it
// can do is name the exact taps for the phone and browser it runs on.

// The phone and browser: 'ios-safari', 'ios-chrome', 'ios-other', 'android-chrome',
// 'android-samsung', 'android-firefox', 'android-other' or 'computer'.
export function platform(ua = (typeof navigator !== 'undefined' ? navigator.userAgent : '')) {
  const ios = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && typeof document !== 'undefined' && 'ontouchend' in document);
  if (ios) return /CriOS/.test(ua) ? 'ios-chrome' : /FxiOS|EdgiOS|OPiOS/.test(ua) ? 'ios-other' : 'ios-safari';
  if (/Android/i.test(ua)) return /SamsungBrowser/.test(ua) ? 'android-samsung' : /Firefox/.test(ua) ? 'android-firefox' : /Chrome/.test(ua) ? 'android-chrome' : 'android-other';
  return 'computer';
}

// The browser's own app in the phone's settings, for the second half of the location steps.
const APP = { 'android-chrome': 'Chrome', 'android-samsung': 'Samsung Internet', 'android-firefox': 'Firefox', 'android-other': 'your browser' };
const androidApp = (p) => `Also check Android Settings > Apps > ${APP[p]} > Permissions > Location: "Allow only while using the app", with precise location on.`;

const STEPS = {
  location: {
    'ios-safari': 'On iPhone: Settings > Privacy & Security > Location Services: on, then Safari Websites: "While Using the App" with Precise Location on. Then reload this page.',
    'ios-chrome': 'On iPhone: Settings > Privacy & Security > Location Services: on, then Chrome: "While Using the App" with Precise Location on. Then reload this page.',
    'ios-other': 'On iPhone: Settings > Privacy & Security > Location Services: on, then your browser: "While Using the App" with Precise Location on. Then reload this page.',
    'android-chrome': 'Tap the icon left of the address bar > Permissions > Location: Allow. In the installed app: open Chrome, then ⋮ > Settings > Site settings > Location > strokerate.app: Allow. ' + androidApp('android-chrome'),
    'android-samsung': 'In Samsung Internet: ≡ > Settings > Sites and downloads > Site permissions > Location > strokerate.app: Allow. ' + androidApp('android-samsung'),
    'android-firefox': 'Tap the lock left of the address bar > Location: Allow. ' + androidApp('android-firefox'),
    'android-other': 'Allow Location for strokerate.app in your browser\'s site settings. ' + androidApp('android-other'),
    computer: 'Click the icon left of the address bar and allow Location. To row, open strokerate.app on your phone.',
  },
  motion: {
    'ios-safari': 'On iPhone the question comes once per visit: close this tab (or the installed app), open strokerate.app again, tap Start and then Allow.',
    'ios-chrome': 'On iPhone the question comes once per visit: close this tab, open strokerate.app again, tap Start and then Allow.',
    'ios-other': 'On iPhone the question comes once per visit: close this tab, open strokerate.app again, tap Start and then Allow.',
    'android-chrome': 'Tap the icon left of the address bar > Permissions > Motion sensors: Allow. In the installed app: open Chrome, then ⋮ > Settings > Site settings > Motion sensors, and check strokerate.app is not blocked.',
    'android-samsung': 'In Samsung Internet: ≡ > Settings > Sites and downloads > Site permissions > Motion sensors, and check strokerate.app is not blocked. If that does not help, try Chrome.',
    'android-firefox': 'Firefox sends no motion data here. Open strokerate.app in Chrome instead.',
    'android-other': 'Allow Motion sensors for strokerate.app in your browser\'s site settings, or open it in Chrome.',
    computer: 'A computer has no motion sensors. To row, open strokerate.app on your phone.',
  },
};

export function howToAllow(kind, p = platform()) {
  return STEPS[kind][p] || STEPS[kind]['android-other'];
}

// Every message, for a page or a test that shows them all.
export const ALL_STEPS = STEPS;
