// Build script: assembles an unpacked Chrome extension for local testing.
// Output goes to its own folder: browser/dist/chrome/ holds the tracked store package.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'browser', 'dist', 'chrome-unpacked');
const CHROME = path.join(ROOT, 'browser', 'chrome');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

// Clean dist
if (fs.existsSync(DIST)) {
  fs.rmSync(DIST, { recursive: true });
}

// Copy chrome extension files
copyDir(CHROME, DIST);

console.log(`[build] Chrome extension assembled in ${DIST}`);
console.log(`[build] Files:`);
let fileCount = 0;
function countFiles(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) countFiles(path.join(dir, entry.name));
    else fileCount++;
  }
}
countFiles(DIST);
console.log(`[build] ${fileCount} files total`);
