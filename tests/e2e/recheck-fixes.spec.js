// Regression tests for the 0.2.0 recheck (review/review2_latest_recheck.md): a selection,
// a merge or an import never lands on a different work than the one the user picked, and a
// promised backup is real before anything is removed.
const { test, expect } = require('@playwright/test');
const { launchWithExtension } = require('./helpers');

const A = {
  id: 'same', type: 'article-journal', title: 'Paper A about soil', DOI: '10.1/a',
  issued: { 'date-parts': [[2020]] }, _projectIds: ['default'],
};
const B = { ...A, title: 'Paper B about rivers', DOI: '10.1/b' };

test.describe('Recheck fixes', () => {
  let ctx;

  async function seed(data) {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate(async (d) => { await chrome.storage.local.clear(); await chrome.storage.local.set(d); }, data);
    await page.close();
  }
  /** Another Ibid window replaces the library. */
  async function elsewhere(data) {
    const other = await ctx.context.newPage();
    await other.goto(ctx.optionsUrl);
    await other.evaluate(async (d) => { await chrome.storage.local.set(d); }, data);
    await other.close();
  }
  const stored = (page, key) => page.evaluate((k) => chrome.storage.local.get(k).then((r) => r[k]), key);

  test.beforeAll(async () => { ctx = await launchWithExtension(); });
  test.afterAll(async () => { await ctx?.context.close(); });

  // --- 1. Bulk Delete ---------------------------------------------------------

  test('bulk Delete keeps the entry that took the selected one\'s place while the dialog was open', async () => {
    await seed({ citations: [A, B] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('.cite-select').first().check();
    await page.locator('#bulk-delete').click();
    await expect(page.locator('[role="alertdialog"]')).toContainText('Delete 1 citation');
    await elsewhere({ citations: [B] }); // A is removed in another window
    await expect(page.locator('.cite-select').first()).not.toBeChecked(); // B is not selected in its place
    await page.locator('#ibid-dlg-confirm').click();
    await expect(page.getByRole('alertdialog', { name: /changed in another Ibid window/ })).toBeVisible();
    expect((await stored(page, 'citations')).map((c) => c.title)).toEqual([B.title]);
    await page.close();
  });

  test('a selected entry removed before the dialog opens leaves nothing selected', async () => {
    await seed({ citations: [A, B] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('.cite-select').first().check();
    await elsewhere({ citations: [B] });
    await expect(page.locator('.cite-select')).toHaveCount(1);
    await expect(page.locator('.cite-select').first()).not.toBeChecked();
    await expect(page.locator('#bulk-bar')).toBeHidden();
    expect((await stored(page, 'citations')).map((c) => c.title)).toEqual([B.title]);
    await page.close();
  });

  test('starring selected entries keeps them selected', async () => {
    await seed({ citations: [A, { ...B, id: 'other' }] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('.cite-select').first().check();
    await page.locator('#bulk-star').click();
    await expect.poll(async () => (await stored(page, 'citations')).filter((c) => c._starred).length).toBe(1);
    await expect(page.locator('#bulk-bar')).toBeVisible();
    await expect(page.locator('#bulk-count')).toHaveText('1 selected');
    await page.close();
  });

  // --- 3. Project deletion and restore -----------------------------------------

  test('Delete Project stops when its backup cannot be saved', async () => {
    const filed = { ...A, _projectIds: ['p1'] };
    await seed({ citations: [filed], projects: [{ id: 'p1', name: 'Thesis' }] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    // Only writes of backups fail
    await page.evaluate(() => {
      const set = chrome.storage.local.set.bind(chrome.storage.local);
      chrome.storage.local.set = (items, ...rest) =>
        ('librarySnapshots' in items ? Promise.reject(new Error('disk full')) : set(items, ...rest));
    });
    await page.locator('#lib-project-filter').selectOption('p1');
    await page.locator('#btn-project-actions').click();
    await page.locator('#btn-delete-project').click();
    await page.locator('#ibid-dlg-confirm').click();
    await expect(page.getByRole('alertdialog', { name: /Could not delete the project/ })).toContainText('backup');
    expect(await stored(page, 'projects')).toEqual([{ id: 'p1', name: 'Thesis' }]);
    expect(await stored(page, 'citations')).toEqual([filed]);
    await page.close();
  });

  test('restoring projects keeps a project that citations are still filed in', async () => {
    const filed = { ...A, _projectIds: ['p1'] };
    await seed({ citations: [filed], projects: [{ id: 'p1', name: 'Thesis' }, { id: 'p2', name: 'Unused' }] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#btn-restore').click();
    await (await chooser).setFiles({ name: 'partial.json', mimeType: 'application/json', buffer: Buffer.from('{"projects":[]}') });
    await expect(page.locator('[role="alertdialog"]')).toContainText('"Thesis"');
    await page.locator('#ibid-dlg-confirm').click();
    await page.locator('#ibid-dlg-ok').click();
    expect(await stored(page, 'projects')).toEqual([{ id: 'p1', name: 'Thesis' }]);
    expect(await stored(page, 'citations')).toEqual([filed]);
    await page.close();
  });

  // --- 4. A record without a DOI ------------------------------------------------

  const TITLE = 'A long shared title about coastal sediment transport';
  const noDoi = { id: 'n', type: 'article-journal', title: TITLE, author: [{ family: 'Rivera', given: 'Ana' }], issued: { 'date-parts': [[2021]] } };
  const one = { ...noDoi, id: 'd1', DOI: '10.1/one' };
  const two = { ...noDoi, id: 'd2', DOI: '10.1/two' };
  const orders = [[noDoi, one, two], [noDoi, two, one], [one, noDoi, two], [one, two, noDoi], [two, noDoi, one], [two, one, noDoi]];

  for (const order of orders) {
    test(`import keeps both DOI'd works (order ${order.map((r) => r.id).join(', ')})`, async () => {
      await seed({ citations: [] });
      const page = await ctx.context.newPage();
      await page.goto(ctx.sidepanelUrl);
      await page.locator('#tabbtn-import').click();
      await page.locator('#import-text').fill(JSON.stringify(order));
      await page.locator('#btn-parse').click();
      await expect(page.locator('#import-preview')).toBeVisible();
      await page.locator('#btn-import-selected').click();
      await expect.poll(async () => (await stored(page, 'citations') || []).length).toBeGreaterThan(0);
      const dois = (await stored(page, 'citations')).map((c) => c.DOI).filter(Boolean).sort();
      expect(dois).toEqual(['10.1/one', '10.1/two']);
      await page.close();
    });
  }

  test('Dupes never groups two different DOIs, and shows each DOI', async () => {
    await seed({ citations: [noDoi, one, two] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#btn-find-dupes').click();
    const content = page.locator('#dupe-content');
    await expect(content).toContainText('(2 items)');
    await expect(content).not.toContainText('(3 items)');
    await expect(content).toContainText('No DOI');
    await expect(content).toContainText('DOI 10.1/one');
    await page.locator('.btn-merge-group').first().click();
    await page.locator('#ibid-dlg-confirm').click();
    await expect.poll(async () => (await stored(page, 'citations')).length).toBe(2);
    const dois = (await stored(page, 'citations')).map((c) => c.DOI).sort();
    expect(dois).toEqual(['10.1/one', '10.1/two']);
    await page.close();
  });

  // --- 5. Import preview while identifiers resolve -------------------------------

  test('editing the text while identifiers resolve drops that parse', async () => {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#tabbtn-import').click();
    await page.locator('#import-text').fill('10.0000/ibid.test.one\n10.0000/ibid.test.two\n10.0000/ibid.test.three');
    await page.locator('#btn-parse').click();
    await expect(page.locator('#import-status')).toContainText('Resolving', { timeout: 10000 });
    await page.locator('#import-text').fill(JSON.stringify([{ id: 'x', type: 'book', title: 'A different book entirely' }]));
    // Long enough for the three lookups (half a second apart) to finish
    await page.waitForTimeout(4000);
    await expect(page.locator('#import-preview')).toBeHidden();
    await page.locator('#btn-parse').click();
    await expect(page.locator('#preview-count')).toHaveText('1');
    await expect(page.locator('#preview-list')).toContainText('A different book entirely');
    await expect(page.locator('#preview-list')).not.toContainText('ibid.test');
    await page.locator('#btn-import-selected').click();
    await expect.poll(async () => (await stored(page, 'citations') || []).map((c) => c.title)).toEqual(['A different book entirely']);
    await page.close();
  });

  test('a slow parse that finishes after a quicker one changes nothing', async () => {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#tabbtn-import').click();
    await page.locator('#import-text').fill('10.0000/ibid.test.one\n10.0000/ibid.test.two');
    await page.locator('#btn-parse').click();
    await expect(page.locator('#import-status')).toContainText('Resolving', { timeout: 10000 });
    await page.locator('#import-text').fill(JSON.stringify([{ id: 'y', type: 'book', title: 'Second parse wins' }]));
    await page.locator('#btn-parse').click();
    await expect(page.locator('#preview-list')).toContainText('Second parse wins');
    await page.waitForTimeout(3000); // the first parse finishes now
    await expect(page.locator('#preview-count')).toHaveText('1');
    await expect(page.locator('#preview-list')).not.toContainText('ibid.test');
    await expect(page.locator('#btn-import-selected')).toBeEnabled();
    await page.close();
  });
});
