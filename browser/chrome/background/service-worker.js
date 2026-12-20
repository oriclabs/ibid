// Ibid — Background Service Worker (Manifest V3)
// Initializes WASM engine, handles messages, context menus, commands

import init, { IbidEngine, version } from '../wasm/ibid_core.js';
import '../shared/item-utils.js';
import { resolveIdentifier, resolveByTitle, resolveDoiByContentNegotiation } from './resolver.js';
import { BUNDLED_STYLES, STYLE_INDEX } from '../styles/bundled-styles.js';
import * as fallback from './fallback-parsers.js';

let engine = null;
let wasmReady = false;
let wasmError = null;
let styleCache = {};

// ---------------------------------------------------------------------------
// WASM Initialization
// ---------------------------------------------------------------------------

// If the engine crashes on some input (a Rust panic traps WebAssembly), that engine object
// can't be used again: every later call would fail until the worker restarted. Calls go
// through this wrapper, which replaces a crashed engine with a fresh one. The crash itself
// still reaches the caller, which reports it or falls back as it does for any error.
let rawEngine = null;
const guardedEngine = new Proxy({}, {
  get(_, prop) {
    const value = rawEngine?.[prop];
    if (typeof value !== 'function') return value;
    return (...args) => {
      try {
        return value.apply(rawEngine, args);
      } catch (err) {
        if (err instanceof WebAssembly.RuntimeError) {
          console.warn('[Ibid] Citation engine crashed; starting a fresh one.', err);
          try { rawEngine = new IbidEngine(); } catch { /* the next call will report it */ }
        }
        throw err;
      }
    };
  },
});

async function initWasm() {
  try {
    const wasmUrl = chrome.runtime.getURL('wasm/ibid_core_bg.wasm');
    await init(wasmUrl);
    rawEngine = new IbidEngine();
    engine = guardedEngine;
    wasmReady = true;
    wasmError = null;
    console.log(`[Ibid] WASM engine v${version()} ready`);
  } catch (err) {
    wasmError = err.message || 'Unknown WASM initialization error';
    console.error('[Ibid] WASM init failed:', err);
  }
}

// Messages wait for this, so a worker that has just woken up still uses the real engine.
const wasmInit = initWasm();

// ---------------------------------------------------------------------------
// Style loading — 68 styles bundled offline, more downloadable from CSL repo
// ---------------------------------------------------------------------------

// Editions that ship as their own file but aren't in the style list
const EXTRA_STYLE_FILES = { 'mla8': 'styles/csl/mla8.csl' };

// A PDF larger than this isn't read for its text (the page's own scan has its identifiers)
const MAX_PDF_BYTES = 50 * 1024 * 1024;

// PDFs the page has already downloaded arrive here in parts (see pdf-extractor.js)
const pdfUploads = new Map(); // id → { parts, size, chunks, received, timer }

function base64Bytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Take one part of an uploaded PDF; the whole file once every part is in, else null. */
function receivePdfPart({ id, part, parts, size, data }) {
  if (typeof id !== 'string' || !id || id.length > 100) throw new Error('Bad PDF upload');
  if (!(Number.isInteger(size) && size > 0 && size <= MAX_PDF_BYTES)) throw new Error('The PDF is too large to read its text');
  if (!(Number.isInteger(parts) && parts >= 1 && parts <= 64 && Number.isInteger(part) && part >= 0 && part < parts)) {
    throw new Error('Bad PDF upload');
  }
  let upload = pdfUploads.get(id);
  if (!upload) {
    // At most a few at once; an abandoned one is forgotten after a minute
    if (pdfUploads.size >= 3) {
      const [oldest] = pdfUploads.keys();
      clearTimeout(pdfUploads.get(oldest).timer);
      pdfUploads.delete(oldest);
    }
    upload = { parts, size, chunks: new Array(parts), received: 0, timer: setTimeout(() => pdfUploads.delete(id), 60000) };
    pdfUploads.set(id, upload);
  }
  if (upload.parts !== parts || upload.size !== size) throw new Error('Bad PDF upload');
  if (!upload.chunks[part]) {
    upload.chunks[part] = base64Bytes(data);
    upload.received++;
  }
  if (upload.received < parts) return null;
  clearTimeout(upload.timer);
  pdfUploads.delete(id);
  const total = upload.chunks.reduce((n, c) => n + c.length, 0);
  if (total !== size) throw new Error('Bad PDF upload');
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const c of upload.chunks) { bytes.set(c, at); at += c.length; }
  return bytes;
}

/** A response body as bytes, refusing one larger than `max` without reading all of it. */
async function readCapped(res, max) {
  const declared = Number(res.headers.get('content-length'));
  if (declared > max) throw new Error('The PDF is too large to read its text');
  const tooLarge = () => new Error('The PDF is too large to read its text');
  if (!res.body?.getReader) {
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > max) throw tooLarge();
    return bytes;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) { await reader.cancel().catch(() => {}); throw tooLarge(); }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

/** The character for a numeric HTML entity, or the entity as written when it names none. */
function codePoint(n, original) {
  return Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : original;
}

async function loadStyleXml(styleId) {
  // Resolve legacy style IDs saved by earlier versions
  styleId = globalThis.IbidUtils.canonicalStyleId(styleId);
  // A style name is one path segment of the CSL repository; anything else (such as "../")
  // could point the fetch at another repository.
  if (!/^[a-z0-9._-]+$/i.test(String(styleId)) || String(styleId).includes('..')) {
    throw new Error(`Unknown style: ${styleId}`);
  }

  if (styleCache[styleId]) return styleCache[styleId];

  if (EXTRA_STYLE_FILES[styleId]) {
    const res = await fetch(chrome.runtime.getURL(EXTRA_STYLE_FILES[styleId]));
    if (!res.ok) throw new Error(`Failed to load style: ${res.status}`);
    styleCache[styleId] = await res.text();
    return styleCache[styleId];
  }

  // 1. Try bundled styles (68 offline, no network needed)
  const bundled = BUNDLED_STYLES[styleId];
  if (bundled) {
    const url = chrome.runtime.getURL(bundled.path);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to load style: ${res.status}`);
    const xml = await res.text();
    styleCache[styleId] = xml;
    return xml;
  }

  // 2. Try previously downloaded styles (cached in chrome.storage.local)
  const cacheKey = `csl_cache_${styleId}`;
  const cached = await chrome.storage.local.get([cacheKey]);
  if (cached[cacheKey]) {
    styleCache[styleId] = cached[cacheKey];
    return cached[cacheKey];
  }

  // 3. Download from official CSL repository on GitHub
  const githubUrl = `https://raw.githubusercontent.com/citation-style-language/styles/master/${styleId}.csl`;
  try {
    const res = await fetch(githubUrl, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`Style not found: ${styleId}`);
    const xml = await res.text();
    // Validate it's actual CSL XML
    if (!xml.includes('<style') || !xml.includes('purl.org/net/xbiblio/csl')) {
      throw new Error('Invalid CSL style file');
    }
    // Cache in memory and storage
    styleCache[styleId] = xml;
    await chrome.storage.local.set({ [cacheKey]: xml });
    return xml;
  } catch (e) {
    throw new Error(`Style "${styleId}" not available. ${e.message}`);
  }
}

// ---------------------------------------------------------------------------
// Context Menus
// ---------------------------------------------------------------------------

// Saved data survives updates untouched. As a safety net, each update first copies the
// library into the automatic backups (Settings → Automatic backups), and a library that is
// found missing or damaged is put back from the latest copy without the user doing anything.
const libraryCheck = (async () => {
  try {
    const restored = await globalThis.IbidUtils.recoverLibraryIfLost();
    if (restored) console.warn(`[Ibid] The library was missing or damaged; put back the copy taken "${restored}".`);
  } catch (err) {
    console.error('[Ibid] Library check failed:', err);
  }
})();

chrome.runtime.onInstalled.addListener(async (details) => {
  if (details.reason === 'install' || details.reason === 'update') {
    await libraryCheck;
    // Browsers can report an install when a saved library is already there (an extension
    // loaded again from disk, for one), so that is handled as an update too.
    const { citations } = await chrome.storage.local.get(['citations']);
    const hasLibrary = Array.isArray(citations) && citations.length > 0;
    if (hasLibrary) {
      const { version } = chrome.runtime.getManifest();
      const reason = details.reason === 'update' && details.previousVersion
        ? `When Ibid updated from ${details.previousVersion} to ${version}`
        : `When Ibid ${version} started with your saved library`;
      await globalThis.IbidUtils.withLibraryLock(() => globalThis.IbidUtils.takeSnapshot(reason)).catch(() => {});
    } else if (details.reason === 'install') {
      // A new user: show the welcome page
      chrome.tabs.create({ url: chrome.runtime.getURL('onboarding/welcome.html') });
    }
  }

  // Remove existing menu items first, then recreate (prevents duplicate ID error on reload)
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({ id: 'ibid-cite-page', title: 'Cite this page', contexts: ['page'] });
  chrome.contextMenus.create({ id: 'ibid-cite-link', title: 'Cite linked page', contexts: ['link'] });
  chrome.contextMenus.create({ id: 'ibid-lookup-selection', title: 'Look up selected DOI/ISBN', contexts: ['selection'] });
  chrome.contextMenus.create({ id: 'ibid-import-dois', title: 'Import DOIs from selection', contexts: ['selection'] });
});

// Badge: show citation count on extension icon
async function updateBadge() {
  // Use chrome.storage.local as single source of truth (consistent with popup + side panel)
  const { citations = [] } = await chrome.storage.local.get(['citations']);
  if (citations.length > 0) {
    chrome.action.setBadgeText({ text: citations.length > 999 ? '999+' : citations.length.toString() });
    chrome.action.setBadgeBackgroundColor({ color: '#f49707' });
  } else {
    chrome.action.setBadgeText({ text: '' });
  }
}

// Update badge on startup and when citations change
updateBadge();
chrome.storage.onChanged.addListener((changes) => {
  if (changes.citations) updateBadge();
});

// Open the popup, which reads the page itself. Browsers can refuse this outside a direct
// user action, so point the user at the toolbar icon when that happens.
function openCitePopup(hint = 'Click the Ibid icon to cite this page') {
  const showHint = () => {
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setBadgeBackgroundColor({ color: '#d87102' });
    chrome.action.setTitle({ title: `Ibid — ${hint}` });
    setTimeout(() => { updateBadge(); chrome.action.setTitle({ title: 'Ibid — Cite this page' }); }, 8000);
  };
  try {
    const opened = chrome.action.openPopup?.();
    if (opened?.catch) opened.catch(showHint);
    else if (!chrome.action.openPopup) showHint();
  } catch {
    showHint();
  }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  // Must run before anything is awaited: some browsers only allow this during the click.
  if (info.menuItemId === 'ibid-cite-page') {
    openCitePopup();
    return;
  }

  // Inject content script on demand
  if (tab?.id > 0) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['shared/identifiers.js', 'content/extractor.js'],
      });
    } catch (e) { /* may already be injected or restricted page */ }
  }

  if (info.menuItemId === 'ibid-cite-link') {
    // Extract DOI or ISBN from the linked URL and resolve metadata
    if (info.linkUrl) {
      const doiMatch = info.linkUrl.match(/10\.\d{4,}\/[^\s&?#]+/);
      const isbn = doiMatch ? null : globalThis.IbidUtils.findIsbnInUrl(info.linkUrl);
      const identifier = doiMatch ? doiMatch[0].replace(/[.,;:)\]}>]+$/, '') : isbn;

      let resolved = null;
      if (identifier) {
        try { resolved = await resolveIdentifier(identifier); } catch {}
      }

      if (resolved) {
        const meta = { ...resolved, _sourceUrl: info.linkUrl };
        if (doiMatch) meta.DOI = identifier;
        else meta.ISBN = identifier;
        await chrome.storage.session.set({ ibid_link_cite: meta });
        openCitePopup('Citation ready. Click the Ibid icon to review it');
      } else {
        // No usable identifier — open the page so the user can cite it with full extraction
        chrome.tabs.create({ url: info.linkUrl });
      }
    }
  } else if (info.menuItemId === 'ibid-lookup-selection') {
    // Look up selected text as a DOI/ISBN/PMID — extract identifier from messy text
    let text = (info.selectionText || '').trim();
    // Extract DOI from anywhere in the selection (handles prefixes, URLs, garbage chars)
    const doiInText = text.match(/10\.\d{4,}\/[^\s"'<>)\]},;]{3,}/);
    if (doiInText) {
      text = doiInText[0].replace(/[.,;:)\]}>]+$/, '');
    } else {
      // Try ISBN, PMID patterns
      const isbnMatch = text.match(/(?:978|979)[\d-]{10,}/);
      const pmidMatch = text.match(/(?:pmid:?\s*)(\d{5,})/i);
      if (isbnMatch) text = isbnMatch[0];
      else if (pmidMatch) text = `PMID:${pmidMatch[1]}`;
    }
    if (text) {
      try {
        const res = await resolveIdentifier(text);
        if (res) {
          await chrome.storage.session.set({ ibid_link_cite: { ...res, _sourceUrl: tab?.url } });
          openCitePopup('Citation ready. Click the Ibid icon to review it');
        } else {
          await chrome.storage.session.set({ ibid_link_cite: { _error: `Could not resolve "${text.substring(0, 50)}". Not a valid DOI, ISBN, or PMID.` } });
          openCitePopup('Lookup failed. Click the Ibid icon for details');
        }
      } catch (e) {
        await chrome.storage.session.set({ ibid_link_cite: { _error: `Lookup failed: ${e.message || 'network error'}` } });
        openCitePopup('Lookup failed. Click the Ibid icon for details');
      }
    }
  } else if (info.menuItemId === 'ibid-import-dois') {
    // Extract all DOIs from selected text
    // Chrome's selectionText replaces newlines with spaces, breaking DOIs that wrap across lines
    // e.g. "10.5172/ conu.2009" → rejoin by removing spaces after /
    const text = (info.selectionText || '')
      .replace(/[\r\n]+/g, ' ')
      .replace(/(10\.\d{4,}\/)\s+/g, '$1')
      .replace(/(doi\.org\/)\s+/g, '$1')
      .replace(/(\d)\s+(\.)/g, '$1$2')
      .replace(/\/\s+/g, '/');
    const dois = [...text.matchAll(/10\.\d{4,}\/[^\s"'<>)\]},;]{3,}/g)]
      .map(m => m[0].replace(/[.,;:)\]}>]+$/, ''));
    const unique = [...new Set(dois)];

    if (unique.length === 0) {
      // Flash badge red briefly
      chrome.action.setBadgeText({ text: '✗' });
      chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
      chrome.action.setTitle({ title: 'Ibid — No DOIs found in selection' });
      setTimeout(() => { updateBadge(); chrome.action.setTitle({ title: 'Ibid — Cite this page' }); }, 5000);
      return;
    }

    // Get existing pending imports and library citations to skip duplicates
    let pending = [];
    try {
      const { ibid_bulk_import: prev } = await chrome.storage.session.get(['ibid_bulk_import']);
      if (prev) {
        const parsed = JSON.parse(prev);
        if (Array.isArray(parsed)) pending = parsed;
        else if (Array.isArray(parsed?.pending)) pending = parsed.pending;
      }
    } catch {}
    const { citations: libCitations = [] } = await chrome.storage.local.get(['citations']);

    const alreadyHave = new Set([
      ...pending.map(e => e.DOI).filter(Boolean),
      ...libCitations.map(c => c.DOI).filter(Boolean),
    ]);

    // Filter out DOIs we already have
    const toResolve = unique.filter(doi => !alreadyHave.has(doi));

    if (toResolve.length === 0 && pending.length > 0) {
      // All DOIs already pending or in library
      chrome.action.setBadgeText({ text: `+${pending.length}` });
      chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
      chrome.action.setTitle({ title: `Ibid — All DOIs already pending or in library.` });
      setTimeout(() => { updateBadge(); chrome.action.setTitle({ title: 'Ibid — Cite this page' }); }, 5000);
      return;
    }

    // Signal "loading" immediately so sidepanel can show progress
    if (toResolve.length > 0) {
      await chrome.storage.session.set({
        ibid_bulk_import: JSON.stringify({ _loading: true, count: toResolve.length, startedAt: Date.now(), pending })
      });
    }

    // Resolve only new DOIs sequentially with rate limiting
    const resolved = [];
    for (let i = 0; i < toResolve.length; i++) {
      try {
        const res = await resolveIdentifier(toResolve[i]);
        if (res) resolved.push({ id: toResolve[i], ...res, DOI: toResolve[i] });
      } catch {}
      if (i < toResolve.length - 1) {
        await new Promise(r => setTimeout(r, 500));
      }
    }

    // Merge with pending
    const merged = [...pending, ...resolved];
    if (merged.length > 0) {
      await chrome.storage.session.set({ ibid_bulk_import: JSON.stringify(merged, null, 2) });
    } else {
      // Nothing resolved: clear the loading signal so the side panel doesn't wait forever
      await chrome.storage.session.remove(['ibid_bulk_import']);
      chrome.action.setBadgeText({ text: '✗' });
      chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
      chrome.action.setTitle({ title: 'Ibid — Could not resolve those DOIs' });
      setTimeout(() => { updateBadge(); chrome.action.setTitle({ title: 'Ibid — Cite this page' }); }, 5000);
      return;
    }

    // Flash badge green with total pending count
    chrome.action.setBadgeText({ text: `+${merged.length}` });
    chrome.action.setBadgeBackgroundColor({ color: '#10b981' });
    chrome.action.setTitle({ title: `Ibid — ${merged.length} DOI(s) ready. Open your library in the side panel to import them.` });
    setTimeout(() => { updateBadge(); chrome.action.setTitle({ title: 'Ibid — Cite this page' }); }, 10000);
  }
});

// ---------------------------------------------------------------------------
// Commands (keyboard shortcuts)
// ---------------------------------------------------------------------------

chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'cite-page') openCitePopup();
  if (command === 'open-side-panel') {
    // Opened straight away: the shortcut's user gesture is lost after any await
    const target = tab?.windowId != null ? { windowId: tab.windowId } : null;
    if (target && chrome.sidePanel?.open) {
      chrome.sidePanel.open(target).catch((err) => console.warn('[Ibid] Could not open the side panel:', err));
    }
  }
});

// ---------------------------------------------------------------------------
// Omnibox: type "cite" in address bar
// ---------------------------------------------------------------------------

// The window the address bar is being typed in, found while typing so that Enter can open
// the side panel straight away (an await there would lose the user gesture it needs)
let omniboxWindowId = null;

chrome.omnibox.onInputStarted.addListener(() => {
  chrome.omnibox.setDefaultSuggestion({
    description: 'Type a DOI, ISBN, PMID or arXiv ID to cite it, or words to search your library'
  });
  chrome.windows?.getCurrent?.().then((w) => { omniboxWindowId = w.id; }).catch(() => {});
});

/** An identifier typed in the address bar ("doi:…", "isbn:…", a bare DOI or ISBN…), or null. */
function omniboxIdentifier(text) {
  const t = text.trim();
  const tagged = t.match(/^(doi|isbn|pmid|arxiv):\s*(\S.*)$/i);
  if (tagged) return tagged[1].toLowerCase() === 'doi' || tagged[1].toLowerCase() === 'isbn' ? tagged[2].trim() : `${tagged[1].toLowerCase()}:${tagged[2].trim()}`;
  if (/^10\.\d{4,}\/\S+$/.test(t)) return t;
  if (/^(97[89])?\d{9}[\dXx]$/.test(t.replace(/[-\s]/g, ''))) return t;
  return null;
}

function escapeOmnibox(s) {
  // Chrome reads suggestion descriptions as XML
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
}

chrome.omnibox.onInputChanged.addListener(async (text, suggest) => {
  const raw = text.trim();
  const query = raw.toLowerCase();
  if (!query) return;

  const suggestions = [];

  if (/^10\.\d{4,}/.test(raw) || /^doi:/i.test(raw)) {
    suggestions.push({ content: `doi:${raw.replace(/^doi:\s*/i, '')}`, description: `Cite DOI ${escapeOmnibox(raw.replace(/^doi:\s*/i, ''))}` });
  }
  if (/^isbn:/i.test(raw) || /^(97[89])?\d{9}[\dXx]$/.test(raw.replace(/[-\s]/g, ''))) {
    suggestions.push({ content: `isbn:${raw.replace(/^isbn:\s*/i, '')}`, description: `Cite ISBN ${escapeOmnibox(raw.replace(/^isbn:\s*/i, ''))}` });
  }
  if (/^pmid:/i.test(raw) || /^\d{6,9}$/.test(raw)) {
    suggestions.push({ content: `pmid:${raw.replace(/^pmid:\s*/i, '')}`, description: `Cite PubMed article ${escapeOmnibox(raw.replace(/^pmid:\s*/i, ''))}` });
  }

  // Library matches: choosing one opens the library searched for it
  try {
    const { citations = [] } = await chrome.storage.local.get(['citations']);
    const matches = citations.filter((c) =>
      (typeof c.title === 'string' && c.title.toLowerCase().includes(query)) ||
      (Array.isArray(c.author) && c.author.some((a) => [a?.family, a?.literal].some((n) => typeof n === 'string' && n.toLowerCase().includes(query))))
    ).slice(0, 5);

    for (const c of matches) {
      const author = c.author?.[0]?.family || c.author?.[0]?.literal || '';
      const year = c.issued?.['date-parts']?.[0]?.[0] || '';
      suggestions.push({
        content: `library:${String(c.title || author).slice(0, 200)}`,
        description: `In your library: ${escapeOmnibox(author)}${year ? ` (${year})` : ''} — ${escapeOmnibox(String(c.title || '').slice(0, 60))}`,
      });
    }
  } catch {}

  suggest(suggestions);
});

chrome.omnibox.onInputEntered.addListener((text) => {
  const t = text.trim();

  // Words (or a library suggestion): open the library searched for them. The panel opens
  // first, before anything is awaited, and reads the search from session storage.
  const identifier = omniboxIdentifier(t);
  if (!identifier && !/^https?:\/\//i.test(t)) {
    const search = t.replace(/^library:/, '').trim();
    chrome.storage.session.set({ ibid_library_search: { query: search, at: Date.now() } }).catch(() => {});
    if (chrome.sidePanel?.open && omniboxWindowId != null) {
      chrome.sidePanel.open({ windowId: omniboxWindowId }).catch(() => {});
    } else {
      chrome.sidebarAction?.open?.(); // Firefox
    }
    return;
  }

  if (/^https?:\/\//i.test(t)) {
    chrome.tabs.update({ url: t });
    return;
  }

  // An identifier: look it up, then offer it in the popup, as "Cite link" does
  (async () => {
    let resolved = null;
    try { resolved = await resolveIdentifier(identifier); } catch {}
    if (resolved) {
      await chrome.storage.session.set({ ibid_link_cite: { ...resolved } });
      openCitePopup('Citation ready. Click the Ibid icon to review it');
    } else if (/^10\.\d{4,}\//.test(identifier)) {
      chrome.tabs.create({ url: `https://doi.org/${identifier}` });
    } else {
      chrome.action.setTitle({ title: `Ibid — Could not find ${identifier}` });
    }
  })();
});

// ---------------------------------------------------------------------------
// Message handling
// ---------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Handle async responses
  handleMessage(message).then(sendResponse).catch((err) => {
    sendResponse({ error: err.toString() });
  });
  return true; // keep channel open for async
});

async function handleMessage(message) {
  if (message.action === 'getVersion') {
    return {
      version: wasmReady ? version() : '(loading...)',
      wasmReady,
      wasmError,
    };
  }

  await wasmInit;

  if (message.action === 'getStyles') {
    // Return bundled styles + any previously downloaded styles from the registry
    const bundled = Object.entries(BUNDLED_STYLES).map(([id, info]) => ({
      id, name: info.name, group: info.group, field: info.field, bundled: true,
    }));
    // Editions with their own file that the registry doesn't list
    const mla = bundled.findIndex((s) => s.id === 'modern-language-association');
    bundled.splice(mla + 1, 0, {
      id: 'mla8', name: 'MLA 8th Edition', group: bundled[mla]?.group || 'Humanities', field: 'humanities', bundled: true,
    });
    // Check for cached downloaded style IDs
    const { downloaded_style_ids: downloadedIds = [] } = await chrome.storage.local.get(['downloaded_style_ids']);
    const downloaded = downloadedIds.map(s => ({
      id: s.id, name: s.name, group: s.group || 'Downloaded', field: s.field || 'generic', bundled: false,
    }));
    return { styles: [...bundled, ...downloaded] };
  }

  // Download and cache a style from the official CSL repository
  if (message.action === 'downloadStyle') {
    const styleId = message.styleId;
    if (!styleId) return { error: 'No style ID provided' };
    try {
      const xml = await loadStyleXml(styleId);
      // Extract style name from the XML
      const titleMatch = xml.match(/<title>([^<]+)<\/title>/);
      const name = titleMatch ? titleMatch[1] : styleId;
      const groupMatch = xml.match(/<category\s+field="([^"]+)"/);
      const field = groupMatch ? groupMatch[1] : 'generic';
      // Track in downloaded styles list
      const { downloaded_style_ids: existing = [] } = await chrome.storage.local.get(['downloaded_style_ids']);
      if (!existing.find(s => s.id === styleId)) {
        existing.push({ id: styleId, name, group: 'Downloaded', field });
        await chrome.storage.local.set({ downloaded_style_ids: existing });
      }
      return { success: true, name, styleId };
    } catch (e) {
      return { error: e.message };
    }
  }

  // Search the official CSL repository for styles by name
  if (message.action === 'searchRemoteStyles') {
    const query = (message.query || '').toLowerCase().trim();
    if (!query || query.length < 2) return { styles: [] };
    try {
      // Fetch the file list from GitHub API (cached in memory for the session)
      if (!globalThis._cslFileList) {
        const res = await fetch(
          'https://api.github.com/repos/citation-style-language/styles/git/trees/master',
          { signal: AbortSignal.timeout(10000) }
        );
        if (!res.ok) return { styles: [], error: 'GitHub API unavailable' };
        const data = await res.json();
        globalThis._cslFileList = data.tree
          .filter(f => f.path.endsWith('.csl') && f.type === 'blob')
          .map(f => f.path.replace('.csl', ''));
      }
      // Filter by query
      const matches = globalThis._cslFileList
        .filter(id => id.includes(query) || id.replace(/-/g, ' ').includes(query))
        .slice(0, 30)
        .map(id => ({
          id,
          name: id.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase()),
          group: 'CSL Repository',
          field: 'generic',
          bundled: false,
          remote: true,
        }));
      return { styles: matches };
    } catch (e) {
      return { styles: [], error: e.message };
    }
  }

  // Search styles — all 68 bundled styles, offline
  if (message.action === 'searchStyles') {
    const query = (message.query || '').toLowerCase();
    const results = STYLE_INDEX.filter((s) =>
      s.name.toLowerCase().includes(query) ||
      s.id.toLowerCase().includes(query) ||
      s.field.toLowerCase().includes(query)
    );
    return { styles: results };
  }

  // Resolve by title search — doesn't need WASM
  if (message.action === 'resolveByTitle') {
    try {
      const resolved = await resolveByTitle(message.title, { strict: !!message.strict });
      if (resolved) return { resolved, source: resolved._source || 'unknown' };
      return { error: 'No match found' };
    } catch (err) {
      return { error: err.toString() };
    }
  }

  // Resolve identifier — doesn't need WASM
  if (message.action === 'resolve') {
    try {
      const resolved = await resolveIdentifier(message.identifier);
      if (resolved) {
        return { resolved, source: resolved._source || 'unknown' };
      }
      return { error: 'Could not resolve identifier' };
    } catch (err) {
      return { error: err.toString() };
    }
  }

  // ---------------------------------------------------------------------------
  // Import/Export — WASM preferred, JS fallback when unavailable
  // ---------------------------------------------------------------------------

  if (message.action === 'parseImport') {
    const { text, format } = message;

    // Try WASM first
    let engineError = null;
    if (wasmReady) {
      try {
        let resultJson;
        if (format === 'bibtex' || format === 'bib') resultJson = engine.parseBibtex(text);
        else if (format === 'ris') resultJson = engine.parseRis(text);
        else if (format === 'csl-json' || format === 'json') resultJson = engine.parseCslJson(text);
        else if (format === 'endnote-xml' || format === 'endnote') resultJson = engine.parseEndnoteXml(text);
        else if (format === 'medline' || format === 'nbib') resultJson = engine.parseMedline(text);
        else if (format === 'csv') resultJson = engine.parseCsv(text, ',');
        else if (format === 'tsv') resultJson = engine.parseCsv(text, '\t');
        else {
          // Auto-detect
          const t = text.trimStart();
          if (t.startsWith('@')) resultJson = engine.parseBibtex(text);
          else if (t.startsWith('TY  -') || t.match(/^[A-Z]{2}\s\s-/)) resultJson = engine.parseRis(text);
          else if (t.startsWith('[') || t.startsWith('{')) resultJson = engine.parseCslJson(text);
          else if (t.startsWith('<?xml') || t.startsWith('<xml') || t.startsWith('<records')) resultJson = engine.parseEndnoteXml(text);
          else if (t.startsWith('PMID-')) resultJson = engine.parseMedline(text);
          else if (t.includes('\t') && t.split('\n')[0].split('\t').length >= 3) resultJson = engine.parseCsv(text, '\t');
          else if (t.split('\n')[0].split(',').length >= 3) resultJson = engine.parseCsv(text, ',');
          else throw new Error('Unknown format — try JS fallback');
        }
        return JSON.parse(resultJson);
      } catch (err) {
        // WASM parse failed — try JS fallback
        engineError = err;
        console.warn('[Ibid] WASM parse failed, trying JS fallback:', err);
      }
    }

    // JS fallback
    try {
      if (format === 'bibtex' || format === 'bib') return fallback.parseBibtex(text);
      if (format === 'ris') return fallback.parseRis(text);
      if (format === 'csl-json' || format === 'json') return fallback.parseCslJson(text);
      // Auto-detect for JS fallback
      const result = fallback.autoDetectAndParse(text);
      // CSV, TSV, EndNote XML and MEDLINE have no fallback: when the engine couldn't read the
      // file, say that, rather than suggesting a reload that won't help.
      if (engineError && !result?.count && (result?.errors || []).some((e) => /requires the WASM engine/.test(e))) {
        return { entries: [], count: 0, errors: [`This file could not be read: ${engineError.message || engineError}. Check that it is a complete export from your reference manager.`] };
      }
      return result;
    } catch (err) {
      return { error: `Parse failed: ${err.message}` };
    }
  }

  if (message.action === 'export') {
    const { items, format, options } = message;

    // Formats that don't need WASM
    if (format === 'csl-json' || format === 'json') {
      // A bibliography file is for sharing: Ibid's own fields (notes, quotes, the page it was
      // saved from, projects, tags, stars) start with "_" and stay out of it, and so does the
      // abstract unless it was asked for. Settings > Backup keeps everything.
      const shared = (items || []).map((item) => {
        const out = {};
        for (const [key, value] of Object.entries(item || {})) {
          if (key.startsWith('_')) continue;
          if (key === 'abstract' && !options?.includeAbstract) continue;
          out[key] = value;
        }
        return out;
      });
      return { data: JSON.stringify(shared, null, 2), filename: 'bibliography.json', mime: 'application/json' };
    }

    // A formatted bibliography: the engine sorts and numbers it the way the style says
    if (format === 'text' || format === 'html' || format === 'markdown') {
      if (!wasmReady) return { error: 'Citation engine loading. Try again in a moment.', wasmLoading: true };
      try {
        const xml = message.styleXml || (await loadStyleXml(message.styleId || 'apa7'));
        engine.loadStyle(xml);
        const entries = JSON.parse(engine.renderBibliographyList(JSON.stringify(items)));
        return globalThis.IbidUtils.bibliographyFile(entries, format);
      } catch (err) {
        return { error: `Could not format the bibliography: ${err.message || err}` };
      }
    }

    // Try WASM first
    if (wasmReady) {
      try {
        const itemsJson = JSON.stringify(items);
        if (format === 'bibtex' || format === 'bib') {
          return { data: engine.exportBibtex(itemsJson, JSON.stringify(options || {})), filename: 'bibliography.bib', mime: 'application/x-bibtex' };
        } else if (format === 'ris') {
          return { data: engine.exportRis(itemsJson), filename: 'bibliography.ris', mime: 'application/x-research-info-systems' };
        } else if (format === 'csv') {
          return { data: engine.exportCsv(itemsJson, ','), filename: 'bibliography.csv', mime: 'text/csv' };
        } else if (format === 'tsv') {
          return { data: engine.exportCsv(itemsJson, '\t'), filename: 'bibliography.tsv', mime: 'text/tab-separated-values' };
        } else if (format === 'word-xml') {
          return { data: engine.exportWordXml(itemsJson), filename: 'bibliography.xml', mime: 'application/xml' };
        } else if (format === 'yaml') {
          return { data: engine.exportYaml(itemsJson), filename: 'bibliography.yaml', mime: 'text/yaml' };
        }
      } catch (err) {
        console.warn('[Ibid] WASM export failed, trying JS fallback:', err);
      }
    }

    // JS fallback for export
    try {
      if (format === 'bibtex' || format === 'bib') {
        return { data: fallback.exportBibtex(items), filename: 'bibliography.bib', mime: 'application/x-bibtex' };
      } else if (format === 'ris') {
        return { data: fallback.exportRis(items), filename: 'bibliography.ris', mime: 'application/x-research-info-systems' };
      } else if (format === 'csv') {
        return { data: fallback.exportCsv(items, ','), filename: 'bibliography.csv', mime: 'text/csv' };
      } else if (format === 'tsv') {
        return { data: fallback.exportCsv(items, '\t'), filename: 'bibliography.tsv', mime: 'text/tab-separated-values' };
      }
    } catch (err) {
      return { error: `Export failed: ${err.message}` };
    }

    if (format === 'word-xml' || format === 'yaml') {
      return { error: `${format.toUpperCase()} export requires the citation engine. Try reloading the extension.`, wasmRequired: true };
    }

    return { error: `Unknown export format: ${format}` };
  }

  // Everything below strictly needs WASM (CSL rendering)
  if (!wasmReady) {
    if (wasmError) {
      return { error: `Citation engine not available: ${wasmError}`, wasmFailed: true };
    }
    return { error: 'Citation engine loading. Try again in a moment.', wasmLoading: true };
  }

  switch (message.action) {
    case 'formatCitation': {
      const xml = message.styleXml || (await loadStyleXml(message.styleId || 'apa7'));
      engine.loadStyle(xml);
      engine.setFormat(message.format || 'html');
      const result = engine.formatBibliographyEntry(JSON.stringify(message.item));
      return { citation: result };
    }

    case 'formatInText': {
      const xml = message.styleXml || (await loadStyleXml(message.styleId || 'apa7'));
      engine.loadStyle(xml);
      engine.setFormat(message.format || 'text');
      const result = engine.formatCitation(JSON.stringify([message.item]));
      return { citation: result };
    }

    case 'formatBoth': {
      try {
        const xml = message.styleXml || (await loadStyleXml(message.styleId || 'apa7'));
        engine.loadStyle(xml);
        const item = message.item;
        if (!item.type) item.type = 'webpage';
        return JSON.parse(engine.renderBoth(JSON.stringify(item)));
      } catch (e) {
        console.error('[Ibid] formatBoth FAILED — style:', message.styleId, 'error:', e.message || e);
        return { error: `Render failed: ${e.message || e}` };
      }
    }

    case 'fetchArticleMeta': {
      // Fetch article HTML page and extract Highwire/DC meta tags.
      // Only follows DOI links, and only with the optional doi.org permission.
      try {
        if (!message.url) return { error: 'No URL' };
        if (!/^https:\/\/doi\.org\//i.test(message.url)) return { error: 'Only DOI links can be followed' };
        const allowed = await globalThis.IbidUtils.hasScholarlyAccess(['https://doi.org/*']);
        if (!allowed) return { error: 'doi.org access not granted' };
        // First the DOI's own record (CSL-JSON from Crossref, DataCite, …): publisher pages
        // often refuse the request or hide their details behind scripts.
        const doi = decodeURIComponent(message.url.replace(/^https:\/\/doi\.org\//i, ''));
        try {
          const csl = await resolveDoiByContentNegotiation(doi);
          if (csl?.title) {
            const ymd = csl.issued?.['date-parts']?.[0];
            return { meta: {
              title: csl.title,
              author: csl.author,
              authors: csl.author.map((a) => a.literal || [a.family, a.given].filter(Boolean).join(', ')),
              journal: csl['container-title'], volume: csl.volume, issue: csl.issue, pages: csl.page,
              date: Array.isArray(ymd) ? ymd.join('-') : null,
              publisher: csl.publisher, issn: csl.ISSN,
            } };
          }
        } catch { /* fall back to the publisher's page */ }

        const res = await fetch(message.url, { redirect: 'follow', signal: AbortSignal.timeout(12000) });
        if (!res.ok) return { error: `Fetch failed: ${res.status}` };
        const html = await res.text();

        // <meta> tags in any attribute order and quoting, with entities decoded
        const decode = (v) => v
          .replace(/&#x([0-9a-f]+);/gi, (m, h) => codePoint(parseInt(h, 16), m))
          .replace(/&#(\d+);/g, (m, d) => codePoint(Number(d), m))
          .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
        const tags = [];
        for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
          const attrs = {};
          for (const a of tag.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
            attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
          }
          const key = (attrs.name || attrs.property || '').toLowerCase();
          if (key && attrs.content) tags.push([key, decode(attrs.content).trim()]);
        }
        const getAllMeta = (name) => tags.filter(([k]) => k === name.toLowerCase()).map(([, v]) => v).filter(Boolean);
        const getMeta = (name) => getAllMeta(name)[0] || null;

        const meta = {};
        meta.title = getMeta('citation_title') || getMeta('DC.title') || getMeta('dc.title');
        meta.authors = getAllMeta('citation_author').length ? getAllMeta('citation_author') :
                       getAllMeta('DC.creator').length ? getAllMeta('DC.creator') : getAllMeta('dc.creator');
        meta.journal = getMeta('citation_journal_title') || getMeta('prism.publicationName');
        meta.volume = getMeta('citation_volume') || getMeta('prism.volume');
        meta.issue = getMeta('citation_issue') || getMeta('prism.number');
        const fp = getMeta('citation_firstpage') || getMeta('prism.startingPage');
        const lp = getMeta('citation_lastpage') || getMeta('prism.endingPage');
        meta.pages = fp ? (lp ? `${fp}-${lp}` : fp) : null;
        meta.date = getMeta('citation_publication_date') || getMeta('citation_date') || getMeta('DC.date') || getMeta('dc.date');
        meta.publisher = getMeta('citation_publisher') || getMeta('DC.publisher') || getMeta('dc.publisher');
        meta.issn = getMeta('citation_issn') || getMeta('prism.issn');

        return { meta };
      } catch (e) {
        return { error: e.message || String(e) };
      }
    }

    case 'extractPdfText': {
      try {
        // The page already has the file: it sends the bytes, so the PDF is downloaded once
        if (typeof message.data === 'string') {
          const bytes = receivePdfPart(message);
          if (!bytes) return { pending: true };
          return { text: engine.extractPdfText(bytes) };
        }
        // Otherwise (the popup, when the page can't read the file) only a web address
        const url = globalThis.IbidUtils.safeHttpUrl(message.url);
        if (!url) return { error: 'Only PDFs from web addresses can be read' };
        // 12 s and 50 MB at most: past that, the page's own scan (identifiers from the first
        // 32 KB) is used
        const res = await fetch(url, { signal: AbortSignal.timeout(12000) });
        if (!res.ok) return { error: `Fetch failed: ${res.status}` };
        const bytes = await readCapped(res, MAX_PDF_BYTES);
        const text = engine.extractPdfText(bytes);
        return { text };
      } catch (e) {
        return { error: e.name === 'TimeoutError' ? 'PDF download timed out' : (e.message || String(e)) };
      }
    }

    case 'getStyleInfo': {
      const xml = message.styleXml || (await loadStyleXml(message.styleId || 'apa7'));
      engine.loadStyle(xml);
      const info = engine.getStyleInfo();
      return { info: JSON.parse(info) };
    }

    // parseImport and export are handled above with JS fallback

    default:
      return { error: `Unknown action: ${message.action}` };
  }
}
