#!/usr/bin/env node
// Makes the store screenshots (tests/e2e/screenshots) and the help page images
// (browser/chrome/help/images) from a live article page, in the light theme (set
// IBID_COLOR_SCHEME=dark for a dark set). Run it on purpose, check the images, and commit
// them; the normal test runs never write these folders.
//   npm run screenshots
const { spawnSync } = require('child_process');

// "Phase.10" has no space: on Windows the arguments pass through a shell, which would split it
const result = spawnSync('npx', ['playwright', 'test', 'tests/e2e/ibid.spec.js', '--grep=Phase.10'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { IBID_COLOR_SCHEME: 'light', ...process.env, IBID_SCREENSHOTS: '1' },
});
process.exit(result.status ?? 1);
