// Renders site/share.png, the 1200×630 image link previews show for strokerate.app.
// Run: NODE_PATH=$(npm root -g) node tools/share-image.mjs  (needs a global Playwright with Chromium)
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { readFileSync } from 'node:fs';

const icon = readFileSync(new URL('../site/icons/icon.svg', import.meta.url), 'utf8');
const html = `<!doctype html><html><head>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@600&family=Barlow:wght@500&display=block">
<style>
  html, body { margin: 0; width: 1200px; height: 630px; background: #000; overflow: hidden; }
  body { display: flex; align-items: center; gap: 56px; padding: 0 80px; box-sizing: border-box; }
  .icon { width: 380px; height: 380px; flex: none; }
  .icon svg { width: 100%; height: 100%; }
  h1 { margin: 0; font: 600 108px/1 "Barlow Condensed", sans-serif; color: #eaff00; letter-spacing: 0.5px; }
  p { margin: 28px 0 0; font: 500 38px/1.3 "Barlow", sans-serif; color: #f3ece5; }
  .dim { color: #a8b800; }
</style></head><body>
<div class="icon">${icon}</div>
<div>
  <h1>strokerate.app</h1>
  <p>Stroke rate and split on your phone.<br><span class="dim">Free, open source, offline.</span></p>
</div>
</body></html>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.setContent(html, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: new URL('../site/share.png', import.meta.url).pathname });
await browser.close();
