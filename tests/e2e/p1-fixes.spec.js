// Regression tests for the second round of 0.2.0 fixes: style lists, citation-only styles,
// shortcuts shown in help, omnibox search hand-off, dates, tags, import and the popup's
// "n.d." and Add button.
const { test, expect } = require('@playwright/test');
const { launchWithExtension } = require('./helpers');

const LOOKUP_HOSTS = /openalex\.org|crossref\.org|openlibrary\.org|googleapis\.com|ncbi\.nlm\.nih\.gov|wikipedia\.org/;

const WATSON = {
  id: 'watson', type: 'article-journal', title: 'Molecular structure of nucleic acids',
  author: [{ family: 'Watson', given: 'J. D.' }, { family: 'Crick', given: 'F. H. C.' }],
  'container-title': 'Nature', volume: '171', issue: '4356', page: '737-738',
  issued: { 'date-parts': [[1953, 4, 25]] }, DOI: '10.1038/171737a0', _projectIds: ['default'],
};
const MULLER = {
  id: 'muller', type: 'book', title: 'Über die Natur der Dinge', author: [{ family: 'Müller', given: 'Anna' }],
  issued: { 'date-parts': [[2010]] }, _projectIds: ['default'], _tags: ['thesis'],
};

test.describe('0.2.0 fixes, second round', () => {
  let ctx;

  async function seed(data) {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate(async (d) => { await chrome.storage.local.clear(); await chrome.storage.local.set(d); }, data);
    await page.close();
  }
  const stored = (page, key) => page.evaluate((k) => chrome.storage.local.get(k).then((r) => r[k]), key);

  test.beforeAll(async () => {
    ctx = await launchWithExtension();
    await ctx.context.route(LOOKUP_HOSTS, (route) => route.fulfill({ status: 404, body: '{}' }));
  });
  test.afterAll(async () => { await ctx?.context.close(); });

  test('a style saved under an old ID shows as its current style everywhere', async () => {
    await seed({ citations: [WATSON], defaultStyle: 'apa7' });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await expect(page.locator('#opt-style')).toHaveValue('apa');
    expect(await page.locator('#opt-style option').count()).toBeGreaterThan(60);
    await page.goto(ctx.sidepanelUrl);
    await expect(page.locator('#export-style')).toHaveValue('apa');
    await page.close();
  });

  test('a citation-only style says it has no reference-list entry', async () => {
    await seed({ citations: [], defaultStyle: 'bluebook-inline' });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate((m) => chrome.storage.session.set({ ibid_link_cite: m }), { ...WATSON, id: undefined, _projectIds: undefined });
    await page.goto(ctx.popupUrl);
    await expect(page.locator('#citation-preview')).toContainText('no reference-list entry', { timeout: 20000 });
    await page.close();
  });

  test('help shows the shortcuts the browser actually has', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl.replace('options/options.html', 'help/help.html'));
    // Test browsers may leave the suggested key unassigned: the page must say what is set
    const actual = await page.evaluate(async () => (await chrome.commands.getAll()).find((c) => c.name === 'cite-page')?.shortcut || '');
    const shortcut = page.locator('[data-shortcut="cite-page"]').first();
    if (actual) await expect(shortcut).toContainText(actual.split('+')[0]);
    else await expect(shortcut).toHaveText(/not set/i);
    await page.close();
  });

  test('an omnibox search opens the library with that search', async () => {
    await seed({ citations: [WATSON, MULLER] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate(() => chrome.storage.session.set({ ibid_library_search: { query: 'nucleic', at: Date.now() } }));
    await page.goto(ctx.sidepanelUrl);
    await expect(page.locator('#search')).toHaveValue('nucleic');
    await expect(page.locator('.citation-row')).toHaveCount(1);
    await page.close();
  });

  test('library search ignores accents and matches every word', async () => {
    await seed({ citations: [WATSON, MULLER] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await expect(page.locator('.citation-row')).toHaveCount(2);
    await page.locator('#search').fill('muller uber');
    await expect(page.locator('.citation-row')).toHaveCount(1);
    await expect(page.locator('.citation-row')).toContainText('Natur');
    await page.locator('#search').fill('watson nature');
    await expect(page.locator('.citation-row')).toHaveCount(1);
    await page.locator('#search').fill('watson uber');
    await expect(page.locator('.citation-row')).toHaveCount(0);
    await page.close();
  });

  test('deleting a tag asks first, takes it off citations and keeps a backup', async () => {
    await seed({ citations: [WATSON, MULLER], tags: [{ id: 't1', name: 'thesis', color: '#f00' }] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#btn-manage-tags').click();
    await page.locator('.btn-delete-tag').click();
    await expect(page.locator('[role="alertdialog"]')).toContainText('1 citation');
    await page.locator('#ibid-dlg-cancel').click();
    expect((await stored(page, 'tags')).length).toBe(1);

    await page.locator('.btn-delete-tag').click();
    await page.locator('#ibid-dlg-confirm').click();
    await expect.poll(async () => (await stored(page, 'tags')).length).toBe(0);
    const saved = await stored(page, 'citations');
    expect(saved.find((c) => c.id === 'muller')._tags).toEqual([]);
    expect(saved.length).toBe(2);
    const snapshots = await stored(page, 'librarySnapshots');
    expect(JSON.stringify(snapshots)).toContain('thesis');
    await page.close();
  });

  test('renaming a tag renames it on its citations', async () => {
    await seed({ citations: [WATSON, MULLER], tags: [{ id: 't1', name: 'thesis', color: '#ff0000' }] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#btn-manage-tags').click();
    await page.locator('.btn-rename-tag').click();
    await page.locator('#ibid-dlg-input').fill('chapter 2');
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await stored(page, 'tags'))[0].name).toBe('chapter 2');
    const saved = await stored(page, 'citations');
    expect(saved.find((c) => c.id === 'muller')._tags).toEqual(['chapter 2']);
    await page.close();
  });

  test('files dropped together are previewed together', async () => {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('[data-tab="import"]').click();
    await page.locator('#file-input').setInputFiles([
      { name: 'a.bib', mimeType: 'text/plain', buffer: Buffer.from('@article{a, title={First paper}, author={Smith, J}, year={2020}}') },
      { name: 'b.bib', mimeType: 'text/plain', buffer: Buffer.from('@book{b, title={Second book}, author={Jones, K}, year={2019}}') },
    ]);
    await expect(page.locator('#preview-count')).toHaveText('2');
    await expect(page.locator('#preview-list')).toContainText('First paper');
    await expect(page.locator('#preview-list')).toContainText('Second book');
    await page.close();
  });

  test('a day the month does not have is left out, and words are kept as a date', async () => {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate((m) => chrome.storage.session.set({ ibid_link_cite: m }), { ...WATSON, id: undefined, _projectIds: undefined });
    await page.goto(ctx.popupUrl);
    await expect(page.locator('#citation-preview')).toContainText('Molecular structure', { timeout: 20000 });

    await page.locator('#field-date').fill('2024-02-31');
    await expect(page.locator('#date-hint')).toContainText('29 days');
    await page.locator('#field-date').fill('Spring 2024');
    await expect(page.locator('#citation-preview')).toContainText('2024');
    await expect(page.locator('#citation-preview')).not.toContainText('n.d.');
    await page.close();
  });

  test('n.d. is turned off by a new page, and the Add button keeps its icon after a flash', async () => {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate((m) => chrome.storage.session.set({ ibid_link_cite: m }), { ...WATSON, id: undefined, _projectIds: undefined });
    await page.goto(ctx.popupUrl);
    await expect(page.locator('#citation-preview')).toContainText('Molecular structure', { timeout: 20000 });

    await page.locator('#btn-no-date').click();
    await expect(page.locator('#field-date')).toBeDisabled();
    await expect(page.locator('#btn-no-date')).toHaveAttribute('aria-pressed', 'true');

    await page.locator('#btn-add-project').click();
    await expect(page.locator('#add-label')).toHaveText(/Added|Updated/);
    await expect(page.locator('#btn-add-project svg')).toHaveCount(1);
    await expect(page.locator('#add-label')).toHaveText('Add', { timeout: 5000 });
    await expect(page.locator('#btn-add-project svg')).toHaveCount(1);
    const saved = await stored(page, 'citations');
    expect(saved[0].issued).toBeUndefined();

    // Opening Ibid on another page starts with the date field usable again
    await page.evaluate((m) => chrome.storage.session.set({ ibid_link_cite: m }), { ...WATSON, id: undefined, _projectIds: undefined, title: 'Another' });
    await page.reload();
    await expect(page.locator('#citation-preview')).toContainText('Another', { timeout: 20000 });
    await expect(page.locator('#field-date')).toBeEnabled();
    await page.close();
  });

  // The popup's check itself (tryAutoEnhance returns early) can't be driven here: the popup
  // only reads a page after a real toolbar click grants activeTab.
  test('automatic lookups can be turned off in Settings, and are on by default', async () => {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await expect(page.locator('#opt-autolookup')).toBeChecked();
    await page.locator('#opt-autolookup').uncheck();
    await expect.poll(() => stored(page, 'autoLookup')).toBe(false);
    await page.reload();
    await expect(page.locator('#opt-autolookup')).not.toBeChecked();
    await page.close();
  });
});
