import { test } from 'node:test';
import assert from 'node:assert/strict';
import { platform, howToAllow, ALL_STEPS } from '../site/js/help.js';

test('detects the phone and the browser', () => {
  assert.equal(platform('Mozilla/5.0 (Linux; Android 14; FP5) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36'), 'android-chrome');
  assert.equal(platform('Mozilla/5.0 (Linux; Android 14; SM-S911B) AppleWebKit/537.36 SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36'), 'android-samsung');
  assert.equal(platform('Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0'), 'android-firefox');
  assert.equal(platform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1'), 'ios-safari');
  assert.equal(platform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 CriOS/131.0 Mobile/15E148 Safari/604.1'), 'ios-chrome');
  assert.equal(platform('Mozilla/5.0 (X11; Linux x86_64)'), 'computer');
});

test('each phone and browser has its own steps for both sensors', () => {
  for (const kind of ['location', 'motion']) for (const p of Object.keys(ALL_STEPS.location)) assert.ok(howToAllow(kind, p).length > 20, kind + ' ' + p);
  assert.match(howToAllow('location', 'android-chrome'), /Site settings > Location/);
  assert.match(howToAllow('location', 'ios-chrome'), /then Chrome/);
  assert.match(howToAllow('motion', 'computer'), /no motion sensors/);
});
