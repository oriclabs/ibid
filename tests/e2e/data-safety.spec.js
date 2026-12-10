// Saved data must survive every version of the extension untouched.
// These tests run against the real extension with a library shaped like older releases.
const { test, expect } = require('@playwright/test');
const { launchWithExtension } = require('./helpers');

const { LEGACY_LIBRARY } = require('./legacy-library');

test.describe('Saved data safety', () => {
  let ctx;
  let seed; // the library exactly as stored

  const storage = (page) => page.evaluate(() => chrome.storage.local.get(null));

  test.beforeAll(async () => {
    ctx = await launchWithExtension();
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate(async (data) => {
      await chrome.storage.local.clear();
      await chrome.storage.local.set(data);
    }, LEGACY_LIBRARY);
    seed = await storage(page);
    await page.close();
  });

  test.afterAll(async () => { await ctx?.context.close(); });

  test('opening every page changes nothing in storage', async () => {
    const page = await ctx.context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    for (const url of [ctx.popupUrl, ctx.sidepanelUrl, ctx.optionsUrl]) {
      await page.goto(url);
      await page.waitForTimeout(1500);
    }
    await page.goto(ctx.sidepanelUrl);
    await page.waitForSelector('.citation-row');
    await page.locator('.btn-preview-toggle').first().click();
    await page.waitForTimeout(800);

    expect(await storage(page)).toEqual(seed);
    expect(errors).toEqual([]);
    await page.close();
  });

  test('old entries are listed, and page markup stays inert', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.waitForSelector('.citation-row');
    expect(await page.locator('.citation-row').count()).toBe(LEGACY_LIBRARY.citations.length);

    const row = page.locator('.citation-row', { hasText: 'Film' });
    await expect(row).toContainText('<img src=x');
    expect(await row.locator('img').count()).toBe(0);
    expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
    await page.close();
  });

  test('an old ISBN-as-URL entry formats correctly without being rewritten', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    const result = await page.evaluate(async () => {
      const { citations } = await chrome.storage.local.get(['citations']);
      const book = citations.find((c) => c.id === 'uuid-book');
      return CitationFormatter.formatBib(book, 'apa');
    });
    expect(result).toContain('A Saved Book');
    expect(result).not.toContain('978-0-306-40615-7');
    expect(await storage(page)).toEqual(seed);
    await page.close();
  });

  test('saved legacy style choices still render, and MLA 8 is not MLA 9', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.popupUrl);
    const item = { id: 'x', type: 'webpage', title: 'A Web Page', URL: 'https://a.example/', author: [{ family: 'Doe', given: 'Jo' }], issued: { 'date-parts': [[2020]] } };
    const render = (styleId) => page.evaluate(([s, i]) => chrome.runtime.sendMessage({ action: 'formatBoth', styleId: s, item: i }), [styleId, item]);

    for (const id of ['apa7', 'apa6', 'mla9', 'mla8', 'chicago17-author-date', 'chicago16-author-date', 'harvard']) {
      const res = await render(id);
      expect(res.error, id).toBeUndefined();
      expect(res.bibliography, id).toContain('Doe');
    }
    const mla8 = await page.evaluate(async () => {
      const xml = await (await fetch(chrome.runtime.getURL('styles/csl/mla8.csl'))).text();
      return xml.match(/<title>([^<]+)</)?.[1];
    });
    expect(mla8).toMatch(/8/);
    await page.close();
  });

  test('italics reach the output, and page markup in a title does not', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    const html = await page.evaluate(() => CitationFormatter.formatBib(
      { id: 'x', type: 'book', title: 'Italic <img src=x onerror="window.__pwned=1"> Book', author: [{ family: 'Doe', given: 'Jo' }], publisher: 'P & Q', issued: { 'date-parts': [[2020]] } },
      'apa', { html: true }
    ));
    expect(html).toContain('<i>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    await page.close();
  });

  test('deleting one of two entries with the same ID keeps the other', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.waitForSelector('.citation-row');
    await page.locator('.citation-row', { hasText: 'First Entry With This Key' }).locator('.btn-delete').click();
    await page.locator('#ibid-dlg-confirm').click();
    await page.waitForTimeout(500);

    const { citations } = await page.evaluate(() => chrome.storage.local.get(['citations']));
    expect(citations.length).toBe(LEGACY_LIBRARY.citations.length - 1);
    expect(citations.map((c) => c.title)).toContain('Second Entry With This Key');
    // Everything else is byte-for-byte as it was
    const others = (list) => list.filter((c) => c.id !== 'smith2020');
    expect(others(citations)).toEqual(others(seed.citations));
    await page.close();
  });

  test('restoring a damaged backup leaves the library alone', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    const before = await storage(page);
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#btn-restore').click();
    await (await chooser).setFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{"citations":"oops"}') });
    await page.locator('#ibid-dlg-ok').click();
    expect(await storage(page)).toEqual(before);
    await page.close();
  });
});
