// Ibid — shared citation helpers (popup, side panel, options, service worker).
//
// Everything here treats saved citations as read-only input. Helpers that adapt an
// old item for display return a copy; nothing in this file writes to storage except
// saveCitations(), which is only called when the user saves something.

(function (root) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Escaping and URL safety
  // ---------------------------------------------------------------------------

  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Returns the URL only if it is http(s); otherwise an empty string. */
  function safeHttpUrl(value) {
    if (typeof value !== 'string' || !value) return '';
    try {
      const url = new URL(value);
      return url.protocol === 'http:' || url.protocol === 'https:' ? value : '';
    } catch {
      return '';
    }
  }

  /** Stored tag colours are interpolated into style attributes. */
  function safeColor(value, fallback = '#a1a1aa') {
    return typeof value === 'string' && /^#[0-9a-f]{3,8}$/i.test(value) ? value : fallback;
  }

  /** True for URLs on the public web. Local and intranet addresses return false. */
  function isPublicWebUrl(value) {
    if (!safeHttpUrl(value)) return false;
    const host = new URL(value).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host.includes('.') || host.includes(':')) return false; // single-label or IPv6
    if (/\.(local|localhost|localdomain|internal|intranet|lan|home|corp|test|example|invalid|onion|home\.arpa)$/.test(host)) return false;
    const ip = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
    if (ip) {
      const [a, b] = [Number(ip[1]), Number(ip[2])];
      if (a === 10 || a === 127 || a === 0) return false;
      if (a === 192 && b === 168) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 169 && b === 254) return false;
    }
    return true;
  }

  // Query parameters that identify a visit or a person, not the page
  const PRIVATE_PARAMS = /^(utm_.*|fbclid|gclid|dclid|msclkid|mc_eid|mc_cid|_ga|_gl|yclid|igshid|ref_?src|token|access_token|auth|key|api_?key|sid|session(id)?|jsessionid|phpsessid|sig|signature|code|state|email|e)$/i;

  /**
   * The address to send to an outside service that looks up a page: no #fragment, no
   * user:password, and no query parameters that track the visit or carry a session.
   */
  function shareableUrl(value) {
    const safe = safeHttpUrl(value);
    if (!safe) return '';
    const url = new URL(safe);
    url.hash = '';
    url.username = '';
    url.password = '';
    for (const name of [...url.searchParams.keys()]) {
      if (PRIVATE_PARAMS.test(name)) url.searchParams.delete(name);
    }
    return url.toString().replace(/\?$/, '');
  }

  // ---------------------------------------------------------------------------
  // Scholarly API access (optional host permissions)
  // ---------------------------------------------------------------------------

  const SCHOLARLY_ORIGINS = [
    'https://arxiv.org/*',
    'https://export.arxiv.org/*',
    'https://api.semanticscholar.org/*',
    'https://en.wikipedia.org/*',
    'https://doi.org/*',
  ];
  const SCHOLARLY_OPT_IN = 'scholarlyAccessOptIn';

  // Firefox counts the <all_urls> content script as access to every site, so the permission
  // can look granted when the user never chose it. There, the user's own choice is kept too.
  function permissionAloneIsChoice() {
    const scripts = globalThis.chrome?.runtime?.getManifest?.().content_scripts || [];
    return !scripts.some((cs) => (cs.matches || []).includes('<all_urls>'));
  }

  /** Whether the user has allowed lookups from these optional hosts. */
  async function hasScholarlyAccess(origins = SCHOLARLY_ORIGINS) {
    try {
      if (!(await chrome.permissions.contains({ origins }))) return false;
      if (permissionAloneIsChoice()) return true;
      return (await chrome.storage.local.get(SCHOLARLY_OPT_IN))[SCHOLARLY_OPT_IN] === true;
    } catch {
      return false;
    }
  }

  /** Ask for access. Call straight from a click: browsers need the click for the prompt. */
  async function requestScholarlyAccess() {
    let granted = false;
    try {
      granted = await chrome.permissions.request({ origins: SCHOLARLY_ORIGINS });
    } catch {
      return false;
    }
    if (granted) await chrome.storage.local.set({ [SCHOLARLY_OPT_IN]: true });
    return granted;
  }

  /** Take access back: the choice is cleared first, so lookups stop even if removal fails. */
  async function revokeScholarlyAccess() {
    await chrome.storage.local.set({ [SCHOLARLY_OPT_IN]: false });
    try {
      await chrome.permissions.remove({ origins: SCHOLARLY_ORIGINS });
    } catch {
      // Firefox can't remove access its content script implies; the cleared choice covers it
    }
  }

  // ---------------------------------------------------------------------------
  // Rich text
  // ---------------------------------------------------------------------------

  const RICH_TAGS = new Set(['I', 'EM', 'B', 'STRONG', 'U', 'SUP', 'SUB', 'BR', 'SPAN']);

  /**
   * Reduce HTML to formatting tags and text. The input is parsed in an inert document,
   * so nothing in it loads or runs while it is being cleaned.
   */
  function sanitizeRichText(html) {
    const doc = new DOMParser().parseFromString(String(html ?? ''), 'text/html');
    const clean = (node) => {
      for (const child of [...node.childNodes]) {
        if (child.nodeType === 3) continue; // text
        if (child.nodeType !== 1) { child.remove(); continue; }
        clean(child);
        if (!RICH_TAGS.has(child.tagName)) {
          child.replaceWith(...child.childNodes);
          continue;
        }
        const smallCaps = child.tagName === 'SPAN' && /font-variant:\s*small-caps/i.test(child.getAttribute('style') || '');
        for (const attr of [...child.attributes]) child.removeAttribute(attr.name);
        if (smallCaps) child.setAttribute('style', 'font-variant:small-caps');
      }
    };
    clean(doc.body);
    return doc.body.innerHTML;
  }

  /** Plain text of an HTML string, without ever attaching it to a live document. */
  function htmlToText(html) {
    return new DOMParser().parseFromString(String(html ?? ''), 'text/html').body.textContent || '';
  }

  // ---------------------------------------------------------------------------
  // Identifiers
  // ---------------------------------------------------------------------------

  function isValidIsbn(value) {
    const s = String(value || '').replace(/[-\s]/g, '').toUpperCase();
    if (/^\d{9}[\dX]$/.test(s)) {
      let sum = 0;
      for (let i = 0; i < 10; i++) sum += (s[i] === 'X' ? 10 : Number(s[i])) * (10 - i);
      return sum % 11 === 0;
    }
    if (/^97[89]\d{10}$/.test(s)) {
      let sum = 0;
      for (let i = 0; i < 13; i++) sum += Number(s[i]) * (i % 2 ? 3 : 1);
      return sum % 10 === 0;
    }
    return false;
  }

  function looksLikeIsbn(value) {
    const s = String(value || '').replace(/^isbn[:\s]*/i, '').replace(/[-\s]/g, '');
    return /^(97[89]\d{10}|\d{9}[\dXx])$/.test(s);
  }

  /**
   * Find an ISBN in a link. Long digit runs in URLs (post IDs, timestamps) are common,
   * so the digits must stand alone and pass the checksum, and 10-digit forms also need
   * the URL to look like a book link.
   */
  function findIsbnInUrl(url) {
    const text = String(url || '');
    const matches = text.match(/(?<![\dA-Za-z])(97[89][\d-]{10,16}|\d{9}[\dXx])(?![\dA-Za-z])/g) || [];
    for (const m of matches) {
      const clean = m.replace(/-/g, '');
      if (!isValidIsbn(clean)) continue;
      if (clean.length === 13 || /isbn|\/dp\/|\/gp\/product\/|\/book/i.test(text)) return clean.toUpperCase();
    }
    return null;
  }

  /** Work out what the popup's single DOI / ISBN / URL field contains. */
  function classifyIdentifier(raw) {
    const value = String(raw || '').trim();
    if (!value) return { kind: 'none', value: '' };
    if (/^10\./.test(value)) {
      const doi = value.replace(/[?#].*$/, '').replace(/[.,;:)\]}>]+$/, '').trim();
      return { kind: 'doi', value: doi, url: `https://doi.org/${doi}` };
    }
    if (looksLikeIsbn(value)) {
      return { kind: 'isbn', value: value.replace(/^isbn[:\s]*/i, '').trim() };
    }
    const pmid = value.match(/^pmid:\s*(\d+)$/i);
    if (pmid) return { kind: 'pmid', value: pmid[1] };
    const arxiv = value.match(/^arxiv:\s*(\d{4}\.\d{4,5}(?:v\d+)?)$/i);
    if (arxiv) return { kind: 'arxiv', value: arxiv[1], url: `https://arxiv.org/abs/${arxiv[1]}` };
    const doiInText = value.match(/10\.\d{4,}\/[^\s?#]+/);
    if (doiInText) {
      return {
        kind: 'doi',
        value: doiInText[0].replace(/[.,;:)\]}>]+$/, ''),
        url: value.replace(/[?#].*$/, ''),
      };
    }
    return { kind: safeHttpUrl(value) ? 'url' : 'other', value };
  }

  // ---------------------------------------------------------------------------
  // Reading saved items
  // ---------------------------------------------------------------------------

  // Standard CSL-JSON spells these with underscores; the app's type lists use hyphens.
  const TYPE_SPELLINGS = {
    motion_picture: 'motion-picture',
    legal_case: 'legal-case',
    musical_score: 'musical-score',
    personal_communication: 'personal-communication',
  };

  function normalizeType(type) {
    return TYPE_SPELLINGS[type] || type;
  }

  // The source types the app offers, as [CSL type, label]. Same list as the popup.
  const SOURCE_TYPES = [
    ['webpage', 'Webpage'], ['article-journal', 'Journal Article'], ['article-newspaper', 'News Article'],
    ['article-magazine', 'Magazine Article'], ['book', 'Book'], ['chapter', 'Book Chapter'],
    ['paper-conference', 'Conference Paper'], ['thesis', 'Thesis'], ['report', 'Report'],
    ['post-weblog', 'Blog Post'], ['legislation', 'Legislation'], ['legal-case', 'Legal Case'],
    ['patent', 'Patent'], ['dataset', 'Dataset'], ['software', 'Software'],
    ['motion-picture', 'Film/Video'], ['broadcast', 'Broadcast'],
  ];

  /** A type's name for people: "article-journal" → "Journal Article"; others are tidied. */
  function typeLabel(type) {
    const t = normalizeType(type) || 'webpage';
    const known = SOURCE_TYPES.find(([id]) => id === t);
    if (known) return known[1];
    const words = String(t).replace(/[-_]+/g, ' ').trim();
    return words.charAt(0).toUpperCase() + words.slice(1);
  }

  /**
   * Earlier versions could save an ISBN or PMID typed into the identifier field as the
   * item's URL. Returns a corrected copy for formatting and exporting. The saved item is
   * never modified, and items that need no correction are returned as they are.
   */
  function toDisplayItem(item) {
    if (!item) return item;
    const type = normalizeType(item.type);
    const legacyIsbn = looksLikeIsbn(item.URL);
    const legacyPmid = typeof item.URL === 'string' && /^pmid:\s*\d+$/i.test(item.URL.trim());
    if (type === item.type && !legacyIsbn && !legacyPmid) return item;
    const copy = { ...item, type };
    if (legacyIsbn) {
      if (!copy.ISBN) copy.ISBN = item.URL.replace(/^isbn[:\s]*/i, '').trim();
      delete copy.URL;
    }
    if (legacyPmid) {
      if (!copy.PMID) copy.PMID = item.URL.replace(/^pmid:\s*/i, '').trim();
      delete copy.URL;
    }
    return copy;
  }

  /** The URL a "visit source" button may open, or an empty string. */
  function visitUrl(item) {
    if (!item) return '';
    return safeHttpUrl(item.URL)
      || (item.DOI ? `https://doi.org/${item.DOI}` : '')
      || safeHttpUrl(item._sourceUrl);
  }

  function normalizedIsbn(item) {
    const shown = toDisplayItem(item);
    const raw = shown?.ISBN;
    return typeof raw === 'string' ? raw.replace(/[-\s]/g, '').toUpperCase() : '';
  }

  // An ISBN names a whole volume. It identifies the work only for these types (or an entry
  // with no type); a chapter, conference paper or encyclopedia entry shares its volume's ISBN
  // (and often its address) with every other contribution to it.
  const WHOLE_VOLUME_TYPES = new Set(['book', 'report', 'thesis', 'classic', 'collection', 'standard']);
  const CONTRIBUTION_TYPES = new Set(['chapter', 'paper-conference', 'entry', 'entry-dictionary', 'entry-encyclopedia']);
  function isbnNamesWork(item) {
    return !item?.type || WHOLE_VOLUME_TYPES.has(item.type);
  }

  /** [year, month, day] without a month or day that doesn't exist: [2024, 2, 31] → [2024, 2]. */
  function validDateParts(parts) {
    const [year, month, day] = parts;
    if (!(month >= 1 && month <= 12)) return [year];
    const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return day >= 1 && day <= last ? [year, month, day] : [year, month];
  }

  /** A title reduced to its letters and digits, in any script: "Café, Ü!" → "cafeu". */
  function normalizeTitle(title) {
    return String(title || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  }

  /** Long enough for an equal title to mean the same work (CJK titles pack more per character). */
  function titleIsDistinctive(normalized) {
    return normalized.length > 10 || (normalized.length >= 4 && /[^\x00-\x7f]/.test(normalized));
  }

  /**
   * @param {object} options.matchUrl - also treat identical URLs as duplicates. Bulk imports
   *   turn this off, since chapters of one book often share a URL.
   */
  /** Both entries have a DOI and the DOIs differ: they are different works, whatever else matches. */
  function doiConflict(a, b) {
    return Boolean(a?.DOI && b?.DOI && String(a.DOI).toLowerCase() !== String(b.DOI).toLowerCase());
  }

  /** Two chapters with known, different books ("Introduction" in two books is two works). */
  function differentBooks(a, b) {
    const ca = normalizeTitle(a?.['container-title']);
    const cb = normalizeTitle(b?.['container-title']);
    return Boolean(ca && cb && ca !== cb);
  }

  /**
   * A saved entry that is the same work as `newItem`, or null.
   * @param {boolean} options.strict - for duplicates skipped without asking (imports): a title
   *   match only counts when neither entry has a DOI. A record without a DOI can't be known
   *   to be the one with a DOI, and it would otherwise stand in for several DOI'd works.
   */
  function findDuplicate(newItem, existing, { matchUrl = true, strict = false } = {}) {
    const isbn = normalizedIsbn(newItem);
    const title = normalizeTitle(newItem.title);
    // Contributions carry their volume's ISBN, so an ISBN alone only matches whole volumes
    const isbnCounts = isbn && isbnNamesWork(newItem);
    for (const ex of existing || []) {
      if (newItem.DOI && ex.DOI && String(newItem.DOI).toLowerCase() === String(ex.DOI).toLowerCase()) return ex;
      if (doiConflict(newItem, ex)) continue;
      if (isbnCounts && isbnNamesWork(ex) && isbn === normalizedIsbn(ex)) return ex;
      if (matchUrl && newItem.URL && ex.URL && newItem.URL === ex.URL
          && !/^https?:\/\/(www\.)?(google|bing|yahoo)\./.test(newItem.URL)) return ex;
      if (strict && (newItem.DOI || ex.DOI)) continue;
      if (titleIsDistinctive(title) && title === normalizeTitle(ex.title) && !differentBooks(newItem, ex)) return ex;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Saving items
  // ---------------------------------------------------------------------------

  // Details found on the page or by a lookup that have no field in the popup form.
  const EXTRA_TEXT_FIELDS = [
    'ISBN', 'ISSN', 'PMID', 'PMCID', 'abstract', 'language', 'edition', 'number',
    'number-of-pages', 'collection-title', 'publisher-place', 'genre', 'note',
  ];
  const EXTRA_NAME_FIELDS = ['editor', 'translator'];

  function isValidDate(value) {
    const parts = value?.['date-parts']?.[0];
    return Array.isArray(parts) && parts.length > 0 && parts.every(Number.isInteger);
  }

  /** Copy the extra fields worth keeping, dropping any with an unexpected shape. */
  function pickExtras(meta) {
    const extras = {};
    if (!meta) return extras;
    for (const key of EXTRA_TEXT_FIELDS) {
      const v = meta[key];
      if ((typeof v === 'string' && v.trim()) || typeof v === 'number') extras[key] = v;
    }
    for (const key of EXTRA_NAME_FIELDS) {
      const v = meta[key];
      if (Array.isArray(v) && v.length && v.every((n) => n && typeof n === 'object')) extras[key] = v;
    }
    if (isValidDate(meta.accessed)) extras.accessed = meta.accessed;
    return extras;
  }

  const FORM_FIELDS = [
    'title', 'type', 'author', 'issued', 'publisher', 'container-title', 'volume',
    'issue', 'page', 'DOI', 'ISBN', 'PMID',
  ];

  function hasValue(v) {
    if (v === undefined || v === null || v === '') return false;
    return !(Array.isArray(v) && v.length === 0);
  }

  /**
   * Apply the popup form to a saved entry. Everything the form doesn't manage stays as it
   * was, and a blank form field never erases a saved value: the form holds what was read
   * from the page, which can be less complete than what the user has saved.
   */
  function mergeIntoExisting(existing, form, { projectId, now = new Date().toISOString() } = {}) {
    const merged = { ...existing };

    for (const key of FORM_FIELDS) {
      if (hasValue(form[key])) merged[key] = form[key];
    }

    // Keep a real landing page instead of replacing it with a derived doi.org link.
    const existingUrl = safeHttpUrl(existing.URL);
    if (safeHttpUrl(form.URL) && !(existingUrl && form.DOI && form.URL === `https://doi.org/${form.DOI}`)) {
      merged.URL = form.URL;
    } else if (!existingUrl && existing.URL && (form.ISBN || form.PMID)) {
      delete merged.URL; // the old value was an identifier saved in the URL field
    }

    for (const [key, value] of Object.entries(pickExtras(form))) {
      if (!hasValue(merged[key])) merged[key] = value;
    }

    if (form._sourceUrl && !merged._sourceUrl) merged._sourceUrl = form._sourceUrl;

    const tags = [...new Set([...(existing._tags || []), ...(form._tags || [])])];
    if (tags.length || existing._tags) merged._tags = tags;

    if (projectId && projectId !== 'new') {
      merged._projectIds = [...new Set([...(existing._projectIds || []), projectId])];
    }

    merged._dateModified = now;
    return merged;
  }

  /** A saved ID must be unique, or deleting one entry would also affect the other. */
  function uniqueId(preferred, takenIds, makeId = () => crypto.randomUUID()) {
    const id = preferred ? String(preferred) : makeId();
    if (!takenIds.has(id)) { takenIds.add(id); return id; }
    const fresh = makeId();
    takenIds.add(fresh);
    return fresh;
  }

  /** Remove one entry. Older libraries may hold two entries with the same ID. */
  function removeFirstById(citations, id) {
    const index = citations.findIndex((c) => c.id === id);
    if (index < 0) return citations;
    return [...citations.slice(0, index), ...citations.slice(index + 1)];
  }

  // ---------------------------------------------------------------------------
  // Pointing at one saved entry
  // ---------------------------------------------------------------------------
  //
  // Older libraries can hold two entries with the same ID, and imported CSL-JSON can use
  // numbers as IDs. A reference names an entry by its ID plus which occurrence of that ID
  // it is ("0:smith2020", "1:smith2020"), so the UI acts on the entry the user picked.
  // Nothing is written to storage to make this work.

  function citationRefs(citations) {
    const seen = new Map();
    return (citations || []).map((c) => {
      const id = String(c?.id);
      const nth = seen.get(id) || 0;
      seen.set(id, nth + 1);
      return `${nth}:${id}`;
    });
  }

  /**
   * With `expected` (the entry as it was when the user started the action), the position is
   * only returned while that entry is still there unchanged: if another page removed or
   * edited it meanwhile, the ref could otherwise land on a different entry with the same ID.
   */
  function indexOfRef(citations, ref, expected) {
    const i = indexOfRefPosition(citations, ref);
    if (i < 0 || expected === undefined) return i;
    return sameEntry(citations[i], expected) ? i : -1;
  }

  /** JSON with object keys in one order: browsers' storage may hand keys back sorted. */
  function canonicalJson(value) {
    if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
    if (value && typeof value === 'object') {
      return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort()
        .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
  }

  /** The same entry, field for field, whatever order its fields are in. */
  function sameEntry(a, b) {
    return canonicalJson(a) === canonicalJson(b);
  }

  function indexOfRefPosition(citations, ref) {
    const text = String(ref ?? '');
    const sep = text.indexOf(':');
    if (sep < 0) return -1;
    const nth = Number(text.slice(0, sep));
    const id = text.slice(sep + 1);
    let n = 0;
    for (let i = 0; i < (citations || []).length; i++) {
      if (String(citations[i]?.id) !== id) continue;
      if (n === nth) return i;
      n++;
    }
    return -1;
  }

  /** The library without the entries at these positions. */
  function removeIndices(citations, indices) {
    const drop = new Set(indices);
    return citations.filter((_, i) => !drop.has(i));
  }

  /**
   * Which saved entry is the work in the popup form, or -1.
   * DOI and ISBN decide when the form has one. A page address only counts when the form
   * has neither, since a page can mention a different work than the one saved for it.
   * With loose set (for the "already in library" badge), an address also counts when the
   * saved entry's identifiers don't conflict with the form's.
   * The work's own address (URL, as typed in the form) is tried before the page it came from.
   * Chapters of one book share its address, so for a chapter the address only counts with
   * the same title.
   */
  function findSavedMatch(item, citations, { loose = false } = {}) {
    const list = citations || [];
    const doi = item?.DOI ? String(item.DOI).toLowerCase() : '';
    const isbn = item ? normalizedIsbn(item) : '';
    if (doi) {
      const i = list.findIndex((c) => c?.DOI && String(c.DOI).toLowerCase() === doi);
      if (i >= 0) return i;
    }
    // A contribution shares its volume's ISBN with every other one, so the ISBN can't pick one
    if (isbn && isbnNamesWork(item)) {
      const i = list.findIndex((c) => c && isbnNamesWork(c) && normalizedIsbn(c) === isbn && !doiConflict(item, c));
      if (i >= 0) return i;
    }
    // An identifier that names the work decides on its own; a contribution's ISBN (its
    // volume's) doesn't, so its address and title are still checked, as for the badge
    if ((doi || (isbn && isbnNamesWork(item))) && !loose) return -1;

    const workUrl = safeHttpUrl(item?.URL) ? item.URL : '';
    const pageUrl = safeHttpUrl(item?._sourceUrl) ? item._sourceUrl : '';
    const title = normalizeTitle(item?.title);
    const sameTitle = (c) => Boolean(title && title === normalizeTitle(c.title));
    const fits = (c) => {
      if (!c) return false;
      if (doi && c.DOI && String(c.DOI).toLowerCase() !== doi) return false;
      if (isbn && normalizedIsbn(c) && normalizedIsbn(c) !== isbn) return false;
      // Contributions to one volume often share its address
      if ((CONTRIBUTION_TYPES.has(item?.type) || CONTRIBUTION_TYPES.has(c.type)) && !sameTitle(c)) return false;
      return true;
    };
    // 1. A saved work whose own address is this work's address, anywhere in the library
    if (workUrl) {
      const i = list.findIndex((c) => fits(c) && c.URL === workUrl);
      if (i >= 0) return i;
    }
    // 2. The form names an address other than the page it was opened on: the page no longer
    //    speaks for this work, so nothing saved for that page is matched
    if (workUrl && pageUrl && workUrl !== pageUrl) return -1;
    const url = workUrl || pageUrl;
    if (!url) return -1;
    if (!workUrl) {
      const i = list.findIndex((c) => fits(c) && c.URL === url);
      if (i >= 0) return i;
    }
    // 3. A work only saved from this page (its own address is another): only with the same title
    return list.findIndex((c) => fits(c) && c._sourceUrl === url && sameTitle(c));
  }

  const FIELD_LABELS = {
    title: 'Title', type: 'Type', author: 'Authors', issued: 'Date', publisher: 'Publisher',
    'container-title': 'Journal/Site', volume: 'Volume', issue: 'Issue', page: 'Pages',
    DOI: 'DOI', ISBN: 'ISBN', PMID: 'PMID', URL: 'URL',
  };

  /** Labels of the citation details that differ between two versions of an entry. */
  function describeChanges(before, after) {
    const same = (a, b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
    return Object.keys(FIELD_LABELS)
      .filter((key) => !same(before?.[key], after?.[key]))
      .map((key) => FIELD_LABELS[key]);
  }

  // ---------------------------------------------------------------------------
  // Editing a saved entry
  // ---------------------------------------------------------------------------

  /**
   * A name as the forms show it. A name kept whole (an organisation) is shown in braces
   * when it has spaces or commas, so reading it back doesn't split it into given/family.
   */
  function nameToText(a) {
    if (!a || typeof a !== 'object') return '';
    if (a.literal) {
      const text = String(a.literal);
      return /[\s,]/.test(text.trim()) ? `{${text.trim()}}` : text;
    }
    if (a.family && a.given) return `${a.family}, ${a.given}`;
    return String(a.family || a.given || '');
  }

  function authorsToText(authors) {
    return (Array.isArray(authors) ? authors : []).map(nameToText).filter(Boolean).join('; ');
  }

  /**
   * Read the authors field. Names whose text matches one of the known names (the ones the
   * form was filled with) keep that name exactly, with details the form doesn't show.
   */
  function parseAuthorsText(text, known = []) {
    const originals = new Map((Array.isArray(known) ? known : []).map((a) => [nameToText(a), a]));
    return String(text || '').split(';').map((s) => s.trim()).filter(Boolean)
      .map((part) => originals.get(part) || parseNameText(part));
  }

  /** "Family, Given", "Given Family", or "{Organisation Name}" for a name kept whole. */
  function parseNameText(text) {
    const part = text.trim();
    const whole = part.match(/^\{(.+)\}$/);
    if (whole) return { literal: whole[1].trim() };
    if (part.includes(',')) {
      const [family, given] = part.split(',', 2).map((s) => s.trim());
      return given ? { family, given } : { family };
    }
    const words = part.split(/\s+/);
    if (words.length === 1) return { literal: words[0] };
    const family = words.pop();
    return { family, given: words.join(' ') };
  }

  function dateToText(issued) {
    const parts = issued?.['date-parts']?.[0];
    if (Array.isArray(parts) && parts.length) return parts.join('-');
    return String(issued?.raw || issued?.literal || '');
  }

  function textOf(value) {
    return value === undefined || value === null ? '' : String(value);
  }

  /** The values the library's edit form shows for an entry. */
  function editFormValues(item) {
    const it = item || {};
    return {
      title: textOf(it.title),
      authors: authorsToText(it.author),
      date: dateToText(it.issued),
      type: normalizeType(it.type) || 'webpage',
      container: textOf(it['container-title']),
      volume: textOf(it.volume),
      issue: textOf(it.issue),
      pages: textOf(it.page),
      identifier: textOf(it.DOI || it.URL),
      tags: (Array.isArray(it._tags) ? it._tags : []).join(', '),
      notes: textOf(it._notes),
      project: (Array.isArray(it._projectIds) && it._projectIds[0]) || it._project || 'default',
    };
  }

  /**
   * Apply the edit form to an entry. Only fields the user changed are written: the form
   * can't show everything an entry holds (organisation names, date ranges, several
   * projects, a landing page next to a DOI), so rewriting unchanged fields would lose it.
   * Returns a new entry and the names of the form fields that changed.
   */
  function applyEditForm(item, initial, current, { now = new Date().toISOString() } = {}) {
    const out = { ...item };
    const val = (k) => textOf(current[k]).trim();
    const changed = Object.keys(current).filter((k) => val(k) !== textOf(initial[k]).trim());
    const has = (k) => changed.includes(k);
    const put = (key, value) => { if (value === '') delete out[key]; else out[key] = value; };

    if (has('title')) put('title', val('title'));
    if (has('type') && val('type')) out.type = val('type');
    if (has('container')) put('container-title', val('container'));
    if (has('volume')) put('volume', val('volume'));
    if (has('issue')) put('issue', val('issue'));
    if (has('pages')) put('page', val('pages'));
    if (has('notes')) put('_notes', val('notes'));

    if (has('authors')) {
      // Names whose text the user left alone keep everything the form doesn't show.
      const names = parseAuthorsText(val('authors'), item.author);
      if (names.length) out.author = names; else delete out.author;
    }

    if (has('date')) {
      const text = val('date');
      if (!text) delete out.issued;
      else if (/^\d{1,4}(-\d{1,2}){0,2}$/.test(text)) out.issued = { 'date-parts': [validDateParts(text.split('-').map(Number))] };
      else {
        // Free text such as "Spring 2024": the formatter needs a year, the text is kept too.
        // Text without a year ("in press", "forthcoming") is kept as written.
        const year = text.match(/\b(\d{4})\b/);
        out.issued = year ? { 'date-parts': [[Number(year[1])]], raw: text } : { literal: text };
      }
    }

    if (has('identifier')) {
      const before = textOf(initial.identifier).trim();
      if (before) {
        if (item.DOI && String(item.DOI) === before) {
          delete out.DOI;
          if (out.URL === `https://doi.org/${before}`) delete out.URL; // derived from the old DOI
        } else if (item.URL === before) {
          delete out.URL;
        }
      }
      const after = val('identifier');
      if (after) {
        const id = classifyIdentifier(after);
        if (id.kind === 'doi') out.DOI = id.value;
        else if (id.kind === 'isbn') out.ISBN = id.value;
        else if (id.kind === 'pmid') out.PMID = id.value;
        else if (id.kind === 'arxiv') out.URL = id.url;
        else out.URL = after;
      }
    }

    if (has('tags')) {
      const tags = [...new Set(val('tags').split(',').map((t) => t.trim()).filter(Boolean))];
      if (tags.length) out._tags = tags; else delete out._tags;
    }

    if (has('project')) {
      const from = textOf(initial.project);
      const to = val('project') || 'default';
      const others = (Array.isArray(item._projectIds) ? item._projectIds : []).filter((p) => p !== from && p !== to);
      out._projectIds = [to, ...others];
      if (out._project === from) delete out._project;
    }

    if (changed.length) out._dateModified = now;
    return { item: out, changed };
  }

  // ---------------------------------------------------------------------------
  // Merging duplicates
  // ---------------------------------------------------------------------------

  function filledFieldCount(c) {
    return Object.entries(c || {}).filter(([k, v]) => k !== 'id' && !k.startsWith('_') && hasValue(v)).length;
  }

  function projectsOf(c) {
    if (Array.isArray(c._projectIds) && c._projectIds.length) return c._projectIds;
    if (c._project) return [c._project];
    return ['default'];
  }

  /**
   * Merge the entries at these positions into one. The most complete entry is kept, gaps
   * in it are filled from the others, and tags, projects, quotes, notes and stars are
   * combined, so nothing the user added to any copy is lost.
   * Returns the new library and the merged entry.
   */
  function pickable(citations, indices) {
    return [...new Set(indices)].filter((i) => citations[i] && typeof citations[i] === 'object');
  }

  /** Which of these entries a merge keeps: the most complete, the earliest on a tie. */
  function mergeKeepIndex(citations, indices) {
    const picked = pickable(citations, indices);
    if (!picked.length) return -1;
    return picked.reduce((best, i) => (filledFieldCount(citations[i]) > filledFieldCount(citations[best]) ? i : best), picked[0]);
  }

  function mergeDuplicates(citations, indices, { now = new Date().toISOString() } = {}) {
    const picked = pickable(citations, indices);
    if (picked.length < 2) return { citations, merged: citations[picked[0]] || null };

    const keepIndex = mergeKeepIndex(citations, picked);
    const kept = { ...citations[keepIndex] };
    const others = picked.filter((i) => i !== keepIndex).map((i) => citations[i]);
    const all = [citations[keepIndex], ...others];

    for (const other of others) {
      for (const [k, v] of Object.entries(other)) {
        if (k !== 'id' && !hasValue(kept[k]) && hasValue(v)) kept[k] = v;
      }
    }

    const tags = [...new Set(all.flatMap((c) => (Array.isArray(c._tags) ? c._tags : [])))];
    if (tags.length) kept._tags = tags;

    kept._projectIds = [...new Set(all.flatMap(projectsOf))];
    delete kept._project;

    const quotes = [];
    const quoteTexts = new Set();
    for (const c of all) {
      for (const q of Array.isArray(c._quotes) ? c._quotes : []) {
        const key = typeof q === 'object' ? q?.text : q;
        if (quoteTexts.has(key)) continue;
        quoteTexts.add(key);
        quotes.push(q);
      }
    }
    if (quotes.length) kept._quotes = quotes;

    const notes = [...new Set(all.map((c) => textOf(c._notes).trim()).filter(Boolean))];
    if (notes.length) kept._notes = notes.join('\n\n');

    if (all.some((c) => c._starred)) kept._starred = true;

    const added = all.map((c) => c._dateAdded).filter((d) => typeof d === 'string' && d).sort();
    if (added.length) kept._dateAdded = added[0];
    kept._dateModified = now;

    const drop = new Set(picked.filter((i) => i !== keepIndex));
    const next = citations.map((c, i) => (i === keepIndex ? kept : c)).filter((_, i) => !drop.has(i));
    return { citations: next, merged: kept };
  }

  // ---------------------------------------------------------------------------
  // Restore from backup
  // ---------------------------------------------------------------------------

  const BACKUP_KEYS = ['citations', 'projects', 'tags', 'defaultStyle', 'defaultLocale', 'theme',
    'lastProjectId', 'recentStyles', 'downloaded_style_ids', 'customStyles'];

  /** Check a parsed backup before it can replace anything. */
  function validateBackup(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: 'This file is not an Ibid backup.' };
    }
    if (!BACKUP_KEYS.some((key) => key in data)) {
      return { ok: false, error: 'This file is not an Ibid backup.' };
    }
    for (const key of ['citations', 'projects', 'tags']) {
      if (key in data && !Array.isArray(data[key])) {
        return { ok: false, error: `This backup is damaged: "${key}" is not a list.` };
      }
    }
    const bad = (data.citations || []).filter((c) => citationProblem(c));
    if (bad.length) {
      return { ok: false, error: `This backup is damaged: ${bad.length} citation entr${bad.length === 1 ? 'y is' : 'ies are'} not valid.` };
    }
    const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
    if ((data.projects || []).some((p) => !isObject(p) || (typeof p.id !== 'string' && typeof p.id !== 'number'))) {
      return { ok: false, error: 'This backup is damaged: a project in it is not valid.' };
    }
    if ((data.tags || []).some((t) => !isObject(t) || typeof t.name !== 'string')) {
      return { ok: false, error: 'This backup is damaged: a tag in it is not valid.' };
    }
    return { ok: true, citationCount: (data.citations || []).length, hasCitations: 'citations' in data };
  }

  /**
   * Why an entry from a file can't be used, or ''. Only shapes the app can't display are
   * rejected; unknown fields are kept, since a newer version may have written them.
   */
  function citationProblem(c) {
    if (!c || typeof c !== 'object' || Array.isArray(c)) return 'not an entry';
    const textLike = (v) => v === undefined || v === null || typeof v === 'string' || typeof v === 'number';
    if (!textLike(c.title) || !textLike(c.type) || !textLike(c.id)) return 'title, type or id is not text';
    for (const key of ['author', 'editor', '_tags', '_projectIds', '_quotes']) {
      if (c[key] !== undefined && c[key] !== null && !Array.isArray(c[key])) return `${key} is not a list`;
    }
    if (Array.isArray(c.author) && c.author.some((a) => !a || typeof a !== 'object')) return 'an author is not a name';
    if (Array.isArray(c._tags) && c._tags.some((t) => typeof t !== 'string')) return 'a tag is not text';
    if (c.issued !== undefined && c.issued !== null && typeof c.issued !== 'object') return 'the date is not valid';
    return '';
  }

  // ---------------------------------------------------------------------------
  // Styles
  // ---------------------------------------------------------------------------

  // Older style IDs that may be saved as a user's choice, mapped to the ID in the style list.
  const LEGACY_STYLE_IDS = {
    apa7: 'apa',
    apa6: 'apa-6th-edition',
    mla9: 'modern-language-association',
    'chicago17-author-date': 'chicago-author-date',
    'chicago16-author-date': 'chicago-author-date-16th-edition',
    harvard: 'harvard-cite-them-right',
  };

  function canonicalStyleId(id) {
    return LEGACY_STYLE_IDS[id] || id;
  }

  // ---------------------------------------------------------------------------
  // Storage
  // ---------------------------------------------------------------------------

  /** Save the library, turning a failed write into an error the UI can show. */
  async function saveCitations(citations) {
    try {
      await chrome.storage.local.set({ citations });
    } catch (err) {
      throw new Error(`Could not save your library: ${err.message || err}. Your previous library is unchanged.`);
    }
  }

  // Every Ibid page (popup, side panel, settings) shares this lock, so one page's
  // read-change-save of the library can't overlap another's and undo it.
  const LIBRARY_LOCK = 'ibid-library';

  function withLibraryLock(task) {
    const locks = globalThis.navigator?.locks;
    return locks?.request ? locks.request(LIBRARY_LOCK, task) : task();
  }

  /**
   * Change the library safely: reads the latest saved library while holding the lock,
   * applies `change`, and saves. `change` receives a copy of the list (entries are not
   * copied; replace an entry rather than editing it) and returns the new list, or null to
   * save nothing. It must not wait for the user: ask first, then call this.
   * With snapshotReason, the library is snapshotted first (see takeSnapshot).
   * Returns the saved list, or null if nothing was saved.
   */
  async function updateCitations(change, { snapshotReason } = {}) {
    return withLibraryLock(async () => {
      const { citations } = await chrome.storage.local.get(['citations']);
      const current = Array.isArray(citations) ? citations : [];
      const next = change(current.slice());
      if (!next) return null;
      if (snapshotReason && !(await takeSnapshot(snapshotReason))) {
        throw new Error('Could not save a backup of your library first, so nothing was changed.');
      }
      await saveCitations(next);
      return next;
    });
  }

  // ---------------------------------------------------------------------------
  // Formatted bibliography files
  // ---------------------------------------------------------------------------

  const HTML_ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

  function escapeHtmlText(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  /** Text Markdown would read as markup, escaped so it shows as written. */
  function escapeMarkdown(s) {
    return String(s).replace(/[\\`*_[\]<>#|~]/g, '\\$&');
  }

  /** A line starting "1." "-" "+" or "#" would become a list or heading: escape that start. */
  function escapeMarkdownLineStart(line) {
    return line.replace(/^(\s*)(\d+)\.(?=\s|$)/, '$1$2\\.').replace(/^(\s*)([-+])(?=\s|$)/, '$1\\$2');
  }

  /**
   * The engine's escaped bibliography HTML (only <i> <b> <u> <sup> <sub> <br> and a
   * small-caps <span>) as Markdown: italics and bold kept, everything else as plain text.
   */
  function bibliographyHtmlToMarkdown(html) {
    let out = '';
    let opened = ''; // a marker just written, which the next text's leading spaces go before
    for (const part of String(html).split(/(<[^>]*>)/)) {
      if (!part) continue;
      if (part.startsWith('<')) {
        const closing = part.startsWith('</');
        const tag = part.replace(/[<>/\s]/g, '').toLowerCase();
        const mark = tag === 'i' || tag === 'em' ? '*' : tag === 'b' || tag === 'strong' ? '**' : '';
        if (tag === 'br') { out += ' '; continue; }
        if (!mark) continue;
        if (closing) {
          // Emphasis must not end with a space: put the spaces after the marker
          const trail = out.match(/\s*$/)[0];
          out = out.slice(0, out.length - trail.length) + mark + trail;
          opened = '';
        } else {
          out += mark;
          opened = mark;
        }
      } else {
        let text = escapeMarkdown(part.replace(/&(amp|lt|gt|quot|#39);/g, (e) => HTML_ENTITIES[e]));
        if (opened) {
          const lead = text.match(/^\s*/)[0];
          if (lead) {
            out = out.slice(0, out.length - opened.length) + lead + opened;
            text = text.slice(lead.length);
          }
          opened = '';
        }
        out += text;
      }
    }
    return out;
  }

  /**
   * A bibliography file from the engine's entries ({label, text, html}, already sorted and
   * numbered by the style). format: 'text' | 'html' | 'markdown'.
   * Returns { data, filename, mime, clipboardHtml, clipboardText }.
   */
  function bibliographyFile(entries, format, { title = 'Bibliography' } = {}) {
    const list = Array.isArray(entries) ? entries : [];
    const plain = list.map((e) => (e.label ? `${e.label} ${e.text}` : e.text)).join('\n\n');
    const htmlEntries = list.map((e) => {
      const label = e.label ? `<span class="csl-label">${escapeHtmlText(e.label)}</span> ` : '';
      return `  <div class="csl-entry">${label}${e.html}</div>`;
    }).join('\n');
    const numbered = list.some((e) => e.label);
    const fragment = `<div class="csl-bib-body">\n${htmlEntries}\n</div>`;
    if (format === 'html') {
      const doc = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtmlText(title)}</title>
<style>
  body { font-family: Georgia, "Times New Roman", serif; line-height: 1.6; max-width: 42em; margin: 2em auto; padding: 0 1em; }
  .csl-entry { margin: 0 0 0.9em; ${numbered ? '' : 'padding-left: 2em; text-indent: -2em;'} }
</style>
</head>
<body>
<h1>${escapeHtmlText(title)}</h1>
${fragment}
</body>
</html>
`;
      return { data: doc, filename: 'bibliography.html', mime: 'text/html', clipboardHtml: fragment, clipboardText: plain };
    }
    if (format === 'markdown') {
      const md = list.map((e) => escapeMarkdownLineStart(`${e.label ? `${escapeMarkdown(e.label)} ` : ''}${bibliographyHtmlToMarkdown(e.html)}`)).join('\n\n');
      return { data: `# ${escapeMarkdown(title)}\n\n${md}\n`, filename: 'bibliography.md', mime: 'text/markdown', clipboardText: md };
    }
    return { data: `${plain}\n`, filename: 'bibliography.txt', mime: 'text/plain', clipboardHtml: fragment, clipboardText: plain };
  }

  // ---------------------------------------------------------------------------
  // PubMed
  // ---------------------------------------------------------------------------

  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

  /** "737-8" → "737-738": PubMed shortens page ranges; styles shorten them their own way. */
  function expandPageRange(pages) {
    const m = String(pages || '').match(/^\s*(\d+)\s*-\s*(\d+)\s*$/);
    if (!m || m[2].length >= m[1].length) return String(pages || '').trim();
    return `${m[1]}-${m[1].slice(0, m[1].length - m[2].length)}${m[2]}`;
  }

  /** PubMed's "Family Initials [Suffix]" ("WATSON JD", "de Azevedo WF Jr") as a CSL name. */
  function pubmedName(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return null;
    let suffix = '';
    if (parts.length > 2 && /^(Jr|Sr|I{2,3}|IV|2nd|3rd)\.?$/i.test(parts[parts.length - 1])) suffix = parts.pop();
    let given = '';
    if (parts.length > 1 && /^[A-Z]{1,4}$/.test(parts[parts.length - 1])) {
      given = parts.pop().split('').map((c) => `${c}.`).join(' ');
    }
    let family = parts.join(' ');
    // Older records are in capitals: WATSON → Watson
    if (family === family.toUpperCase() && /[A-Z]{2}/.test(family)) {
      family = family.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (c) => c.toUpperCase());
    }
    const out = { family };
    if (given) out.given = given;
    if (suffix) out.suffix = /\.$/.test(suffix) || /^I|^\d/.test(suffix) ? suffix : `${suffix}.`;
    return out;
  }

  /** "1953 Apr 25", "2020 Jan-Feb", "2019" → CSL date-parts. */
  function pubmedDate(pubdate) {
    const m = String(pubdate || '').match(/^(\d{4})(?:\s+([A-Za-z]{3}))?(?:\s+(\d{1,2}))?/);
    if (!m) return null;
    const parts = [Number(m[1])];
    const month = m[2] && MONTHS[m[2].toLowerCase()];
    if (month) {
      parts.push(month);
      if (m[3]) parts.push(Number(m[3]));
    }
    return { 'date-parts': [parts] };
  }

  /** One record from NCBI E-utilities esummary (db=pubmed, retmode=json) as a CSL item. */
  function pubmedSummaryToCsl(r, pmid) {
    if (!r || typeof r !== 'object' || r.error) return null;
    const ids = Object.fromEntries((Array.isArray(r.articleids) ? r.articleids : []).map((a) => [a.idtype, a.value]));
    const authors = (Array.isArray(r.authors) ? r.authors : [])
      .filter((a) => a && a.name && (a.authtype === 'Author' || a.authtype === 'CollectiveName' || !a.authtype))
      .map((a) => (a.authtype === 'CollectiveName' ? { literal: a.name } : pubmedName(a.name)))
      .filter(Boolean);
    const item = {
      type: 'article-journal',
      title: String(r.title || '').replace(/\.$/, '').trim() || undefined,
      author: authors.length ? authors : undefined,
      'container-title': String(r.fulljournalname || r.source || '').replace(/\s*\([^)]*\)\s*$/, '') || undefined,
      'container-title-short': r.source || undefined,
      volume: r.volume || undefined,
      issue: r.issue || undefined,
      page: expandPageRange(r.pages) || undefined,
      issued: pubmedDate(r.pubdate) || undefined,
      ISSN: r.issn || r.essn || undefined,
      DOI: ids.doi || undefined,
      PMID: String(pmid || ids.pubmed || r.uid || ''),
      PMCID: ids.pmc || undefined,
    };
    for (const k of Object.keys(item)) if (item[k] === undefined || item[k] === '') delete item[k];
    return item.title ? item : null;
  }

  // ---------------------------------------------------------------------------
  // Automatic snapshots
  // ---------------------------------------------------------------------------
  //
  // Before a change that affects many entries (bulk delete, merge, deleting a project,
  // restoring a backup), the library is copied so it can be put back from Settings.
  // Snapshots stay on the device. "Clear All Data" keeps them (it takes one first);
  // "Delete automatic backups" in Settings removes them.

  const SNAPSHOT_KEY = 'librarySnapshots';
  const MAX_SNAPSHOTS = 5;

  /**
   * Call while holding the library lock. Returns true when the library is safe to change:
   * a snapshot was saved, or there is nothing to keep (no citations, projects or tags).
   * Returns false when a snapshot was needed and couldn't be saved; callers that promise a
   * backup must then stop.
   */
  async function takeSnapshot(reason, { now = new Date().toISOString() } = {}) {
    try {
      const data = await chrome.storage.local.get(['citations', 'projects', 'tags', SNAPSHOT_KEY]);
      const filled = (v) => Array.isArray(v) && v.length > 0;
      if (!filled(data.citations) && !filled(data.projects) && !filled(data.tags)) return true;
      const earlier = Array.isArray(data[SNAPSHOT_KEY]) ? data[SNAPSHOT_KEY] : [];
      const snapshot = {
        at: now,
        reason: String(reason),
        citations: Array.isArray(data.citations) ? data.citations : [],
        projects: Array.isArray(data.projects) ? data.projects : [],
        tags: Array.isArray(data.tags) ? data.tags : [],
      };
      await chrome.storage.local.set({ [SNAPSHOT_KEY]: [snapshot, ...earlier].slice(0, MAX_SNAPSHOTS) });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * If the saved library has gone missing or is no longer a list, while a snapshot exists,
   * put the latest snapshot back. A damaged value is kept under `libraryDamagedCopy` first,
   * never deleted. An empty list is a real library (the user deleted everything) and is
   * left alone, as is a library with no snapshots.
   * Returns the reason of the snapshot put back, or ''.
   */
  async function recoverLibraryIfLost() {
    return withLibraryLock(async () => {
      const { citations } = await chrome.storage.local.get(['citations']);
      if (Array.isArray(citations)) return ''; // the usual case: the snapshots aren't read
      const data = await chrome.storage.local.get(['citations', 'projects', 'tags', SNAPSHOT_KEY]);
      const snapshot = (Array.isArray(data[SNAPSHOT_KEY]) ? data[SNAPSHOT_KEY] : [])
        .find((s) => s && Array.isArray(s.citations) && s.citations.length);
      if (!snapshot) return '';
      const put = { citations: snapshot.citations };
      if (data.citations !== undefined) put.libraryDamagedCopy = data.citations;
      if (!Array.isArray(data.projects)) put.projects = snapshot.projects || [];
      if (!Array.isArray(data.tags)) put.tags = snapshot.tags || [];
      await chrome.storage.local.set(put);
      return snapshot.reason || 'snapshot';
    });
  }

  async function listSnapshots() {
    const { [SNAPSHOT_KEY]: list } = await chrome.storage.local.get([SNAPSHOT_KEY]);
    return Array.isArray(list) ? list.filter((s) => s && Array.isArray(s.citations)) : [];
  }

  /** Put a snapshot back. The library as it is now is snapshotted first, so this can be undone too. */
  async function restoreSnapshot(at) {
    return withLibraryLock(async () => {
      const snapshot = (await listSnapshots()).find((s) => s.at === at);
      if (!snapshot) throw new Error('That automatic backup is no longer available.');
      if (!(await takeSnapshot('Before putting back an automatic backup'))) {
        throw new Error('Could not save a backup of your library first, so nothing was changed.');
      }
      await chrome.storage.local.set({ citations: snapshot.citations, projects: snapshot.projects, tags: snapshot.tags });
      return snapshot;
    });
  }

  const api = {
    escapeHtml,
    safeHttpUrl,
    safeColor,
    isPublicWebUrl,
    sanitizeRichText,
    htmlToText,
    isValidIsbn,
    looksLikeIsbn,
    findIsbnInUrl,
    classifyIdentifier,
    normalizeType,
    toDisplayItem,
    visitUrl,
    normalizeTitle,
    isbnNamesWork,
    titleIsDistinctive,
    validDateParts,
    findDuplicate,
    pickExtras,
    mergeIntoExisting,
    uniqueId,
    removeFirstById,
    citationRefs,
    indexOfRef,
    sameEntry,
    removeIndices,
    findSavedMatch,
    describeChanges,
    editFormValues,
    applyEditForm,
    parseNameText,
    authorsToText,
    parseAuthorsText,
    mergeDuplicates,
    mergeKeepIndex,
    SOURCE_TYPES,
    typeLabel,
    validateBackup,
    citationProblem,
    canonicalStyleId,
    saveCitations,
    withLibraryLock,
    updateCitations,
    takeSnapshot,
    listSnapshots,
    restoreSnapshot,
    recoverLibraryIfLost,
    bibliographyFile,
    shareableUrl,
    SCHOLARLY_ORIGINS,
    hasScholarlyAccess,
    requestScholarlyAccess,
    revokeScholarlyAccess,
    bibliographyHtmlToMarkdown,
    expandPageRange,
    pubmedName,
    pubmedSummaryToCsl,
    BACKUP_KEYS,
  };

  root.IbidUtils = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
