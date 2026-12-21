// Test: Identifier detection and format auto-detection logic
// (Tests the pattern matching — not actual API calls)

const { describe, it, assert, assertEqual } = require('./test-runner');

// =============================================================================
// Replicate identifier detection from resolver.js
// =============================================================================

function detectIdentifierType(input) {
  input = (input || '').trim();
  if (!input) return null;

  if (input.match(/^10\.\d{4,}/) || input.match(/doi\.org\/10\./i)) return 'doi';
  if (input.match(/^pmid:\s*\d+$/i) || input.match(/pubmed.*\/(\d+)/)) return 'pmid';
  if (input.match(/^arxiv:\s*\d{4}\./i) || input.match(/arxiv\.org\/abs\/(\d{4}\.\d+)/)) return 'arxiv';
  if (input.replace(/[-\s]/g, '').match(/^(97[89])?\d{9}[\dXx]$/)) return 'isbn';
  if (input.match(/10\.\d{4,}\/[^\s]+/)) return 'doi'; // DOI in URL

  return null;
}

function detectImportFormat(text) {
  const trimmed = text.trimStart();
  if (trimmed.startsWith('@')) return 'bibtex';
  if (trimmed.startsWith('TY  -') || trimmed.match(/^[A-Z][A-Z0-9]\s\s-/)) return 'ris';
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) return 'json';
  return null;
}

// =============================================================================
// Identifier detection
// =============================================================================

describe('Identifier type detection', () => {
  // DOI
  it('detects plain DOI', () => assertEqual(detectIdentifierType('10.1038/nature12373'), 'doi'));
  it('detects DOI URL', () => assertEqual(detectIdentifierType('https://doi.org/10.1038/nature12373'), 'doi'));
  it('detects DOI with path', () => assertEqual(detectIdentifierType('10.1000/xyz123'), 'doi'));

  // PMID
  it('detects PMID: prefix', () => assertEqual(detectIdentifierType('PMID:12345678'), 'pmid'));
  it('detects pmid: lowercase', () => assertEqual(detectIdentifierType('pmid: 12345'), 'pmid'));
  it('detects PubMed URL', () => assertEqual(detectIdentifierType('https://pubmed.ncbi.nlm.nih.gov/12345678'), 'pmid'));

  // arXiv
  it('detects arxiv: prefix', () => assertEqual(detectIdentifierType('arxiv:2301.07041'), 'arxiv'));
  it('detects arXiv URL', () => assertEqual(detectIdentifierType('https://arxiv.org/abs/2301.07041'), 'arxiv'));
  it('detects arxiv with version', () => assertEqual(detectIdentifierType('arxiv:2301.07041v2'), 'arxiv'));

  // ISBN
  it('detects ISBN-13', () => assertEqual(detectIdentifierType('978-0-13-468599-1'), 'isbn'));
  it('detects ISBN-13 no hyphens', () => assertEqual(detectIdentifierType('9780134685991'), 'isbn'));
  it('detects ISBN-10', () => assertEqual(detectIdentifierType('0-13-468599-X'), 'isbn'));
  it('detects ISBN-10 no hyphens', () => assertEqual(detectIdentifierType('013468599X'), 'isbn'));

  // Not identifiers
  it('returns null for empty', () => assertEqual(detectIdentifierType(''), null));
  it('returns null for plain text', () => assertEqual(detectIdentifierType('just some text'), null));
  it('returns null for URL without DOI', () => assertEqual(detectIdentifierType('https://example.com'), null));
});

// =============================================================================
// Import format detection
// =============================================================================

describe('Import format auto-detection', () => {
  it('detects BibTeX', () => {
    assertEqual(detectImportFormat('@article{test, author={A}, title={T}}'), 'bibtex');
  });

  it('detects BibTeX with leading whitespace', () => {
    assertEqual(detectImportFormat('  \n@article{test}'), 'bibtex');
  });

  it('detects RIS', () => {
    assertEqual(detectImportFormat('TY  - JOUR\nAU  - Smith\n'), 'ris');
  });

  it('detects CSL-JSON array', () => {
    assertEqual(detectImportFormat('[{"id":"test","type":"article"}]'), 'json');
  });

  it('detects CSL-JSON object', () => {
    assertEqual(detectImportFormat('{"id":"test","type":"article"}'), 'json');
  });

  it('returns null for plain text', () => {
    assertEqual(detectImportFormat('This is just a paragraph of text'), null);
  });

  it('returns null for empty', () => {
    assertEqual(detectImportFormat(''), null);
  });
});

// =============================================================================
// The shipped resolver (an ES module, so it's imported, not copied)
// =============================================================================

const loadResolver = () => import(require('url').pathToFileURL(require('path').join(__dirname, '../../browser/chrome/background/resolver.js')).href);

const asyncTests = [];
function itAsync(name, fn) { asyncTests.push([name, fn]); }

describe('Title similarity (resolver.js)', () => {
  const at = (name, a, b, check) => itAsync(name, async () => check((await loadResolver()).titleSimilarity(a, b)));
  // Unrelated titles in scripts that \w doesn't cover used to score 1.0
  at('unrelated Chinese titles do not match', '深度学习在医学图像分析中的应用', '基于区块链的供应链金融风险评估', (s) => assert(s < 0.3, `score ${s}`));
  at('unrelated Japanese titles do not match', 'ニューラルネットワークによる画像認識', '日本の経済成長と金融政策', (s) => assert(s < 0.3, `score ${s}`));
  at('unrelated Russian titles do not match', 'Глубокое обучение в медицине', 'Квантовая теория поля', (s) => assertEqual(s, 0));
  at('unrelated Arabic titles do not match', 'التعلم العميق في الطب', 'نظرية المجال الكمومي', (s) => assertEqual(s, 0));
  // …and the same titles still match themselves
  at('the same Chinese title matches', '深度学习在医学图像分析中的应用', '深度学习在医学图像分析中的应用。', (s) => assertEqual(s, 1));
  at('the same Japanese title matches, full-width punctuation aside', 'ニューラルネットワークによる画像認識：総説', 'ニューラルネットワークによる画像認識 総説', (s) => assertEqual(s, 1));
  at('a Chinese title with one extra word is close', '深度学习在医学图像分析中的应用研究', '深度学习在医学图像分析中的应用', (s) => assert(s > 0.8 && s < 1, `score ${s}`));
  at('the same Russian title matches', 'Глубокое обучение в медицине', 'Глубокое Обучение в Медицине.', (s) => assertEqual(s, 1));
  at('the same Korean title matches', '한국어 자연어 처리 연구', '한국어 자연어 처리 연구', (s) => assertEqual(s, 1));
  at('accented Latin titles match their unaccented form', 'Über die Elektrodynamik bewegter Körper', 'Uber die Elektrodynamik bewegter Korper', (s) => assertEqual(s, 1));
  at('accented Latin titles still match themselves', 'Économie et société à l’ère numérique', 'Économie et Société à l’Ère Numérique', (s) => assertEqual(s, 1));
  at('English titles score as before', 'Attention Is All You Need', 'Attention is all you need!', (s) => assertEqual(s, 1));
  at('punctuation inside words is ignored as before', "Don't Stop Pretraining", 'Dont stop pretraining', (s) => assertEqual(s, 1));
  at('different English titles do not match', 'Attention Is All You Need', 'Deep Residual Learning for Image Recognition', (s) => assertEqual(s, 0));
  at('a title of only punctuation matches nothing', '— — —', '***', (s) => assertEqual(s, 0));
  at('an empty title matches nothing', '', 'Attention Is All You Need', (s) => assertEqual(s, 0));
});

describe('DOI content negotiation (resolver.js)', () => {
  // doi.org answers with this CSL-JSON
  async function negotiate(record) {
    const saved = { IbidUtils: globalThis.IbidUtils, fetch: globalThis.fetch };
    globalThis.IbidUtils = { hasScholarlyAccess: async () => true, normalizeType: (t) => t };
    globalThis.fetch = async () => ({
      ok: true, status: 200,
      headers: { get: () => 'application/vnd.citationstyles.csl+json' },
      json: async () => record,
    });
    try {
      return await (await loadResolver()).resolveDoiByContentNegotiation('10.5555/empty.fields');
    } finally {
      globalThis.IbidUtils = saved.IbidUtils;
      globalThis.fetch = saved.fetch;
    }
  }

  itAsync('empty strings and lists are missing, not "null"', async () => {
    const item = await negotiate({
      type: 'article-journal', title: ['A Paper'], 'container-title': [], ISSN: [''], ISBN: '',
      publisher: '   ', page: null, language: [], URL: '', DOI: '',
    });
    for (const field of ['container-title', 'ISSN', 'ISBN', 'publisher', 'page', 'language']) {
      assertEqual(item[field], null, `${field} should be null, got ${JSON.stringify(item[field])}`);
    }
    assertEqual(item.title, 'A Paper');
    assertEqual(item.DOI, '10.5555/empty.fields');
    assertEqual(item.URL, 'https://doi.org/10.5555/empty.fields');
  });
  itAsync('numbers are kept as text, 0 included', async () => {
    const item = await negotiate({ type: 'article-journal', title: 'A Paper', volume: 12, issue: 0, page: '3-9' });
    assertEqual(item.volume, '12');
    assertEqual(item.issue, '0');
    assertEqual(item.page, '3-9');
  });
  itAsync('the first non-empty value of a list is used', async () => {
    const item = await negotiate({ type: 'article-journal', title: 'A Paper', 'container-title': ['', 'Journal of Tests'], ISSN: ['1234-5678', '8765-4321'] });
    assertEqual(item['container-title'], 'Journal of Tests');
    assertEqual(item.ISSN, '1234-5678');
  });
});

// Run the async tests in order, then report through the shared runner (see run-all.js)
module.exports.runAsync = async () => {
  for (const [name, fn] of asyncTests) {
    await fn().then(() => it(name, () => {}), (err) => it(name, () => { throw err; }));
  }
};
