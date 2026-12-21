// A real upgrade: the release in the stores (v0.1.0) saves a library in a browser profile,
// then this build is installed over it in the same profile, the way a store update lands.
// Every saved value must come through unchanged, and the update must leave a copy behind.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { test, expect } = require('@playwright/test');
const { launchWithExtension } = require('./helpers');
const { LEGACY_LIBRARY } = require('./legacy-library');

const ROOT = path.resolve(__dirname, '../..');
const OLD_RELEASE = path.join(ROOT, 'browser/dist/chrome/ibid-chrome-v0.1.0.zip');
const NEW_BUILD = path.join(ROOT, 'browser/chrome');

function unzip(zip, dir) {
  if (process.platform === 'win32') {
    // Windows' own tar reads zip files; a GNU tar earlier on PATH would not
    execFileSync(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', dir]);
  } else {
    execFileSync('unzip', ['-q', zip, '-d', dir]);
  }
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
let newVersion;

test.skip(!fs.existsSync(OLD_RELEASE), 'needs the v0.1.0 release zip');

test('upgrading from v0.1.0 keeps every saved value and takes a copy first', async () => {
  test.setTimeout(180000);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ibid-upgrade-'));
  const ext = path.join(work, 'extension'); // same folder both times, so the extension ID stays the same
  const profile = path.join(work, 'profile');
  fs.mkdirSync(ext);
  let ctx;
  try {
    // 1. The old release saves a library
    unzip(OLD_RELEASE, ext);
    ctx = await launchWithExtension({ extensionPath: ext, userDataDir: profile });
    let page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);
    const before = await page.evaluate(async (data) => {
      await chrome.storage.local.clear();
      await chrome.storage.local.set(data);
      return chrome.storage.local.get(null);
    }, LEGACY_LIBRARY);
    await ctx.context.close();

    // 2. This build replaces it, with a higher version, as a store update would
    fs.rmSync(ext, { recursive: true, force: true });
    fs.cpSync(NEW_BUILD, ext, { recursive: true });
    const manifestPath = path.join(ext, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    // The build's own version (a store update always has a higher one than the old release)
    if (manifest.version === '0.1.0') manifest.version = '0.1.1';
    newVersion = manifest.version;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    // Otherwise Chromium keeps running the old service worker next to the new pages
    fs.rmSync(path.join(profile, 'Default', 'Service Worker'), { recursive: true, force: true });

    ctx = await launchWithExtension({ extensionPath: ext, userDataDir: profile });
    page = await ctx.context.newPage();
    await page.goto(ctx.optionsUrl);

    // The new worker is the one running: it no longer knows the removed proxyFetch action
    const probe = await page.evaluate(() => chrome.runtime.sendMessage({ action: 'proxyFetch', url: 'about:blank' }));
    expect(probe.error).toContain('Unknown action');

    // The update left a copy of the library in the automatic backups
    // (Loaded from disk, Chromium reports this as an install rather than an update.)
    await expect.poll(async () => (await page.evaluate(() => chrome.storage.local.get(['librarySnapshots']))).librarySnapshots?.[0]?.reason)
      .toMatch(new RegExp(`^When Ibid (updated from 0\\.1\\.0 to ${esc(newVersion)}|${esc(newVersion)} started with your saved library)$`));
    // An existing user is not shown the welcome page
    expect(ctx.context.pages().some((p) => p.url().includes('onboarding/welcome.html'))).toBe(false);
    const after = await page.evaluate(() => chrome.storage.local.get(null));
    expect(after.librarySnapshots[0].citations).toEqual(before.citations);

    // Every value the old release saved is still there, unchanged
    delete after.librarySnapshots;
    expect(after).toEqual(before);

    // and the new library view shows it
    const panel = await ctx.context.newPage();
    await panel.goto(ctx.sidepanelUrl);
    await expect(panel.locator('.citation-row')).toHaveCount(before.citations.length);
    await expect(panel.locator('body')).toContainText('A Saved Journal Article');
    expect(await page.evaluate(() => chrome.storage.local.get(null).then((d) => { delete d.librarySnapshots; return d; }))).toEqual(before);
    await ctx.context.close();
  } finally {
    await ctx?.context.close().catch(() => {});
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* temp folder; the OS clears it */ }
  }
});

test('a new install with no saved library still shows the welcome page', async () => {
  const ctx = await launchWithExtension({ extensionPath: NEW_BUILD });
  try {
    await expect.poll(() => ctx.context.pages().some((p) => p.url().includes('onboarding/welcome.html'))).toBe(true);
  } finally {
    await ctx.context.close();
  }
});
