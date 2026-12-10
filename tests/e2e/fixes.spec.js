// Checks of save, privacy, and extraction behaviour in the real extension.
const path = require('path');
const { test, expect } = require('@playwright/test');
const { launchWithExtension, EXTENSION_PATH } = require('./helpers');

const LOOKUP_HOSTS = /openalex\.org|crossref\.org|openlibrary\.org|googleapis\.com|ncbi\.nlm\.nih\.gov|wikipedia\.org/;

test.describe('Saving, privacy, and extraction', () => {
  let ctx;

  const setStorage = (page, data) => page.evaluate(async (d) => {
    await chrome.storage.local.clear();
    await chrome.storage.local.set(d);
  }, data);
  const citations = async (page) => (await page.evaluate(() => chrome.storage.local.get(['citations']))).citations || [];

  /** Opens the popup as if "Cite linked page" had just found this metadata. */
  async function popupWith(metadata) {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate((m) => chrome.storage.session.set({ ibid_link_cite: m }), metadata);
    await page.goto(ctx.popupUrl);
    await expect(page.locator('#field-title')).toHaveValue(metadata.title);
    return page;
  }

  test.beforeAll(async () => {
    ctx = await launchWithExtension();
    // Keep these tests off the network: lookups simply find nothing.
    await ctx.context.route(LOOKUP_HOSTS, (route) => route.fulfill({ status: 404, body: '{}' }));
  });
  test.afterAll(async () => { await ctx?.context.close(); });

  test('Add keeps details the form has no field for', async () => {
    const setup = await ctx.context.newPage();
    await setup.goto(ctx.optionsUrl);
    await setStorage(setup, {});
    await setup.close();

    const page = await popupWith({
      type: 'book', title: 'A Book With Extra Details', author: [{ family: 'Doe', given: 'Jo' }],
      issued: { 'date-parts': [[2020]] }, publisher: 'Acme', ISBN: '9780306406157',
      abstract: 'An abstract', ISSN: '1234-5678', edition: '2', language: 'en',
      editor: [{ family: 'Ed', given: 'Ann' }], accessed: { 'date-parts': [[2026, 1, 2]] },
      _internalFlag: true,
    });
    await page.locator('#btn-add-project').click();
    await expect.poll(() => citations(page).then((c) => c.length)).toBe(1);

    const [saved] = await citations(page);
    expect(saved.ISBN).toBe('9780306406157');
    expect(saved.URL).toBeUndefined();
    expect(saved.abstract).toBe('An abstract');
    expect(saved.ISSN).toBe('1234-5678');
    expect(saved.editor[0].family).toBe('Ed');
    expect(saved.accessed['date-parts'][0]).toEqual([2026, 1, 2]);
    expect(saved._internalFlag).toBeUndefined();

    // The preview comes from the engine, not the fallback, and has real italics
    await expect(page.locator('#citation-preview i')).toHaveText(/A Book With Extra Details/);
    await page.close();
  });

  test('an ISBN typed into the identifier field is saved as an ISBN', async () => {
    const page = await popupWith({ type: 'book', title: 'Another Book Typed By Hand', author: [{ family: 'Roe' }], issued: { 'date-parts': [[2019]] } });
    await page.fill('#field-doi', '978-0-13-468599-1');
    await page.locator('#btn-add-project').click();
    await expect.poll(() => citations(page).then((c) => c.length)).toBe(2);
    const saved = (await citations(page)).find((c) => c.title === 'Another Book Typed By Hand');
    expect(saved.ISBN).toBe('978-0-13-468599-1');
    expect(saved.URL).toBeUndefined();
    await page.close();
  });

  test('Update only changes what the form holds', async () => {
    const original = {
      id: 'existing', type: 'article-journal', title: 'Old Title', author: [{ family: 'Smith', given: 'Jane' }],
      issued: { 'date-parts': [[2021]] }, 'container-title': 'J Tests', DOI: '10.1000/keep',
      URL: 'https://publisher.example/article', abstract: 'Keep this abstract', ISSN: '1111-2222', _dateAdded: '2026-01-01',
      _tags: ['keep'], _notes: 'my notes', _quotes: [{ text: 'q', timestamp: 1 }], _starred: true,
      _projectIds: ['other-project'], someFutureField: 42,
    };
    const setup = await ctx.context.newPage();
    await setup.goto(ctx.optionsUrl);
    await setStorage(setup, { citations: [original] });
    await setup.close();

    const page = await popupWith({ type: 'article-journal', title: 'New Title', DOI: '10.1000/keep' });
    await expect(page.locator('#in-library-badge')).toBeVisible();
    await page.locator('#btn-update-existing').click();
    // The form has no author or date, so the app asks first. Saving must still keep the saved ones.
    await page.locator('#ibid-dlg-confirm').click();
    // Then it says which saved details the update replaces
    const update = page.locator('#ibid-dlg-confirm', { hasText: 'Update' });
    await expect(page.locator('body')).toContainText('These saved details will be replaced with the ones shown here: Title');
    await update.click();
    await expect.poll(async () => (await citations(page))[0].title).toBe('New Title');

    const [saved] = await citations(page);
    for (const key of ['id', 'author', 'issued', 'container-title', 'DOI', 'URL', 'abstract', 'ISSN', '_dateAdded', '_notes', '_quotes', '_starred', 'someFutureField']) {
      expect(saved[key], key).toEqual(original[key]);
    }
    expect(saved._tags).toEqual(['keep']);
    expect(saved._projectIds).toContain('other-project');
    await page.close();
  });

  test('URLs are not sent to Citoid without permission', async () => {
    const page = await ctx.context.newPage();
    const sent = [];
    ctx.context.on('request', (r) => { if (r.url().includes('wikipedia.org')) sent.push(r.url()); });
    await page.goto(ctx.optionsUrl);

    const granted = await page.evaluate(() => chrome.permissions.contains({ origins: ['https://en.wikipedia.org/*'] }));
    expect(granted).toBe(false);

    const res = await page.evaluate(() => chrome.runtime.sendMessage({ action: 'resolve', identifier: 'https://private-notes.org/page?token=abc123' }));
    expect(res.error).toContain('Scholarly API access');
    expect(sent).toEqual([]);
    await page.close();
  });

  test('automatic title search needs a near-exact match', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await ctx.context.route(/api\.openalex\.org\/works\?search/, (route) => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ results: [{ title: 'Climate change impacts on global marine biodiversity patterns', type: 'article', authorships: [{ raw_author_name: 'Wrong Author' }] }] }),
    }));
    const search = (strict) => page.evaluate((s) => chrome.runtime.sendMessage({ action: 'resolveByTitle', title: 'Climate change news and marine biodiversity patterns today', strict: s }), strict);
    expect((await search(true)).resolved).toBeUndefined();
    await ctx.context.unroute(/api\.openalex\.org\/works\?search/);
    await page.close();
  });

  test('extractor reads the full DOI, slash dates, and articles later in a JSON-LD graph', async () => {
    const page = await ctx.context.newPage();
    await page.route('https://fixture.example/article', (route) => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><head><title>Fixture</title>
        <script type="application/ld+json">${JSON.stringify({ '@graph': [
          { '@type': 'Organization', name: 'Some Org' },
          { '@type': ['Article'], headline: 'Graph Article Title', sameAs: ['https://x.example', 'https://doi.org/10.1234/abc.def-5'],
            author: [{ '@type': 'Person', name: 'Ada Lovelace' }] },
        ] })}</script>
        <script type="application/ld+json">${JSON.stringify({ '@type': 'Article', headline: 'Graph Article Title', author: [{ name: 'Ada Lovelace' }] })}</script>
        <meta name="citation_publication_date" content="2024/11/06">
        </head><body><p>Body</p></body></html>`,
    }));
    await page.goto('https://fixture.example/article');
    await page.evaluate(() => {
      window.chrome = { runtime: { onMessage: { addListener: (fn) => { window.__listener = fn; } } } };
    });
    await page.addScriptTag({ path: path.join(EXTENSION_PATH, 'shared/identifiers.js') });
    await page.addScriptTag({ path: path.join(EXTENSION_PATH, 'content/extractor.js') });
    const meta = await page.evaluate(() => new Promise((resolve) => {
      window.__listener({ action: 'extractMetadata' }, {}, (r) => resolve(r.metadata));
    }));
    expect(meta.title).toBe('Graph Article Title');
    expect(meta.DOI).toBe('10.1234/abc.def-5');
    expect(meta.issued['date-parts'][0]).toEqual([2024, 11, 6]);
    expect(meta.author.length).toBe(1);
    await page.close();
  });

  test('extractor follows @id references and prefers the article node over the page', async () => {
    const page = await ctx.context.newPage();
    await page.route('https://fixture.example/yoast', (route) => route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="en"><head><title>Site | Page</title>
        <script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@graph': [
          { '@type': 'WebPage', '@id': 'https://fixture.example/yoast#page', name: 'Site | Page', isPartOf: { '@id': '#site' } },
          { '@type': 'WebSite', '@id': '#site', name: 'The Site' },
          { '@type': 'ScholarlyArticle', '@id': '#art', headline: 'The Real Title', isPartOf: { '@id': '#issue' },
            author: [{ '@id': '#p1' }, { '@id': '#org' }], datePublished: '2023-05-02' },
          { '@type': 'PublicationIssue', '@id': '#issue', issueNumber: 4, isPartOf: { '@id': '#vol' } },
          { '@type': 'PublicationVolume', '@id': '#vol', volumeNumber: '12', isPartOf: { '@id': '#journal' } },
          { '@type': 'Periodical', '@id': '#journal', name: 'Journal of Fixtures' },
          { '@type': 'Person', '@id': '#p1', givenName: 'Grace', familyName: 'Hopper' },
          { '@type': 'Organization', '@id': '#org', name: 'Fixture Consortium' },
        ] })}</script>
        </head><body><p>Body</p></body></html>`,
    }));
    await page.goto('https://fixture.example/yoast');
    await page.evaluate(() => {
      window.chrome = { runtime: { onMessage: { addListener: (fn) => { window.__listener = fn; } } } };
    });
    await page.addScriptTag({ path: path.join(EXTENSION_PATH, 'shared/identifiers.js') });
    await page.addScriptTag({ path: path.join(EXTENSION_PATH, 'content/extractor.js') });
    const meta = await page.evaluate(() => new Promise((resolve) => {
      window.__listener({ action: 'extractMetadata' }, {}, (r) => resolve(r.metadata));
    }));
    expect(meta.title).toBe('The Real Title');
    expect(meta.author).toEqual([{ given: 'Grace', family: 'Hopper' }, { literal: 'Fixture Consortium' }]);
    expect(meta['container-title']).toBe('Journal of Fixtures');
    expect(meta.volume).toBe('12');
    expect(meta.issue).toBe('4');
    expect(meta.type).toBe('article-journal');
    await page.close();
  });

  test('bulk import stops waiting when nothing resolves', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.evaluate(() => chrome.storage.session.set({ ibid_bulk_import: JSON.stringify({ _loading: true, count: 2, startedAt: Date.now(), pending: [] }) }));
    await expect(page.locator('#import-status')).toContainText('Resolving 2');
    await page.evaluate(() => chrome.storage.session.remove(['ibid_bulk_import']));
    await expect(page.locator('#import-status')).toContainText('could be resolved');
    await page.close();
  });

  test('a loading signal left behind by a stopped worker is cleared', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate(() => chrome.storage.session.set({ ibid_bulk_import: JSON.stringify({ _loading: true, count: 2, startedAt: Date.now() - 3600000, pending: [] }) }));
    await page.goto(ctx.sidepanelUrl);
    await expect.poll(() => page.evaluate(async () => (await chrome.storage.session.get(['ibid_bulk_import'])).ibid_bulk_import)).toBeUndefined();
    await page.close();
  });

  test('the saved theme applies to the settings page', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate(() => chrome.storage.local.set({ theme: 'dark' }));
    await page.reload();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await page.close();
  });

  test('the extension is not detectable through web-accessible files', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.popupUrl);
    const manifest = await page.evaluate(() => chrome.runtime.getManifest());
    expect(manifest.web_accessible_resources).toBeUndefined();
    expect(manifest.permissions).toContain('unlimitedStorage');
    await page.close();
  });
});
