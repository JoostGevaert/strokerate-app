// Renders worker/src/thumbnail.png, the open-data catalog's thumbnail: the example
// outing's track after anonymizing, around Null Island, with a 0° N 0° E marker.
// Run: NODE_PATH=$(npm root -g) node tools/catalog-thumbnail.mjs  (needs a global Playwright with Chromium)
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { parquetOutingFiles } from '../site/js/parquet.js';
import { anonymize } from '../site/js/anonymize.js';
const { chromium } = createRequire(import.meta.url)('playwright');

const raw = readFileSync(new URL('../site/public/example-outing.parquet', import.meta.url));
const files = await parquetOutingFiles({ name: 'x.parquet', arrayBuffer: async () => raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) });
const [motion, gps, meta] = await Promise.all(files.map((f) => f.text()));
const a = anonymize({ motion, gps, meta: JSON.parse(meta) });
const pts = a.gps.trim().split('\n').slice(1).map((l) => l.split(',')).filter((r) => r[2] !== '').map((r) => [+r[3], +r[2]]);

const W = 512, H = 512, pad = 56;
const xs = pts.map((p) => p[0]).concat(0), ys = pts.map((p) => p[1]).concat(0);
const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
const k = Math.min((W - 2 * pad) / (x1 - x0), (H - 2 * pad) / (y1 - y0));
const ox = (W - k * (x1 - x0)) / 2, oy = (H - k * (y1 - y0)) / 2;
const X = (x) => ox + (x - x0) * k, Y = (y) => H - oy - (y - y0) * k;
const d = pts.map((p, i) => (i ? 'L' : 'M') + X(p[0]).toFixed(1) + ' ' + Y(p[1]).toFixed(1)).join('');
const html = `<!doctype html><html><head>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Barlow:wght@600&display=block">
<style>html,body{margin:0;background:#000}svg{display:block}text{font:600 22px Barlow,sans-serif;fill:#9aa080}</style></head><body>
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <path d="${d}" fill="none" stroke="#eaff00" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>
  <circle cx="${X(0)}" cy="${Y(0)}" r="9" fill="#000" stroke="#f4f7e0" stroke-width="3"/>
  <text x="${X(0) + 16}" y="${Y(0) + 30}">0° N 0° E</text>
</svg></body></html>`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await page.setContent(html, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: new URL('../worker/src/thumbnail.png', import.meta.url).pathname });
await browser.close();
