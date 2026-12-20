// Regression tests for fixes that keep users' saved citations from being changed or lost.
// Each test seeds storage, drives the real extension pages, and checks what was saved.
const path = require('path');
const { test, expect } = require('@playwright/test');
const { launchWithExtension, EXTENSION_PATH } = require('./helpers');

const LOOKUP_HOSTS = /openalex\.org|crossref\.org|openlibrary\.org|googleapis\.com|ncbi\.nlm\.nih\.gov|wikipedia\.org/;

test.describe('Saved citations are never silently changed', () => {
  let ctx;

  async function seed(data) {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate(async (d) => {
      await chrome.storage.local.clear();
      await chrome.storage.local.set(d);
    }, data);
    await page.close();
  }
  const stored = (page) => page.evaluate(() => chrome.storage.local.get(null));
  const citations = async (page) => (await stored(page)).citations || [];

  /** Opens the popup as if "Cite linked page" had just found this metadata. */
  async function popupWith(metadata) {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate((m) => chrome.storage.session.set({ ibid_link_cite: m }), metadata);
    await page.goto(ctx.popupUrl);
    await expect(page.locator('#field-title')).toHaveValue(metadata.title);
    return page;
  }

  async function sidePanel() {
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.waitForSelector('.citation-row');
    return page;
  }

  test.beforeAll(async () => {
    ctx = await launchWithExtension();
    await ctx.context.route(LOOKUP_HOSTS, (route) => route.fulfill({ status: 404, body: '{}' }));
  });
  test.afterAll(async () => { await ctx?.context.close(); });

  // --- Popup -----------------------------------------------------------------

  test('Add on a saved page files it into the project without changing it', async () => {
    const saved = {
      id: 'saved', type: 'article-journal', title: 'Title The User Corrected',
      author: [{ family: 'Right', given: 'Ann' }], issued: { 'date-parts': [[2020]] },
      DOI: '10.1000/saved', _projectIds: ['default'], _notes: 'keep me',
    };
    await seed({ citations: [saved], projects: [{ id: 'p2', name: 'Second Project' }] });

    const page = await popupWith({
      type: 'article-journal', title: 'Scraped Title', author: [{ family: 'Wrong', given: 'Bob' }],
      issued: { 'date-parts': [[2019]] }, DOI: '10.1000/saved',
    });
    await expect(page.locator('#in-library-badge')).toBeVisible();
    await page.selectOption('#project-selector', 'p2');
    await page.locator('#btn-add-project').click();

    await expect.poll(async () => (await citations(page))[0]._projectIds).toEqual(['default', 'p2']);
    const [after] = await citations(page);
    expect(after.title).toBe('Title The User Corrected');
    expect(after.author).toEqual(saved.author);
    expect(after.issued).toEqual(saved.issued);
    expect(after._notes).toBe('keep me');
    expect(await citations(page)).toHaveLength(1);

    // Adding again to the same project asks first, and cancelling changes nothing
    await page.locator('#btn-add-project').click();
    await expect(page.locator('#ibid-dlg-confirm')).toHaveText('Add as new');
    await page.locator('#ibid-dlg-cancel').click();
    expect(await citations(page)).toHaveLength(1);
    expect((await citations(page))[0].title).toBe('Title The User Corrected');
    await page.close();
  });

  test('a different paper cited on a saved page is added as its own entry', async () => {
    const blog = {
      id: 'blog', type: 'post-weblog', title: 'My Saved Blog Post', URL: 'https://blog.example/post',
      _sourceUrl: 'https://blog.example/post', _projectIds: ['default'],
    };
    await seed({ citations: [blog] });

    const page = await popupWith({
      type: 'article-journal', title: 'The Paper The Post Discusses', author: [{ family: 'Smith' }],
      issued: { 'date-parts': [[2021]] }, URL: 'https://blog.example/post',
    });
    await page.fill('#field-doi', '10.1000/paper');
    await page.locator('#btn-add-project').click();

    await expect.poll(() => citations(page).then((c) => c.length)).toBe(2);
    const list = await citations(page);
    expect(list.find((c) => c.id === 'blog')).toEqual(blog);
    expect(list.find((c) => c.id !== 'blog').DOI).toBe('10.1000/paper');
    await page.close();
  });

  // --- Side panel ------------------------------------------------------------

  test('row buttons work once each after "Show more"', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      id: `item-${i}`, type: 'webpage', title: `Entry number ${i}`,
      _dateAdded: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), _projectIds: ['default'],
    }));
    await seed({ citations: many });
    const page = await sidePanel();
    await page.locator('#btn-show-more').click();
    await expect(page.locator('.citation-row')).toHaveCount(60);

    const first = page.locator('.citation-row').first();
    const firstTitle = await first.locator('.btn-preview-toggle > span').first().textContent();
    await first.locator('.btn-star').click();
    await expect.poll(async () => (await citations(page)).find((c) => c.title === firstTitle)?._starred).toBe(true);
    await page.waitForTimeout(500); // a second handler would toggle it back
    expect((await citations(page)).find((c) => c.title === firstTitle)._starred).toBe(true);

    const row = page.locator('.citation-row').first();
    await row.locator('.btn-preview-toggle').click();
    await expect(row.locator('.cite-preview')).toBeVisible();
    await page.close();
  });

  test('with two entries sharing an ID, delete removes the one clicked', async () => {
    await seed({
      citations: [
        { id: 'smith2020', type: 'book', title: 'First Entry With This Key', _dateAdded: '2026-01-01T00:00:00.000Z', _projectIds: ['default'] },
        { id: 'smith2020', type: 'book', title: 'Second Entry With This Key', _dateAdded: '2026-01-02T00:00:00.000Z', _projectIds: ['default'] },
      ],
    });
    const page = await sidePanel();
    await page.locator('.citation-row', { hasText: 'Second Entry' }).locator('.btn-delete').click();
    await expect(page.locator('body')).toContainText('Delete "Second Entry With This Key"?');
    await page.locator('#ibid-dlg-confirm').click();
    await expect.poll(async () => (await citations(page)).map((c) => c.title)).toEqual(['First Entry With This Key']);
    await page.close();
  });

  test('saving the edit form without changes leaves the entry exactly as it was', async () => {
    const entry = {
      id: 'who', type: 'dataset', title: 'Global Health Data',
      author: [{ literal: 'World Health Organization' }, { family: 'Doe', given: 'Jo', suffix: 'Jr.' }],
      issued: { 'date-parts': [[2020, 1], [2021, 6]] }, DOI: '10.1000/who', URL: 'https://who.example/data',
      _projectIds: ['p1', 'p2'], _dateAdded: '2026-01-01T00:00:00.000Z', futureField: { nested: true },
    };
    await seed({ citations: [entry], projects: [{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }] });
    const page = await sidePanel();

    await page.locator('.btn-edit-cite').first().click();
    await expect(page.locator('#edit-type')).toHaveValue('dataset');
    await page.locator('#edit-save').click();
    await expect(page.locator('#edit-status')).toHaveText('No changes');
    expect((await citations(page))[0]).toEqual(entry);

    // Changing one field changes only that field
    await page.waitForTimeout(900);
    await page.locator('.btn-edit-cite').first().click();
    await page.fill('#edit-title', 'Global Health Data, Revised');
    await page.locator('#edit-save').click();
    await expect.poll(async () => (await citations(page))[0].title).toBe('Global Health Data, Revised');
    const [after] = await citations(page);
    for (const key of ['type', 'author', 'issued', 'DOI', 'URL', '_projectIds', 'futureField']) {
      expect(after[key], key).toEqual(entry[key]);
    }
    await page.close();
  });

  test('merging duplicates keeps every tag, note and project', async () => {
    await seed({
      citations: [
        { id: 'a', type: 'article-journal', title: 'Same Paper Twice', DOI: '10.1000/dup', _tags: ['first-tag'], _notes: 'note one', _projectIds: ['p1'] },
        { id: 'b', type: 'article-journal', title: 'Same Paper Twice', DOI: '10.1000/dup', author: [{ family: 'Full' }], _tags: ['second-tag'], _notes: 'note two', _projectIds: ['p2'] },
      ],
      projects: [{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }],
    });
    const page = await sidePanel();
    await page.locator('#btn-find-dupes').click();
    await page.locator('.btn-merge-group').click();
    await page.locator('#ibid-dlg-confirm').click();

    await expect.poll(() => citations(page).then((c) => c.length)).toBe(1);
    const [merged] = await citations(page);
    expect(merged.author).toEqual([{ family: 'Full' }]);
    expect(merged._tags.sort()).toEqual(['first-tag', 'second-tag']);
    expect(merged._projectIds.sort()).toEqual(['p1', 'p2']);
    expect(merged._notes).toContain('note one');
    expect(merged._notes).toContain('note two');
    await page.close();
  });

  test('a citation saved while "Delete project" is asking is kept', async () => {
    await seed({
      citations: [{ id: 'in-thesis', type: 'book', title: 'Book In The Thesis', _projectIds: ['p1'] }],
      projects: [{ id: 'p1', name: 'Thesis' }],
    });
    const page = await sidePanel();
    await page.selectOption('#lib-project-filter', 'p1');
    await page.locator('#btn-project-actions').click();
    await page.locator('#btn-delete-project').click();
    await expect(page.locator('#ibid-dlg-confirm')).toBeVisible();

    // Meanwhile the popup saves a new citation
    const other = await ctx.context.newPage();
    await other.goto(ctx.optionsUrl);
    await other.evaluate(async () => {
      const { citations = [] } = await chrome.storage.local.get(['citations']);
      await chrome.storage.local.set({ citations: [...citations, { id: 'new', type: 'webpage', title: 'Saved Meanwhile' }] });
    });
    await other.close();

    await page.locator('#ibid-dlg-confirm').click();
    await expect.poll(async () => (await stored(page)).projects).toEqual([]);
    const list = await citations(page);
    expect(list.map((c) => c.id).sort()).toEqual(['in-thesis', 'new']);
    expect(list.find((c) => c.id === 'in-thesis')._projectIds).toEqual(['default']);
    await page.close();
  });

  test('an organisation author is saved as one name, not split into given and family', async () => {
    await seed({ citations: [] });
    const page = await popupWith({
      type: 'report', title: 'World Health Statistics', URL: 'https://example.org/whs',
      publisher: 'WHO Press', issued: { 'date-parts': [[2023]] },
      author: [{ literal: 'World Health Organization' }, { family: 'Doe', given: 'Jo' }],
    });
    await expect(page.locator('#field-authors')).toHaveValue('{World Health Organization}; Doe, Jo');
    await page.locator('#btn-add-project').click();
    await expect.poll(() => citations(page).then((c) => c.length)).toBe(1);
    expect((await citations(page))[0].author).toEqual([{ literal: 'World Health Organization' }, { family: 'Doe', given: 'Jo' }]);
    await page.close();
  });

  test('"Cite linked page" does not leave the loading overlay over the form', async () => {
    await seed({ citations: [] });
    const page = await popupWith({ type: 'webpage', title: 'A Linked Page', URL: 'https://example.org/linked' });
    await expect(page.locator('#progress-overlay')).toBeHidden({ timeout: 2000 });
    await page.close();
  });

  // --- Library safety --------------------------------------------------------

  test('saves from two pages at the same moment are both kept', async () => {
    await seed({ citations: [] });
    const pages = await Promise.all([0, 1].map(async () => {
      const p = await ctx.context.newPage();
      await p.goto(ctx.optionsUrl);
      return p;
    }));
    // Each page adds 10 entries as fast as it can, interleaved with the other
    await Promise.all(pages.map((p, n) => p.evaluate(async (n) => {
      await Promise.all(Array.from({ length: 10 }, (_, i) =>
        IbidUtils.updateCitations((list) => [...list, { id: `p${n}-${i}`, type: 'webpage', title: `Entry ${n}-${i}` }])));
    }, n)));
    expect(await citations(pages[0])).toHaveLength(20);
    await Promise.all(pages.map((p) => p.close()));
  });

  test('deleting several citations keeps a copy that Settings can put back', async () => {
    const original = [
      { id: 'one', type: 'book', title: 'First Book', _projectIds: ['default'] },
      { id: 'two', type: 'book', title: 'Second Book', _projectIds: ['default'] },
    ];
    await seed({ citations: original });
    const panel = await sidePanel();
    for (const box of await panel.locator('.cite-select').all()) await box.check();
    await panel.locator('#bulk-delete').click();
    await panel.locator('#ibid-dlg-confirm').click();
    await expect.poll(() => citations(panel).then((c) => c.length)).toBe(0);
    await panel.close();

    const options = await ctx.context.newPage();
    await options.goto(ctx.optionsUrl);
    const row = options.locator('#snapshot-list li', { hasText: 'Before deleting 2 citations' });
    await expect(row).toContainText('2 citations');
    await row.locator('.btn-restore-snapshot').click();
    await options.locator('#ibid-dlg-confirm').click();
    await options.locator('#ibid-dlg-ok').click();
    expect(await citations(options)).toEqual(original);
    await options.close();
  });

  test('restoring a backup keeps a copy of the library it replaces, and rejects damaged files', async () => {
    const current = [{ id: 'mine', type: 'book', title: 'Current Book', _notes: 'precious' }];
    await seed({ citations: current, floatButtonEnabled: false });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);

    async function restoreFile(contents) {
      const chooser = page.waitForEvent('filechooser');
      await page.locator('#btn-restore').click();
      await (await chooser).setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(contents)) });
    }

    // A damaged backup changes nothing
    await restoreFile({ citations: [{ id: 'x', title: 'Bad', author: 'Not a list' }] });
    await expect(page.locator('#ibid-dlg-ok')).toBeVisible();
    await expect(page.locator('body')).toContainText('not valid');
    await page.locator('#ibid-dlg-ok').click();
    expect(await citations(page)).toEqual(current);

    // A good one replaces the library and restores its settings, after keeping a copy
    await restoreFile({
      citations: [{ id: 'old', type: 'book', title: 'From Backup' }], floatButtonEnabled: true, librarySnapshots: 'ignored',
      csl_cache_nature: '<style/>', 'csl_cache_../x': '<style/>', somethingElse: 'not Ibid\'s',
    });
    await page.locator('#ibid-dlg-confirm').click();
    await page.locator('#ibid-dlg-ok').click();
    const after = await stored(page);
    expect(after.citations.map((c) => c.id)).toEqual(['old']);
    expect(after.floatButtonEnabled).toBe(true);
    // Only Ibid's own keys are restored
    expect(after.csl_cache_nature).toBe('<style/>');
    expect(after['csl_cache_../x']).toBeUndefined();
    expect(after.somethingElse).toBeUndefined();
    expect(after.librarySnapshots[0].reason).toBe('Before restoring a backup file');
    expect(after.librarySnapshots[0].citations).toEqual(current);
    await expect(page.locator('#snapshot-list')).toContainText('Before restoring a backup file');
    await page.close();
  });

  // --- Extraction ------------------------------------------------------------

  test('pages with only a byline element are read without an error', async () => {
    const page = await ctx.context.newPage();
    await page.route('http://ibid.test/**', (route) => route.fulfill({
      contentType: 'text/html',
      body: '<html><head><title>Plain page</title></head><body><h1>A Plain Article</h1><div class="author">Jane Doe</div><p>Text.</p></body></html>',
    }));
    await page.goto('http://ibid.test/article');
    // Run the shipped content scripts the way the extension injects them, with a stand-in messaging API
    await page.evaluate(() => {
      Object.defineProperty(window, 'chrome', {
        configurable: true,
        value: { runtime: { onMessage: { addListener: (fn) => { window.__ibidListener = fn; } } } },
      });
    });
    await page.addScriptTag({ path: path.join(EXTENSION_PATH, 'shared/identifiers.js') });
    await page.addScriptTag({ path: path.join(EXTENSION_PATH, 'content/extractor.js') });
    const result = await page.evaluate(() => new Promise((resolve, reject) => {
      try { window.__ibidListener({ action: 'extractMetadata' }, {}, resolve); } catch (e) { reject(e.message); }
    }));
    expect(result.metadata.title).toBeTruthy();
    expect(JSON.stringify(result.metadata.author)).toContain('Doe');
    await page.close();
  });
});
