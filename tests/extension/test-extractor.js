// Test: Content script metadata extraction logic
// Tests the pure functions from extractor.js (name parsing, date parsing)

const { describe, it, assertEqual, assertLength, assert, assertContains } = require('./test-runner');

// =============================================================================
// Replicate the pure functions from extractor.js for testing
// =============================================================================

function parseName(str) {
  if (!str) return { literal: '' };
  str = str.trim().replace(/^by\s+/i, '');
  if (str.includes(',')) {
    const [family, given] = str.split(',', 2).map((s) => s.trim());
    return { family, given };
  }
  const parts = str.split(/\s+/);
  if (parts.length === 1) return { literal: parts[0] };
  const family = parts.pop();
  const given = parts.join(' ');
  return { family, given };
}

function parseDate(str) {
  if (!str) return null;
  str = str.trim();
  const isoMatch = str.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?/);
  if (isoMatch) {
    const parts = [parseInt(isoMatch[1], 10)];
    if (isoMatch[2]) parts.push(parseInt(isoMatch[2], 10));
    if (isoMatch[3]) parts.push(parseInt(isoMatch[3], 10));
    return { 'date-parts': [parts] };
  }
  const ts = Date.parse(str);
  if (!isNaN(ts)) {
    const d = new Date(ts);
    return { 'date-parts': [[d.getFullYear(), d.getMonth() + 1, d.getDate()]] };
  }
  return { literal: str };
}

// =============================================================================
// Name parsing tests
// =============================================================================

describe('Name parsing', () => {
  it('parses "Last, First" format', () => {
    const n = parseName('Smith, John');
    assertEqual(n.family, 'Smith');
    assertEqual(n.given, 'John');
  });

  it('parses "First Last" format', () => {
    const n = parseName('John Smith');
    assertEqual(n.family, 'Smith');
    assertEqual(n.given, 'John');
  });

  it('parses "First Middle Last" format', () => {
    const n = parseName('John Andrew Smith');
    assertEqual(n.family, 'Smith');
    assertEqual(n.given, 'John Andrew');
  });

  it('strips "by" prefix', () => {
    const n = parseName('by Jane Doe');
    assertEqual(n.family, 'Doe');
    assertEqual(n.given, 'Jane');
  });

  it('strips "By" prefix (case-insensitive)', () => {
    const n = parseName('By Jane Doe');
    assertEqual(n.family, 'Doe');
    assertEqual(n.given, 'Jane');
  });

  it('handles single name as literal', () => {
    const n = parseName('Madonna');
    assertEqual(n.literal, 'Madonna');
  });

  it('handles empty string', () => {
    const n = parseName('');
    assertEqual(n.literal, '');
  });

  it('handles null', () => {
    const n = parseName(null);
    assertEqual(n.literal, '');
  });

  it('trims whitespace', () => {
    const n = parseName('  Smith ,  John  ');
    assertEqual(n.family, 'Smith');
    assertEqual(n.given, 'John');
  });
});

// =============================================================================
// Date parsing tests
// =============================================================================

describe('Date parsing', () => {
  it('parses ISO YYYY-MM-DD', () => {
    const d = parseDate('2023-06-15');
    assertEqual(d['date-parts'][0][0], 2023);
    assertEqual(d['date-parts'][0][1], 6);
    assertEqual(d['date-parts'][0][2], 15);
  });

  it('parses ISO YYYY-MM', () => {
    const d = parseDate('2023-06');
    assertEqual(d['date-parts'][0][0], 2023);
    assertEqual(d['date-parts'][0][1], 6);
    assertLength(d['date-parts'][0], 2);
  });

  it('parses ISO YYYY', () => {
    const d = parseDate('2023');
    assertEqual(d['date-parts'][0][0], 2023);
    assertLength(d['date-parts'][0], 1);
  });

  it('parses natural date string', () => {
    const d = parseDate('June 15, 2023');
    assertEqual(d['date-parts'][0][0], 2023);
  });

  it('returns literal for unparseable string', () => {
    const d = parseDate('ca. 350 BCE');
    assertEqual(d.literal, 'ca. 350 BCE');
  });

  it('returns null for empty string', () => {
    assertEqual(parseDate(''), null);
  });

  it('returns null for null', () => {
    assertEqual(parseDate(null), null);
  });

  it('trims whitespace', () => {
    const d = parseDate('  2023-01-01  ');
    assertEqual(d['date-parts'][0][0], 2023);
  });
});

// =============================================================================
// The shipped content scripts, run against a stand-in page (not copies)
// =============================================================================

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const CONTENT_DIR = path.join(__dirname, '../../browser/chrome/content');

/**
 * Load a content script into a fresh page and return its message listener.
 * `elements` maps a CSS selector to the elements querySelectorAll should return.
 */
function loadContentScript(file, { url, bodyText = '', elements = {}, title = '', contentType = 'text/html', fetch, sendMessage } = {}) {
  const u = new URL(url);
  let listener = null;
  const document = {
    contentType,
    title,
    documentElement: { lang: 'en' },
    body: { innerText: bodyText, textContent: bodyText },
    querySelectorAll: (sel) => elements[sel] || [],
    querySelector: (sel) => (elements[sel] || [])[0] || null,
    evaluate: () => ({ snapshotLength: 0, snapshotItem: () => null }),
    createTreeWalker: () => ({ nextNode: () => false, currentNode: null }),
  };
  const sandbox = {
    document,
    location: { href: u.href, hostname: u.hostname, pathname: u.pathname },
    chrome: {
      runtime: {
        onMessage: { addListener: (fn) => { listener = fn; } },
        sendMessage: sendMessage || (async () => ({})),
      },
    },
    XPathResult: { ORDERED_NODE_SNAPSHOT_TYPE: 7 },
    NodeFilter: { SHOW_ELEMENT: 1, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    TextDecoder,
    URL,
    console,
    btoa,
    atob,
    fetch: fetch || (async () => { throw new Error('offline'); }),
    // The PDF script polls for a text layer; there is none here, so don't wait
    setTimeout: (fn) => setImmediate(fn),
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(CONTENT_DIR, file), 'utf8'), sandbox, { filename: file });
  return listener;
}

/** Page metadata as extractor.js reports it for a page. */
function extractPage(page) {
  const listener = loadContentScript('extractor.js', page);
  let response = null;
  listener({ action: 'extractMetadata' }, {}, (r) => { response = r; });
  return response.metadata;
}

const someText = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor.';

describe('Page type from the site (extractor.js)', () => {
  it('Cambridge Core pages are journal articles', () => {
    assertEqual(extractPage({ url: 'https://www.cambridge.org/core/product/ABC123', bodyText: someText }).type, 'article-journal');
  });
  it('other Cambridge pages are left alone', () => {
    assertEqual(extractPage({ url: 'https://www.cambridge.org/us/universitypress', bodyText: someText }).type, 'webpage');
    assertEqual(extractPage({ url: 'https://www.cambridge.org/coreselection', bodyText: someText }).type, 'webpage');
  });
  it('BBC News pages are newspaper articles', () => {
    assertEqual(extractPage({ url: 'https://www.bbc.com/news/articles/c0abc', bodyText: someText }).type, 'article-newspaper');
    assertEqual(extractPage({ url: 'https://www.bbc.co.uk/news/world-123', bodyText: someText }).type, 'article-newspaper');
  });
  it('other BBC pages are not news', () => {
    assertEqual(extractPage({ url: 'https://www.bbc.com/sport/football', bodyText: someText }).type, 'webpage');
  });
  it('news sites matched by host still are', () => {
    assertEqual(extractPage({ url: 'https://www.theguardian.com/world/2024/x', bodyText: someText }).type, 'article-newspaper');
  });
  it('Amazon shop pages are books', () => {
    assertEqual(extractPage({ url: 'https://www.amazon.com/dp/0134685997', bodyText: someText }).type, 'book');
    assertEqual(extractPage({ url: 'https://www.amazon.co.uk/Some-Book/dp/0134685997', bodyText: someText }).type, 'book');
    assertEqual(extractPage({ url: 'https://amazon.de/dp/0134685997', bodyText: someText }).type, 'book');
  });
  it('AWS pages on amazon.com are not books', () => {
    assertEqual(extractPage({ url: 'https://aws.amazon.com/ec2/', bodyText: someText }).type, 'webpage');
    assertEqual(extractPage({ url: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html', bodyText: someText }).type, 'webpage');
  });
});

describe('Author and date from the page text (extractor.js)', () => {
  const dated = `${someText} Published March 15, 2024. ${someText}`;
  it('finds the date when the author is already known', () => {
    const m = extractPage({ url: 'https://example.org/post', bodyText: dated, elements: { '.author': [{ textContent: 'Jane Doe' }] } });
    assertEqual(m.author.length, 1);
    assertEqual(m.author[0].family, 'Doe');
    assertEqual(JSON.stringify(m.issued), '{"date-parts":[[2024,3,15]]}');
  });
  it('still finds a byline author and the date when neither is known', () => {
    const m = extractPage({ url: 'https://example.org/post', bodyText: `By Jane Doe. ${dated}` });
    assertEqual(m.author.length, 1);
    assertEqual(m.author[0].given, 'Jane');
    assertEqual(JSON.stringify(m.issued), '{"date-parts":[[2024,3,15]]}');
  });
  it('keeps a date found earlier', () => {
    const m = extractPage({ url: 'https://example.org/post', bodyText: dated,
      elements: { 'time[datetime], time[pubdate]': [{ getAttribute: () => '2020-01-02', textContent: '' }] } });
    assertEqual(JSON.stringify(m.issued), '{"date-parts":[[2020,1,2]]}');
  });
});

// -----------------------------------------------------------------------------
// pdf-extractor.js: metadata read from the PDF file
// -----------------------------------------------------------------------------

/** A PDF-like byte stream: some content, then an XMP packet. */
function pdfBytes({ content = '', xmp = '' } = {}) {
  const text = `%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n${content}\n${xmp}\n%%EOF\n`;
  return new TextEncoder().encode(text);
}

function xmpPacket(description) {
  return `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:prism="http://prismstandard.org/namespaces/basic/2.0/">
${description}
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
}

/** Metadata pdf-extractor.js reports for a PDF served with these bytes. */
// Served from an address without a file name, so the title isn't taken from the URL
function extractPdf(bytes, url = 'https://files.example.org/download?id=7') {
  const listener = loadContentScript('pdf-extractor.js', {
    url,
    contentType: 'application/pdf',
    fetch: async () => ({
      ok: true,
      headers: { get: () => 'application/pdf' },
      arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    }),
  });
  return new Promise((resolve) => listener({ action: 'extractMetadata' }, {}, (r) => resolve(r.metadata)));
}

const asyncTests = [];
function itAsync(name, fn) { asyncTests.push([name, fn]); }

describe('PDF metadata (pdf-extractor.js)', () => {
  const standard = xmpPacket(`
<dc:title><rdf:Alt><rdf:li xml:lang="de">Ein Titel</rdf:li><rdf:li xml:lang="x-default">Deep Learning &amp; Its Discontents</rdf:li></rdf:Alt></dc:title>
<dc:creator><rdf:Seq><rdf:li>Ada Lovelace</rdf:li><rdf:li>Smith, John</rdf:li></rdf:Seq></dc:creator>
<dc:subject><rdf:Bag><rdf:li>neural networks</rdf:li><rdf:li>critique</rdf:li></rdf:Bag></dc:subject>
<prism:doi>10.1234/own.paper.2024</prism:doi>`);

  itAsync('reads the title from a standard XMP language alternative', async () => {
    const m = await extractPdf(pdfBytes({ xmp: standard }));
    assertEqual(m.title, 'Deep Learning & Its Discontents');
  });
  itAsync('reads only dc:creator entries as authors (not the title or keywords)', async () => {
    const m = await extractPdf(pdfBytes({ xmp: standard }));
    assertEqual(JSON.stringify(m.author), JSON.stringify([{ family: 'Lovelace', given: 'Ada' }, { family: 'Smith', given: 'John' }]));
  });
  itAsync('still reads plain-text XMP values', async () => {
    const m = await extractPdf(pdfBytes({ xmp: xmpPacket('<dc:title>Plain Title Here</dc:title><dc:creator>Grace Hopper</dc:creator>') }));
    assertEqual(m.title, 'Plain Title Here');
    assertEqual(m.author.length, 1);
    assertEqual(m.author[0].family, 'Hopper');
  });
  itAsync('no XMP title or creator means none, not other rdf:li values', async () => {
    const m = await extractPdf(pdfBytes({ xmp: xmpPacket('<dc:subject><rdf:Bag><rdf:li>keyword one</rdf:li></rdf:Bag></dc:subject>') }));
    assertEqual(m.title, null);
    assertEqual(m.author.length, 0);
  });
  itAsync('a DOI in the XMP is not replaced by the first DOI-like text in the file', async () => {
    const m = await extractPdf(pdfBytes({ content: '(See also https://doi.org/10.9999/cited.work.1999)', xmp: standard }));
    assertEqual(m.DOI, '10.1234/own.paper.2024');
  });
  itAsync('an XMP entity outside Unicode is kept as written instead of stopping the read', async () => {
    const m = await extractPdf(pdfBytes({ xmp: xmpPacket('<dc:title>Odd &#x110000; Title &#0; Here &#233;</dc:title>') }));
    assertEqual(m.title, 'Odd &#x110000; Title &#0; Here \u00e9');
  });
  itAsync('the PDF is downloaded once: its bytes, not its address, go to the engine', async () => {
    const bytes = pdfBytes({ xmp: standard });
    let fetches = 0;
    const messages = [];
    const listener = loadContentScript('pdf-extractor.js', {
      url: 'https://files.example.org/download?id=7',
      contentType: 'application/pdf',
      fetch: async () => {
        fetches++;
        return { ok: true, headers: { get: (h) => (h === 'content-type' ? 'application/pdf' : null) },
          arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
      },
      sendMessage: async (m) => { messages.push(m); return { text: '' }; },
    });
    await new Promise((resolve) => listener({ action: 'extractMetadata' }, {}, resolve));
    assertEqual(fetches, 1);
    const pdf = messages.filter((m) => m.action === 'extractPdfText');
    assertEqual(pdf.length, 1);
    assertEqual(pdf[0].url, undefined);
    assertEqual(pdf[0].size, bytes.length);
    assertEqual(Buffer.from(pdf[0].data, 'base64').toString('latin1'), Buffer.from(bytes).toString('latin1'));
  });
  itAsync('without an XMP DOI, the DOI in the file is still used', async () => {
    const m = await extractPdf(pdfBytes({ content: '(doi 10.9999/only.one.here)' }));
    assertEqual(m.DOI, '10.9999/only.one.here');
  });
});

// Run the async tests in order, then report through the shared runner (see run-all.js)
module.exports.runAsync = async () => {
  for (const [name, fn] of asyncTests) {
    await fn().then(() => it(name, () => {}), (err) => it(name, () => { throw err; }));
  }
};
