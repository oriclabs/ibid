// Run all extension JS tests
// Usage: node tests/extension/run-all.js

console.log('\n\x1b[1mIbid — Extension JS Tests\x1b[0m');
console.log('='.repeat(40));

const extractor = require('./test-extractor');
require('./test-popup-logic');
const resolver = require('./test-resolver');
require('./test-validation');
require('./test-fallback-parsers');
require('./test-phase4');
const itemUtils = require('./test-item-utils');

const { summary } = require('./test-runner');
// Some tests are async; run them one file at a time (they swap globals), then report
(async () => {
  await itemUtils.asyncDone;
  await extractor.runAsync();
  await resolver.runAsync();
})().then(summary, (err) => { console.error(err); process.exit(1); });
