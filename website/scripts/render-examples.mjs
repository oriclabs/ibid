// Renders the homepage's example citations with Ibid's own engine (the WebAssembly build
// the extension ships), so every example on the site is real output, not typed by hand.
// Run after `npm run wasm:build` in the repository root; the result is committed.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.resolve(here, '../../browser/chrome');
const { default: init, IbidEngine } = await import(new URL(`file:///${ext.replace(/\\/g, '/')}/wasm/ibid_core.js`));
await init({ module_or_path: readFileSync(path.join(ext, 'wasm/ibid_core_bg.wasm')) });

// A real paper, with its published metadata
const item = {
  id: 'watson1953', type: 'article-journal',
  title: 'Molecular Structure of Nucleic Acids: A Structure for Deoxyribose Nucleic Acid',
  author: [{ family: 'Watson', given: 'J. D.' }, { family: 'Crick', given: 'F. H. C.' }],
  'container-title': 'Nature', volume: '171', issue: '4356', page: '737-738',
  issued: { 'date-parts': [[1953, 4, 25]] }, DOI: '10.1038/171737a0',
};

const STYLES = [
  ['apa', 'APA 7th'],
  ['modern-language-association', 'MLA 9th'],
  ['chicago-author-date', 'Chicago'],
  ['harvard-cite-them-right', 'Harvard'],
  ['ieee', 'IEEE'],
  ['vancouver', 'Vancouver'],
  ['nature', 'Nature'],
];

const examples = [];
for (const [file, label] of STYLES) {
  const engine = new IbidEngine();
  engine.loadStyle(readFileSync(path.join(ext, 'styles/csl', `${file}.csl`), 'utf8'));
  engine.setFormat('html');
  const both = JSON.parse(engine.renderBoth(JSON.stringify(item)));
  examples.push({ id: file, label, html: both.bibliographyHtml, text: both.bibliography, intext: both.intext });
}
const out = path.resolve(here, '../src/data/examples.json');
writeFileSync(out, JSON.stringify({ item, examples }, null, 2) + '\n');
console.log(`Wrote ${examples.length} examples to ${path.relative(process.cwd(), out)}`);
for (const e of examples) console.log(`  ${e.label}: ${e.intext}  |  ${e.html}`);
