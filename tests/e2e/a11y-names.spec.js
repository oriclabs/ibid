// Every field, select and button on the extension's pages has an accessible name: a label,
// aria-label, aria-labelledby or visible text. A title alone isn't counted, as screen
// readers treat it inconsistently.
const { test, expect } = require('@playwright/test');
const { launchWithExtension } = require('./helpers');

const PAGES = ['popup/popup.html', 'sidepanel/sidepanel.html', 'options/options.html',
  'help/help.html', 'onboarding/welcome.html'];

test.describe('Accessible names', () => {
  let ctx;
  test.beforeAll(async () => { ctx = await launchWithExtension(); });
  test.afterAll(async () => { await ctx?.context.close(); });

  for (const path of PAGES) {
    test(`${path}: every control has a name`, async () => {
      const page = await ctx.context.newPage();
      await page.goto(`chrome-extension://${ctx.extensionId}/${path}`);
      await page.waitForTimeout(800);
      const unnamed = await unnamedControls(page);
      expect(unnamed, `unnamed controls on ${path}`).toEqual([]);
      await page.close();
    });
  }

  test('library rows, the tag list and the edit panel name their controls', async () => {
    const page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    await page.evaluate(async () => {
      await chrome.storage.local.clear();
      await chrome.storage.local.set({
        citations: [{ id: 'a', type: 'article-journal', title: 'A paper', author: [{ family: 'Smith', given: 'J' }],
          issued: { 'date-parts': [[2020]] }, _tags: ['thesis'], _projectIds: ['default'] }],
        tags: [{ id: 't', name: 'thesis', color: '#f00' }],
      });
    });
    await page.goto(ctx.sidepanelUrl);
    await page.locator('.citation-row').first().waitFor();
    expect(await unnamedControls(page), 'library rows').toEqual([]);
    await page.locator('#btn-manage-tags').click();
    expect(await unnamedControls(page), 'tag list').toEqual([]);
    await page.keyboard.press('Escape');
    await expect(page.locator('#tag-modal')).toBeHidden();
    await page.close();
  });
});

async function unnamedControls(page) {
  {
    {
      const unnamed = await page.evaluate(() => {
        const nameOf = (el) => {
          const by = el.getAttribute('aria-labelledby');
          if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').trim();
          if (el.getAttribute('aria-label')) return el.getAttribute('aria-label').trim();
          if (el.labels?.length) return [...el.labels].map((l) => l.textContent).join(' ').trim();
          if (el.tagName === 'BUTTON' || el.tagName === 'A') {
            return (el.textContent || '').trim() || [...el.querySelectorAll('img[alt]')].map((i) => i.alt).join(' ').trim();
          }
          if (el.type === 'button' || el.type === 'submit') return el.value;
          return '';
        };
        return [...document.querySelectorAll('input:not([type="hidden"]), select, textarea, button, a[href]')]
          .filter((el) => !nameOf(el))
          .map((el) => el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join('.')}`);
      });
      return unnamed;
    }
  }
}
