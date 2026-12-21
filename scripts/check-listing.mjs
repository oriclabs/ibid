#!/usr/bin/env node
// Checks the store listings in browser/dist/*/storelisting.txt against the stores' spam rules
// before they are pasted in: the Chrome Web Store rejects a listing whose description repeats a
// keyword "more than 5 times" (its spam policy FAQ) or lists keywords, and limits the summary.
//
// Checked text: the name, the summary / short description and the description, as the store
// shows them. The submission notes, permission answers and reviewer notes are not public text.
//
// Usage: node scripts/check-listing.mjs   (exit code 1 if a listing breaks a rule)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_REPEATS = 5;
const LIMITS = { chrome: 132, edge: 250, firefox: 250 }; // summary / short description
// Everyday words, which aren't keywords
const COMMON = new Set(`the and for you your with from that this what are can any all one
other into its own not via was has have too but per only then them they their there when
which while each also more most some just than out off our ours who how use used will
before after about where within without such over under very been being`.split(/\s+/));

function publicText(listing) {
  const lines = listing.split(/\r?\n/);
  const at = (re) => lines.findIndex((l) => re.test(l));
  const nextFilled = (i) => lines.slice(i + 1).find((l) => l.trim()) ?? '';
  const name = (() => { const i = at(/^Name\b/); return i < 0 ? '' : lines[i].includes(':') && lines[i].split(':')[1].trim() ? lines[i].split(':').slice(1).join(':').trim() : nextFilled(i).trim(); })();
  const si = at(/^(Summary|Short description)\b/);
  const summary = si < 0 ? '' : nextFilled(si).trim();
  const di = at(/^Description:\s*$/);
  const description = [];
  if (di >= 0) {
    for (const line of lines.slice(di + 1)) {
      if (/^Privacy policy:/.test(line)) break; // the links that close the description
      description.push(line);
    }
  }
  return { name, summary, description: description.join('\n').trim() };
}

function repeats(text) {
  const counts = new Map();
  for (const raw of text.toLowerCase().match(/[a-z][a-z0-9+#-]*[a-z0-9+#]/g) || []) {
    const word = raw.replace(/s$/, '').replace(/(?<=[a-z])ie$/, 'y'); // citations → citation, entries → entry
    if (word.length < 3 || COMMON.has(word)) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return [...counts].filter(([, n]) => n > MAX_REPEATS).sort((a, b) => b[1] - a[1]);
}

let failed = false;
for (const store of Object.keys(LIMITS)) {
  const file = join(root, 'browser/dist', store, 'storelisting.txt');
  const { name, summary, description } = publicText(readFileSync(file, 'utf8'));
  const problems = [];
  if (!summary) problems.push('no summary found');
  if (summary.length > LIMITS[store]) problems.push(`summary is ${summary.length} characters, the limit is ${LIMITS[store]}`);
  if (!description) problems.push('no description found');
  if (store === 'edge' && description.length < 250) problems.push('Edge needs a description of 250 characters or more');
  for (const [word, n] of repeats(`${name}\n${summary}\n${description}`)) problems.push(`"${word}" appears ${n} times (at most ${MAX_REPEATS})`);
  if (store === 'chrome') {
    const manifest = JSON.parse(readFileSync(join(root, 'browser/chrome/manifest.json'), 'utf8'));
    if (manifest.description !== summary) problems.push('the summary differs from the manifest "description", which Chrome shows instead');
  }
  failed ||= problems.length > 0;
  console.log(`${problems.length ? '✗' : '✓'} ${store}: summary ${summary.length} chars, description ${description.length} chars`);
  for (const p of problems) console.log(`    ${p}`);
}
process.exit(failed ? 1 : 0);
