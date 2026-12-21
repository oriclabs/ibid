// Regression tests for the December 2026 reviews (review/verified-latest.md): saved data is
// never lost or redirected, backups are real before they are promised, and shared files carry
// only bibliographic fields.
const { test, expect } = require('@playwright/test');
const { launchWithExtension } = require('./helpers');

const A = {
  id: 'same', type: 'article-journal', title: 'Paper A about soil', DOI: '10.1/a',
  issued: { 'date-parts': [[2020]] }, _projectIds: ['default'],
};
const B = { ...A, title: 'Paper B about rivers', DOI: '10.1/b' };

test.describe('Review fixes', () => {
  let ctx;

  async function seed(data) {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate(async (d) => { await chrome.storage.local.clear(); await chrome.storage.local.set(d); }, data);
    await page.close();
  }
  const stored = (page, key) => page.evaluate((k) => chrome.storage.local.get(k).then((r) => r[k]), key);

  test.beforeAll(async () => { ctx = await launchWithExtension(); });
  test.afterAll(async () => { await ctx?.context.close(); });

  test('Clear keeps projects and tags in a backup even with no citations', async () => {
    await seed({ citations: [], projects: [{ id: 'p1', name: 'Thesis' }], tags: [{ id: 't', name: 'to-read', color: '#a1a1aa' }] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.locator('#btn-clear').click();
    await page.locator('#ibid-dlg-confirm').click();
    await page.locator('#ibid-dlg-ok').click();
    expect(await stored(page, 'citations')).toEqual([]);
    expect(await stored(page, 'projects')).toBeUndefined();
    const snapshots = await stored(page, 'librarySnapshots');
    expect(snapshots[0].projects[0].name).toBe('Thesis');
    expect(snapshots[0].tags[0].name).toBe('to-read');
    await page.close();
  });

  test('restoring a file with only projects asks first and backs up the current ones', async () => {
    await seed({ citations: [A], projects: [{ id: 'p1', name: 'Thesis' }] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#btn-restore').click();
    await (await chooser).setFiles({ name: 'partial.json', mimeType: 'application/json', buffer: Buffer.from('{"projects":[]}') });
    const dialog = page.locator('[role="alertdialog"]');
    await expect(dialog).toContainText('1 project will be replaced by the 0 in this file');
    await page.locator('#ibid-dlg-cancel').click();
    expect((await stored(page, 'projects')).length).toBe(1);

    const again = page.waitForEvent('filechooser');
    await page.locator('#btn-restore').click();
    await (await again).setFiles({ name: 'partial.json', mimeType: 'application/json', buffer: Buffer.from('{"projects":[]}') });
    await page.locator('#ibid-dlg-confirm').click();
    await page.locator('#ibid-dlg-ok').click();
    expect(await stored(page, 'projects')).toEqual([]);
    const snapshots = await stored(page, 'librarySnapshots');
    expect(snapshots[0].projects[0].name).toBe('Thesis');
    expect((await stored(page, 'citations'))[0].title).toBe(A.title);
    await page.close();
  });

  test('a CSL-JSON bibliography leaves out notes, quotes, projects, tags and the source page', async () => {
    await seed({});
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    const item = { ...A, note: 'Published version', abstract: 'Secret-ish abstract', _notes: 'my private note',
      _quotes: [{ text: 'a quote' }], _sourceUrl: 'https://intranet.example/x', _tags: ['t'], _starred: true };
    const res = await page.evaluate((it) => chrome.runtime.sendMessage({ action: 'export', items: [it], format: 'csl-json', options: {} }), item);
    expect(res.data).not.toMatch(/_notes|_quotes|_sourceUrl|_projectIds|_tags|_starred|my private note|intranet|Secret-ish/);
    expect(res.data).toContain('Published version'); // CSL "note" is bibliographic and stays
    const withAbstract = await page.evaluate((it) => chrome.runtime.sendMessage({ action: 'export', items: [it], format: 'csl-json', options: { includeAbstract: true } }), item);
    expect(withAbstract.data).toContain('Secret-ish abstract');
    await page.close();
  });

  test('a pending delete does not remove another entry with the same ID', async () => {
    await seed({ citations: [A, B] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('.btn-delete').first().click();
    await expect(page.locator('[role="alertdialog"]')).toContainText('Paper A');
    // Meanwhile another Ibid window deletes A
    const other = await ctx.context.newPage();
    await other.goto(ctx.optionsUrl);
    await other.evaluate(async (b) => { await chrome.storage.local.set({ citations: [b] }); }, B);
    await other.close();
    await page.locator('#ibid-dlg-confirm').click();
    await expect(page.getByRole('alertdialog', { name: /changed or removed in another Ibid window/ })).toBeVisible();
    const left = await stored(page, 'citations');
    expect(left.map((c) => c.title)).toEqual([B.title]);
    await page.close();
  });

  test('removing a quote in the editor waits for Save, and Cancel keeps it', async () => {
    await seed({ citations: [{ ...A, id: 'q', _quotes: [{ text: 'first quote' }, { text: 'second quote' }] }] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('.btn-edit-cite').first().click();
    await page.locator('#edit-title').fill('Edited title');
    await page.locator('.btn-delete-quote').first().click();
    await expect(page.locator('#edit-title')).toHaveValue('Edited title'); // the draft survives
    await expect(page.locator('.btn-delete-quote')).toHaveCount(1);
    expect((await stored(page, 'citations'))[0]._quotes.length).toBe(2); // nothing written yet
    await page.locator('#edit-cancel').click();
    let saved = (await stored(page, 'citations'))[0];
    expect(saved._quotes.length).toBe(2);
    expect(saved.title).toBe(A.title);

    await page.locator('.btn-edit-cite').first().click();
    await page.locator('.btn-delete-quote').first().click();
    await page.locator('#edit-save').click();
    await expect.poll(async () => (await stored(page, 'citations'))[0]._quotes.length).toBe(1);
    saved = (await stored(page, 'citations'))[0];
    expect(saved._quotes[0].text).toBe('second quote');
    await page.close();
  });

  test('an outdated import preview cannot be imported', async () => {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#tabbtn-import').click();
    const one = JSON.stringify([{ id: 'x', type: 'book', title: 'An imported book title' }]);
    await page.locator('#import-text').fill(one);
    await page.locator('#btn-parse').click();
    await expect(page.locator('#import-preview')).toBeVisible();
    // Parsing an empty list replaces the preview with nothing
    await page.locator('#import-text').fill('[]');
    await expect(page.locator('#import-preview')).toBeHidden(); // edited text: preview gone
    await page.locator('#btn-parse').click();
    await expect(page.locator('#import-preview')).toBeHidden();
    expect(await stored(page, 'citations')).toEqual([]);
    await page.close();
  });

  test('a numeric title from a backup does not break sorting by title', async () => {
    await seed({ citations: [{ ...A, id: 'n1', title: 'Brave New World' }, { ...B, id: 'n2', title: 1984 }] });
    const page = await ctx.context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#lib-sort').selectOption('title-asc');
    await expect(page.locator('#citation-list')).toContainText('1984');
    expect(errors.filter((m) => /localeCompare/.test(m))).toEqual([]);
    await page.close();
  });

  test('the editor keeps a date it cannot read as a year, as written', async () => {
    await seed({ citations: [{ ...A, id: 'd' }] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('.btn-edit-cite').first().click();
    await page.locator('#edit-date').fill('in press');
    await page.locator('#edit-save').click();
    await expect.poll(async () => JSON.stringify((await stored(page, 'citations'))[0].issued)).toBe('{"literal":"in press"}');
    await page.close();
  });
});
