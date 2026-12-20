// Regression tests for the P3 round: theme, keyboard use of tabs, menus and modals, empty
// states, and Settings (clearing keeps a backup).
const { test, expect } = require('@playwright/test');
const { launchWithExtension } = require('./helpers');

const ITEM = {
  id: 'a', type: 'article-journal', title: 'A paper about things', author: [{ family: 'Smith', given: 'J' }],
  issued: { 'date-parts': [[2020]] }, _projectIds: ['p1'],
};

test.describe('P3 fixes', () => {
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

  test('the saved theme applies from the first paint, and an old side-panel theme is used only without a setting', async () => {
    await seed({ theme: 'dark', spTheme: 'light' });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await expect(page.locator('html')).toHaveClass(/dark/);
    // The next page opened is dark before any script reads storage
    await page.goto(ctx.optionsUrl);
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(true);
    await expect(page.locator('#opt-theme')).toHaveValue('dark');
    await page.locator('#opt-theme').selectOption('light');
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    expect(await stored(page, 'theme')).toBe('light');
    await page.close();
  });

  test('side panel tabs are tabs: selected state and arrow keys', async () => {
    await seed({ citations: [ITEM] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    const library = page.locator('[role="tab"]', { hasText: 'Library' });
    await expect(library).toHaveAttribute('aria-selected', 'true');
    await library.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.locator('[role="tab"]', { hasText: 'Import' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#tab-import')).toBeVisible();
    await expect(page.locator('[role="tab"]', { hasText: 'Import' })).toBeFocused();
    await page.close();
  });

  test('menus say when they are open and close with Escape', async () => {
    await seed({ citations: [ITEM] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    const gear = page.locator('#sp-settings-btn');
    await expect(gear).toHaveAttribute('aria-expanded', 'false');
    await gear.click();
    await expect(gear).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(page.locator('#sp-settings-dropdown')).toBeHidden();
    await expect(gear).toHaveAttribute('aria-expanded', 'false');
    await expect(gear).toBeFocused();
    await page.close();
  });

  test('the edit panel keeps focus inside and gives it back on Escape', async () => {
    await seed({ citations: [ITEM] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    const edit = page.locator('.btn-edit-cite').first();
    await edit.click();
    await expect(page.locator('#edit-panel')).toBeVisible();
    for (let i = 0; i < 25; i++) await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.querySelector('#edit-panel').contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(page.locator('#edit-panel')).toBeHidden();
    await expect(edit).toBeFocused();
    await page.close();
  });

  test('a row opens its preview with a real button that says it is expanded', async () => {
    await seed({ citations: [ITEM] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    const toggle = page.locator('button.btn-preview-toggle').first();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.cite-preview').first()).toBeVisible();
    await expect(page.locator('.citation-row').first()).toContainText('Journal Article');
    await page.close();
  });

  test('empty states offer a way forward', async () => {
    await seed({ citations: [] });
    const page = await ctx.context.newPage();
    await page.goto(ctx.sidepanelUrl);
    await page.locator('[data-empty-action="import"]').click();
    await expect(page.locator('#tab-import')).toBeVisible();

    await seed({ citations: [ITEM] });
    await page.goto(ctx.sidepanelUrl);
    await page.locator('#search').fill('nothing matches this');
    await expect(page.locator('#citation-list')).toContainText('1 citation is in your library');
    await page.locator('[data-empty-action="clear"]').click();
    await expect(page.locator('.citation-row')).toHaveCount(1);
    await page.close();
  });

  test('clearing all data keeps a backup, does not come back by itself, and can be put back', async () => {
    await seed({ citations: [ITEM], projects: [{ id: 'p1', name: 'P' }], theme: 'dark' });
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.locator('#btn-clear').click();
    await page.locator('#ibid-dlg-confirm').click();
    // The confirm dialog may still be closing: look at the message that follows it
    await expect(page.getByRole('alertdialog', { name: /All data cleared/ })).toContainText('Automatic backups');
    await page.locator('#ibid-dlg-ok').click();
    expect(await stored(page, 'citations')).toEqual([]);
    expect(await stored(page, 'theme')).toBeUndefined();
    const snapshots = await stored(page, 'librarySnapshots');
    expect(snapshots[0].citations[0].id).toBe('a');

    // Opening the side panel (which checks for a lost library) leaves it empty
    const sp = await ctx.context.newPage();
    await sp.goto(ctx.sidepanelUrl);
    await expect(sp.locator('#citation-list')).toContainText('No citations yet');
    await sp.close();

    // Delete backups leaves nothing behind
    await page.reload();
    await page.locator('#btn-delete-snapshots').click();
    await page.locator('#ibid-dlg-confirm').click();
    await expect.poll(async () => (await stored(page, 'librarySnapshots')).length).toBe(0);
    await page.close();
  });

  test('Settings lists the shortcuts and names the allowed state', async () => {
    await seed({});
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await expect(page.locator('#opt-theme')).toHaveValue('system');
    const actual = await page.evaluate(async () => (await chrome.commands.getAll()).find((c) => c.name === 'cite-page')?.shortcut || '');
    if (actual) await expect(page.locator('[data-shortcut="cite-page"]')).toContainText(actual.split('+')[0]);
    else await expect(page.locator('[data-shortcut="cite-page"]')).toHaveText(/not set/i);
    await page.close();
  });
});
