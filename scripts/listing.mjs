// Reads the store listings in browser/dist/<store>/storelisting.txt, and checks them against
// the stores' spam rules. Used by check-listing.mjs and update-amo-listing.mjs.
//
// A listing file is notes for a person plus the fields to paste in. The public text is:
//   Name: <name>                      (or the name on the next line)
//   Summary ... / Short description:  the next non-empty line
//   Description:                      every line up to "[end of description]"
// and, for Firefox, "Homepage:", "Support email:", "Support site:" and "Tags:" lines.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const STORES = ['chrome', 'edge', 'firefox'];
// The Chrome Web Store's spam FAQ calls a keyword repeated more than 5 times unnatural
export const MAX_REPEATS = 5;
export const SUMMARY_LIMITS = { chrome: 132, edge: 250, firefox: 250 };
export const END_OF_DESCRIPTION = '[end of description]';

// Everyday words, which aren't keywords
const COMMON = new Set(`the and for you your with from that this what are can any all one
other into its own not via was has have too but per only then them they their there when
which while each also more most some just than out off our ours who how use used will
before after about where within without such over under very been being`.split(/\s+/));

export function listingPath(store) {
  return join(ROOT, 'browser/dist', store, 'storelisting.txt');
}

export function readListing(store) {
  return parseListing(readFileSync(listingPath(store), 'utf8'));
}

export function parseListing(text) {
  const lines = text.split(/\r?\n/);
  const at = (re) => lines.findIndex((l) => re.test(l));
  const nextFilled = (i) => (lines.slice(i + 1).find((l) => l.trim()) ?? '').trim();
  const valueOf = (re) => {
    const i = at(re);
    if (i < 0) return '';
    const rest = lines[i].replace(/^[^:]*:/, '').trim();
    return rest || nextFilled(i);
  };
  const di = at(/^Description:\s*$/);
  let description = '';
  if (di >= 0) {
    const end = lines.findIndex((l, i) => i > di && l.trim() === END_OF_DESCRIPTION);
    description = (end < 0 ? [] : lines.slice(di + 1, end)).join('\n').trim();
  }
  const tags = valueOf(/^Tags\b/);
  return {
    name: valueOf(/^Name\b/).replace(/\s*\(.*\)\s*$/, ''),
    summary: valueOf(/^(Summary|Short description)\b/),
    description,
    homepage: valueOf(/^Homepage:/),
    supportEmail: valueOf(/^Support email:/),
    supportUrl: valueOf(/^Support site:/),
    tags: tags ? tags.split(',').map((t) => t.trim()).filter(Boolean) : [],
  };
}

/** Words used more than MAX_REPEATS times (addresses and email addresses aren't words). */
export function repeatedWords(text) {
  const counts = new Map();
  const words = text.replace(/\bhttps?:\/\/\S+|\S+@\S+/g, ' ').toLowerCase().match(/[a-z][a-z0-9+#-]*[a-z0-9+#]/g) || [];
  for (const raw of words) {
    const word = raw.replace(/s$/, '').replace(/(?<=[a-z])ie$/, 'y'); // citations → citation, entries → entry
    if (word.length < 3 || COMMON.has(word)) continue;
    counts.set(word, (counts.get(word) || 0) + 1);
  }
  return [...counts].filter(([, n]) => n > MAX_REPEATS).sort((a, b) => b[1] - a[1]);
}

/** What breaks the stores' rules in a listing, as sentences (empty when it is fine). */
export function listingProblems(store, listing, manifest = null) {
  const { name, summary, description } = listing;
  const problems = [];
  if (!summary) problems.push('no summary found');
  if (summary.length > SUMMARY_LIMITS[store]) problems.push(`summary is ${summary.length} characters, the limit is ${SUMMARY_LIMITS[store]}`);
  if (!description) problems.push(`no description found (it ends at a line "${END_OF_DESCRIPTION}")`);
  if (store === 'edge' && description.length < 250) problems.push('Edge needs a description of 250 characters or more');
  for (const [word, n] of repeatedWords(`${name}\n${summary}\n${description}`)) {
    problems.push(`"${word}" appears ${n} times (at most ${MAX_REPEATS})`);
  }
  if (store === 'chrome' && manifest && manifest.description !== summary) {
    problems.push('the summary differs from the manifest "description", which Chrome shows instead');
  }
  return problems;
}

export function readManifest(store = 'chrome') {
  return JSON.parse(readFileSync(join(ROOT, 'browser', store === 'firefox' ? 'firefox' : 'chrome', 'manifest.json'), 'utf8'));
}
