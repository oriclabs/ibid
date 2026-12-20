#!/usr/bin/env node
// Makes the store screenshots (tests/e2e/screenshots) and the help page images
// (browser/chrome/help/images) from a live article page. Run it on purpose, check the
// images, and commit them; the normal test runs never write these folders.
//   npm run screenshots
const { spawnSync } = require('child_process');

const result = spawnSync('npx', ['playwright', 'test', 'tests/e2e/ibid.spec.js', '-g', 'Phase 10'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, IBID_SCREENSHOTS: '1' },
});
process.exit(result.status ?? 1);
