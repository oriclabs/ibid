// Run all extension JS tests
// Usage: node tests/extension/run-all.js

console.log('\n\x1b[1mIbid — Extension JS Tests\x1b[0m');
console.log('='.repeat(40));

require('./test-extractor');
require('./test-popup-logic');
require('./test-resolver');
require('./test-validation');
require('./test-fallback-parsers');
require('./test-phase4');
const itemUtils = require('./test-item-utils');

const { summary } = require('./test-runner');
// Some tests are async; wait for them before reporting
Promise.resolve(itemUtils.asyncDone).then(summary);
