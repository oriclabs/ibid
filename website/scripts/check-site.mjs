// Checks the built site (dist/) as a reader sees it:
//  - every piece of visible text meets WCAG AA contrast (4.5:1, or 3:1 for large text),
//    in light and dark mode, at desktop and phone widths;
//  - nothing is wider than the screen at phone width;
//  - every internal link and asset points at a file that exists.
// Usage: npm run build && npm run check   (IBID_CHROMIUM=<chrome.exe> if Playwright's own isn't installed)
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('@playwright/test');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
if (!existsSync(path.join(root, 'index.html'))) { console.error('No built site in dist/. Run `npm run build` first.'); process.exit(2); }
const PAGES = ['/', '/privacy', '/404'];
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain' };

// Serves dist/ the way Cloudflare Pages does: /privacy is privacy.html
const server = createServer(async (req, res) => {
  let file = path.join(root, decodeURIComponent(req.url.split(/[?#]/)[0]));
  if (!file.startsWith(root)) return res.writeHead(403).end();
  try { if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html'); } catch { file += '.html'; }
  try { res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(await readFile(file)); }
  catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

function measure() {
  const parse = (c) => { const m = String(c).match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const over = (t, u) => ({ r: t.r * t.a + u.r * (1 - t.a), g: t.g * t.a + u.g * (1 - t.a), b: t.b * t.a + u.b * (1 - t.a), a: 1 });
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const out = []; const seen = new Set(); let checked = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    const text = node.nodeValue.trim();
    const el = node.parentElement;
    if (!text || !/[\p{L}\p{N}]/u.test(text) || !el || seen.has(el) || el.closest('script,style,.skip')) continue;
    seen.add(el);
    const r0 = el.getBoundingClientRect(); if (r0.width < 1 || r0.height < 1) continue;
    let bg = { r: 255, g: 255, b: 255, a: 1 }; const chain = [];
    for (let e = el; e; e = e.parentElement) chain.push(getComputedStyle(e));
    for (let i = chain.length - 1; i >= 0; i--) { const c = parse(chain[i].backgroundColor); if (c && c.a > 0) bg = over(c, bg); }
    const cs = getComputedStyle(el); const fg = over(parse(cs.color), bg);
    const size = parseFloat(cs.fontSize), weight = parseInt(cs.fontWeight, 10) || 400;
    const need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
    checked++;
    const r = ratio(fg, bg);
    if (r < need - 0.005) out.push(`${r.toFixed(2)}:1 (needs ${need}) ${hex(fg)} on ${hex(bg)} <${el.tagName.toLowerCase()}> "${text.slice(0, 40)}"`);
  }
  return { out, checked, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
}

const browser = await chromium.launch(process.env.IBID_CHROMIUM ? { executablePath: process.env.IBID_CHROMIUM } : {});
const problems = []; let checked = 0; const links = new Set();
for (const mode of ['light', 'dark']) {
  for (const width of [1280, 375]) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: mode });
    const page = await ctx.newPage();
    for (const p of PAGES) {
      await page.goto(base + p, { waitUntil: 'load' });
      const theme = await page.evaluate(() => document.documentElement.dataset.theme);
      if (theme !== mode) problems.push(`${p}: expected ${mode} mode from the system setting, got ${theme}`);
      const r = await page.evaluate(measure);
      checked += r.checked;
      for (const o of r.out) problems.push(`${p} ${mode} ${width}px: ${o}`);
      if (r.overflow) problems.push(`${p} ${mode} ${width}px: the page is wider than the screen`);
      for (const href of await page.evaluate(() => [...document.querySelectorAll('a[href], link[href], img[src], script[src]')]
        .map((e) => e.getAttribute('href') || e.getAttribute('src')))) {
        if (/^\/(?!\/)/.test(href)) links.add(href.split('#')[0] || '/');
      }
    }
    await ctx.close();
  }
}
for (const href of links) {
  const res = await fetch(base + href);
  if (!res.ok) problems.push(`Broken internal link: ${href} (${res.status})`);
}
await browser.close();
server.close();

console.log(`${PAGES.length} pages in light and dark, at 1280px and 375px: ${checked} text elements measured, ${links.size} internal links checked.`);
if (problems.length) { console.log(`${problems.length} problem(s):\n  ${[...new Set(problems)].join('\n  ')}`); process.exit(1); }
console.log('Every measured element meets WCAG AA contrast, nothing overflows, and every internal link resolves.');
