#!/usr/bin/env node
/**
 * Measure the contrast of every piece of visible text in the extension's pages, in light
 * and dark mode, against WCAG AA: 4.5:1, or 3:1 for large text (24px, or 18.66px bold).
 *
 * It loads the real extension with a saved library, opens each page and the states people
 * actually see (a cited page in the popup, a preview, the edit form, duplicates), and reads
 * the rendered colours, so classes, inline styles and anything a script adds all count.
 * Form-field text and placeholders are measured too. Disabled controls are exempt, as WCAG
 * allows; text on a gradient or image is counted as unmeasured.
 *
 * Usage: node scripts/check-contrast.cjs [--verbose]
 * Env: IBID_CHROMIUM, IBID_HEADLESS and IBID_EXTENSION_PATH as for the e2e tests.
 */
const { launchWithExtension } = require('../tests/e2e/helpers');
const { LEGACY_LIBRARY } = require('../tests/e2e/legacy-library');

const verbose = process.argv.includes('--verbose');

function measure() {
  const parse = (c) => {
    const m = String(c).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (top, under) => ({
    r: top.r * top.a + under.r * (1 - top.a),
    g: top.g * top.a + under.g * (1 - top.a),
    b: top.b * top.a + under.b * (1 - top.a),
    a: 1,
  });
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const hex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
  const visible = (el) => {
    if (el.closest('[hidden],.hidden,.sr-only,[aria-hidden="true"]')) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.display === 'none' || s.visibility === 'hidden') return false;
    }
    return true;
  };
  const backdrop = (el) => {
    const chain = [];
    let opacity = 1, uncertain = false;
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      chain.push(s);
      opacity *= parseFloat(s.opacity || '1');
      if (s.backgroundImage && s.backgroundImage !== 'none' && !s.backgroundImage.startsWith('url("data:image/svg')) uncertain = true;
    }
    // Fixed overlays (dialogs) sit over the page; treat the page's own background as white/dark root
    let bg = parse(getComputedStyle(document.documentElement).backgroundColor);
    if (!bg || bg.a === 0) bg = document.documentElement.classList.contains('dark') ? { r: 24, g: 24, b: 27, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
    else bg = over(bg, { r: 255, g: 255, b: 255, a: 1 });
    for (let i = chain.length - 1; i >= 0; i--) {
      const c = parse(chain[i].backgroundColor);
      if (c && c.a > 0) bg = over(c, bg);
    }
    return { bg, opacity, uncertain };
  };
  const describe = (el) => {
    const cls = typeof el.className === 'string' ? el.className : '';
    return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls ? '.' + cls.trim().split(/\s+/).slice(0, 6).join('.') : ''}`;
  };
  const out = [];
  let checked = 0, unmeasured = 0;
  const check = (el, color, text, kind) => {
    const cs = getComputedStyle(el);
    const { bg, opacity, uncertain } = backdrop(el);
    if (opacity < 0.05) return;
    if (uncertain) { unmeasured++; return; }
    const fgRaw = parse(color);
    if (!fgRaw) return;
    checked++;
    const fg = over({ ...fgRaw, a: fgRaw.a * opacity }, bg);
    const size = parseFloat(cs.fontSize);
    const weight = parseInt(cs.fontWeight, 10) || 400;
    const need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
    const r = ratio(fg, bg);
    if (r < need - 0.005 && !el.closest('[disabled],[aria-disabled="true"]')) {
      out.push({ ratio: Math.round(r * 100) / 100, need, fg: hex(fg), bg: hex(bg), kind, el: describe(el), text: text.slice(0, 40) });
    }
  };
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const text = node.nodeValue.trim();
    if (text.length < 1 || !/[\p{L}\p{N}]/u.test(text)) continue;
    const el = node.parentElement;
    if (!el || seen.has(el) || el.closest('script,style,noscript,svg,template,option,textarea')) continue;
    seen.add(el);
    if (!visible(el)) continue;
    check(el, getComputedStyle(el).color, text, 'text');
  }
  for (const el of document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=hidden]):not([type=color]):not([type=range]),textarea,select')) {
    if (!visible(el)) continue;
    if (el.value && el.tagName !== 'SELECT') check(el, getComputedStyle(el).color, el.value, 'field');
    else if (el.tagName === 'SELECT') check(el, getComputedStyle(el).color, el.selectedOptions[0]?.text || '', 'select');
    if (!el.value && el.placeholder) check(el, getComputedStyle(el, '::placeholder').color, el.placeholder, 'placeholder');
  }
  // Non-text contrast (WCAG 1.4.11, 3:1): icons people press, and the outline of a field
  // whose fill doesn't stand out from what is around it.
  const checkGraphic = (el, color, label, kind) => {
    const { bg, opacity, uncertain } = backdrop(el.parentElement || el);
    if (uncertain || opacity < 0.05) return;
    const c = parse(color);
    if (!c || c.a === 0) return;
    checked++;
    const r = ratio(over({ ...c, a: c.a * opacity }, bg), bg);
    if (r < 2.995 && !el.closest('[disabled],[aria-disabled="true"]')) {
      out.push({ ratio: Math.round(r * 100) / 100, need: 3, fg: hex(over(c, bg)), bg: hex(bg), kind, el: describe(el), text: label.slice(0, 40) });
    }
  };
  for (const svg of document.querySelectorAll('button svg, a svg, [role=button] svg')) {
    const host = svg.closest('button,a,[role=button]');
    if (!visible(svg) || (host.textContent || '').trim().length > 1) continue; // icons next to a label are decoration
    const cs = getComputedStyle(svg);
    const paint = cs.stroke && cs.stroke !== 'none' ? cs.stroke : cs.fill;
    checkGraphic(svg, paint, host.getAttribute('title') || host.getAttribute('aria-label') || 'icon button', 'icon');
  }
  // Outlines are measured at rest: a focused field shows its focus ring instead (that is
  // WCAG 2.4.7, not 1.4.11), so take focus away first.
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
  for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=color]):not([type=range]),textarea,select')) {
    if (!visible(el)) continue;
    const fill = parse(getComputedStyle(el).backgroundColor);
    const around = backdrop(el.parentElement).bg;
    if (fill && fill.a > 0 && ratio(over(fill, around), around) >= 3) continue;
    checkGraphic(el, getComputedStyle(el).borderTopColor, el.placeholder || el.name || el.id || el.type, 'outline');
  }
  return { failures: out, checked, unmeasured };
}

(async () => {
  const ctx = await launchWithExtension();
  const { context } = ctx;
  await context.route(/^https?:\/\//, (route) => route.fulfill({ status: 404, body: '' }));
  const base = ctx.popupUrl.replace(/popup\/popup\.html$/, '');

  const setup = await context.newPage();
  await setup.goto(ctx.optionsUrl);
  const library = {
    ...LEGACY_LIBRARY,
    tags: [...LEGACY_LIBRARY.tags, { id: 't2', name: 'grey-tag', color: '#a1a1aa' }, { id: 't3', name: 'saffron-tag', color: '#f49707' }],
    citations: [
      ...LEGACY_LIBRARY.citations,
      { id: 'dupe', type: 'article-journal', title: 'A Saved Journal Article', DOI: '10.1000/saved', _projectIds: ['default'], _tags: ['grey-tag', 'saffron-tag', 'keep'] },
    ],
    librarySnapshots: [{ at: '2026-01-01T00:00:00.000Z', reason: 'Before deleting 2 citations', citations: [{ id: 'x' }], projects: [], tags: [] }],
  };

  // Each view: a page, plus steps to reach the state people see.
  const VIEWS = [
    { name: 'popup (cited page)', url: 'popup/popup.html', before: async (p) => {
      await p.evaluate(() => chrome.storage.session.set({ ibid_link_cite: {
        type: 'article-journal', title: 'Cited From A Link', author: [{ family: 'Smith', given: 'Jane' }],
        issued: { 'date-parts': [[2021]] }, 'container-title': 'Journal of Tests', DOI: '10.1000/new',
      } }));
    }, ready: '#field-title' },
    { name: 'popup (saved page)', url: 'popup/popup.html', before: async (p) => {
      await p.evaluate(() => chrome.storage.session.set({ ibid_link_cite: {
        type: 'article-journal', title: 'A Saved Journal Article', DOI: '10.1000/saved', issued: { 'date-parts': [[2021]] },
      } }));
    }, ready: '#in-library-badge' },
    { name: 'side panel', url: 'sidepanel/sidepanel.html', ready: '.citation-row' },
    { name: 'side panel (preview open)', url: 'sidepanel/sidepanel.html', ready: '.citation-row',
      after: async (p) => { await p.locator('.btn-preview-toggle').first().click(); await p.waitForTimeout(1500); } },
    { name: 'side panel (edit form)', url: 'sidepanel/sidepanel.html', ready: '.citation-row',
      after: async (p) => { await p.locator('.btn-edit-cite').first().click(); await p.waitForTimeout(400); } },
    { name: 'side panel (duplicates)', url: 'sidepanel/sidepanel.html', ready: '.citation-row',
      after: async (p) => { await p.locator('#btn-find-dupes').click(); await p.waitForTimeout(400); } },
    { name: 'side panel (manual entry)', url: 'sidepanel/sidepanel.html', ready: '.citation-row',
      after: async (p) => { await p.locator('#btn-add-manual').click(); await p.waitForTimeout(300); } },
    { name: 'side panel (selection)', url: 'sidepanel/sidepanel.html', ready: '.citation-row',
      after: async (p) => { await p.locator('.cite-select').first().check(); await p.waitForTimeout(200); } },
    { name: 'side panel (tag filter on)', url: 'sidepanel/sidepanel.html', ready: '.citation-row',
      after: async (p) => { for (const c of await p.locator('.tag-filter-chip').all()) await c.click(); await p.waitForTimeout(300); } },
    { name: 'side panel (confirm dialog)', url: 'sidepanel/sidepanel.html', ready: '.citation-row',
      after: async (p) => { await p.locator('.btn-delete').first().click(); await p.waitForSelector('#ibid-dlg-confirm'); } },
    { name: 'popup (date warning)', url: 'popup/popup.html', before: async (p) => {
      await p.evaluate(() => chrome.storage.session.set({ ibid_link_cite: { type: 'webpage', title: 'Undated Page', URL: 'https://example.org/x' } }));
    }, ready: '#field-title' },
    { name: 'settings', url: 'options/options.html', ready: '#snapshot-list li' },
    { name: 'style editor', url: 'options/style-editor.html' },
    { name: 'help', url: 'help/help.html' },
    { name: 'welcome', url: 'onboarding/welcome.html' },
  ];

  const failing = [];
  let checked = 0, unmeasured = 0;
  for (const mode of ['light', 'dark']) {
    await setup.evaluate(async ({ data, mode }) => {
      await chrome.storage.local.clear();
      await chrome.storage.local.set({ ...data, theme: mode, spTheme: mode });
    }, { data: library, mode });
    for (const view of VIEWS) {
      const page = await context.newPage();
      await page.emulateMedia({ colorScheme: mode });
      if (view.before) { await page.goto(ctx.optionsUrl); await view.before(page); }
      await page.goto(base + view.url);
      if (view.ready) await page.waitForSelector(view.ready, { timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(600);
      if (view.after) await view.after(page).catch((err) => console.warn(`  (${view.name}: ${err.message.split('\n')[0]})`));
      const dark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
      if (dark !== (mode === 'dark')) console.warn(`  ${view.name} did not switch to ${mode} mode`);
      const result = await page.evaluate(measure);
      checked += result.checked;
      unmeasured += result.unmeasured;
      for (const f of result.failures) failing.push({ view: view.name, mode, ...f });
      await page.close();
    }
  }
  await context.close();

  console.log(`${checked} text elements measured in light and dark; ${unmeasured} on a gradient or image left unmeasured.`);
  if (failing.length === 0) {
    console.log('Every measured element meets WCAG AA contrast.');
    return;
  }
  const groups = new Map();
  for (const f of failing) {
    const key = `${f.mode} ${f.fg} on ${f.bg}`;
    if (!groups.has(key)) groups.set(key, { ...f, count: 0, views: new Set(), samples: new Set() });
    const g = groups.get(key);
    g.count++;
    g.views.add(f.view);
    g.samples.add(`${f.el} "${f.text}"`);
  }
  console.log(`${failing.length} below WCAG AA, in ${groups.size} colour pairs:`);
  for (const [key, g] of [...groups].sort((x, y) => x[1].ratio - y[1].ratio)) {
    console.log(`\n  ${key}  ${g.ratio}:1 (needs ${g.need})  x${g.count}  [${[...g.views].join(', ')}]`);
    for (const s of [...g.samples].slice(0, verbose ? 50 : 3)) console.log(`      ${s.slice(0, 170)}`);
  }
  process.exit(1);
})().catch((err) => { console.error(err); process.exit(2); });
