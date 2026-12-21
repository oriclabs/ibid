#!/usr/bin/env node
// Checks the store listings in browser/dist/*/storelisting.txt against the stores' spam rules
// before they are pasted in or sent: the Chrome Web Store rejects a listing whose description
// repeats a keyword "more than 5 times" (its spam policy FAQ) or lists keywords, and limits
// the summary. Checked: the name, summary and description, as the store shows them.
//
// Usage: node scripts/check-listing.mjs   (exit code 1 if a listing breaks a rule)
import { STORES, readListing, readManifest, listingProblems } from './listing.mjs';

let failed = false;
for (const store of STORES) {
  const listing = readListing(store);
  const problems = listingProblems(store, listing, store === 'chrome' ? readManifest('chrome') : null);
  failed ||= problems.length > 0;
  console.log(`${problems.length ? '✗' : '✓'} ${store}: summary ${listing.summary.length} chars, description ${listing.description.length} chars`);
  for (const p of problems) console.log(`    ${p}`);
}
process.exit(failed ? 1 : 0);
