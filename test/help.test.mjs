import { test } from 'node:test';
import assert from 'node:assert/strict';
import { platform, howToAllow } from '../site/js/help.js';

test('detects Android and iPhone', () => {
  assert.equal(platform('Mozilla/5.0 (Linux; Android 14; FP5) Chrome/131.0 Mobile'), 'android');
  assert.equal(platform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)'), 'ios');
  assert.equal(platform('Mozilla/5.0 (X11; Linux x86_64)'), 'other');
});

test('Android hints name Chrome site settings', () => {
  assert.match(howToAllow('location', 'android'), /Site settings > Location/);
  assert.match(howToAllow('motion', 'android'), /Motion sensors/);
  assert.match(howToAllow('motion', 'other'), /browser settings/);
});
