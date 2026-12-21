// Ibid — Popup Script
// Extracts metadata from active tab and renders via WASM engine

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// Cross-browser sidebar/sidepanel open
async function openSidePanel() {
  try {
    if (chrome.sidePanel?.open) {
      const win = await chrome.windows.getCurrent();
      await chrome.sidePanel.open({ windowId: win.id });
    } else if (typeof browser !== 'undefined' && browser.sidebarAction?.open) {
      await browser.sidebarAction.open();
    }
  } catch { /* ignore — may fail if already open or unsupported */ }
}

// ---------------------------------------------------------------------------
// Action card — centered overlay for user decisions
// ---------------------------------------------------------------------------
function showActionCard({ icon, title, message, buttons }) {
  const overlay = $('#action-overlay');
  $('#action-icon').textContent = icon || '';
  $('#action-title').textContent = title || '';
  $('#action-message').innerHTML = message || '';
  const btnContainer = $('#action-buttons');
  btnContainer.innerHTML = '';
  for (const btn of buttons || []) {
    const el = document.createElement('button');
    el.textContent = btn.label;
    el.className = btn.primary
      ? 'px-4 py-2 rounded-lg bg-saffron-500 hover:bg-saffron-600 text-zinc-900 text-xs font-semibold transition-colors'
      : 'px-4 py-2 rounded-lg bg-zinc-100 dark:bg-zinc-700 hover:bg-zinc-200 dark:hover:bg-zinc-600 text-zinc-700 dark:text-zinc-300 text-xs font-medium transition-colors';
    el.addEventListener('click', () => {
      hideActionCard();
      if (btn.action) btn.action();
    });
    btnContainer.appendChild(el);
  }
  // Dark mode overlay background
  const isDark = document.documentElement.classList.contains('dark');
  overlay.style.background = isDark ? 'rgba(0,0,0,0.5)' : 'rgba(0,0,0,0.3)';
  overlay.classList.remove('hidden');
}

function hideActionCard() {
  $('#action-overlay').classList.add('hidden');
}

// ---------------------------------------------------------------------------
// Progress box — centered overlay during HTTP operations
// ---------------------------------------------------------------------------
let _progressTimer = null;
function showProgress(text, detail) {
  const overlay = $('#progress-overlay');
  $('#progress-text').textContent = text || 'Processing...';
  $('#progress-detail').textContent = detail || '';
  const isDark = document.documentElement.classList.contains('dark');
  overlay.style.background = isDark ? 'rgba(24,24,27,0.5)' : 'rgba(255,255,255,0.5)';
  overlay.classList.remove('hidden');
  // Safety: force hide after 20s to prevent stuck progress
  clearTimeout(_progressTimer);
  _progressTimer = setTimeout(() => hideProgress(), 20000);
}

function updateProgress(text, detail) {
  if ($('#progress-overlay').classList.contains('hidden')) return;
  if (text) $('#progress-text').textContent = text;
  if (detail !== undefined) $('#progress-detail').textContent = detail;
}

function hideProgress() {
  clearTimeout(_progressTimer);
  $('#progress-overlay').classList.add('hidden');
}

// State
let currentMetadata = null;
let _enhancedExtras = {}; // details from a lookup that have no field in the form
// Hidden details (ISBN, PMID...) belong to the work they came with. The page's belong to the
// identifier the form first showed; a lookup's to the identifier it found them for. When the
// identifier field holds something else, the user named another work, and that set is left out.
let pageIdentifier = '';
let lookupIdentifier = '';

/** Fill the identifier field with the page's own identifier. */
function showPageIdentifier(value) {
  $('#field-doi').value = value || '';
  pageIdentifier = $('#field-doi').value;
}

function sameIdentifier(a, b) {
  const x = IbidUtils.classifyIdentifier(a || '');
  const y = IbidUtils.classifyIdentifier(b || '');
  if (x.kind !== y.kind) return false;
  const plain = (id) => {
    const v = String(id.value ?? '').trim();
    if (id.kind === 'isbn') return v.replace(/[-\s]/g, '').toUpperCase(); // 978-0-... is 9780...
    if (id.kind === 'doi' || id.kind === 'pmid' || id.kind === 'arxiv') return v.toLowerCase(); // DOIs ignore case
    return v; // an address is compared as written
  };
  return plain(x) === plain(y);
}

const WORK_IDENTIFIERS = ['ISBN', 'ISSN', 'PMID', 'PMCID'];
const showsStill = (identifier) => sameIdentifier($('#field-doi').value, identifier);

/** The page's details, without its identifiers once the user has named another work. */
function pageDetails() {
  const details = { ...currentMetadata };
  if (!showsStill(pageIdentifier)) for (const key of [...WORK_IDENTIFIERS, 'DOI']) delete details[key];
  return details;
}

/** Details from lookups, without their identifiers once the field names another work. */
function lookupDetails() {
  const details = { ..._enhancedExtras };
  if (!showsStill(lookupIdentifier)) for (const key of WORK_IDENTIFIERS) delete details[key];
  return details;
}

/**
 * Before a lookup's result is applied: keep its details as belonging to `lookedUp`, the
 * identifier it was for. Returns what to call once the field has been updated from it.
 */
function takeLookup(resolved, lookedUp) {
  // Decided before the field changes: was the lookup for the page's own work, or the last one's?
  const forPage = sameIdentifier(lookedUp, pageIdentifier);
  const forLast = sameIdentifier(lookedUp, lookupIdentifier);
  const before = $('#field-doi').value;
  _enhancedExtras = forLast ? { ..._enhancedExtras, ...IbidUtils.pickExtras(resolved) } : IbidUtils.pickExtras(resolved);
  lookupIdentifier = lookedUp;
  return () => {
    const now = $('#field-doi').value;
    // The field still names the looked-up work (or now shows the DOI found for it)
    const same = sameIdentifier(before, lookedUp) || (resolved?.DOI && sameIdentifier(now, resolved.DOI));
    if (!same) return;
    lookupIdentifier = now;
    if (forPage) pageIdentifier = now; // the page's work, now shown by its DOI
  };
}

let currentStyle = 'apa7';
let globalStyle = 'apa7';
let projects = [];
let intextMode = 'parenthetical';
let currentProjectId = 'default';
// The saved entry this page matches: { ref, entry } as it was when matched, or null.
// Update only acts on that entry while it is still saved unchanged (see addToProject).
let existingMatch = null;
let noDateActive = false; // the "n.d." button is on

// Menus say whether they are open, close with Escape, and move with the arrow keys
// (popup.js is a module, so the page is parsed by the time this runs)
ibidManageMenu($('#btn-settings'), $('#quick-settings'));
ibidManageMenu($('#style-picker-btn'), $('#style-picker-dropdown'));
let _lookupSeq = 0;  // a new page or rescan makes earlier automatic lookups stale
let _userEdits = 0;  // counts the user's typing in the form

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', async () => {
  // Check WASM status
  chrome.runtime.sendMessage({ action: 'getVersion' }, (res) => {
    if (res?.wasmError) {
      showHint('restricted', `Citation engine failed to load. Citations will use basic formatting. Try reloading the extension.`);
    }
  });

  // Show progress while loading
  showProgress('Reading page metadata...');

  // Load saved preferences
  const prefs = await chrome.storage.local.get(['defaultStyle', 'lastProject']);
  if (prefs.defaultStyle) {
    currentStyle = prefs.defaultStyle;
    CitationFormatter.selectStyle($('#style-selector'), currentStyle);
  }

  // Load projects
  await loadProjects();

  // Event listeners (bind BEFORE async extraction so they always work)
  $('#btn-copy-bib').addEventListener('click', copyBibliography);
  $('#btn-copy-intext').addEventListener('click', copyInText);
  $('#btn-add-project').addEventListener('click', () => addToProject());
  $('#btn-retry').addEventListener('click', () => location.reload());
  $('#btn-enhance').addEventListener('click', enhanceMetadata);
  $('#btn-rescan').addEventListener('click', rescanPage);
  $('#btn-view-in-library')?.addEventListener('click', () => openSidePanel());
  $('#btn-update-existing')?.addEventListener('click', () => {
    if (existingMatch) addToProject({ update: true });
  });
  // A different identifier, address, title or type can mean a different saved entry (or
  // none): match the form as it is now
  for (const sel of ['#field-doi', '#field-title', '#source-type']) {
    $(sel)?.addEventListener('change', () => checkIfInLibrary(formMatchItem()));
  }
  // Tags toggle — icon button toggles input row + highlight
  const TAG_OFF = 'px-1.5 py-1.5 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-saffron-500 hover:border-saffron-300 transition-colors';
  const TAG_ON = 'px-1.5 py-1.5 rounded border border-saffron-300 dark:border-saffron-700 bg-saffron-100 dark:bg-saffron-900/30 text-saffron-700 dark:text-saffron-400 transition-colors';
  $('#btn-show-tags')?.addEventListener('click', () => {
    const input = $('#field-tags');
    const btn = $('#btn-show-tags');
    const opening = input.classList.contains('hidden');
    input.classList.toggle('hidden');
    btn.setAttribute('class', opening ? TAG_ON : TAG_OFF);
    if (opening) input.focus();
  });

  const openHelp = () => chrome.tabs.create({ url: chrome.runtime.getURL('help/help.html') });
  $('#btn-help').addEventListener('click', openHelp);
  $('#btn-help-header').addEventListener('click', openHelp);

  // Style info toggle
  $('#style-info-btn').addEventListener('click', () => {
    const tip = $('#style-info-tip');
    if (!tip.classList.contains('hidden')) {
      tip.classList.add('hidden');
      return;
    }
    const type = $('#source-type').value;
    const info = STYLE_REQUIRED_FIELDS[type] || { required: ['title'], recommended: [] };
    const typeName = $('#source-type').selectedOptions[0]?.textContent || type;
    const req = info.required.map(f => f.replace(/-/g, ' ')).join(', ');
    const rec = info.recommended.map(f => f.replace(/-/g, ' ')).join(', ');
    tip.innerHTML = `<strong>${typeName}</strong> requires: ${req}.${rec ? ` Recommended: ${rec}.` : ''} Fields marked with <span class="text-saffron-700 dark:text-saffron-400">*</span> are required.`;
    tip.classList.remove('hidden');
  });

  // Smart date input
  $('#field-date').addEventListener('input', onDateInput);
  $('#date-precision').addEventListener('change', onDatePrecisionChange);
  // n.d. toggle — disables date input when active
  $('#btn-no-date').addEventListener('click', () => {
    setNoDate(!noDateActive);
    updatePreview();
  });

  // Project management
  $('#project-selector').addEventListener('change', onProjectChange);
  const BTN_OFF = 'px-1.5 py-1.5 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-saffron-600 hover:border-saffron-300 transition-colors';
  const BTN_ON = 'px-1.5 py-1.5 rounded border border-saffron-300 dark:border-saffron-700 bg-saffron-100 dark:bg-saffron-900/30 text-saffron-700 dark:text-saffron-400 transition-colors';

  $('#btn-new-project').addEventListener('click', () => {
    const form = $('#new-project-form');
    const opening = form.classList.contains('hidden');
    form.classList.toggle('hidden');
    $('#btn-new-project').setAttribute('class', opening ? BTN_ON : BTN_OFF);
    // Hide Add button while project form is open to avoid confusion
    $('#btn-add-project').classList.toggle('hidden', opening);
    if (opening) $('#new-project-name').focus();
  });
  $('#btn-cancel-project').addEventListener('click', () => {
    $('#new-project-form').classList.add('hidden');
    $('#new-project-name').value = '';
    CitationFormatter.selectStyle($('#new-project-style'), '');
    $('#btn-add-project').classList.remove('hidden');
    $('#btn-new-project').setAttribute('class', BTN_OFF);
  });
  $('#btn-create-project').addEventListener('click', createProject);
  $('#new-project-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') createProject();
  });
  // Quick settings dropdown toggle
  $('#btn-settings').addEventListener('click', (e) => {
    e.stopPropagation();
    // Close style picker if open
    $('#style-picker-dropdown').classList.add('hidden');
    $('#quick-settings').classList.toggle('hidden');
  });
  // Close dropdown when clicking outside
  document.addEventListener('click', (e) => {
    const qs = $('#quick-settings');
    if (!qs.classList.contains('hidden') && !qs.contains(e.target) && e.target !== $('#btn-settings')) {
      qs.classList.add('hidden');
    }
  });
  // Advanced settings → full options page
  $('#btn-advanced-settings').addEventListener('click', () => chrome.runtime.openOptionsPage());

  // Quick settings: default style. Every style is listed, not just the main editions.
  CitationFormatter.populateStyleSelect($('#qs-style'), globalStyle || undefined);
  CitationFormatter.populateStyleSelect($('#new-project-style'), '');
  loadQuickSettings();
  $('#qs-style').addEventListener('change', () => {
    globalStyle = $('#qs-style').value;
    chrome.storage.local.set({ defaultStyle: globalStyle });
    resolveStyle(); // re-resolve: project style takes priority if set
    updatePreview();
  });
  // Quick settings: locale
  $('#qs-locale').addEventListener('change', () => {
    chrome.storage.local.set({ defaultLocale: $('#qs-locale').value });
  });
  // Quick settings: theme
  for (const btn of $$('.qs-theme')) {
    btn.addEventListener('click', () => {
      const theme = btn.dataset.theme;
      chrome.storage.local.set({ theme });
      applyTheme(theme);
      for (const b of $$('.qs-theme')) {
        b.className = 'qs-theme flex-1 text-[11px] py-1 bg-zinc-100 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-600 transition-colors';
      }
      btn.className = 'qs-theme flex-1 text-[11px] py-1 bg-saffron-500 text-zinc-900';
    });
  }

  $('#btn-sidepanel').addEventListener('click', () => openSidePanel());

  // Open sidepanel for import — used by bulk import banner
  $('#btn-open-library-import')?.addEventListener('click', () => openSidePanel());
  $('#style-selector').addEventListener('change', onStyleChange);
  $('#source-type').addEventListener('change', onSourceTypeChange);

  // In-text toggle — P (parenthetical) / N (narrative)
  $('#btn-parenthetical').addEventListener('click', async () => {
    intextMode = 'parenthetical';
    $('#btn-parenthetical').setAttribute('class', 'text-[11px] px-2 py-0.5 bg-saffron-500 text-zinc-900');
    $('#btn-narrative').setAttribute('class', 'text-[11px] px-2 py-0.5 bg-zinc-100 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300');
    $('#btn-parenthetical').setAttribute('aria-pressed', 'true');
    $('#btn-narrative').setAttribute('aria-pressed', 'false');
    const item = buildCslItem();
    const intext = await CitationFormatter.formatIntext(item, currentStyle, false);
    if (intext) $('#intext-preview').textContent = intext;
  });
  $('#btn-narrative').addEventListener('click', async () => {
    intextMode = 'narrative';
    $('#btn-narrative').setAttribute('class', 'text-[11px] px-2 py-0.5 bg-saffron-500 text-zinc-900');
    $('#btn-parenthetical').setAttribute('class', 'text-[11px] px-2 py-0.5 bg-zinc-100 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300');
    $('#btn-narrative').setAttribute('aria-pressed', 'true');
    $('#btn-parenthetical').setAttribute('aria-pressed', 'false');
    const item = buildCslItem();
    const intext = await CitationFormatter.formatIntext(item, currentStyle, true);
    if (intext) $('#intext-preview').textContent = intext;
  });

  // Auto-update citation on field change
  for (const input of $$('input, select')) {
    input.addEventListener('input', debounce(updatePreview, 300));
  }
  // Typing in the form makes an automatic lookup still running fill only the empty fields
  for (const input of $$('[id^="field-"], #source-type, #date-precision')) {
    input.addEventListener('input', (e) => { if (e.isTrusted) _userEdits++; });
  }

  // Enter copies the bibliography entry when no field or button has focus; Ctrl+Enter
  // copies from anywhere. Once per keypress, and never while a dialog is open.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.repeat || document.querySelector('.ibid-dialog-overlay')) return;
    const fromAnywhere = e.ctrlKey || e.metaKey;
    if (fromAnywhere || !e.target.matches('input, textarea, select, button')) {
      e.preventDefault();
      copyBibliography();
    }
  });

  // Check for pending bulk imports (separate banner, not overwritten by hints)
  try {
    const { ibid_bulk_import } = await chrome.storage.session.get(['ibid_bulk_import']);
    if (ibid_bulk_import) {
      const banner = $('#bulk-import-banner');
      const text = $('#bulk-import-text');
      try {
        const parsed = JSON.parse(ibid_bulk_import);
        if (parsed._loading) {
          text.textContent = `${parsed.count} DOI(s) resolving...`;
        } else if (Array.isArray(parsed)) {
          text.textContent = `${parsed.length} DOI(s) ready to import.`;
        } else {
          text.textContent = 'Pending imports.';
        }
      } catch {
        text.textContent = 'Pending imports.';
      }
      banner.classList.remove('hidden');
    }
  } catch {}

  // Check if opened via "Cite linked page" context menu
  try {
    const linkCite = await chrome.storage.session.get(['ibid_link_cite']);
    if (linkCite.ibid_link_cite) {
      const data = linkCite.ibid_link_cite;
      await chrome.storage.session.remove(['ibid_link_cite']);
      if (data._error) {
        showState('ready');
        showHint('sparse', IbidUtils.escapeHtml(data._error));
        return;
      }
      if (data._bulkReady) {
        // Show via the persistent bulk banner instead
        const banner = $('#bulk-import-banner');
        const text = $('#bulk-import-text');
        text.textContent = `${data._count} DOI(s) resolved and ready to import.`;
        banner.classList.remove('hidden');
        await chrome.storage.session.remove(['ibid_link_cite']);
        showState('ready');
        return;
      }
      currentMetadata = data;
      populateFields(currentMetadata);
      showState('ready');
      showHint('info', 'Citation loaded from linked page. Review and click Add.');
      updatePreview();
      checkIfInLibrary(currentMetadata);
      return;
    }
  } catch {}

  // Extract metadata from current tab
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const isFileUrl = tab?.url?.startsWith('file://');
    const isRestricted = !tab?.url || tab.url.startsWith('chrome://') ||
      tab.url.startsWith('edge://') || tab.url.startsWith('about:') ||
      tab.url.startsWith('chrome-extension://');

    if (isRestricted) {
      currentMetadata = { URL: tab?.url || '', type: 'webpage' };
      showState('ready');
      hideProgress();
      showHint('restricted', 'This page can\'t be auto-cited. Enter details manually or paste a DOI/ISBN below and click Enhance.');
    } else if (isFileUrl) {
      // Local file — try to extract what we can from the filename/title
      const meta = extractLocalFileMeta(tab);
      currentMetadata = meta;
      populateFields(meta);
      showState('ready');
      // Try injection (works only if user enabled "Allow access to file URLs")
      let injected = false;
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['shared/identifiers.js', 'content/extractor.js'] });
        if (tab.url?.toLowerCase().match(/\.pdf(\?|#|$)/) || tab.url?.match(/\/pdf\/[\d.]/) || tab.url?.includes('application/pdf')) {
          await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['shared/identifiers.js', 'content/pdf-extractor.js'] });
        }
        injected = true;
      } catch {}
      if (injected) {
        chrome.tabs.sendMessage(tab.id, { action: 'extractMetadata' }, (response) => {
          if (chrome.runtime.lastError || !response?.metadata) return;
          // Merge: prefer extracted metadata over filename-derived
          const extracted = response.metadata;
          if (extracted.title && extracted.title !== meta.title) currentMetadata.title = extracted.title;
          if (extracted.DOI) currentMetadata.DOI = extracted.DOI;
          if (extracted.author?.length) currentMetadata.author = extracted.author;
          populateFields(currentMetadata);
        });
        showHint('info', 'Local file detected. Metadata extracted from filename. Paste a DOI and click Enhance for full details.');
      } else {
        showHint('info', 'Local file detected. To auto-extract, enable "Allow access to file URLs" in chrome://extensions. Or paste a DOI below and click Enhance.');
      }
    } else if (tab?.id) {
      // Programmatically inject content scripts
      const isPdfPage = tab.url?.toLowerCase().match(/\.pdf(\?|#|$)/) || tab.url?.match(/\/pdf\/[\d.]/) || tab.url?.includes('application/pdf');
      try {
        // For non-PDF pages: await injection (fast, needed before sendMessage)
        // For PDF pages: skip injection (may hang on Firefox pdf.js viewer)
        if (!isPdfPage) {
          const scripting = chrome.scripting || (typeof browser !== 'undefined' && browser.scripting);
          if (scripting) {
            await scripting.executeScript({
              target: { tabId: tab.id },
              files: ['shared/identifiers.js', 'content/extractor.js'],
            });
            // Brief delay for content script listener registration
            await new Promise(r => setTimeout(r, 200));
          }
        }
      } catch {}

      // Check if we have cached enhanced data for this URL
      const cacheKey = `ibid_cache_${tab.id}`;
      const cached = await chrome.storage.session.get([cacheKey]);
      const cachedData = cached[cacheKey];

      if (cachedData && cachedData.url === tab.url) {
        // Restore cached fields — user reopened popup on same page
        currentMetadata = cachedData.metadata;
        populateFields(currentMetadata);
        hideProgress();
        showState('ready');
        showHint('info', 'Restored from previous session. Click "Rescan Page" for fresh extraction.');
      } else {
        // Detect PDF from URL
        const isPdfUrl = tab.url?.toLowerCase().match(/\.pdf(\?|#|$)/) ||
          tab.url?.includes('pdf.sciencedirectassets') ||
          tab.url?.match(/\/pdf\/[\d.]/) ||
          tab.url?.includes('application/pdf');

        if (isPdfUrl) {
          // --- PDF path: extract DOI from URL, show action card ---
          let doi = null;
          const pageUrl = tab.url || '';
          const urlDoi = pageUrl.match(/10\.\d{4,}\/[^\s&?#]+/);
          if (urlDoi) {
            doi = urlDoi[0].replace(/[.,;:)\]}>]+$/, '');
          } else {
            const arxivMatch = pageUrl.match(/arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})/);
            if (arxivMatch) doi = '10.48550/arXiv.' + arxivMatch[1];
            if (!doi) { const nm = pageUrl.match(/nature\.com\/articles\/([^/.?#]+)/); if (nm) doi = '10.1038/' + nm[1]; }
            if (!doi) { const dp = pageUrl.match(/\/doi\/(?:pdf|epdf|full|abs)\/(10\.\d{4,}\/[^?#]+)/); if (dp) doi = decodeURIComponent(dp[1]); }
          }
          currentMetadata = {
            title: tab.title?.replace(/\.pdf$/i, '').trim() || '',
            URL: pageUrl,
            DOI: doi,
            type: 'document',
            _isPdf: true,
          };
          populateFields(currentMetadata);
          showState('ready');

          // Action card for PDF
          const pdfButtons = [];
          if (doi) {
            pdfButtons.push({ label: 'Enhance via DOI', primary: true, action: async () => {
              showProgress('Resolving DOI...', doi);
              await tryAutoEnhance();
              hideProgress();
            }});
          }
          pdfButtons.push({ label: 'Scan PDF Text', primary: !doi, action: async () => {
            _permissionHintLocked = false;
            showProgress('Scanning PDF for metadata...');
            await extractPdfViaServiceWorker(pageUrl);
            hideProgress();
          }});
          pdfButtons.push({ label: 'Enter manually', action: () => {
            hideProgress();
            showHint('info', 'Fill in the fields below. Paste a DOI and click Enhance for auto-fill.');
          }});

          // Hide initial progress before showing action card
          hideProgress();
          showActionCard({
            icon: '📄',
            title: 'PDF Detected',
            message: doi
              ? `DOI found: <code class="text-[11px] bg-zinc-100 dark:bg-zinc-700 px-1 rounded">${IbidUtils.escapeHtml(doi)}</code>`
              : `No DOI in URL. Scan the PDF to extract metadata, or enter details manually.`,
            buttons: pdfButtons,
          });
        } else {
        // --- HTML path: normal content script extraction ---

        // Fresh extraction with timeout fallback
        let responded = false;
        const extractionTimeout = setTimeout(() => {
          if (responded) return;
          responded = true;
          // Extract DOI from URL as fallback
          let doi = null;
          const pageUrl = tab.url || '';
          const urlDoi = pageUrl.match(/10\.\d{4,}\/[^\s&?#]+/);
          if (urlDoi) doi = urlDoi[0].replace(/[.,;:)\]}>]+$/, '');
          currentMetadata = {
            title: tab.title?.replace(/\.pdf$/i, '').trim() || '',
            URL: pageUrl,
            DOI: doi,
            type: 'webpage',
          };
          populateFields(currentMetadata);
          showState('ready');
          if (doi) {
            showProgress('Resolving metadata via DOI...');
          } else if (currentMetadata.title && currentMetadata.title.length > 15) {
            showProgress('Searching by title...');
          } else {
            showHint('sparse', 'Extraction timed out. Paste a DOI or ISBN below and click Enhance.');
          }
          tryAutoEnhance().then(() => { hideProgress(); cacheCurrentFields(); }).catch(() => hideProgress());
        }, 3000); // 3s timeout — Firefox content scripts may not respond via sendMessage

        // Send extraction request — retry once if no response (Firefox timing)
        const sendExtract = () => chrome.tabs.sendMessage(tab.id, { action: 'extractMetadata' });
        sendExtract().then(response => {
          if (!response?.metadata) {
            // No response — retry once after delay (content script may not be ready)
            return new Promise(r => setTimeout(r, 500)).then(() => sendExtract());
          }
          return response;
        }).then(response => {
          if (responded) return;
          responded = true;
          clearTimeout(extractionTimeout);

          if (!response?.metadata) {
            let doi = null;
            const pageUrl = tab.url || '';
            const urlDoi = pageUrl.match(/10\.\d{4,}\/[^\s&?#]+/);
            if (urlDoi) doi = urlDoi[0].replace(/[.,;:)\]}>]+$/, '');
            currentMetadata = {
              title: tab.title || '',
              URL: pageUrl,
              DOI: doi,
              type: 'webpage',
            };
            populateFields(currentMetadata);
            showState('ready');
            if (doi) {
              showProgress('Resolving metadata via DOI...');
            } else if (currentMetadata.title && currentMetadata.title.length > 15) {
              showProgress('Searching by title...');
            } else {
              hideProgress();
              showHint('sparse', 'Could not read this page. Paste a DOI or ISBN below and click Enhance, or enter details manually.');
            }
          } else {
            currentMetadata = response.metadata;
            populateFields(currentMetadata);

            const hasAuthor = currentMetadata.author?.length > 0;
            const hasDate = !!currentMetadata.issued;
            const hasDoi = !!currentMetadata.DOI;
            const hasTitle = !!currentMetadata.title;

            if (currentMetadata._isPdf || isPdfUrl) {
              if (hasTitle && hasAuthor && hasDoi) {
                showHint('info', 'PDF metadata extracted. Review fields and click Enhance for complete details.');
              } else if (hasDoi) {
                showHint('info', 'PDF detected — DOI found. Click Enhance to fill all fields.');
              } else {
                showHint('sparse', 'PDF detected — limited metadata. Paste a DOI below and click Enhance. Or right-click: DOI link → <strong>"Cite linked page"</strong>, select a DOI → <strong>"Look up selected DOI"</strong>, select multiple → <strong>"Import DOIs from selection"</strong>.');
              }
            } else if (hasTitle && hasAuthor && hasDate) {
              // Good extraction — no hint
            } else if (hasTitle && !hasAuthor && !hasDoi) {
              showHint('sparse', 'Limited metadata found (missing author). If you have a DOI, paste it below and click Enhance.');
            } else if (hasTitle && !hasAuthor && hasDoi) {
              showProgress('Looking up author via DOI...');
            }
          }
          showState('ready');
          cacheCurrentFields();
          tryAutoEnhance().then(() => { hideProgress(); cacheCurrentFields(); }).catch(() => hideProgress());
        }).catch(() => {
          // sendMessage failed — treat same as no response, let timeout handle it
        });
        } // end HTML path else
      }
    } else {
      showState('ready');
      hideProgress();
      showHint('restricted', 'No active tab found. Enter citation details manually.');
    }
  } catch (err) {
    currentMetadata = { type: 'webpage' };
    hideProgress();
    showState('ready');
    showHint('restricted', 'Enter citation details manually or paste a DOI/ISBN below.');
  }
});

// ---------------------------------------------------------------------------
// Field population
// ---------------------------------------------------------------------------

/**
 * "n.d." on: the date field is emptied and locked, and the citation shows no date. A new
 * page or a rescan turns it off again, and a lookup doesn't fill a date while it is on.
 */
function setNoDate(active) {
  noDateActive = !!active;
  const dateInput = $('#field-date');
  const precision = $('#date-precision');
  const btn = $('#btn-no-date');
  if (!dateInput || !btn) return;
  dateInput.disabled = noDateActive;
  dateInput.classList.toggle('opacity-40', noDateActive);
  precision.disabled = noDateActive;
  precision.classList.toggle('opacity-40', noDateActive);
  btn.setAttribute('aria-pressed', String(noDateActive));
  // Pressed: dark text on saffron (7.8:1), and no hover colours that would lower it
  for (const c of ['bg-saffron-500', 'text-zinc-900', 'border-saffron-500']) btn.classList.toggle(c, noDateActive);
  for (const c of ['text-zinc-500', 'dark:text-zinc-400', 'bg-zinc-50', 'dark:bg-zinc-800',
    'hover:text-saffron-700', 'hover:bg-saffron-50', 'dark:hover:bg-saffron-900/20']) btn.classList.toggle(c, !noDateActive);
  // No date is a choice, so the date stops being marked as required
  const dateDot = document.querySelector('label[for="field-date"] .req-dot');
  if (noDateActive) dateDot?.classList.add('hidden');
  else if (typeof updateFieldRelevance === 'function' && $('#source-type')) updateFieldRelevance();
  if (noDateActive) {
    dateInput.value = '';
    setDateHint('info', 'No date — citation will show "n.d."');
  } else {
    clearDateHint();
  }
}

function populateFields(meta) {
  ++_lookupSeq;
  // New page details: nothing from an earlier lookup belongs to them
  _enhancedExtras = {};
  lookupIdentifier = '';
  if (noDateActive) setNoDate(false);
  $('#field-title').value = meta.title || '';
  $('#field-authors').value = formatAuthorsForInput(meta.author || []);
  $('#field-date').value = formatDateForInput(meta.issued);
  // Set precision based on extracted date parts
  if (meta.issued?.['date-parts']?.[0]) {
    const len = meta.issued['date-parts'][0].length;
    $('#date-precision').value = len >= 3 ? 'day' : len === 2 ? 'month' : 'year';
    $('#field-date').placeholder = len >= 3 ? 'YYYY-MM-DD' : len === 2 ? 'YYYY-MM' : 'YYYY';
  }
  $('#field-publisher').value = meta.publisher || '';
  $('#field-container').value = meta['container-title'] || '';
  $('#field-volume').value = meta.volume || '';
  $('#field-issue').value = meta.issue || '';
  $('#field-pages').value = meta.page || '';
  // DOI field: prefer DOI, then ISBN, then short URL
  const doiVal = meta.DOI || '';
  if (doiVal) {
    showPageIdentifier(doiVal);
  } else if (meta.ISBN) {
    showPageIdentifier(meta.ISBN);
  } else if (meta.URL && meta.URL.length <= 2048 && /^https?:\/\//i.test(meta.URL)) {
    showPageIdentifier(meta.URL);
  } else {
    showPageIdentifier('');
  }
  $('#source-type').value = IbidUtils.normalizeType(meta.type) || 'webpage';
  const tags = (meta._tags || []).join(', ');
  $('#field-tags').value = tags;
  // Auto-show tags input only if entry has tags
  if (tags) {
    $('#field-tags').classList.remove('hidden');
    $('#btn-show-tags')?.setAttribute('class', 'px-1.5 py-1.5 rounded border border-saffron-300 dark:border-saffron-700 bg-saffron-100 dark:bg-saffron-900/30 text-saffron-700 dark:text-saffron-400 transition-colors');
  } else {
    $('#field-tags').classList.add('hidden');
    $('#btn-show-tags')?.setAttribute('class', 'px-1.5 py-1.5 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-saffron-500 hover:border-saffron-300 transition-colors');
  }

  // Delay type validation — auto-enhance may fill missing fields shortly
  clearTimeout(window._validateTimer);
  window._validateTimer = setTimeout(() => validateSourceType(), 1500);
  updateFieldRelevance();
  updatePreview();
  checkIfInLibrary(meta);
}

// The names last put into the authors field, so unchanged names are saved exactly as found
let shownAuthors = [];

function formatAuthorsForInput(authors) {
  shownAuthors = [...shownAuthors, ...(Array.isArray(authors) ? authors : [])];
  return IbidUtils.authorsToText(authors);
}

function formatDateForInput(date) {
  if (!date) return '';
  if (date.literal) return date.literal;
  if (date['date-parts']?.[0]) {
    return date['date-parts'][0].join('-');
  }
  return '';
}

// ---------------------------------------------------------------------------
// Build CSL-JSON from current fields
// ---------------------------------------------------------------------------

function buildCslItem() {
  const item = {
    // Details the form has no field for, so the preview and the saved entry include them.
    // Not the hidden identifiers of a work the user replaced in the identifier field.
    ...IbidUtils.pickExtras({ ...pageDetails(), ...lookupDetails() }),
    id: 'current',
    type: $('#source-type').value,
    title: $('#field-title').value,
    author: parseAuthorsInput($('#field-authors').value),
    issued: parseDateInput($('#field-date').value),
    publisher: $('#field-publisher').value || undefined,
    'container-title': $('#field-container').value || undefined,
    volume: $('#field-volume').value || undefined,
    issue: $('#field-issue').value || undefined,
    page: $('#field-pages').value || undefined,
    URL: undefined,
    DOI: undefined,
  };

  const id = IbidUtils.classifyIdentifier($('#field-doi').value);
  if (id.kind === 'doi') {
    item.DOI = id.value;
    item.URL = id.url;
  } else if (id.kind === 'isbn') {
    item.ISBN = id.value;
  } else if (id.kind === 'pmid') {
    item.PMID = id.value;
  } else if (id.kind === 'arxiv') {
    item.URL = id.url;
  } else if (id.kind !== 'none') {
    item.URL = id.value;
  }

  return JSON.parse(JSON.stringify(item));
}

function parseAuthorsInput(str) {
  return IbidUtils.parseAuthorsText(str, shownAuthors);
}

function parseDateInput(str) {
  const text = str.trim();
  if (!text) return undefined;
  // YYYY, YYYY-MM or YYYY-MM-DD; a month or day that doesn't exist is left out
  if (/^\d{1,4}(-\d{1,2}){0,2}$/.test(text)) {
    return { 'date-parts': [IbidUtils.validDateParts(text.split('-').map(Number))] };
  }
  // Anything else ("Spring 2024", "c. 1850") is kept as written
  return { literal: text };
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// ---------------------------------------------------------------------------
// Preview update — sends to WASM via background, falls back to JS
// ---------------------------------------------------------------------------

let _previewTimer = null;
let _previewSeq = 0;
let _previewHasCitation = false;
let _previewNoBib = false; // the style has no bibliography entry, only in-text citations or notes
async function updatePreview() {
  // Debounce rapid calls (typing, field changes)
  clearTimeout(_previewTimer);
  _previewTimer = setTimeout(() => _doUpdatePreview(), 120);
}

/** Render the preview from the form as it is now, so Copy never copies stale text. */
function renderPreviewNow() {
  clearTimeout(_previewTimer);
  return _doUpdatePreview();
}

async function _doUpdatePreview() {
  const seq = ++_previewSeq; // a slower, older render must not overwrite a newer one
  const item = buildCslItem();
  const bib = $('#citation-preview');
  const intext = $('#intext-preview');

  const hasContent = item.title || (item.author && item.author.length > 0) || item.DOI || item.URL;
  if (!hasContent) {
    _previewHasCitation = false;
    bib.innerHTML = '<span class="text-zinc-500 dark:text-zinc-400 italic">Fill in fields above to see citation preview</span>';
    intext.innerHTML = '<span class="text-zinc-500 dark:text-zinc-400 italic">(Author, Year)</span>';
    bib.style.opacity = '1';
    intext.style.opacity = '1';
    return;
  }

  // Dim slightly while rendering (not invisible — smooth)
  bib.style.opacity = '0.5';
  intext.style.opacity = '0.5';

  let bibHtml, intextText, noBibliography = false, usedFallback = false;
  try {
    const both = await CitationFormatter.formatBoth(item, currentStyle, { html: true, narrative: intextMode === 'narrative' });
    ({ bib: bibHtml, intext: intextText, noBibliography, usedFallback } = both);
  } catch {
    bibHtml = CitationFormatter.formatBibSync(item, currentStyle, { html: true });
    intextText = CitationFormatter.formatIntextSync(item, currentStyle, intextMode === 'narrative');
    usedFallback = true;
  }
  if (seq !== _previewSeq) return; // the form changed while this was rendering
  _previewNoBib = noBibliography;
  if (noBibliography) {
    bib.innerHTML = '<span class="text-zinc-500 dark:text-zinc-400 italic">This style has no reference-list entry. It formats in-text citations or notes only.</span>';
  } else if (bibHtml) {
    bib.innerHTML = IbidUtils.sanitizeRichText(bibHtml);
  }
  if (intextText) intext.textContent = intextText;
  _previewHasCitation = !!((bibHtml && !noBibliography) || intextText);
  // Say so when the citation engine wasn't available and a basic formatter was used
  bib.title = usedFallback ? 'Shown with the basic formatter: the citation engine is not available. Reopen Ibid to try again.' : '';
  bib.classList.toggle('border-dashed', usedFallback);

  // Fade back in
  bib.style.opacity = '1';
  intext.style.opacity = '1';
}

// ---------------------------------------------------------------------------
// Citation formatting — delegated to shared CitationFormatter module
// (WASM-first with JS fallback, supports all 68 bundled styles)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Enhance — resolve identifiers and fill missing fields
// ---------------------------------------------------------------------------

async function enhanceMetadata() {
  const identifier = $('#field-doi').value.trim();
  if (!identifier) {
    showEnhanceResult('error', 'Enter a DOI, ISBN, PMID, or arXiv ID to enhance.');
    return;
  }

  ++_lookupSeq; // what the user asked for wins over an automatic lookup still running
  // Show loading state
  $('#enhance-icon').classList.add('hidden');
  $('#enhance-spinner').classList.remove('hidden');
  $('#btn-enhance').disabled = true;
  showProgress('Resolving identifier...', identifier.substring(0, 40));

  try {
    const res = await chrome.runtime.sendMessage({
      action: 'resolve',
      identifier,
    });

    if (res?.error) {
      const message = res.error.replace(/^Error:\s*/, '');
      showEnhanceResult('error', message);
      if (message.includes('Scholarly API access')) ensureScholarlyPermissions();
      return;
    }

    if (!res?.resolved) {
      showEnhanceResult('error', 'No metadata found for this identifier.');
      return;
    }

    const resolved = res.resolved;
    let filledCount = 0;
    const lookupApplied = takeLookup(resolved, identifier);

    // Merge: only fill empty fields, track what was filled
    const filled = [];

    if (resolved.title && !$('#field-title').value.trim()) {
      $('#field-title').value = resolved.title;
      filled.push('title');
    }

    if (resolved.author?.length && !$('#field-authors').value.trim()) {
      $('#field-authors').value = formatAuthorsForInput(resolved.author);
      filled.push('authors');
    }

    if (resolved.issued && !noDateActive && !$('#field-date').value.trim()) {
      $('#field-date').value = formatDateForInput(resolved.issued);
      // Update precision to match
      if (resolved.issued['date-parts']?.[0]) {
        const len = resolved.issued['date-parts'][0].length;
        $('#date-precision').value = len >= 3 ? 'day' : len === 2 ? 'month' : 'year';
      }
      filled.push('date');
    }

    if (resolved.publisher && !$('#field-publisher').value.trim()) {
      $('#field-publisher').value = resolved.publisher;
      filled.push('publisher');
    }

    if (resolved['container-title'] && !$('#field-container').value.trim()) {
      $('#field-container').value = resolved['container-title'];
      filled.push('journal');
    }

    if (resolved.volume && !$('#field-volume').value.trim()) {
      $('#field-volume').value = resolved.volume;
      filled.push('vol');
    }

    if (resolved.issue && !$('#field-issue').value.trim()) {
      $('#field-issue').value = resolved.issue;
      filled.push('issue');
    }

    if (resolved.page && !$('#field-pages').value.trim()) {
      $('#field-pages').value = resolved.page;
      filled.push('pages');
    }

    if (resolved.DOI) {
      $('#field-doi').value = resolved.DOI;
    }
    lookupApplied();

    if (resolved.type) {
      const typeSelect = $('#source-type');
      const option = typeSelect.querySelector(`option[value="${CSS.escape(String(resolved.type))}"]`);
      if (option) {
        typeSelect.value = resolved.type;
        filled.push('type');
      }
    }

    highlightFields(filled);

    if (filled.length > 0) {
      showEnhanceResult('success',
        `Enhanced ${filled.length} field${filled.length > 1 ? 's' : ''} via ${res.source}: ${filled.join(', ')}`
      );
      validateSourceType();
      updateFieldRelevance();
      cacheCurrentFields();
    } else {
      showEnhanceResult('info', `Resolved via ${res.source}, but all fields already filled.`);
    }

    updatePreview();
  } catch (err) {
    showEnhanceResult('error', `Lookup failed: ${err.message}`);
  } finally {
    hideProgress();
    $('#enhance-icon').classList.remove('hidden');
    $('#enhance-spinner').classList.add('hidden');
    $('#btn-enhance').disabled = false;
  }
}

function showEnhanceResult(type, message) {
  const el = $('#enhance-result');
  el.classList.remove('hidden');
  el.textContent = '';

  const colors = {
    success: 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800',
    error: 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 border border-red-200 dark:border-red-800',
    info: 'bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 border border-blue-200 dark:border-blue-800',
  };
  el.className = `px-2.5 py-1.5 rounded text-xs flex items-center gap-1.5 ${colors[type] || colors.info}`;

  const icons = {
    success: '<svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg>',
    error: '<svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M6 18L18 6M6 6l12 12"/></svg>',
    info: '<svg class="w-3.5 h-3.5 shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>',
  };
  el.innerHTML = `${icons[type] || ''}${IbidUtils.escapeHtml(message)}`;

  // Auto-hide after 5 seconds
  setTimeout(() => {
    el.classList.add('hidden');
  }, 5000);
}

function highlightFields(fieldNames) {
  const fieldMap = {
    title: '#field-title',
    authors: '#field-authors',
    date: '#field-date',
    publisher: '#field-publisher',
    journal: '#field-container',
    vol: '#field-volume',
    issue: '#field-issue',
    pages: '#field-pages',
  };

  for (const name of fieldNames) {
    const sel = fieldMap[name];
    if (!sel) continue;
    const el = $(sel);
    if (!el) continue;

    // Flash saffron border
    el.classList.add('border-saffron-400','ring-2','ring-saffron-200');
    setTimeout(() => {
      el.classList.remove('border-saffron-400','ring-2','ring-saffron-200');
    }, 2000);
  }
}

// ---------------------------------------------------------------------------
// Optional host permissions — for scholarly API access (arXiv, Semantic Scholar, etc.)
// ---------------------------------------------------------------------------

function hasScholarlyPermissions() {
  return IbidUtils.hasScholarlyAccess();
}

let _permissionHintLocked = false;

async function ensureScholarlyPermissions(forcedHint = false) {
  if (!forcedHint && await hasScholarlyPermissions()) return true;

  // Show action card for permission grant, dismiss to hint bar
  const settingsUrl = chrome.runtime.getURL('options/options.html');
  return new Promise((resolve) => {
    showActionCard({
      icon: '🔑',
      title: 'Scholarly API Access',
      message: forcedHint
        ? 'API access may need to be re-granted after extension reload.'
        : 'Grant access to fetch complete metadata from arXiv, DOI.org, and other scholarly APIs.',
      buttons: [
        { label: 'Open Settings', primary: true, action: () => {
          chrome.tabs.create({ url: settingsUrl });
          resolve(false);
        }},
        { label: 'Skip', action: () => {
          // Collapse to hint bar
          _permissionHintLocked = true;
          const link = `<a href="${settingsUrl}" target="_blank" class="underline text-saffron-700 dark:text-saffron-400 hover:text-saffron-800">Allow access in Settings</a>`;
          const bar = $('#hint-bar');
          const text = $('#hint-text');
          if (bar && text) {
            bar.setAttribute('class', 'px-4 py-2 text-xs flex items-start gap-2 border-b bg-blue-50 dark:bg-blue-900/15 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-400');
            text.innerHTML = `Missing data? ${link} for better results.`;
            bar.classList.remove('hidden');
          }
          resolve(false);
        }},
      ],
    });
  });
}

// ---------------------------------------------------------------------------
// Auto-enhance — silently resolve if identifier found and fields missing
// ---------------------------------------------------------------------------

async function tryAutoEnhance() {
  // Settings can turn automatic lookups off: then nothing is sent until the user presses Enhance
  const { autoLookup } = await chrome.storage.local.get('autoLookup');
  if (autoLookup === false) return;
  const seq = ++_lookupSeq;
  const editsAtStart = _userEdits;
  // A lookup that comes back after a newer one started is dropped. One that comes back after
  // the user has typed only fills fields that are still empty, so it never undoes their edits.
  const apply = (resolved, source, opts = {}) => {
    if (seq !== _lookupSeq) return;
    applyResolved(resolved, source, { ...opts, lookedUp: doiField, fillEmptyOnly: opts.fillEmptyOnly || _userEdits !== editsAtStart });
  };
  const doiField = $('#field-doi').value.trim();
  // Check if DOI field has an actual identifier (not just a URL)
  const isIdentifier = doiField && (
    doiField.match(/^10\.\d{4,}/) ||
    doiField.match(/^pmid:/i) ||
    doiField.match(/^arxiv:/i) ||
    doiField.match(/^(97[89])?\d{9}[\dXx]$/)
  );
  const isUrl = doiField && /^https?:\/\//i.test(doiField) && !isIdentifier;

  // Title search: when no identifier, or only a URL in the DOI field
  const tryTitleSearch = async () => {
    const title = $('#field-title').value.trim();
    if (title && title.length > 15 && !$('#field-authors').value.trim()) {
      try {
        const res = await chrome.runtime.sendMessage({ action: 'resolveByTitle', title, strict: true });
        if (res?.resolved) {
          apply(res.resolved, res.source, { fillEmptyOnly: true });
          if (res.resolved._needsPermissions) await ensureScholarlyPermissions();
          return true;
        }
      } catch {}
    }
    return false;
  };

  if (!doiField || isUrl) {
    // No identifier or just a URL — try title search first
    if (isUrl) {
      // Try URL resolution (Citoid for non-PDF URLs)
      try {
        const res = await chrome.runtime.sendMessage({ action: 'resolve', identifier: doiField });
        if (res?.resolved) {
          apply(res.resolved, res.source);
          if (res.resolved._needsPermissions) await ensureScholarlyPermissions();
          return;
        }
      } catch {}
    }
    // URL resolution failed or no URL — try title
    await tryTitleSearch();
    return;
  }

  // Has an actual identifier — try to resolve it
  let result = null;
  try {
    const res = await chrome.runtime.sendMessage({ action: 'resolve', identifier: doiField });
    if (res?.resolved) result = res;
  } catch {}

  if (result?.resolved) {
    apply(result.resolved, result.source);
    if (result.resolved._needsPermissions) await ensureScholarlyPermissions();
    return;
  }

  // Resolution failed — check if permissions needed
  if (doiField.match(/arxiv|10\.48550/i)) {
    await ensureScholarlyPermissions();
    return;
  }

  // Last fallback: title search
  await tryTitleSearch();
}

function applyResolved(resolved, source, { fillEmptyOnly = false, lookedUp = $('#field-doi').value.trim() } = {}) {
  const filled = [];
  const current = (sel) => $(sel).value.trim();
  const set = (sel, val, label) => {
    // A title match is a best guess, so it may add details but never replace them
    if (fillEmptyOnly && current(sel)) return;
    if (current(sel) !== val) { $(sel).value = val; filled.push(label); }
  };

  const lookupApplied = takeLookup(resolved, lookedUp);

  if (resolved.title) {
    const cur = current('#field-title');
    if (!cur || (resolved.title.length > cur.length && !cur.includes(resolved.title))) {
      set('#field-title', resolved.title, 'title');
    }
  }

  if (resolved.author?.length) {
    const curAuthors = current('#field-authors');
    const curCount = curAuthors ? curAuthors.split(/\s*;\s*/).length : 0;
    if (resolved.author.length > curCount) {
      set('#field-authors', formatAuthorsForInput(resolved.author), 'authors');
    }
  }

  if (resolved.issued && !noDateActive) {
    const curDate = current('#field-date');
    const resolvedDate = formatDateForInput(resolved.issued);
    if (!curDate || (resolvedDate.length > curDate.length)) {
      set('#field-date', resolvedDate, 'date');
      if (resolved.issued['date-parts']?.[0]) {
        const len = resolved.issued['date-parts'][0].length;
        $('#date-precision').value = len >= 3 ? 'day' : len === 2 ? 'month' : 'year';
      }
    }
  }

  if (resolved['container-title']) {
    set('#field-container', resolved['container-title'], 'journal');
  }

  if (resolved.publisher && !current('#field-publisher')) {
    set('#field-publisher', resolved.publisher, 'publisher');
  }

  if (resolved.volume) set('#field-volume', resolved.volume, 'vol');
  if (resolved.issue) set('#field-issue', resolved.issue, 'issue');
  if (resolved.page) set('#field-pages', resolved.page, 'pages');

  if (resolved.DOI) {
    const existing = IbidUtils.classifyIdentifier(current('#field-doi')).kind;
    if (!fillEmptyOnly || existing === 'none' || existing === 'url') {
      $('#field-doi').value = resolved.DOI;
    }
  }
  lookupApplied();
  if (resolved.type && (!fillEmptyOnly || $('#source-type').value === 'webpage')) {
    const opt = $('#source-type').querySelector(`option[value="${CSS.escape(String(IbidUtils.normalizeType(resolved.type)))}"]`);
    if (opt) $('#source-type').value = opt.value;
  }

  if (filled.length > 0) {
    highlightFields(filled);
    dismissHint();
    showEnhanceResult('success',
      `Auto-enhanced ${filled.length} field${filled.length > 1 ? 's' : ''} via ${source || 'API'}`
    );
    validateSourceType();
    updateFieldRelevance();
    updatePreview();
    cacheCurrentFields();
  }
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

let _copying = false;

/** Copy what the preview shows once it is up to date; says so if nothing was copied. */
async function copyFromPreview(selector, button, { rich }) {
  if (_copying) return;
  _copying = true;
  try {
    await renderPreviewNow();
    if (!_previewHasCitation || (selector === '#citation-preview' && _previewNoBib)) {
      flashButton(button, 'Nothing to copy');
      return;
    }
    const el = $(selector);
    const text = el.textContent.trim();
    try {
      if (!rich) throw new Error('plain text');
      await navigator.clipboard.write([new ClipboardItem({
        'text/plain': new Blob([text], { type: 'text/plain' }),
        'text/html': new Blob([el.innerHTML], { type: 'text/html' }),
      })]);
    } catch {
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        flashButton(button, 'Copy failed');
        return;
      }
    }
    flashButton(button, 'Copied!');
  } finally {
    _copying = false;
  }
}

function copyBibliography() {
  return copyFromPreview('#citation-preview', '#btn-copy-bib', { rich: true });
}

function copyInText() {
  return copyFromPreview('#intext-preview', '#btn-copy-intext', { rich: false });
}

/**
 * Add: saves the form as a new entry. If the work is already saved, it only files the
 * saved entry into the chosen project; it never changes the saved details.
 * Update (the in-library badge's button): replaces the saved details with the form,
 * after showing which ones will change.
 */
async function addToProject({ update = false } = {}) {
  // Minimum validation — need at least a title or URL
  const title = $('#field-title').value.trim();
  const url = $('#field-doi').value.trim();

  if (!title && !url) {
    showEnhanceResult('error', 'Please enter at least a title or URL/DOI before adding.');
    return;
  }

  // Warn if important fields missing
  const authors = $('#field-authors').value.trim();
  const date = $('#field-date').value.trim();
  const missing = [];
  if (!title) missing.push('title');
  if (!authors) missing.push('author');
  if (!date && !noDateActive) missing.push('date'); // "n.d." is an answer, not a gap

  if (missing.length > 0) {
    const proceed = await ibidConfirm(
      'Incomplete citation',
      `Missing: ${missing.join(', ')}. Citation may be incomplete. Add anyway?`,
      { confirmText: 'Add Anyway' }
    );
    if (!proceed) return;
  }

  const item = buildCslItem();
  item._sourceUrl = IbidUtils.safeHttpUrl(currentMetadata?.URL) || '';

  // Parse tags from input
  const tagsInput = $('#field-tags').value.trim();
  if (tagsInput) {
    item._tags = [...new Set(tagsInput.split(',').map(t => t.trim()).filter(Boolean))];
  }

  const projectId = $('#project-selector').value;
  if (projectId !== 'new') {
    item._projectIds = [projectId];
  }

  let { citations = [] } = await chrome.storage.local.get(['citations']);

  if (update) {
    const target = existingMatch;
    const gone = 'The saved citation changed or was removed since this popup opened, so nothing was updated. Open the popup again to see it.';
    const idx = target ? IbidUtils.indexOfRef(citations, target.ref, target.entry) : -1;
    if (idx < 0) {
      showEnhanceResult('error', gone);
      return;
    }
    const saved = citations[idx];
    // The form must still be the work that was matched: an edited address, title, type or
    // identifier can make it another saved work (or none). Then nothing is replaced until
    // the user has seen what it matches now.
    const nowIdx = IbidUtils.findSavedMatch(item, citations, { loose: true });
    if (nowIdx !== idx) {
      await checkIfInLibrary(item);
      const other = citations[nowIdx];
      showEnhanceResult('error', other
        ? `These details now match a different saved citation, "${String(other.title || 'Untitled').slice(0, 80)}", so nothing was updated. Check it, then press Update again if that is the one to change.`
        : `These details no longer match the saved citation "${String(saved.title || 'Untitled').slice(0, 80)}", so nothing was updated. Use Add to save them as a new citation.`);
      return;
    }
    const merged = IbidUtils.mergeIntoExisting(saved, item, { projectId });
    const changes = IbidUtils.describeChanges(saved, merged);
    if (changes.length === 0) {
      showEnhanceResult('info', 'The saved citation already matches these details.');
      return;
    }
    // Name the saved entry, and say plainly when its identity (DOI, ISBN, title) would change
    const savedTitle = String(saved.title || 'Untitled');
    const newDoi = item.DOI && saved.DOI && String(item.DOI).toLowerCase() !== String(saved.DOI).toLowerCase();
    const identity = ['DOI', 'ISBN', 'PMID', 'Title'].filter((label) => changes.includes(label));
    let message = `Saved citation: "${savedTitle}". These saved details will be replaced with the ones shown here: ${changes.join(', ')}.`;
    if (newDoi) message += ` Its DOI changes from ${saved.DOI} to ${item.DOI}: only continue if the saved one has the wrong DOI. To keep both, use Add instead.`;
    const proceed = await ibidConfirm('Update saved citation?', message, { confirmText: 'Update', danger: Boolean(newDoi) });
    if (!proceed) return;
    // The library is read again: it may have changed while the dialog was open
    let found = false;
    try {
      await IbidUtils.updateCitations((list) => {
        const latest = IbidUtils.indexOfRef(list, target.ref, target.entry);
        if (latest < 0) return null;
        found = true;
        list[latest] = IbidUtils.mergeIntoExisting(list[latest], item, { projectId });
        return list;
      }, identity.length ? { snapshotReason: `Before updating "${savedTitle.slice(0, 60)}" from the popup` } : {});
    } catch (err) {
      showEnhanceResult('error', err.message);
      return;
    }
    if (!found) {
      showEnhanceResult('error', gone);
      return;
    }
    flashButton('#btn-add-project', 'Updated!', true);
    cacheCurrentFields();
    // Match the updated entry, so a second Update acts on its new version
    checkIfInLibrary(item);
    return;
  }

  // Already saved: file it into this project without touching its details
  const savedIdx = IbidUtils.findSavedMatch(item, citations);
  if (savedIdx >= 0 && projectId !== 'new') {
    const saved = citations[savedIdx];
    const savedProjects = Array.isArray(saved._projectIds) && saved._projectIds.length
      ? saved._projectIds : [saved._project || 'default'];
    if (!savedProjects.includes(projectId)) {
      try {
        await IbidUtils.updateCitations((list) => {
          const i = IbidUtils.findSavedMatch(item, list);
          if (i < 0) return null;
          const entry = list[i];
          const projects = Array.isArray(entry._projectIds) && entry._projectIds.length
            ? entry._projectIds : [entry._project || 'default'];
          const tags = [...new Set([...(Array.isArray(entry._tags) ? entry._tags : []), ...(item._tags || [])])];
          list[i] = {
            ...entry,
            _projectIds: [...new Set([...projects, projectId])],
            ...(tags.length ? { _tags: tags } : {}),
          };
          return list;
        });
      } catch (err) {
        showEnhanceResult('error', err.message);
        return;
      }
      flashButton('#btn-add-project', 'Added!', true);
      showEnhanceResult('info', 'Added your saved citation to this project. Its details were not changed; use Update to change them.');
      checkIfInLibrary(item);
      return;
    }
    const again = await ibidConfirm(
      'Already in this project',
      'This citation is already saved here. Add it again as a separate citation? To change the saved one, use Update instead.',
      { confirmText: 'Add as new' }
    );
    if (!again) return;
    await saveNewEntry(item, citations);
    return;
  }

  await saveNewEntry(item, citations, { checkDuplicates: true });
}

/** `citations` is only used to look for duplicates; the save reads the latest library. */
async function saveNewEntry(item, citations, { checkDuplicates = false } = {}) {
  item.id = crypto.randomUUID();
  item._dateAdded = new Date().toISOString();

  // Duplicate detection
  const dup = checkDuplicates ? IbidUtils.findDuplicate(item, citations) : null;
  if (dup) {
    const dupInfo = dup.title ? `"${String(dup.title).slice(0, 50)}..."` : dup.id;
    const proceed = await ibidConfirm(
      'Possible duplicate',
      `${dupInfo} already exists in your library. Add anyway?`,
      { confirmText: 'Add Anyway' }
    );
    if (!proceed) {
      return;
    }
  }

  try {
    await IbidUtils.updateCitations((list) => [...list, item]);
  } catch (err) {
    showEnhanceResult('error', err.message);
    return;
  }

  flashButton('#btn-add-project', 'Added!', true);
  // The saved work, which may not be the page the popup opened on
  checkIfInLibrary(item);
}

function onStyleChange() {
  currentStyle = $('#style-selector').value;
  saveStyleChoice(currentStyle);
  CitationFormatter.selectStyle($('#qs-style'), currentStyle);
  updatePreview();
}

/**
 * Keep a style picked in the popup. A project that has its own style keeps the choice (the
 * badge says "Project"); otherwise it becomes the default style. Projects are read again
 * under the library lock, so a project changed in another page meanwhile isn't undone.
 */
async function saveStyleChoice(styleId) {
  const projectId = currentProjectId;
  const target = await IbidUtils.withLibraryLock(async () => {
    const { projects: saved = [] } = await chrome.storage.local.get('projects');
    const list = Array.isArray(saved) ? saved : [];
    const project = list.find((p) => p?.id === projectId);
    if (projectId !== 'default' && project?.defaultStyle) {
      project.defaultStyle = styleId;
      await chrome.storage.local.set({ projects: list });
      projects = list;
      return 'Project';
    }
    await chrome.storage.local.set({ defaultStyle: styleId });
    return 'Global';
  });
  if (target === 'Global') globalStyle = styleId;
  updateStyleSource(target);
}

// ---------------------------------------------------------------------------
// Smart date input
// ---------------------------------------------------------------------------

function onDateInput() {
  const raw = $('#field-date').value.trim();
  if (!raw) {
    clearDateHint();
    return;
  }

  // Auto-detect precision from input
  const parts = raw.split('-').filter(Boolean);
  if (parts.length >= 3) {
    $('#date-precision').value = 'day';
  } else if (parts.length === 2) {
    $('#date-precision').value = 'month';
  } else {
    $('#date-precision').value = 'year';
  }

  validateDateInput(raw);
}

function onDatePrecisionChange() {
  const precision = $('#date-precision').value;
  const raw = $('#field-date').value.trim();

  // Update placeholder
  const placeholders = { year: 'YYYY', month: 'YYYY-MM', day: 'YYYY-MM-DD' };
  $('#field-date').placeholder = placeholders[precision] || 'YYYY';

  // If user already typed something, validate/adjust
  if (raw) {
    const parts = raw.split('-').filter(Boolean).map(Number);

    if (precision === 'year' && parts.length > 1) {
      // Truncate to year only
      $('#field-date').value = parts[0].toString();
    } else if (precision === 'month' && parts.length === 1 && parts[0] > 0) {
      // Prompt to add month
      setDateHint('info', 'Add month: YYYY-MM');
    } else if (precision === 'day' && parts.length < 3) {
      setDateHint('info', 'Add full date: YYYY-MM-DD');
    }

    validateDateInput($('#field-date').value.trim());
  }

  updatePreview();
}

function validateDateInput(raw) {
  if (!raw) { clearDateHint(); return; }

  // Check for n.d. or literal
  if (raw.toLowerCase() === 'n.d.' || raw.toLowerCase() === 'nd') {
    setDateHint('info', 'No date');
    return;
  }

  // Words ("Spring 2024", "c. 1850") are kept as written
  if (!/^\d{1,4}(-\d{0,2}){0,2}$/.test(raw)) {
    setDateHint(/\d{4}/.test(raw) ? 'info' : 'warn', /\d{4}/.test(raw)
      ? 'Kept as written'
      : 'No year found. Use YYYY, YYYY-MM or YYYY-MM-DD, or words such as Spring 2024');
    return;
  }
  const parts = raw.split('-');
  const year = parseInt(parts[0], 10);

  // Year validation
  if (isNaN(year)) {
    setDateHint('warn', 'Invalid year. Use format: YYYY or YYYY-MM-DD');
    return;
  }
  if (year < 1) {
    setDateHint('warn', 'Year must be positive. For BCE dates, type literally (e.g., "350 BCE")');
    return;
  }
  if (year > new Date().getFullYear() + 5) {
    setDateHint('warn', `Future date: ${year}. Is this correct?`);
    return;
  }

  // Month validation
  if (parts.length >= 2) {
    const month = parseInt(parts[1], 10);
    if (isNaN(month) || month < 1 || month > 12) {
      setDateHint('warn', 'Invalid month (1-12)');
      return;
    }

    // Day validation, against the length of that month
    if (parts.length >= 3) {
      const day = parseInt(parts[2], 10);
      const last = daysInMonth(year, month);
      if (isNaN(day) || day < 1 || day > last) {
        setDateHint('warn', `That month has ${last} days. The day will be left out.`);
        return;
      }
    }
  }

  // Valid
  clearDateHint();
}

function setDateHint(type, msg) {
  const el = $('#date-hint');
  el.classList.remove('hidden');
  if (type === 'warn') {
    el.setAttribute('class', 'mt-0.5 text-[11px] text-amber-600 dark:text-amber-400');
  } else {
    el.setAttribute('class', 'mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-500');
  }
  el.textContent = msg;
}

function clearDateHint() {
  $('#date-hint').classList.add('hidden');
}

function onSourceTypeChange() {
  validateSourceType();
  updateFieldRelevance();
  updatePreview();
}

// ---------------------------------------------------------------------------
// Field relevance — show/dim fields based on source type
// ---------------------------------------------------------------------------

function updateFieldRelevance() {
  const type = $('#source-type').value;
  const info = STYLE_REQUIRED_FIELDS[type] || { required: ['title'], recommended: [] };
  const allRequired = new Set(info.required);
  const allRecommended = new Set(info.recommended);

  // Map data-field attribute to field names
  for (const el of $$('[data-field]')) {
    const field = el.dataset.field;
    const dot = el.querySelector('.req-dot');
    const label = el.querySelector('.field-label');
    const input = el.querySelector('input, select');

    if (allRequired.has(field)) {
      // Required — show dot, full opacity (not for the date once "n.d." is chosen)
      if (dot) dot.classList.toggle('hidden', field === 'issued' && noDateActive);
      if (label) label.classList.remove('text-zinc-300','dark:text-zinc-600');
      if (label) label.classList.add('text-zinc-500', 'dark:text-zinc-400');
      el.classList.remove('opacity-50', 'field-optional');
      el.removeAttribute('title');
    } else if (allRecommended.has(field)) {
      // Recommended — no dot, full opacity
      if (dot) dot.classList.add('hidden');
      if (label) label.classList.remove('text-zinc-300','dark:text-zinc-600');
      if (label) label.classList.add('text-zinc-500', 'dark:text-zinc-400');
      el.classList.remove('opacity-50', 'field-optional');
      el.removeAttribute('title');
    } else {
      // Not usually needed for this type: a dashed outline sets it apart. It is not faded,
      // since it can still be filled in and must stay readable.
      if (dot) dot.classList.add('hidden');
      el.classList.remove('opacity-50');
      el.classList.add('field-optional');
      el.title = 'Not usually needed for this type of source';
    }
  }

  // URL/DOI is always relevant
  const doiField = $('[data-field="DOI"]');
  if (doiField) { doiField.classList.remove('opacity-50', 'field-optional'); doiField.removeAttribute('title'); }
}

// ---------------------------------------------------------------------------
// Source type validation
// ---------------------------------------------------------------------------

function validateSourceType() {
  const type = $('#source-type').value;
  const title = $('#field-title').value.trim();
  const authors = $('#field-authors').value.trim();
  const date = $('#field-date').value.trim();
  const container = $('#field-container').value.trim();
  const volume = $('#field-volume').value.trim();
  const issue = $('#field-issue').value.trim();
  const pages = $('#field-pages').value.trim();
  const doi = $('#field-doi').value.trim();
  const publisher = $('#field-publisher').value.trim();

  const warnings = [];
  let suggestion = null;

  // Check if selected type matches available metadata
  switch (type) {
    case 'article-journal':
      if (!container) warnings.push('Journal articles usually have a journal name (Container field).');
      if (!volume && !issue) warnings.push('Missing volume/issue — typical for journal articles.');
      if (!doi && !pages) warnings.push('No DOI or page range found.');
      // Suggest webpage if no journal metadata at all
      if (!container && !volume && !issue && !pages && !doi) {
        suggestion = 'webpage';
      }
      break;

    case 'book':
      if (!publisher) warnings.push('Books usually have a publisher.');
      if (container) warnings.push('Books don\'t usually have a container/journal — this might be a chapter.');
      if (volume && issue) {
        warnings.push('Volume + issue suggests a journal article, not a book.');
        suggestion = 'article-journal';
      }
      break;

    case 'chapter':
      if (!container) warnings.push('Book chapters need a container (book title).');
      if (!publisher) warnings.push('Book chapters usually have a publisher.');
      break;

    case 'article-newspaper':
    case 'article-magazine':
      if (!container) warnings.push('News/magazine articles need a publication name (Container field).');
      if (volume && issue && doi) {
        warnings.push('DOI + volume/issue suggests a journal article.');
        suggestion = 'article-journal';
      }
      break;

    case 'thesis':
      if (!publisher) warnings.push('Theses usually list the university (Publisher field).');
      if (container) warnings.push('Theses don\'t usually have a container/journal.');
      break;

    case 'webpage': {
      // Don't suggest journal for non-academic domains
      const url = $('#field-doi').value.trim().toLowerCase();
      const isNonAcademic = /\b(google\.com|drive\.google|docs\.google|youtube\.com|facebook\.com|twitter\.com|instagram\.com|linkedin\.com|reddit\.com|github\.com|stackoverflow\.com|medium\.com|wikipedia\.org|amazon\.com|ebay\.com)\b/.test(url);
      // Container from og:site_name on non-academic sites isn't a journal
      const isGenericContainer = /^(Google|Google Drive|Facebook|Twitter|YouTube|LinkedIn|Reddit|Medium|Wikipedia|GitHub)$/i.test(container);

      if (!isNonAcademic && !isGenericContainer) {
        if (doi && container && (volume || issue)) {
          warnings.push('DOI + journal + volume suggests this is a journal article, not a webpage.');
          suggestion = 'article-journal';
        } else if (doi && container && doi.match(/^10\.\d{4,}/)) {
          // Only suggest if the DOI field actually contains a real DOI, not just a URL
          warnings.push('This has a DOI and container title — it might be a journal article.');
          suggestion = 'article-journal';
        }
      }
      break;
    }

    case 'paper-conference':
      if (!container) warnings.push('Conference papers need a proceedings name (Container field).');
      break;

    case 'report':
      if (!publisher) warnings.push('Reports usually have an issuing organization (Publisher field).');
      break;
  }

  // Show or hide warning
  const warningEl = $('#type-warning');
  const warningText = $('#type-warning-text');

  if (warnings.length > 0) {
    let msg = warnings.join(' ');
    if (suggestion) {
      const label = $('#source-type').querySelector(`option[value="${suggestion}"]`)?.textContent || suggestion;
      msg += ` <button class="underline font-medium" id="btn-type-suggest">Switch to ${label}?</button>`;
    }
    warningText.innerHTML = msg;
    warningEl.classList.remove('hidden');

    // Bind suggestion click
    const suggestBtn = document.getElementById('btn-type-suggest');
    if (suggestBtn && suggestion) {
      suggestBtn.addEventListener('click', () => {
        $('#source-type').value = suggestion;
        validateSourceType();
        updatePreview();
      });
    }
  } else {
    warningEl.classList.add('hidden');
  }

  // Update confidence badge
  updateConfidence(type);
}

function updateConfidence(type) {
  const doi = $('#field-doi').value.trim();
  const container = $('#field-container').value.trim();
  const volume = $('#field-volume').value.trim();
  const authors = $('#field-authors').value.trim();

  let confidence = '';

  // Show auto-detected badge if type matches expectations
  const hasJournalSignals = doi && container && (volume || '');
  const hasBookSignals = !container && !volume;

  if (type === 'article-journal' && hasJournalSignals && authors) {
    confidence = 'auto-detected';
  } else if (type === 'webpage' && !doi && !container) {
    confidence = 'auto-detected';
  } else if (currentMetadata?.type === type) {
    confidence = 'auto-detected';
  }

  const el = $('#confidence');
  if (confidence) {
    el.textContent = confidence;
    el.className = 'text-[11px] px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400';
  } else {
    el.textContent = 'manual';
    el.className = 'text-[11px] px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400';
  }
}

// ---------------------------------------------------------------------------
// Smart style picker — recent on top, searchable, required fields hints
// ---------------------------------------------------------------------------

// Required fields per source type for style guidance
// Field names match data-field attributes in HTML:
// title, author, issued, publisher, container-title, volume, issue, page, DOI
const STYLE_REQUIRED_FIELDS = {
  'article-journal':  { required: ['title', 'author', 'container-title', 'issued'], recommended: ['volume', 'issue', 'page', 'DOI'] },
  'article-magazine': { required: ['title', 'author', 'container-title', 'issued'], recommended: ['volume', 'issue', 'page'] },
  'article-newspaper':{ required: ['title', 'author', 'container-title', 'issued'], recommended: ['DOI', 'page'] },
  'book':             { required: ['title', 'author', 'publisher', 'issued'], recommended: ['DOI'] },
  'chapter':          { required: ['title', 'author', 'container-title', 'publisher', 'issued'], recommended: ['page'] },
  'paper-conference': { required: ['title', 'author', 'container-title', 'issued'], recommended: ['publisher', 'page'] },
  'thesis':           { required: ['title', 'author', 'publisher', 'issued'], recommended: [] },
  'report':           { required: ['title', 'author', 'publisher', 'issued'], recommended: ['DOI'] },
  'webpage':          { required: ['title', 'DOI'], recommended: ['author', 'issued'] },
  'post-weblog':      { required: ['title', 'author', 'DOI'], recommended: ['issued', 'container-title'] },
  'legislation':      { required: ['title', 'issued'], recommended: ['container-title', 'volume', 'page'] },
  'legal-case':       { required: ['title', 'issued'], recommended: ['container-title', 'volume', 'page'] },
  'patent':           { required: ['title', 'author', 'issued'], recommended: ['DOI'] },
  'dataset':          { required: ['title', 'author', 'issued'], recommended: ['DOI', 'publisher'] },
  'software':         { required: ['title', 'author'], recommended: ['issued', 'DOI', 'publisher'] },
  'motion-picture':   { required: ['title', 'issued'], recommended: ['author', 'publisher'] },
  'broadcast':        { required: ['title', 'issued'], recommended: ['container-title', 'author'] },
};

let allStyles = []; // loaded from service worker
let recentStyleIds = []; // from storage

async function initStylePicker() {
  // Load all styles from service worker
  const res = await chrome.runtime.sendMessage({ action: 'getStyles' });
  allStyles = res?.styles || [];

  // Load recent usage from storage
  const stored = await chrome.storage.local.get(['recentStyles']);
  recentStyleIds = stored.recentStyles || ['apa', 'modern-language-association', 'chicago-author-date', 'ieee', 'harvard-cite-them-right'];

  renderStyleList('');
  updatePickerLabel();
}

// Toggle dropdown
$('#style-picker-btn').addEventListener('click', (e) => {
  e.stopPropagation();
  // Close settings dropdown if open
  $('#quick-settings').classList.add('hidden');
  const dd = $('#style-picker-dropdown');
  dd.classList.toggle('hidden');
  if (!dd.classList.contains('hidden')) {
    $('#style-search-input').value = '';
    $('#style-search-input').focus();
    renderStyleList('');
    // The list opens inside the scrolling form: bring all of it into view
    dd.scrollIntoView({ block: 'nearest' });
  }
});

// Close on outside click
document.addEventListener('click', (e) => {
  const dd = $('#style-picker-dropdown');
  if (!dd.classList.contains('hidden') && !dd.contains(e.target) && e.target !== $('#style-picker-btn')) {
    dd.classList.add('hidden');
  }
});

// Search filter
$('#style-search-input').addEventListener('input', debounce((e) => {
  renderStyleList(e.target.value.trim().toLowerCase());
}, 150));

function renderStyleList(query) {
  const list = $('#style-picker-list');

  // Split into recent and all
  const recent = recentStyleIds
    .map(id => allStyles.find(s => s.id === id))
    .filter(Boolean);

  let filtered = allStyles;
  if (query) {
    filtered = allStyles.filter(s =>
      s.name.toLowerCase().includes(query) ||
      s.id.toLowerCase().includes(query) ||
      (s.field || '').toLowerCase().includes(query) ||
      (s.group || '').toLowerCase().includes(query)
    );
  }

  let html = '';

  // Recent section (only if no search query)
  if (!query && recent.length > 0) {
    html += `<div class="px-2.5 py-1 text-[11px] font-semibold text-zinc-500 dark:text-zinc-400 uppercase tracking-wider bg-zinc-50 dark:bg-zinc-900/50 sticky top-0">Recent</div>`;
    html += recent.map(s => styleItemHtml(s, true)).join('');
    html += `<div class="border-t border-zinc-100 dark:border-zinc-700"></div>`;
  }

  // Group remaining by group field
  if (!query) {
    const groups = {};
    for (const s of filtered) {
      const g = s.group || 'Other';
      if (!groups[g]) groups[g] = [];
      groups[g].push(s);
    }
    const sortedGroups = Object.keys(groups).sort();
    html += `<div class="px-2.5 py-1 text-[11px] font-semibold text-zinc-500 dark:text-zinc-400 uppercase tracking-wider bg-zinc-50 dark:bg-zinc-900/50 sticky top-0">All Styles (${allStyles.length})</div>`;
    for (const g of sortedGroups) {
      html += `<div class="px-2.5 py-0.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400 bg-zinc-50/50 dark:bg-zinc-900/30">${IbidUtils.escapeHtml(g)}</div>`;
      html += groups[g].map(s => styleItemHtml(s, false)).join('');
    }
  } else {
    if (filtered.length === 0) {
      html += `<div class="px-3 py-2 text-center text-xs text-zinc-500 dark:text-zinc-400">No bundled styles match "${IbidUtils.escapeHtml(query)}"</div>`;
      html += `<div id="popup-remote-results"><div class="px-3 py-2 text-[11px] text-zinc-500 dark:text-zinc-400 text-center">Searching 2600+ CSL styles online...</div></div>`;
      // Async remote search
      searchRemotePopup(query);
    } else {
      html += `<div class="px-2.5 py-1 text-[11px] text-zinc-500 dark:text-zinc-400">${filtered.length} result${filtered.length !== 1 ? 's' : ''}</div>`;
      html += filtered.map(s => styleItemHtml(s, false)).join('');
    }
  }

  list.innerHTML = html;

  // Bind clicks
  for (const btn of list.querySelectorAll('.style-item')) {
    btn.addEventListener('click', () => selectStyle(btn.dataset.id, btn.dataset.name));
  }

  // Download buttons (from remote search results)
  bindPopupDownloadButtons();
}

function bindPopupDownloadButtons() {
  const list = $('#style-picker-list');
  for (const dlBtn of list.querySelectorAll('.download-style-btn')) {
    dlBtn.addEventListener('click', async () => {
      const styleId = dlBtn.dataset.id;
      dlBtn.querySelector('.dl-label')?.remove();
      dlBtn.textContent = 'Downloading...';
      dlBtn.disabled = true;
      try {
        const res = await chrome.runtime.sendMessage({ action: 'downloadStyle', styleId });
        if (res?.success) {
          allStyles.push({ id: styleId, name: res.name, group: 'Downloaded', field: 'generic' });
          selectStyle(styleId, res.name);
        } else {
          dlBtn.textContent = res?.error || 'Not found';
          setTimeout(() => { dlBtn.textContent = dlBtn.dataset.name || styleId; dlBtn.disabled = false; }, 2000);
        }
      } catch {
        dlBtn.textContent = 'Download failed';
      }
    });
  }
}

async function searchRemotePopup(query) {
  try {
    const res = await chrome.runtime.sendMessage({ action: 'searchRemoteStyles', query });
    const container = $('#popup-remote-results');
    if (!container) return;
    if (!res?.styles?.length) {
      container.innerHTML = `<div class="px-3 py-3 text-center text-xs text-zinc-500 dark:text-zinc-400">No styles found for "${IbidUtils.escapeHtml(query)}"</div>`;
      return;
    }
    let html = `<div class="px-2.5 py-1 text-[11px] font-semibold text-zinc-500 dark:text-zinc-400 uppercase tracking-wider bg-zinc-50 dark:bg-zinc-900/50">Online (${res.styles.length} results)</div>`;
    for (const s of res.styles) {
      if (allStyles.find(ls => ls.id === s.id)) continue;
      html += `<button class="download-style-btn w-full text-left px-3 py-1.5 text-xs flex items-center justify-between gap-1 hover:bg-saffron-50 dark:hover:bg-saffron-900/10 text-zinc-700 dark:text-zinc-300 transition-colors" data-id="${IbidUtils.escapeHtml(s.id)}" data-name="${IbidUtils.escapeHtml(s.name)}">
        <span class="truncate">${IbidUtils.escapeHtml(s.name)}</span>
        <span class="text-[11px] px-1 py-0.5 rounded bg-saffron-100 dark:bg-saffron-900/30 text-saffron-700 dark:text-saffron-400 shrink-0">download</span>
      </button>`;
    }
    container.innerHTML = html;
    bindPopupDownloadButtons();
  } catch {
    const container = $('#popup-remote-results');
    if (container) container.innerHTML = `<div class="px-3 py-3 text-center text-xs text-zinc-500 dark:text-zinc-400">Search unavailable offline</div>`;
  }
}

function styleItemHtml(s, isRecent) {
  const isActive = s.id === IbidUtils.canonicalStyleId(currentStyle);
  return `<button class="style-item w-full text-left px-3 py-1.5 text-xs flex items-center justify-between gap-1 transition-colors ${isActive ? 'bg-saffron-50 dark:bg-saffron-900/20 text-saffron-700 dark:text-saffron-400 font-medium' : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/50 text-zinc-700 dark:text-zinc-300'}" data-id="${IbidUtils.escapeHtml(s.id)}" data-name="${IbidUtils.escapeHtml(s.name)}">
    <span class="truncate">${IbidUtils.escapeHtml(s.name)}</span>
    <span class="text-[11px] px-1 py-0.5 rounded shrink-0 ${isActive ? 'bg-saffron-200 dark:bg-saffron-800 text-saffron-700 dark:text-saffron-300' : 'bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400'}">${IbidUtils.escapeHtml(s.field || 'generic')}</span>
  </button>`;
}

function selectStyle(styleId, styleName) {
  currentStyle = styleId;
  CitationFormatter.selectStyle($('#style-selector'), styleId);
  updatePickerLabel();
  $('#style-picker-dropdown').classList.add('hidden');

  // Track usage
  recentStyleIds = [styleId, ...recentStyleIds.filter(id => id !== styleId)].slice(0, 8);
  chrome.storage.local.set({ recentStyles: recentStyleIds });

  saveStyleChoice(styleId);
  CitationFormatter.selectStyle($('#qs-style'), styleId);

  updatePreview();
  updateFieldRelevance();
}

function updatePickerLabel() {
  const style = allStyles.find(s => s.id === IbidUtils.canonicalStyleId(currentStyle));
  const fixedNames = { mla8: 'MLA 8th Edition' };
  $('#style-picker-label').textContent = style?.name || fixedNames[currentStyle] || currentStyle;
}

// Initialize on load
initStylePicker();

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------

// Extract metadata from local file URL (file:///) using filename and title
function extractLocalFileMeta(tab) {
  const url = tab.url || '';
  const meta = { URL: url, type: 'document' };

  // Extract filename from path
  let filename = '';
  try {
    const path = decodeURIComponent(new URL(url).pathname);
    filename = path.split('/').pop() || '';
  } catch {
    filename = url.split('/').pop() || '';
  }

  // Strip extension
  const nameNoExt = filename.replace(/\.\w{1,5}$/, '');

  // Use document title if available and different from filename
  if (tab.title && tab.title !== filename && !tab.title.startsWith('file:')) {
    meta.title = tab.title.replace(/\.pdf$/i, '').trim();
  } else if (nameNoExt) {
    // Clean up filename: replace hyphens/underscores with spaces
    meta.title = nameNoExt.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  // Try to find DOI pattern in filename (e.g., s44187-026-00833-z)
  const doiMatch = filename.match(/(10\.\d{4,}[^\s]+)/);
  if (doiMatch) meta.DOI = doiMatch[1];

  // Detect if PDF
  if (url.toLowerCase().endsWith('.pdf')) meta._isPdf = true;

  return meta;
}

function showState(state) {
  // Once the form (or an error) is showing, the loading overlay is done: every path that
  // ends here closes it, so it can't be left covering a ready form. A lookup that starts
  // afterwards shows progress again itself.
  if (state !== 'loading') hideProgress();
  $('#state-loading').classList.toggle('hidden', state !== 'loading');
  $('#state-ready').classList.toggle('hidden', state !== 'ready');
  $('#state-error').classList.toggle('hidden', state !== 'error');
}

function showError(msg) {
  $('#error-message').textContent = msg;
  showState('error');
}

function showHint(type, message) {
  // Don't overwrite permission hint
  if (_permissionHintLocked) return;
  const bar = $('#hint-bar');
  const text = $('#hint-text');
  const icon = $('#hint-icon');

  const styles = {
    restricted: {
      bar: 'bg-blue-50 dark:bg-blue-900/15 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-400',
      icon: 'text-blue-500',
    },
    sparse: {
      bar: 'bg-amber-50 dark:bg-amber-900/15 border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400',
      icon: 'text-amber-500',
    },
    enhancing: {
      bar: 'bg-saffron-50 dark:bg-saffron-900/15 border-saffron-200 dark:border-saffron-800 text-saffron-700 dark:text-saffron-400',
      icon: 'text-saffron-700 dark:text-saffron-400',
    },
    info: {
      bar: 'bg-blue-50 dark:bg-blue-900/15 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-400',
      icon: 'text-blue-500',
    },
  };

  const s = styles[type] || styles.sparse;
  bar.setAttribute('class', `px-4 py-2 text-xs flex items-start gap-2 border-b ${s.bar}`);
  icon.setAttribute('class', `w-4 h-4 shrink-0 mt-0.5 ${s.icon}`);
  text.innerHTML = message;
  bar.classList.remove('hidden');

  // Auto-dismiss "enhancing" hints after auto-enhance completes
  if (type === 'enhancing') {
    setTimeout(() => dismissHint(), 5000);
  }
}

function dismissHint() {
  if (_permissionHintLocked) return;
  $('#hint-bar').classList.add('hidden');
}

// Bind dismiss button — always works, even when locked
$('#hint-dismiss')?.addEventListener('click', () => {
  _permissionHintLocked = false;
  $('#hint-bar').classList.add('hidden');
});

// Service worker PDF text extraction — used when content script can't access PDF
async function extractPdfViaServiceWorker(url) {
  try {
    updateProgress('Scanning PDF for metadata...');
    const textResult = await chrome.runtime.sendMessage({ action: 'extractPdfText', url });
    if (textResult?.text) {
      updateProgress('Analyzing text...');
      const header = textResult.text.substring(0, 3000);
      const textDoi = header.match(/(?:doi[:\s]*|https?:\/\/(?:dx\.)?doi\.org\/)(10\.\d{4,}\/[^\s<>"{}|\\^~\[\]`]+)/i)
        || header.match(/\b(10\.\d{4,}\/[^\s<>"{}|\\^~\[\]`]+)/);
      if (textDoi) {
        currentMetadata.DOI = textDoi[1].replace(/[.,;:)\]}>]+$/, '');
        showPageIdentifier(currentMetadata.DOI);
      }
      const lines = header.split('\n').map(l => l.trim()).filter(l => l.length > 10 && l.length < 200);
      if (lines.length > 0 && (!currentMetadata.title || currentMetadata.title.length < 30)) {
        currentMetadata.title = lines[0];
        $('#field-title').value = currentMetadata.title;
      }
    }
  } catch {}
  populateFields(currentMetadata);
  showState('ready');
  if (currentMetadata.DOI) {
    showProgress('Resolving DOI...', currentMetadata.DOI);
    await tryAutoEnhance();
    hideProgress();
  } else if (currentMetadata.title && currentMetadata.title.length > 15) {
    showProgress('Searching by title...');
    await tryAutoEnhance();
    hideProgress();
  } else {
    hideProgress();
    showHint('sparse', 'Could not extract DOI from PDF. Paste a DOI below and click Enhance.');
  }
}

async function rescanPage() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      showHint('restricted', 'Cannot rescan this page.');
      return;
    }

    const isValidUrl = tab.url?.match(/^(https?|file):\/\//);
    if (!isValidUrl) {
      showHint('restricted', 'Cannot rescan this page (restricted URL).');
      return;
    }

    // Clear cache
    const cacheKey = `ibid_cache_${tab.id}`;
    await chrome.storage.session.remove([cacheKey]);

    const isPdf = tab.url?.toLowerCase().match(/\.pdf(\?|#|$)/) || tab.url?.match(/\/pdf\/[\d.]/) || tab.url?.includes('application/pdf');

    // For PDFs: show action card again
    if (isPdf) {
      _permissionHintLocked = false;
      dismissHint();
      const pageUrl = tab.url || '';
      let doi = null;
      const urlDoi = pageUrl.match(/10\.\d{4,}\/[^\s&?#]+/);
      if (urlDoi) doi = urlDoi[0].replace(/[.,;:)\]}>]+$/, '');
      else {
        const am = pageUrl.match(/arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5})/);
        if (am) doi = '10.48550/arXiv.' + am[1];
      }
      if (doi) { currentMetadata.DOI = doi; showPageIdentifier(doi); }

      const pdfButtons = [];
      if (doi) {
        pdfButtons.push({ label: 'Enhance via DOI', primary: true, action: async () => {
          showProgress('Resolving DOI...', doi);
          await tryAutoEnhance();
          hideProgress();
          cacheCurrentFields();
        }});
      }
      pdfButtons.push({ label: 'Scan PDF Text', primary: !doi, action: async () => {
        _permissionHintLocked = false;
        showProgress('Scanning PDF for metadata...');
        await extractPdfViaServiceWorker(pageUrl);
        hideProgress();
        cacheCurrentFields();
      }});
      pdfButtons.push({ label: 'Enter manually', action: () => {
        hideProgress();
        showHint('info', 'Fill in the fields below. Paste a DOI and click Enhance for auto-fill.');
        cacheCurrentFields();
      }});

      showActionCard({
        icon: '📄',
        title: 'Rescan PDF',
        message: doi ? `DOI: <code class="text-[11px] bg-zinc-100 dark:bg-zinc-700 px-1 rounded">${IbidUtils.escapeHtml(doi)}</code>` : 'Choose how to extract metadata.',
        buttons: pdfButtons,
      });
      return;
    }

    // HTML page rescan
    showProgress('Rescanning page...');

    // Re-inject content scripts
    try {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['shared/identifiers.js', 'content/extractor.js'],
      });
      if (isPdf) {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          files: ['content/pdf-extractor.js'],
        });
      }
    } catch (e) { /* may already be injected or restricted page */ }

    // Wait briefly for content script to be ready after re-injection
    await new Promise(r => setTimeout(r, 300));

    const sendExtract = () => new Promise((resolve) => {
      chrome.tabs.sendMessage(tab.id, { action: 'extractMetadata' }, (response) => {
        if (chrome.runtime.lastError) resolve(null);
        else resolve(response?.metadata || null);
      });
    });

    let metadata = await sendExtract();

    // PDF pages: async extraction takes time, retry after delay
    if (!metadata && isPdf) {
      showHint('info', 'Rescanning PDF — this may take a moment...');
      await new Promise(r => setTimeout(r, 3000));
      metadata = await sendExtract();
    }

    hideProgress();
    if (metadata) {
      currentMetadata = metadata;
      _enhancedExtras = {};
      populateFields(currentMetadata);
      dismissHint();
      showEnhanceResult('success', 'Page rescanned — fields refreshed');
      cacheCurrentFields();
      tryAutoEnhance().then(() => { hideProgress(); cacheCurrentFields(); });
    } else {
      const hasDoi = $('#field-doi').value.trim();
      if (hasDoi) {
        dismissHint();
        showProgress('Re-enhancing from identifier...');
        tryAutoEnhance().then(() => { hideProgress(); cacheCurrentFields(); }).catch(() => hideProgress());
      } else {
        showHint('sparse', 'Could not rescan. Try reloading the page first, then click the Ibid icon again.');
      }
    }
  } catch (err) {
    hideProgress();
    showHint('sparse', `Rescan failed: ${IbidUtils.escapeHtml(err.message)}`);
  }
}

// Cache current field values for this tab (survives popup close/reopen)
// Check if current page's citation already exists in library
/** The work in the form, as matching sees it: typed identifier or address, title and type. */
function formMatchItem() {
  const item = buildCslItem();
  item._sourceUrl = IbidUtils.safeHttpUrl(currentMetadata?.URL) || '';
  return item;
}

async function checkIfInLibrary(meta) {
  existingMatch = null;
  const badge = $('#in-library-badge');
  const addBtn = $('#btn-add-project');
  const addLabel = $('#add-label');
  const addIcon = $('#add-icon');

  try {
    const { citations = [] } = await chrome.storage.local.get(['citations']);
    const pageItem = {
      DOI: meta?.DOI, ISBN: meta?.ISBN, URL: meta?.URL, _sourceUrl: meta?._sourceUrl || meta?.URL,
      type: meta?.type, title: meta?.title,
    };
    const matchIdx = IbidUtils.findSavedMatch(pageItem, citations, { loose: true });
    const match = citations[matchIdx];

    if (match) {
      existingMatch = { ref: IbidUtils.citationRefs(citations)[matchIdx], entry: match };
      if (badge) badge.classList.remove('hidden');
      // Show which project it's in
      const projectLabel = $('#in-library-project');
      if (projectLabel) {
        // The project chosen in the popup, if the entry is in it; otherwise its first project
        const inProjects = Array.isArray(match._projectIds) && match._projectIds.length ? match._projectIds : [match._project || 'default'];
        const chosen = $('#project-selector')?.value;
        const projId = inProjects.includes(chosen) ? chosen : inProjects[0];
        const { projects = [] } = await chrome.storage.local.get(['projects']);
        const proj = projects.find(p => p.id === projId);
        projectLabel.textContent = proj ? `In "${proj.name}"` : 'In library';
      }
      // Keep Add button as "Add" so user can still add to a different project
      // The Update button in the badge handles updating the existing entry
      if (addLabel) setButtonLabel(addLabel, 'Add');
      if (addIcon) addIcon.innerHTML = '<path d="M12 5v14M5 12h14"/>';
    } else {
      existingMatch = null;
      if (badge) badge.classList.add('hidden');
      if (addLabel) setButtonLabel(addLabel, 'Add');
      if (addIcon) addIcon.innerHTML = '<path d="M12 5v14M5 12h14"/>';
      addBtn?.classList.remove('bg-emerald-500','hover:bg-emerald-600');
      addBtn?.classList.add('bg-saffron-500','hover:bg-saffron-600');
    }
  } catch {
    // Storage error — ignore
  }
}

async function cacheCurrentFields() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;

    const cacheKey = `ibid_cache_${tab.id}`;
    const metadata = {
      ...pageDetails(),
      ...lookupDetails(),
      // Capture current field values (may have been edited or enhanced)
      title: $('#field-title').value || currentMetadata?.title,
      author: parseAuthorsInput($('#field-authors').value),
      issued: parseDateInput($('#field-date').value),
      publisher: $('#field-publisher').value || undefined,
      'container-title': $('#field-container').value || undefined,
      volume: $('#field-volume').value || undefined,
      issue: $('#field-issue').value || undefined,
      page: $('#field-pages').value || undefined,
      type: $('#source-type').value,
    };

    // Extract DOI/URL from field
    const id = IbidUtils.classifyIdentifier($('#field-doi').value);
    if (id.kind === 'doi') metadata.DOI = id.value;
    else if (id.kind === 'isbn') metadata.ISBN = id.value;
    else if (id.kind === 'pmid') metadata.PMID = id.value;
    else if (id.kind === 'url') metadata.URL = id.value;

    await chrome.storage.session.set({
      [cacheKey]: { url: tab.url, metadata, timestamp: Date.now() }
    });
  } catch {
    // session storage might not be available — silent fail
  }
}

/** Set a button label's text; during a flash, the text it goes back to afterwards. */
function setButtonLabel(label, text) {
  if (label._flashOriginal !== undefined) label._flashOriginal = text;
  else label.textContent = text;
}

function flashButton(selector, text, success = false) {
  const btn = typeof selector === 'string' ? $(selector) : selector;
  if (!btn) return;
  // Only the label's text changes: the icon and the label element itself stay, so code that
  // updates the label (checkIfInLibrary) keeps working, and a second flash restores correctly
  const label = btn.querySelector('[data-flash-label]') || btn;
  if (label._flashOriginal === undefined) label._flashOriginal = label.textContent;
  clearTimeout(btn._flashTimer);
  label.textContent = text;
  if (success) {
    btn.classList.add('bg-emerald-500');
    btn.classList.remove('bg-saffron-500');
  }
  btn._flashTimer = setTimeout(() => {
    label.textContent = label._flashOriginal;
    label._flashOriginal = undefined;
    if (success) {
      btn.classList.remove('bg-emerald-500');
      btn.classList.add('bg-saffron-500');
    }
  }, 1500);
}

// ---------------------------------------------------------------------------
// Project management
// ---------------------------------------------------------------------------

async function loadProjects() {
  const stored = await chrome.storage.local.get(['projects', 'lastProjectId', 'defaultStyle']);
  projects = stored.projects || [];
  globalStyle = stored.defaultStyle || 'apa7';
  currentProjectId = stored.lastProjectId || 'default';

  renderProjectSelector();

  // Set style based on selected project
  resolveStyle();
}

function renderProjectSelector() {
  const sel = $('#project-selector');
  sel.innerHTML = '<option value="default">My Bibliography</option>';
  for (const p of projects) {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name + (p.defaultStyle ? ` (${styleLabel(p.defaultStyle)})` : '');
    sel.appendChild(opt);
  }
  sel.value = currentProjectId;
  // If the stored project no longer exists, fallback
  if (!sel.value) {
    sel.value = 'default';
    currentProjectId = 'default';
  }
}

function onProjectChange() {
  currentProjectId = $('#project-selector').value;
  chrome.storage.local.set({ lastProjectId: currentProjectId });
  resolveStyle();
  updatePreview();
}

function resolveStyle() {
  const project = projects.find((p) => p.id === currentProjectId);
  if (project?.defaultStyle) {
    currentStyle = project.defaultStyle;
    updateStyleSource('Project');
  } else {
    currentStyle = globalStyle;
    updateStyleSource('Global');
  }
  CitationFormatter.selectStyle($('#style-selector'), currentStyle);
  CitationFormatter.selectStyle($('#qs-style'), currentStyle);
  if (typeof updatePickerLabel === 'function') updatePickerLabel();
}

function updateStyleSource(source) {
  const badge = $('#style-source');
  badge.textContent = source;
  badge.title = source === 'Project'
    ? 'This project has its own style: picking a style changes the project\'s style'
    : 'Picking a style changes your default style';
  badge.classList.remove('hidden');
  if (source === 'Project') {
    badge.className = 'text-[11px] font-medium px-1.5 py-0.5 rounded bg-saffron-100 dark:bg-saffron-900/30 text-saffron-700 dark:text-saffron-400';
  } else {
    badge.className = 'text-[11px] font-medium px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-400';
  }
}

async function createProject() {
  const name = $('#new-project-name').value.trim();
  if (!name) {
    $('#new-project-name').focus();
    return;
  }

  const style = $('#new-project-style').value || null;
  const project = {
    id: crypto.randomUUID(),
    name,
    defaultStyle: style,
    dateCreated: new Date().toISOString(),
    dateModified: new Date().toISOString(),
    sortOrder: projects.length,
  };

  // Added to the latest list under the lock, so a project made in another window isn't lost
  projects = await IbidUtils.withLibraryLock(async () => {
    const { projects: latest = [] } = await chrome.storage.local.get('projects');
    const next = [...(Array.isArray(latest) ? latest : []), { ...project, sortOrder: Array.isArray(latest) ? latest.length : 0 }];
    await chrome.storage.local.set({ projects: next });
    return next;
  });

  // Select the new project
  currentProjectId = project.id;
  await chrome.storage.local.set({ lastProjectId: currentProjectId });

  renderProjectSelector();
  resolveStyle();
  updatePreview();

  // Reset form
  $('#new-project-form').classList.add('hidden');
  $('#new-project-name').value = '';
  $('#new-project-style').value = '';
  $('#btn-add-project').classList.remove('hidden');
  $('#btn-new-project').setAttribute('class', 'px-1.5 py-1.5 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-saffron-600 hover:border-saffron-300 transition-colors');
}

function styleLabel(id) {
  const labels = {
    'apa7': 'APA 7',
    'mla9': 'MLA 9',
    'chicago17-author-date': 'Chicago',
    'harvard': 'Harvard',
    'ieee': 'IEEE',
    'vancouver': 'Vancouver',
  };
  return labels[id] || id;
}

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ---------------------------------------------------------------------------
// Quick settings
// ---------------------------------------------------------------------------

async function loadQuickSettings() {
  const settings = await chrome.storage.local.get(['defaultStyle', 'defaultLocale', 'theme']);
  if (settings.defaultStyle) {
    globalStyle = settings.defaultStyle;
    CitationFormatter.selectStyle($('#qs-style'), globalStyle);
    // Don't override currentStyle here — resolveStyle() handles it
  }
  if (settings.defaultLocale) {
    $('#qs-locale').value = settings.defaultLocale;
  }
  const theme = settings.theme || 'system';
  applyTheme(theme);
  for (const btn of $$('.qs-theme')) {
    if (btn.dataset.theme === theme) {
      btn.className = 'qs-theme flex-1 text-[11px] py-1 bg-saffron-500 text-zinc-900';
    } else {
      btn.className = 'qs-theme flex-1 text-[11px] py-1 bg-zinc-100 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-600 transition-colors';
    }
  }
}

function applyTheme(theme) {
  window.IbidTheme?.apply(theme); // shared/theme.js: follows the system setting while open
}
