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

  // --- Remaining UI and performance items (R2-12 to R2-14) -----------------------

  test('type chips show any of the chosen types', async () => {
    await seed({ citations: [{ ...A, id: 'j' }, { id: 'b', type: 'book', title: 'A book here' }, { id: 'w', type: 'webpage', title: 'A web page' }] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('.lib-chip[data-chip="article-journal"]').click();
    await page.locator('.lib-chip[data-chip="book"]').click();
    await expect(page.locator('#lib-count')).toHaveText('2 of 3');
    await page.locator('.lib-chip[data-chip="starred"]').click();
    await expect(page.locator('#lib-count')).toHaveText('0 of 3');
    await page.close();
  });

  test('starring row 60 keeps 60 rows shown and the focus on that star', async () => {
    const many = Array.from({ length: 70 }, (_, i) => ({
      id: `r${i}`, type: 'book', title: `Book number ${String(i + 1).padStart(3, '0')}`,
      _dateAdded: new Date(Date.UTC(2024, 0, 1) - i * 60000).toISOString(),
    }));
    await seed({ citations: many });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#btn-show-more').click();
    await expect(page.locator('.citation-row')).toHaveCount(70);
    const star = page.locator('.citation-row').nth(59).locator('.btn-star');
    const label = await star.getAttribute('aria-label');
    await star.click();
    await expect.poll(async () => (await stored(page, 'citations')).filter((c) => c._starred).length).toBe(1);
    await expect(page.locator('.citation-row')).toHaveCount(70);
    await expect(page.locator(`.btn-star[aria-label="${label}"]`)).toBeFocused();
    await expect(page.locator(`.btn-star[aria-label="${label}"]`)).toHaveAttribute('aria-pressed', 'true');
    await page.close();
  });

  test('the preview uses the style of the project being viewed', async () => {
    await seed({
      citations: [{ ...A, id: 'both', _projectIds: ['p1', 'p2'] }],
      projects: [{ id: 'p1', name: 'One', defaultStyle: 'apa' }, { id: 'p2', name: 'Two', defaultStyle: 'ieee' }],
    });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#lib-project-filter').selectOption('p2');
    await page.locator('.btn-preview-toggle').first().click();
    await expect(page.locator('.cite-preview:not(.hidden)')).toHaveAttribute('data-style', /ieee/);
    await page.locator('#lib-project-filter').selectOption('p1');
    await page.locator('.btn-preview-toggle').first().click();
    await expect(page.locator('.cite-preview:not(.hidden)')).toHaveAttribute('data-style', /apa/);
    await page.close();
  });

  test('a long DOI wraps instead of widening a narrow panel', async () => {
    const longDoi = `10.1234/${'x'.repeat(300)}`;
    await seed({ citations: [{ ...A, id: 'long', DOI: longDoi, title: `T${'y'.repeat(200)}` }] });
    const page = await ctx.context.newPage();
    await page.setViewportSize({ width: 340, height: 700 });
    await page.goto(ctx.sidepanelUrl);
    await page.locator('.btn-preview-toggle').first().click();
    await expect(page.locator('.preview-bib-output')).toContainText('xxxx', { timeout: 10000 });
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(341);
    await page.close();
  });

  test('Dupes scans 2,000 entries without DOIs quickly', async () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({
      id: `t${i}`, type: 'article-journal', title: `A shared long prefix for every title in this test, number ${i}`,
    }));
    await seed({ citations: many });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await expect(page.locator('#lib-count')).toHaveText('2000 of 2000');
    const ms = await page.evaluate(async () => {
      const t = performance.now();
      document.querySelector('#btn-find-dupes').click();
      while (!/No duplicates found/.test(document.querySelector('#dupe-content').textContent)) await new Promise((r) => setTimeout(r, 5));
      return performance.now() - t;
    });
    console.log(`Dupes scan of 2,000 entries: ${Math.round(ms)} ms`);
    expect(ms).toBeLessThan(1500);
    await page.close();
  });

  // --- PDF text: the page's bytes, in parts -----------------------------------------

  test('the service worker assembles a PDF sent in parts and refuses bad uploads', async () => {
    await seed({});
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    const answers = await page.evaluate(async () => {
      const send = (m) => chrome.runtime.sendMessage({ action: 'extractPdfText', ...m });
      const b64 = (s) => btoa(s);
      return {
        first: await send({ id: 'u1', part: 0, parts: 2, size: 10, data: b64('%PDF-') }),
        last: await send({ id: 'u1', part: 1, parts: 2, size: 10, data: b64('1.7\n%') }),
        tooLarge: await send({ id: 'u2', part: 0, parts: 1, size: 60 * 1024 * 1024, data: b64('x') }),
        badPart: await send({ id: 'u3', part: 5, parts: 2, size: 4, data: b64('abcd') }),
        notWeb: await send({ url: 'file:///C:/secret.pdf' }),
      };
    });
    expect(answers.first).toEqual({ pending: true });
    // Assembled and handed to the engine: a text or the engine's own complaint, not an upload error
    expect(JSON.stringify(answers.last)).not.toMatch(/Bad PDF upload|too large/);
    expect(answers.tooLarge.error).toMatch(/too large/);
    expect(answers.badPart.error).toMatch(/Bad PDF upload/);
    expect(answers.notWeb.error).toMatch(/web addresses/);
    await page.close();
  });

  // --- Second recheck (review2_latest_recheck2.md) -------------------------------------

  const PROC = { ISBN: '9780306406157', 'container-title': 'Proceedings of the Meeting', type: 'paper-conference' };
  const keynote = { ...PROC, id: 'k', title: 'Opening keynote of the meeting' };
  const firstPaper = { ...PROC, id: 'p1', title: 'The first contributed paper', DOI: '10.1000/first' };
  const secondPaper = { ...PROC, id: 'p2', title: 'The second contributed paper', DOI: '10.1000/second' };
  const procOrders = [[keynote, firstPaper, secondPaper], [keynote, secondPaper, firstPaper], [firstPaper, keynote, secondPaper],
    [firstPaper, secondPaper, keynote], [secondPaper, keynote, firstPaper], [secondPaper, firstPaper, keynote]];
  for (const order of procOrders) {
    test(`import keeps every paper of one proceedings volume (order ${order.map((r) => r.id).join(', ')})`, async () => {
      await seed({ citations: [] });
      const page = await ctx.context.newPage();
      await page.goto(ctx.sidepanelUrl);
      await page.locator('#tabbtn-import').click();
      await page.locator('#import-text').fill(JSON.stringify(order));
      await page.locator('#btn-parse').click();
      await expect(page.locator('#preview-count')).toHaveText('3');
      await page.locator('#btn-import-selected').click();
      await expect.poll(async () => (await stored(page, 'citations') || []).length).toBe(3);
      // Importing the same file again adds nothing: the DOI'd papers by DOI, the keynote by title
      await page.locator('#import-text').fill(JSON.stringify(order));
      await page.locator('#btn-parse').click();
      await expect(page.locator('#preview-count')).toHaveText('3');
      await page.locator('#btn-import-selected').click();
      await expect(page.locator('#import-status')).toContainText('duplicates');
      expect((await stored(page, 'citations')).length).toBe(3);
      await page.close();
    });
  }

  test('a slow file read never replaces a newer selection', async () => {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#tabbtn-import').click();
    // A.json takes 1.5 s to read
    await page.evaluate(() => {
      const text = File.prototype.text;
      File.prototype.text = function () {
        const read = text.call(this);
        return this.name === 'A.json' ? new Promise((r) => setTimeout(() => r(read), 1500)) : read;
      };
    });
    const file = (name, title) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([{ id: name, type: 'book', title }])) });
    await page.locator('#file-input').setInputFiles(file('A.json', 'Book from the slow file'));
    await page.locator('#file-input').setInputFiles(file('B.json', 'Book from the newer file'));
    await expect(page.locator('#preview-list')).toContainText('Book from the newer file');
    await page.waitForTimeout(2500); // A's read finishes now
    await expect(page.locator('#preview-count')).toHaveText('1');
    await expect(page.locator('#preview-list')).not.toContainText('slow file');
    await page.locator('#btn-import-selected').click();
    await expect.poll(async () => (await stored(page, 'citations') || []).map((c) => c.title)).toEqual(['Book from the newer file']);
    await page.close();
  });

  test('files chosen together are previewed together, and a later selection replaces them', async () => {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#tabbtn-import').click();
    const file = (name, title) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([{ id: name, type: 'book', title }])) });
    await page.locator('#file-input').setInputFiles([file('C.json', 'First of two files'), file('D.json', 'Second of two files')]);
    await expect(page.locator('#preview-count')).toHaveText('2');
    await page.locator('#file-input').setInputFiles(file('E.json', 'A later single file'));
    await expect(page.locator('#preview-count')).toHaveText('1');
    await expect(page.locator('#preview-list')).toContainText('A later single file');
    // Editing the paste box leaves a file's preview alone
    await page.locator('#import-text').fill('typing something');
    await expect(page.locator('#preview-count')).toHaveText('1');
    // The same file chosen again is read again
    await page.locator('#file-input').setInputFiles(file('E.json', 'The same file, chosen again'));
    await expect(page.locator('#preview-list')).toContainText('The same file, chosen again');
    await page.close();
  });

  // --- Third recheck (review2_latest_recheck3.md) --------------------------------------

  /** Opens the popup as if "Cite linked page" had just found this metadata. */
  async function popupWith(metadata) {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate((m) => chrome.storage.session.set({ ibid_link_cite: m }), metadata);
    await page.goto(ctx.popupUrl);
    await expect(page.locator('#field-title')).toHaveValue(metadata.title);
    return page;
  }
  const BOOK_PROJECTS = [{ id: 'p1', name: 'First Project' }, { id: 'p2', name: 'Second Project' }, { id: 'p3', name: 'Third Project' }];
  const atlas = {
    id: 'atlas', type: 'book', title: 'Atlas of Coastal Habitats', ISBN: '9780306406157', URL: 'https://example.org/atlas',
    author: [{ family: 'Shore', given: 'Ann' }], issued: { 'date-parts': [[2019]] }, _projectIds: ['p1'],
  };
  const guide = {
    id: 'guide', type: 'book', title: 'Field Guide to River Birds', ISBN: '9780140328721', URL: 'https://example.org/guide',
    author: [{ family: 'Reed', given: 'Bo' }], issued: { 'date-parts': [[2020]] }, _projectIds: ['p2'],
  };
  const atlasPage = { ...atlas, id: undefined, _projectIds: undefined };

  for (const [label, library] of [['empty library', []], ['Atlas only', [atlas]], ['Atlas then Guide', [atlas, guide]], ['Guide then Atlas', [guide, atlas]]]) {
    test(`replacing the shown ISBN with another book's address never touches the first book (${label})`, async () => {
      await ctx.context.route(/openalex\.org|crossref\.org|openlibrary\.org|googleapis\.com|ncbi\.nlm\.nih\.gov|wikipedia\.org/,
        (route) => route.fulfill({ status: 404, body: '{}' }));
      await seed({ citations: library, projects: BOOK_PROJECTS });
      const page = await popupWith(atlasPage);
      await expect(page.locator('#field-doi')).toHaveValue(atlas.ISBN);
      await page.locator('#field-doi').fill(guide.URL);
      await page.locator('#field-title').fill(guide.title);
      await page.selectOption('#project-selector', 'p3');
      await page.locator('#btn-add-project').click();
      const guideSaved = library.some((c) => c.id === 'guide');
      // Add has finished once the Guide is filed in the third project
      await expect.poll(async () => (await stored(page, 'citations')).some((c) => c.title === guide.title && c._projectIds?.includes('p3'))).toBe(true);
      expect((await stored(page, 'citations')).length).toBe(guideSaved ? library.length : library.length + 1);
      const after = await stored(page, 'citations');
      // The Atlas is exactly as it was
      if (library.some((c) => c.id === 'atlas')) expect(after.find((c) => c.id === 'atlas')).toEqual(atlas);
      // One Guide, never with the Atlas ISBN
      const guides = after.filter((c) => c.title === guide.title);
      expect(guides).toHaveLength(1);
      expect(guides[0].ISBN).not.toBe(atlas.ISBN);
      if (guideSaved) {
        expect(guides[0].id).toBe('guide'); // the saved Guide was filed, not copied
        expect(guides[0]._projectIds).toEqual(['p2', 'p3']);
        expect(guides[0].ISBN).toBe(guide.ISBN);
      } else {
        expect(guides[0].URL).toBe(guide.URL);
        expect(guides[0].ISBN).toBeUndefined();
        expect(guides[0]._projectIds).toEqual(['p3']);
      }
      // The badge and Update now describe the Guide, in the project it was just added to
      await expect(page.locator('#in-library-project')).toHaveText('In "Third Project"');
      await page.locator('#btn-update-existing').click();
      const dialog = page.getByRole('alertdialog');
      if (await dialog.isVisible().catch(() => false) || await dialog.waitFor({ timeout: 1500 }).then(() => true, () => false)) {
        await expect(dialog).toContainText(`"${guide.title}"`);
        await expect(dialog).not.toContainText(atlas.title);
        await page.locator('#ibid-dlg-cancel').click();
      } else {
        await expect(page.locator('#enhance-result')).toContainText('already matches');
      }
      if (library.some((c) => c.id === 'atlas')) expect((await stored(page, 'citations')).find((c) => c.id === 'atlas')).toEqual(atlas);
      await ctx.context.unroute(/openalex\.org|crossref\.org|openlibrary\.org|googleapis\.com|ncbi\.nlm\.nih\.gov|wikipedia\.org/);
      await page.close();
    });
  }

  test('an untouched identifier keeps the page\'s other details', async () => {
    await seed({ citations: [], projects: BOOK_PROJECTS });
    const page = await popupWith({ ...atlasPage, DOI: '10.1000/atlas' }); // shows the DOI; the ISBN is hidden
    await expect(page.locator('#field-doi')).toHaveValue('10.1000/atlas');
    await page.locator('#btn-add-project').click();
    await expect.poll(async () => ((await stored(page, 'citations')) || []).length).toBe(1);
    expect((await stored(page, 'citations'))[0].ISBN).toBe(atlas.ISBN);
    await page.close();
  });

  async function importPanelWithSlowFile(slowName, { fail = false } = {}) {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#tabbtn-import').click();
    await page.evaluate(({ slowName, fail }) => {
      const text = File.prototype.text;
      File.prototype.text = function () {
        if (this.name !== slowName) return text.call(this);
        return new Promise((resolve, reject) => setTimeout(() => (fail ? reject(new Error('read error')) : resolve(text.call(this))), 1500));
      };
    }, { slowName, fail });
    return page;
  }
  const jsonFile = (name, title) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([{ id: name, type: 'book', title }])) });

  test('Import stays off until every file of a selection is read', async () => {
    const page = await importPanelWithSlowFile('G.json');
    await page.locator('#file-input').setInputFiles([jsonFile('F.json', 'Book from file F'), jsonFile('G.json', 'Book from file G')]);
    await expect(page.locator('#import-status')).toContainText('Reading file 2 of 2');
    await expect(page.locator('#btn-import-selected')).toBeDisabled();
    await expect(page.locator('#preview-count')).toHaveText('2');
    await expect(page.locator('#btn-import-selected')).toBeEnabled();
    await page.locator('#btn-import-selected').click();
    await expect.poll(async () => ((await stored(page, 'citations')) || []).map((c) => c.title).sort()).toEqual(['Book from file F', 'Book from file G']);
    await page.close();
  });

  test('a file that fails to read is named, and the others can still be imported', async () => {
    const page = await importPanelWithSlowFile('G.json', { fail: true });
    await page.locator('#file-input').setInputFiles([jsonFile('F.json', 'Book from file F'), jsonFile('G.json', 'Book from file G')]);
    await expect(page.locator('#import-status')).toContainText('G.json could not be read');
    await expect(page.locator('#preview-count')).toHaveText('1');
    await expect(page.locator('#btn-import-selected')).toBeEnabled();
    await page.locator('#btn-import-selected').click();
    await expect.poll(async () => ((await stored(page, 'citations')) || []).map((c) => c.title)).toEqual(['Book from file F']);
    await page.close();
  });

  test('Cancel or a new selection during a slow second file leaves nothing of the old one', async () => {
    let page = await importPanelWithSlowFile('G.json');
    await page.locator('#file-input').setInputFiles([jsonFile('F.json', 'Book from file F'), jsonFile('G.json', 'Book from file G')]);
    await expect(page.locator('#import-status')).toContainText('Reading file 2 of 2');
    await page.locator('#btn-import-cancel').click();
    await page.waitForTimeout(2000);
    await expect(page.locator('#import-preview')).toBeHidden();
    expect((await stored(page, 'citations')) || []).toEqual([]);
    await page.close();

    page = await importPanelWithSlowFile('G.json');
    await page.locator('#file-input').setInputFiles([jsonFile('F.json', 'Book from file F'), jsonFile('G.json', 'Book from file G')]);
    await expect(page.locator('#import-status')).toContainText('Reading file 2 of 2');
    await page.locator('#file-input').setInputFiles(jsonFile('H.json', 'Book from file H'));
    await expect(page.locator('#preview-list')).toContainText('Book from file H');
    await page.waitForTimeout(2000); // G's read finishes now
    await expect(page.locator('#preview-count')).toHaveText('1');
    await expect(page.locator('#btn-import-selected')).toBeEnabled();
    await page.locator('#btn-import-selected').click();
    await expect.poll(async () => ((await stored(page, 'citations')) || []).map((c) => c.title)).toEqual(['Book from file H']);
    await page.close();
  });

  // --- Fourth recheck (review2_latest_recheck4.md) -------------------------------------

  const LOOKUPS = /openalex\.org|crossref\.org|openlibrary\.org|googleapis\.com|ncbi\.nlm\.nih\.gov|wikipedia\.org|doi\.org/;
  /** Lookups answer from fixtures: the Guide's DOI record, with or without an ISBN. */
  async function guideLookups(withIsbn) {
    await ctx.context.unroute(LOOKUPS).catch(() => {});
    await ctx.context.route(LOOKUPS, (route) => {
      const url = route.request().url();
      if (!withIsbn && /api\.openalex\.org\/works\/doi:10\.1000%2Fguide/i.test(url)) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({
          type: 'book', title: guide.title, doi: 'https://doi.org/10.1000/guide', publication_year: 2020,
          authorships: [{ author: { display_name: 'Bo Reed' } }],
        }) });
      }
      if (withIsbn && /api\.crossref\.org\/works\/10\.1000%2Fguide/i.test(url)) {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok', message: {
          type: 'book', title: [guide.title], DOI: '10.1000/guide', ISBN: [guide.ISBN],
          author: [{ family: 'Reed', given: 'Bo' }], issued: { 'date-parts': [[2020]] },
        } }) });
      }
      return route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
    });
  }

  for (const withIsbn of [false, true]) {
    for (const [label, library] of [['Atlas saved', [atlas]], ['empty library', []]]) {
      test(`Enhance on another book's DOI never brings back the first book's ISBN (${label}, lookup ${withIsbn ? 'with' : 'without'} ISBN)`, async () => {
        await guideLookups(withIsbn);
        await seed({ citations: library, projects: BOOK_PROJECTS, autoLookup: false });
        const page = await popupWith(atlasPage);
        await expect(page.locator('#field-doi')).toHaveValue(atlas.ISBN);
        await page.locator('#field-doi').fill('10.1000/guide');
        await page.locator('#field-title').fill('');
        await page.locator('#field-authors').fill('');
        await page.selectOption('#project-selector', 'p2');
        await page.locator('#btn-enhance').click();
        await expect(page.locator('#field-title')).toHaveValue(guide.title);
        await page.locator('#btn-add-project').click();
        await expect.poll(async () => (await stored(page, 'citations')).length).toBe(library.length + 1);
        const after = await stored(page, 'citations');
        if (library.length) expect(after.find((c) => c.id === 'atlas')).toEqual(atlas);
        const saved = after.find((c) => c.title === guide.title);
        expect(saved.DOI).toBe('10.1000/guide');
        expect(saved.ISBN).toBe(withIsbn ? guide.ISBN : undefined);
        expect(saved._projectIds).toEqual(['p2']);
        // Update now means the Guide
        await expect(page.locator('#in-library-project')).toHaveText('In "Second Project"');
        await page.locator('#btn-update-existing').click();
        await expect(page.locator('#enhance-result')).toContainText('already matches');
        if (library.length) expect((await stored(page, 'citations')).find((c) => c.id === 'atlas')).toEqual(atlas);
        await ctx.context.unroute(LOOKUPS);
        await page.close();
      });
    }
  }

  test('Enhance on the page\'s own identifier keeps the page\'s ISBN, also once it shows the DOI', async () => {
    await guideLookups(false);
    await seed({ citations: [], projects: BOOK_PROJECTS, autoLookup: false });
    const page = await popupWith({ ...atlasPage, title: guide.title, ISBN: atlas.ISBN, DOI: '10.1000/guide' });
    await page.locator('#btn-enhance').click();
    await expect(page.locator('#enhance-result')).toBeVisible();
    await page.locator('#btn-add-project').click();
    await expect.poll(async () => ((await stored(page, 'citations')) || []).length).toBe(1);
    expect((await stored(page, 'citations'))[0].ISBN).toBe(atlas.ISBN);
    await ctx.context.unroute(LOOKUPS);
    await page.close();
  });

  for (const [typed, keeps] of [['10.1000/fieldguide', false], ['10.1000/FIELD-GUIDE', true], ['https://doi.org/10.1000/field-guide', true]]) {
    test(`a DOI changed to ${typed} ${keeps ? 'keeps' : 'drops'} the page's hidden ISBN`, async () => {
      await seed({ citations: [], projects: BOOK_PROJECTS, autoLookup: false });
      const page = await popupWith({ ...atlasPage, DOI: '10.1000/field-guide' });
      await expect(page.locator('#field-doi')).toHaveValue('10.1000/field-guide');
      await page.locator('#field-doi').fill(typed);
      await page.locator('#btn-add-project').click();
      await expect.poll(async () => ((await stored(page, 'citations')) || []).length).toBe(1);
      expect((await stored(page, 'citations'))[0].ISBN).toBe(keeps ? atlas.ISBN : undefined);
      await page.close();
    });
  }

  test('choices made while the last file is read are kept, and Import looks unavailable', async () => {
    const page = await importPanelWithSlowFile('G.json');
    await page.locator('#file-input').setInputFiles([jsonFile('F.json', 'Book from file F'), jsonFile('G.json', 'Book from file G')]);
    await expect(page.locator('#import-status')).toContainText('Reading file 2 of 2');
    const importBtn = page.locator('#btn-import-selected');
    await expect(importBtn).toBeDisabled();
    expect(await importBtn.evaluate((b) => getComputedStyle(b).cursor)).toBe('not-allowed');
    await page.locator('.import-checkbox').first().uncheck();
    await expect(page.locator('#preview-count')).toHaveText('2');
    await expect(page.locator('.import-checkbox').first()).not.toBeChecked();
    await expect(page.locator('.import-checkbox').nth(1)).toBeChecked();
    await expect(importBtn).toBeEnabled();
    await importBtn.click();
    await expect.poll(async () => ((await stored(page, 'citations')) || []).map((c) => c.title)).toEqual(['Book from file G']);
    await page.close();
  });

  test('Select none while the last file fails leaves nothing selected', async () => {
    const page = await importPanelWithSlowFile('G.json', { fail: true });
    await page.locator('#file-input').setInputFiles([jsonFile('F.json', 'Book from file F'), jsonFile('G.json', 'Book from file G')]);
    await expect(page.locator('#import-status')).toContainText('Reading file 2 of 2');
    await page.locator('#btn-select-none').click();
    await expect(page.locator('#import-status')).toContainText('G.json could not be read');
    await expect(page.locator('.import-checkbox').first()).not.toBeChecked();
    await page.locator('#btn-import-selected').click();
    await expect(page.locator('#import-status')).toContainText('No entries selected');
    expect((await stored(page, 'citations')) || []).toEqual([]);
    await page.close();
  });
});
