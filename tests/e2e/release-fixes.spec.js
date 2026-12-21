// Regression tests for the 0.2.0 fixes: safe confirm dialogs, formatted bibliography export,
// and copying from the popup.
const { test, expect } = require('@playwright/test');
const { launchWithExtension } = require('./helpers');

const LOOKUP_HOSTS = /openalex\.org|crossref\.org|openlibrary\.org|googleapis\.com|ncbi\.nlm\.nih\.gov|wikipedia\.org/;

const WATSON = {
  id: 'watson', type: 'article-journal', title: 'Molecular structure of nucleic acids',
  author: [{ family: 'Watson', given: 'J. D.' }, { family: 'Crick', given: 'F. H. C.' }],
  'container-title': 'Nature', 'container-title-short': 'Nature', volume: '171', issue: '4356', page: '737-738',
  issued: { 'date-parts': [[1953, 4, 25]] }, DOI: '10.1038/171737a0', _projectIds: ['default'],
};
const ADAMS = {
  id: 'adams', type: 'book', title: 'Alpha book', author: [{ family: 'Adams', given: 'Ann' }],
  publisher: 'Oxford University Press', 'publisher-place': 'Oxford', issued: { 'date-parts': [[2001]] }, _projectIds: ['default'],
};

test.describe('0.2.0 fixes', () => {
  let ctx;

  async function seed(data) {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate(async (d) => { await chrome.storage.local.clear(); await chrome.storage.local.set(d); }, data);
    await page.close();
  }
  // Chromium can't grant clipboard access to extension pages in tests: record the writes
  async function recordClipboard(page) {
    await page.addInitScript(() => {
      window.__copied = [];
      const read = async (item, type) => (item.types.includes(type) ? (await item.getType(type)).text() : undefined);
      navigator.clipboard.writeText = async (text) => { window.__copied.push({ text }); };
      navigator.clipboard.write = async (items) => {
        for (const item of items) window.__copied.push({ text: await read(item, 'text/plain'), html: await read(item, 'text/html') });
      };
    });
  }
  const lastCopy = (page) => page.evaluate(() => window.__copied.at(-1));
  const citations = async (page) => (await page.evaluate(() => chrome.storage.local.get('citations'))).citations || [];

  test.beforeAll(async () => {
    ctx = await launchWithExtension();
    await ctx.context.route(LOOKUP_HOSTS, (route) => route.fulfill({ status: 404, body: '{}' }));
  });
  test.afterAll(async () => { await ctx?.context.close(); });

  test('a delete confirmation starts on Cancel, so Enter keeps the citation', async () => {
    await seed({ citations: [WATSON] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('.citation-row .btn-delete').click();
    await expect(page.locator('[role="alertdialog"]')).toBeVisible();
    await expect(page.locator('#ibid-dlg-cancel')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('[role="alertdialog"]')).toHaveCount(0);
    expect((await citations(page)).length).toBe(1);

    // Focus stays inside the dialog, and comes back to the delete button after Escape
    await page.locator('.citation-row .btn-delete').click();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement.closest('[role="alertdialog"]'))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(page.locator('[role="alertdialog"]')).toHaveCount(0);
    await expect(page.locator('.citation-row .btn-delete')).toBeFocused();
    expect((await citations(page)).length).toBe(1);
    await page.close();
  });

  test('formatted exports are sorted and numbered by the style', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    const exportAs = (format, styleId) => page.evaluate(
      ([items, format, styleId]) => chrome.runtime.sendMessage({ action: 'export', items, format, styleId }),
      [[WATSON, ADAMS], format, styleId]
    );
    await expect.poll(async () => (await exportAs('text', 'apa7')).error || 'ok', { timeout: 20000 }).toBe('ok');

    const apa = await exportAs('text', 'apa7');
    expect(apa.filename).toBe('bibliography.txt');
    expect(apa.data.indexOf('Adams, A.')).toBeLessThan(apa.data.indexOf('Watson, J. D.'));

    const van = await exportAs('text', 'vancouver');
    expect(van.data).toContain('1. Watson JD, Crick FHC. Molecular structure of nucleic acids. Nature. 1953 Apr 25;171(4356):737–8.');
    expect(van.data).toContain('2. Adams A. Alpha book.');

    const html = await exportAs('html', 'apa7');
    expect(html.data).toMatch(/^<!DOCTYPE html>/);
    expect(html.data).toContain('<i>Nature</i>');

    const md = await exportAs('markdown', 'apa7');
    expect(md.filename).toBe('bibliography.md');
    expect(md.data).toContain('*Nature*');
    await page.close();
  });

  test('the side panel downloads and copies a formatted bibliography', async () => {
    await seed({ citations: [WATSON, ADAMS] });
    const page = await ctx.context.newPage();
    await recordClipboard(page);
    await page.goto(ctx.sidepanelUrl);
    await page.locator('[data-tab="export"]').click();
    await page.locator('#export-format').selectOption('markdown');
    await expect(page.locator('#export-style-picker')).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#btn-export-download').click()]);
    expect(download.suggestedFilename()).toBe('bibliography.md');
    const text = require('fs').readFileSync(await download.path(), 'utf8');
    expect(text).toContain('Adams, A. (2001). *Alpha book*.');

    await page.locator('#export-format').selectOption('text');
    await page.locator('#btn-export-copy').click();
    await expect(page.locator('#export-status')).toContainText('Copied');
    const copied = await lastCopy(page);
    expect(copied.text).toContain('Adams, A. (2001). Alpha book.');
    expect(copied.html).toContain('<i>Alpha book</i>');
    await page.close();
  });

  test('the popup copies the citation it shows and says so', async () => {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate((m) => chrome.storage.session.set({ ibid_link_cite: m }), { ...WATSON, id: undefined, _projectIds: undefined });
    await recordClipboard(page);
    await page.goto(ctx.popupUrl);
    await expect(page.locator('#citation-preview')).toContainText('Molecular structure', { timeout: 20000 });
    await page.locator('#btn-copy-bib').click();
    await expect(page.locator('#btn-copy-bib')).toContainText('Copied');
    const copied = await lastCopy(page);
    expect(copied.text).toContain('Molecular structure of nucleic acids');
    expect(copied.html).toContain('<i>Nature</i>');
    // The button goes back to its label
    await expect(page.locator('#btn-copy-bib')).not.toContainText('Copied', { timeout: 5000 });
    await page.close();
  });
});
