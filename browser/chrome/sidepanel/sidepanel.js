// Ibid — Side Panel Script

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

// State
let parsedEntries = [];
let manualAuthors = []; // names a manual-entry lookup filled in, kept exactly if unchanged
let manualResolved = null; // the last manual-entry lookup: its details without a field are saved too
// Rows the user ticked: reference → the entry as it was when ticked. A reference names a
// position among same-ID entries, so after a change elsewhere it can point at another
// entry; such a selection is dropped instead of moving to that entry.
let selectedRefs = new Map();
let activeChips = new Set();
let activeTagFilters = new Set();
let allCitations = []; // cache to avoid repeated storage reads
let refByItem = new WeakMap(); // entry → reference ("0:id"); see IbidUtils.citationRefs
let allTags = []; // tag definitions
const previewPickers = new Map(); // entry reference → picker instance

/** Replace the cached library. Every assignment goes through here so references stay right. */
function setCitations(list) {
  allCitations = Array.isArray(list) ? list : [];
  refByItem = new WeakMap();
  IbidUtils.citationRefs(allCitations).forEach((ref, i) => {
    if (allCitations[i] && typeof allCitations[i] === 'object') refByItem.set(allCitations[i], ref);
  });
  // A ticked entry that changed or went away is no longer selected
  for (const [ref, entry] of [...selectedRefs]) {
    if (IbidUtils.indexOfRef(allCitations, ref, entry) < 0) selectedRefs.delete(ref);
  }
}

function refOf(item) {
  return refByItem.get(item) || '';
}

/** The cached entry a row points at. */
function itemByRef(ref) {
  return allCitations[IbidUtils.indexOfRef(allCitations, ref)];
}

/** Read the library fresh and find the entry a row points at. */
async function readWithRef(ref) {
  const { citations = [] } = await chrome.storage.local.get(['citations']);
  return { citations, index: IbidUtils.indexOfRef(citations, ref) };
}

// ---------------------------------------------------------------------------
// Tab switching
// ---------------------------------------------------------------------------

// Modals close with Escape and keep focus inside; menus say whether they are open
ibidManageModal($('#tag-modal'), { label: 'Manage tags' });
ibidManageModal($('#dupe-modal'), { label: 'Find duplicates' });
ibidManageModal($('#edit-panel'), { label: 'Edit citation', close: () => $('#edit-cancel')?.click() });
ibidManageMenu($('#sp-settings-btn'), $('#sp-settings-dropdown'));
ibidManageMenu($('#btn-project-actions'), $('#project-actions-menu'));

// Tabs: screen readers hear which one is selected, whichever code switched it, and the arrow
// keys move between them
const tabObserver = new MutationObserver(() => {
  for (const b of $$('.tab-btn')) {
    const on = b.classList.contains('active');
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  }
});
for (const btn of $$('.tab-btn')) tabObserver.observe(btn, { attributes: true, attributeFilter: ['class'] });
$('[role="tablist"]')?.addEventListener('keydown', (e) => {
  const tabs = [...$$('.tab-btn')];
  const i = tabs.indexOf(document.activeElement);
  if (i < 0) return;
  const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  const tab = tabs[(next + tabs.length) % tabs.length];
  tab.focus();
  tab.click();
});

for (const btn of $$('.tab-btn')) {
  btn.addEventListener('click', () => {
    for (const b of $$('.tab-btn')) {
      b.classList.remove('active','bg-saffron-100','dark:bg-saffron-900/30','text-saffron-700','dark:text-saffron-400');
      b.classList.add('text-zinc-500', 'dark:text-zinc-400');
    }
    for (const c of $$('.tab-content')) c.classList.add('hidden');
    btn.classList.add('active','bg-saffron-100','dark:bg-saffron-900/30','text-saffron-700','dark:text-saffron-400');
    btn.classList.remove('text-zinc-500', 'dark:text-zinc-400');
    $(`#tab-${btn.dataset.tab}`).classList.remove('hidden');
    // Show/hide search bar and bulk bar — only relevant for Library tab
    const isLibrary = btn.dataset.tab === 'library';
    const searchBar = $('#search').closest('.border-b');
    if (searchBar) searchBar.classList.toggle('hidden', !isLibrary);
    $('#bulk-bar').classList.toggle('hidden', !isLibrary || selectedRefs.size === 0);
    // Reload data when switching tabs
    if (btn.dataset.tab === 'library') loadCitations();
    if (btn.dataset.tab === 'export') { populateExportProjects(); updateExportCount(); }
    if (btn.dataset.tab === 'import') populateImportProject();
  });
}

// ---------------------------------------------------------------------------
// Library tab — citation list with star, select, edit, delete
// ---------------------------------------------------------------------------

async function loadCitations() {
  const { citations = [], projects = [], tags = [] } = await chrome.storage.local.get(['citations', 'projects', 'tags']);
  setCitations(citations);
  allTags = tags;
  populateProjectFilter(projects);
  renderTagFilters();
  applyFiltersAndRender();
}

function populateProjectFilter(projects) {
  projectNames.clear();
  for (const p of projects || []) if (p?.id) projectNames.set(p.id, p.name || '');
  const sel = $('#lib-project-filter');
  const current = sel.value;
  sel.innerHTML = '<option value="all">All Projects</option><option value="default">My Bibliography</option>';
  for (const p of projects) {
    if (p.id === 'default') continue;
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    sel.appendChild(opt);
  }
  sel.innerHTML += '<option value="__new__">+ New Project</option>';
  sel.value = current || 'all';
}

function applyFiltersAndRender() {
  let filtered = allCitations.filter((c) => c && typeof c === 'object');

  // Project filter — handle both _projectIds (array) and _project (legacy singular)
  const projectId = $('#lib-project-filter').value;
  if (projectId !== 'all') {
    filtered = filtered.filter(c =>
      c._projectIds?.includes(projectId) ||
      c._project === projectId ||
      (!c._projectIds && !c._project && projectId === 'default')
    );
  }

  // Search filter
  // Accents and case don't matter ("muller" finds "Müller"), and each word must appear somewhere
  const fold = (v) => v.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const query = fold($('#search').value || '').trim();
  if (query) {
    const words = query.split(/\s+/);
    // Fields from imported files can be numbers or lists, so everything is read as text
    const text = (v) => (Array.isArray(v) ? v.join(' ') : String(v ?? ''));
    const names = (list) => (Array.isArray(list) ? list : [])
      .map((a) => (a && typeof a === 'object' ? `${a.given || ''} ${a.family || ''} ${a.literal || ''}` : '')).join(' ');
    filtered = filtered.filter((c) => {
      const haystack = fold([
        c.title, names(c.author), names(c.editor), c.DOI, c.ISBN, c.PMID, c.URL, text(c.type).replace(/[-_]/g, ' '),
        c['container-title'], c.publisher, c.keyword, c._tags, c._notes,
      ].map(text).join('\n'));
      return words.every((w) => haystack.includes(w));
    });
  }

  // Chip filters
  // Type chips show any of the chosen types; Starred narrows that to starred entries
  if (activeChips.size > 0) {
    const types = [...activeChips].filter((chip) => chip !== 'starred');
    const starredOnly = activeChips.has('starred');
    filtered = filtered.filter((c) => (!starredOnly || c._starred) && (types.length === 0 || types.includes(c.type)));
  }

  // Tag filters
  if (activeTagFilters.size > 0) {
    filtered = filtered.filter(c => {
      const itemTags = c._tags || [];
      for (const tag of activeTagFilters) {
        if (!itemTags.includes(tag)) return false;
      }
      return true;
    });
  }

  // Sort
  const sort = $('#lib-sort').value;
  filtered = sortCitations(filtered, sort);

  // Update count
  $('#lib-count').textContent = `${filtered.length} of ${allCitations.length}`;

  // Show/hide clear button
  const hasFilters = activeChips.size > 0 || activeTagFilters.size > 0 || projectId !== 'all' || query;
  $('#btn-clear-filters').classList.toggle('hidden', !hasFilters);

  // Bulk actions only ever apply to rows the user can see
  const visible = new Set(filtered.map(refOf));
  for (const ref of [...selectedRefs.keys()]) {
    if (!visible.has(ref)) selectedRefs.delete(ref);
  }
  updateBulkBar();

  renderCitations(filtered);
}

/** Sort-key text: a saved title or type can be a number (CSL-JSON allows it) or missing. */
function sortText(v) {
  return v === undefined || v === null ? '' : String(v);
}

function sortCitations(list, sortKey) {
  return list.sort((a, b) => {
    switch (sortKey) {
      case 'date-desc':
        return sortText(b._dateAdded).localeCompare(sortText(a._dateAdded));
      case 'date-asc':
        return sortText(a._dateAdded).localeCompare(sortText(b._dateAdded));
      case 'author-asc': {
        const aName = a.author?.[0]?.family || a.author?.[0]?.literal || 'zzz';
        const bName = b.author?.[0]?.family || b.author?.[0]?.literal || 'zzz';
        return sortText(aName).localeCompare(sortText(bName));
      }
      case 'title-asc':
        return sortText(a.title).localeCompare(sortText(b.title));
      case 'year-desc': {
        const aY = Number(a.issued?.['date-parts']?.[0]?.[0]) || 0;
        const bY = Number(b.issued?.['date-parts']?.[0]?.[0]) || 0;
        return bY - aY;
      }
      case 'year-asc': {
        const aY = Number(a.issued?.['date-parts']?.[0]?.[0]) || 9999;
        const bY = Number(b.issued?.['date-parts']?.[0]?.[0]) || 9999;
        return aY - bY;
      }
      case 'type':
        return sortText(a.type).localeCompare(sortText(b.type));
      default:
        return 0;
    }
  });
}

const RENDER_BATCH = 50; // render 50 at a time for performance
let currentRenderList = [];
let renderOffset = 0;

function showMoreButton() {
  const remaining = currentRenderList.length - renderOffset;
  return `
      <button id="btn-show-more" class="w-full px-4 py-3 text-center text-xs text-saffron-700 dark:text-saffron-400 font-medium hover:bg-saffron-50 dark:hover:bg-saffron-900/10 transition-colors">
        Show ${Math.min(RENDER_BATCH, remaining)} more (${remaining} remaining)
      </button>`;
}

function destroyPreviewPickers() {
  for (const picker of previewPickers.values()) picker.destroy?.();
  previewPickers.clear();
}

// What the list is filtered and sorted by: while it stays the same, a re-render (after a
// star, an edit or a change in another window) keeps how far the list was shown, where it
// was scrolled, the open preview and the focused control
let lastViewKey = '';
function viewKey() {
  return JSON.stringify([$('#search').value, [...activeChips].sort(), [...activeTagFilters].sort(),
    $('#lib-project-filter').value, $('#lib-sort').value]);
}

function renderCitations(citations) {
  const list = $('#citation-list');
  const key = viewKey();
  const sameView = key === lastViewKey;
  lastViewKey = key;
  const keep = sameView ? {
    shown: renderOffset,
    scroll: list.scrollTop,
    preview: list.querySelector('.cite-preview:not(.hidden)')?.dataset.ref,
    focus: (() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement) || !list.contains(el)) return null;
      const ref = el.closest('[data-ref]')?.dataset.ref;
      const kind = [...el.classList].find((c) => /^(btn-|cite-select|preview-)/.test(c));
      return ref && kind ? { ref, kind, mode: el.dataset.mode } : null;
    })(),
  } : null;
  currentRenderList = citations;
  renderOffset = 0;
  destroyPreviewPickers(); // their rows are about to be replaced

  if (citations.length === 0) {
    const project = $('#lib-project-filter').value;
    const hasFilters = activeChips.size > 0 || activeTagFilters.size > 0 || project !== 'all' || $('#search').value;
    const saved = allCitations.filter((c) => c && typeof c === 'object').length;
    const action = (id, text) => `<button type="button" data-empty-action="${id}" class="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-600 text-xs font-medium text-zinc-700 dark:text-zinc-200 hover:border-saffron-500 hover:text-saffron-700 dark:hover:text-saffron-400 transition-colors">${text}</button>`;
    let message, detail, actions;
    if (hasFilters && saved) {
      message = 'No citations match your filters.';
      detail = project !== 'all' && !$('#search').value && !activeChips.size && !activeTagFilters.size
        ? `This project is empty. ${saved} citation${saved === 1 ? ' is' : 's are'} saved in other projects.`
        : `${saved} citation${saved === 1 ? ' is' : 's are'} in your library.`;
      actions = action('clear', 'Clear filters');
    } else {
      message = 'No citations yet.';
      detail = 'Click the Ibid icon on any page to cite it, or add one here.';
      actions = action('manual', 'Add by hand') + action('import', 'Import a file');
    }
    list.innerHTML = `
      <div class="px-4 py-8 text-center text-zinc-500 dark:text-zinc-400">
        <p class="text-zinc-700 dark:text-zinc-200">${message}</p>
        <p class="text-xs mt-1">${esc(detail)}</p>
        <div class="flex justify-center gap-2 mt-3">${actions}</div>
      </div>`;
    list.querySelector('[data-empty-action="clear"]')?.addEventListener('click', () => $('#btn-clear-filters').click());
    list.querySelector('[data-empty-action="manual"]')?.addEventListener('click', () => $('#btn-add-manual').click());
    list.querySelector('[data-empty-action="import"]')?.addEventListener('click', () => $('[data-tab="import"]').click());
    return;
  }

  const toRender = citations.slice(0, Math.max(RENDER_BATCH, keep?.shown || 0));
  renderOffset = toRender.length;
  list.innerHTML = toRender.map(renderCitationRow).join('');
  if (renderOffset < citations.length) list.insertAdjacentHTML('beforeend', showMoreButton());
  if (keep) restoreView(list, keep);
}

function restoreView(list, keep) {
  if (keep.preview && previewOf(keep.preview)) openPreview(keep.preview);
  list.scrollTop = keep.scroll;
  if (keep.focus) {
    const row = [...list.querySelectorAll('.citation-row')].find((r) => r.dataset.ref === keep.focus.ref);
    const candidates = row ? [...row.querySelectorAll(`.${CSS.escape(keep.focus.kind)}`)] : [];
    const el = candidates.find((c) => !keep.focus.mode || c.dataset.mode === keep.focus.mode) || candidates[0];
    el?.focus({ preventScroll: true });
  }
}

function showMoreCitations() {
  const list = $('#citation-list');
  $('#btn-show-more')?.remove();

  const next = currentRenderList.slice(renderOffset, renderOffset + RENDER_BATCH);
  renderOffset += next.length;
  list.insertAdjacentHTML('beforeend', next.map(renderCitationRow).join(''));
  if (renderOffset < currentRenderList.length) list.insertAdjacentHTML('beforeend', showMoreButton());
}

function esc(value) {
  return IbidUtils.escapeHtml(value);
}

/**
 * Change the library: `change` gets the latest saved list and returns the new one (or null
 * to save nothing). Another Ibid page can't save in between. Tells the user if the save
 * failed, then rethrows so callers stop. Returns the saved list, or null.
 */
async function changeLibrary(change, options) {
  let next;
  try {
    next = await IbidUtils.updateCitations(change, options);
  } catch (err) {
    await ibidAlert(err.message, 'error');
    throw err;
  }
  if (next) {
    setCitations(next);
    applyFiltersAndRender();
  }
  return next;
}

const projectNames = new Map(); // project id → name, for the row's "In …" line

/** The date a row shows: the year, or the full date for sources read by date (web, news). */
function rowDate(item) {
  const parts = item.issued?.['date-parts']?.[0];
  if (!Array.isArray(parts) || !parts[0]) return item.issued?.literal || '';
  if (!['webpage', 'post', 'post-weblog', 'article-newspaper', 'article-magazine'].includes(item.type) || parts.length < 2) {
    return String(parts[0]);
  }
  const d = new Date(Date.UTC(parts[0], (parts[1] || 1) - 1, parts[2] || 1));
  return d.toLocaleDateString(undefined, parts.length >= 3
    ? { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }
    : { year: 'numeric', month: 'short', timeZone: 'UTC' });
}

function renderCitationRow(item) {
      const ref = esc(refOf(item));
      const authors = (Array.isArray(item.author) ? item.author : [])
        .map((a) => a?.family || a?.literal || '')
        .filter(Boolean)
        .join(', ');
      const typeLabel = IbidUtils.typeLabel(item.type);
      const isSelected = selectedRefs.has(refOf(item));
      const isStarred = item._starred;
      const title = item.title || 'Untitled';
      const date = rowDate(item);
      // Which project, when the list shows every project
      const projectId = item._projectIds?.[0] || item._project || 'default';
      const projectName = $('#lib-project-filter').value === 'all' && projectId !== 'default' ? projectNames.get(projectId) : '';

      return `
        <div class="citation-row" data-ref="${ref}">
          <div class="px-3 py-2.5 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 cursor-pointer transition-colors ${isSelected ? 'bg-saffron-50 dark:bg-saffron-900/10' : ''}">
            <div class="flex items-start gap-2">
              <input type="checkbox" class="cite-select mt-1 rounded text-saffron-700 dark:text-saffron-400 focus:ring-saffron-500 shrink-0" data-ref="${ref}" ${isSelected ? 'checked' : ''} aria-label="Select ${esc(title)}">
              <button type="button" class="min-w-0 flex-1 text-left btn-preview-toggle rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-saffron-500" data-ref="${ref}" aria-expanded="false" title="Show the formatted citation">
                <span class="block font-medium text-sm leading-snug line-clamp-2 [overflow-wrap:anywhere]">${esc(title)}</span>
                <span class="flex items-center gap-1.5 mt-0.5 min-w-0">
                  <span class="text-[11px] px-1 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 shrink-0">${esc(typeLabel)}</span>
                  <span class="text-xs text-zinc-500 dark:text-zinc-400 truncate">${esc(authors)}${esc(authors && date ? ' (' + date + ')' : date)}</span>
                </span>
                ${projectName ? `<span class="block text-[11px] text-zinc-500 dark:text-zinc-400 truncate mt-0.5">In ${esc(projectName)}</span>` : ''}
                ${(Array.isArray(item._tags) && item._tags.length) ? `<span class="flex gap-0.5 mt-0.5 flex-wrap">${getCitationTags(item)}</span>` : ''}
              </button>
              <div class="flex items-center gap-0.5 shrink-0">
                ${IbidUtils.visitUrl(item) ? `<button class="btn-visit-source p-1 rounded text-zinc-500 dark:text-zinc-400 hover:text-blue-500 transition-colors" data-url="${esc(IbidUtils.visitUrl(item))}" title="Visit source" aria-label="Visit source">
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 01-2 2H5a2 2 0 01-2-2V8a2 2 0 012-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                </button>` : ''}
                <button class="btn-edit-cite p-1 rounded text-zinc-500 dark:text-zinc-400 hover:text-saffron-700 dark:hover:text-saffron-400 transition-colors" data-ref="${ref}" title="Edit" aria-label="Edit ${esc(title)}">
                  <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                </button>
              <button class="btn-star p-1 rounded transition-colors ${isStarred ? 'text-saffron-700 dark:text-saffron-400' : 'text-zinc-500 dark:text-zinc-400 hover:text-saffron-600 dark:hover:text-saffron-400'}" data-ref="${ref}" title="${isStarred ? 'Unstar' : 'Star'}" aria-label="Star ${esc(title)}" aria-pressed="${!!isStarred}">
                <svg class="w-4 h-4" fill="${isStarred ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M11.48 3.499a.562.562 0 011.04 0l2.125 5.111a.563.563 0 00.475.345l5.518.442c.499.04.701.663.321.988l-4.204 3.602a.563.563 0 00-.182.557l1.285 5.385a.562.562 0 01-.84.61l-4.725-2.885a.563.563 0 00-.586 0L6.982 20.54a.562.562 0 01-.84-.61l1.285-5.386a.562.562 0 00-.182-.557l-4.204-3.602a.563.563 0 01.321-.988l5.518-.442a.563.563 0 00.475-.345L11.48 3.5z"/></svg>
              </button>
              <button class="btn-delete p-1 rounded text-zinc-500 dark:text-zinc-400 hover:text-red-500 transition-colors" data-ref="${ref}" title="Delete" aria-label="Delete ${esc(title)}">
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M6 18L18 6M6 6l12 12"/></svg>
              </button>
            </div>
          </div>
          </div>
          <!-- Inline preview (hidden, toggles on click) -->
          <div class="cite-preview hidden bg-zinc-50 dark:bg-zinc-800/50 px-3 py-2 border-t border-zinc-100 dark:border-zinc-800" data-ref="${ref}">
            <div class="flex items-center gap-2 mb-1.5">
              <div class="preview-style-picker shrink-0" style="min-width:140px;max-width:180px"></div>
              <span class="text-[11px] text-zinc-500 dark:text-zinc-400 flex-1">Preview</span>
              <button class="preview-copy-bib text-[11px] text-saffron-700 dark:text-saffron-400 hover:text-saffron-800 font-medium" data-ref="${ref}">Copy Bib</button>
            </div>
            <div class="preview-bib-output text-[11px] leading-relaxed text-zinc-700 dark:text-zinc-300 mb-1.5 pb-1.5 border-b border-zinc-200 dark:border-zinc-700 select-all min-w-0 [overflow-wrap:anywhere]"><span class="text-zinc-500 dark:text-zinc-400 italic">Loading preview...</span></div>
            <div class="flex items-center gap-1.5">
              <span class="text-[11px] text-zinc-500 dark:text-zinc-400 uppercase tracking-wider shrink-0">In-text</span>
              <div class="inline-flex rounded overflow-hidden border border-zinc-200 dark:border-zinc-600 shrink-0">
                <button class="preview-pn-btn text-[11px] px-1.5 py-0.5 bg-saffron-500 text-zinc-900" data-ref="${ref}" data-mode="parenthetical" aria-label="Parenthetical, (Author, Year)" aria-pressed="true" title="Parenthetical: (Author, Year)">P</button>
                <button class="preview-pn-btn text-[11px] px-1.5 py-0.5 bg-zinc-100 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300" data-ref="${ref}" data-mode="narrative" aria-label="Narrative, Author (Year)" aria-pressed="false" title="Narrative: Author (Year)">N</button>
              </div>
              <div class="preview-intext-output text-[11px] text-zinc-500 dark:text-zinc-400 select-all flex-1 min-w-0 [overflow-wrap:anywhere]"><span class="text-zinc-500 dark:text-zinc-400 italic">...</span></div>
              <button class="preview-copy-intext text-[11px] px-2 py-0.5 rounded bg-saffron-100 dark:bg-saffron-900/30 text-saffron-700 dark:text-saffron-400 hover:bg-saffron-200 dark:hover:bg-saffron-900/50 font-medium shrink-0 transition-colors" data-ref="${ref}">Copy</button>
            </div>
          </div>
        </div>`;
}

// ---------------------------------------------------------------------------
// Row actions. One listener on the list handles every row, including rows added
// later by "Show more", so no row ever has two handlers.
// ---------------------------------------------------------------------------

function previewOf(ref) {
  return $(`.cite-preview[data-ref="${CSS.escape(ref)}"]`);
}

function isNarrative(preview) {
  return !!preview?.querySelector('.preview-pn-btn[data-mode="narrative"]')?.classList.contains('bg-saffron-500');
}

/** The style a preview starts with: the entry's project style, else the default style. */
async function startingStyleFor(item) {
  const { defaultStyle, projects = [] } = await chrome.storage.local.get(['defaultStyle', 'projects']);
  // The project being viewed decides when the entry is filed in it; otherwise its first project
  const filed = [...(Array.isArray(item?._projectIds) ? item._projectIds : []), item?._project].filter(Boolean);
  const viewing = $('#lib-project-filter').value;
  const projectId = filed.includes(viewing) ? viewing : filed[0];
  const project = projects.find((p) => p.id === projectId);
  return IbidUtils.canonicalStyleId(project?.defaultStyle || defaultStyle || 'apa');
}

async function renderPreview(preview, item, styleId) {
  const bib = await CitationFormatter.formatBib(item, styleId, { html: true });
  const bibEl = preview.querySelector('.preview-bib-output');
  if (bibEl) {
    bibEl.innerHTML = bib
      ? IbidUtils.sanitizeRichText(bib)
      : '<span class="text-zinc-500 dark:text-zinc-400 italic">This style has no reference-list entry. It formats in-text citations or notes only.</span>';
  }
  const intext = await CitationFormatter.formatIntext(item, styleId, isNarrative(preview));
  const intextEl = preview.querySelector('.preview-intext-output');
  if (intextEl) intextEl.textContent = intext;
}

async function openPreview(ref) {
  const preview = previewOf(ref);
  if (!preview) return;
  for (const p of $$('.cite-preview')) {
    if (p !== preview) p.classList.add('hidden');
  }
  const wasHidden = preview.classList.contains('hidden');
  preview.classList.toggle('hidden');
  for (const t of $$('.btn-preview-toggle')) t.setAttribute('aria-expanded', String(t.dataset.ref === ref && wasHidden));
  if (!wasHidden || preview.dataset.rendered) return;

  // First open: create the style picker and render with the entry's style
  preview.dataset.rendered = '1';
  const item = itemByRef(ref);
  if (!item) return;
  const styleId = await startingStyleFor(item);
  preview.dataset.style = styleId; // until the picker is ready
  const container = preview.querySelector('.preview-style-picker');
  CitationFormatter.createStylePicker(container, {
    selectedId: styleId,
    async onSelect(newStyle) {
      preview.dataset.style = newStyle;
      const current = itemByRef(ref);
      if (current) await renderPreview(preview, current, newStyle);
    },
  }).then((picker) => {
    if (container.isConnected) previewPickers.set(ref, picker);
    else picker.destroy?.(); // the list was re-rendered meanwhile
  });
  await renderPreview(preview, item, styleId);
}

function previewStyle(ref) {
  return previewPickers.get(ref)?.getSelectedId?.() || previewOf(ref)?.dataset.style || 'apa';
}

// Every action below finds its entry with the version the user acted on (`expected`), so a
// change made meanwhile in another Ibid window can't redirect it to a different entry.
const CHANGED_ELSEWHERE = 'This citation was changed or removed in another Ibid window, so nothing was done. Check the list and try again.';

async function toggleStar(ref) {
  const expected = itemByRef(ref);
  await changeLibrary((list) => {
    const i = IbidUtils.indexOfRef(list, ref, expected);
    if (i < 0) return null;
    list[i] = { ...list[i], _starred: !list[i]._starred };
    if (selectedRefs.has(ref)) selectedRefs.set(ref, list[i]); // starring keeps it selected
    return list;
  });
}

async function deleteRow(ref) {
  const item = itemByRef(ref);
  const title = String(item?.title || 'this citation');
  const confirmed = await ibidConfirm(
    'Delete Citation',
    `Delete "${title.length > 60 ? title.substring(0, 60) + '...' : title}"?`,
    { confirmText: 'Delete', danger: true }
  );
  if (!confirmed) return;

  // The library is read again: it may have changed while the dialog was open
  selectedRefs.clear(); // positions of same-ID entries shift after a delete
  let missed = false;
  await changeLibrary((list) => {
    const i = IbidUtils.indexOfRef(list, ref, item);
    if (i < 0) { missed = true; return null; }
    return IbidUtils.removeIndices(list, [i]);
  });
  if (missed) await ibidAlert(CHANGED_ELSEWHERE, 'error');
}

/** Show a short result on a copy button, then its label again. */
function copyFeedback(btn, text, label) {
  btn.textContent = text;
  setTimeout(() => { btn.textContent = label; }, 1500);
}

async function copyPreviewBib(btn, ref) {
  const item = itemByRef(ref);
  if (!item) return;
  const style = previewStyle(ref);
  const copyFormat = $('#sp-pref-copy-format')?.value || 'text';
  const text = await CitationFormatter.formatBib(item, style);
  if (!text) { copyFeedback(btn, 'Nothing to copy', 'Copy Bib'); return; }
  try {
    if (copyFormat === 'rich') {
      const html = await CitationFormatter.formatBib(item, style, { html: true });
      try {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([html || text], { type: 'text/html' }),
        })]);
      } catch { await navigator.clipboard.writeText(text); }
    } else {
      await navigator.clipboard.writeText(text);
    }
  } catch {
    copyFeedback(btn, 'Copy failed', 'Copy Bib');
    return;
  }
  copyFeedback(btn, 'Copied!', 'Copy Bib');
}

async function copyPreviewIntext(btn, ref) {
  const item = itemByRef(ref);
  if (!item) return;
  const style = previewStyle(ref);
  const narrative = isNarrative(previewOf(ref));
  const text = await CitationFormatter.formatIntext(item, style, narrative) || CitationFormatter.formatIntextSync(item, style, narrative);
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    copyFeedback(btn, 'Copy failed', 'Copy');
    return;
  }
  copyFeedback(btn, 'Copied!', 'Copy');
}

async function setPreviewMode(ref, mode) {
  const item = itemByRef(ref);
  const preview = previewOf(ref);
  if (!item || !preview) return;
  for (const b of preview.querySelectorAll('.preview-pn-btn')) {
    b.setAttribute('class', b.dataset.mode === mode
      ? 'preview-pn-btn text-[11px] px-1.5 py-0.5 bg-saffron-500 text-zinc-900'
      : 'preview-pn-btn text-[11px] px-1.5 py-0.5 bg-zinc-100 dark:bg-zinc-700 text-zinc-600 dark:text-zinc-300');
    b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
  }
  const intext = await CitationFormatter.formatIntext(item, previewStyle(ref), mode === 'narrative');
  preview.querySelector('.preview-intext-output').textContent = intext;
}

$('#citation-list').addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  if (target.closest('#btn-show-more')) { showMoreCitations(); return; }
  if (target.closest('.cite-select')) return; // handled by the change listener
  if (target.closest('.preview-style-picker')) return; // the picker handles its own clicks

  const visit = target.closest('.btn-visit-source');
  if (visit) {
    const url = IbidUtils.safeHttpUrl(visit.dataset.url);
    if (url) chrome.tabs.create({ url });
    return;
  }

  const btn = target.closest('[data-ref]');
  if (!btn) return;
  const ref = btn.dataset.ref;
  if (btn.classList.contains('btn-star')) toggleStar(ref);
  else if (btn.classList.contains('btn-delete')) deleteRow(ref);
  else if (btn.classList.contains('btn-edit-cite')) openEditPanel(ref);
  else if (btn.classList.contains('preview-copy-bib')) copyPreviewBib(btn, ref);
  else if (btn.classList.contains('preview-copy-intext')) copyPreviewIntext(btn, ref);
  else if (btn.classList.contains('preview-pn-btn')) setPreviewMode(ref, btn.dataset.mode);
  else if (btn.classList.contains('btn-preview-toggle')) openPreview(ref);
});

$('#citation-list').addEventListener('change', (e) => {
  const cb = e.target instanceof Element ? e.target.closest('.cite-select') : null;
  if (!cb) return;
  const entry = cb.checked ? itemByRef(cb.dataset.ref) : null;
  if (entry) selectedRefs.set(cb.dataset.ref, entry);
  else { selectedRefs.delete(cb.dataset.ref); cb.checked = false; }
  updateBulkBar();
});

// ---------------------------------------------------------------------------
// Bulk actions
// ---------------------------------------------------------------------------

function updateBulkBar() {
  const bar = $('#bulk-bar');
  if (selectedRefs.size > 0) {
    bar.classList.remove('hidden');
    $('#bulk-count').textContent = `${selectedRefs.size} selected`;
  } else {
    bar.classList.add('hidden');
  }
}

/** The selected entries as they were ticked, to find again in a freshly read library. */
function selectedEntries() {
  return [...selectedRefs].map(([ref, expected]) => ({ ref, expected }));
}

/** Positions of those entries in a freshly read library (unchanged entries only). */
function indicesOf(list, entries) {
  return entries.map(({ ref, expected }) => IbidUtils.indexOfRef(list, ref, expected)).filter((i) => i >= 0);
}

async function bulkStar(starred) {
  const entries = selectedEntries();
  if (!entries.length) return;
  await changeLibrary((list) => {
    for (const { ref, expected } of entries) {
      const i = IbidUtils.indexOfRef(list, ref, expected);
      if (i < 0) continue;
      list[i] = { ...list[i], _starred: starred };
      selectedRefs.set(ref, list[i]); // still selected, as starred now
    }
    return list;
  });
}

$('#bulk-star').addEventListener('click', () => bulkStar(true));
$('#bulk-unstar').addEventListener('click', () => bulkStar(false));

$('#bulk-delete').addEventListener('click', async () => {
  // What is deleted is fixed now, as the dialog opens: changes made elsewhere while it is
  // open can't move the selection onto other entries
  const entries = selectedEntries();
  const count = entries.length;
  if (!count) return;
  const ok = await ibidConfirm(
    `Delete ${count} citation${count > 1 ? 's' : ''}?`,
    'A copy of your library is kept first. You can put it back from Settings, under Automatic backups.',
    { confirmText: 'Delete', danger: true }
  );
  if (!ok) return;
  selectedRefs.clear();
  let skipped = 0;
  await changeLibrary((list) => {
    const indices = indicesOf(list, entries);
    skipped = entries.length - indices.length;
    return indices.length ? IbidUtils.removeIndices(list, indices) : null;
  }, { snapshotReason: `Before deleting ${count} citation${count > 1 ? 's' : ''}` }).catch(() => {});
  if (skipped) await ibidAlert(`${skipped} of the selected citations changed in another Ibid window and were not deleted.`, 'error');
});

$('#bulk-cancel').addEventListener('click', () => {
  selectedRefs.clear();
  updateBulkBar();
  loadCitations();
});

// ---------------------------------------------------------------------------
// Inline edit panel
// ---------------------------------------------------------------------------

let editRef = null; // the entry being edited
let editEntry = null; // that entry as it was opened; Save only writes while it is unchanged
let editInitial = null; // the form as it was opened, to tell which fields the user changed
let editQuotes = []; // the quotes as edited: removing one only takes effect on Save

const EDIT_INPUTS = {
  title: '#edit-title', authors: '#edit-authors', date: '#edit-date', type: '#edit-type',
  container: '#edit-container', volume: '#edit-volume', issue: '#edit-issue', pages: '#edit-pages',
  identifier: '#edit-doi', tags: '#edit-tags', notes: '#edit-notes', project: '#edit-project',
};

function readEditForm() {
  const values = {};
  for (const [key, sel] of Object.entries(EDIT_INPUTS)) values[key] = $(sel).value;
  return values;
}

/** Fill a type list with every source type, plus the entry's own type if it isn't one of them. */
function fillTypeSelect(select, currentType) {
  select.innerHTML = IbidUtils.SOURCE_TYPES
    .map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join('');
  if (currentType && !IbidUtils.SOURCE_TYPES.some(([value]) => value === currentType)) {
    select.insertAdjacentHTML('beforeend', `<option value="${esc(currentType)}">${esc(String(currentType).replace(/[-_]/g, ' '))}</option>`);
  }
}

async function openEditPanel(ref) {
  const { citations, index } = await readWithRef(ref);
  const item = citations[index];
  if (!item) return;
  editRef = ref;
  editEntry = item;

  const values = IbidUtils.editFormValues(item);
  fillTypeSelect($('#edit-type'), values.type);

  // Project list, including a project the entry still names but that no longer exists
  const editProjSel = $('#edit-project');
  const { projects: editProjects = [] } = await chrome.storage.local.get(['projects']);
  editProjSel.innerHTML = '<option value="default">My Bibliography</option>';
  for (const p of editProjects) {
    if (p.id === 'default') continue;
    editProjSel.insertAdjacentHTML('beforeend', `<option value="${esc(p.id)}">${esc(p.name)}</option>`);
  }
  if (![...editProjSel.options].some((o) => o.value === values.project)) {
    editProjSel.insertAdjacentHTML('beforeend', `<option value="${esc(values.project)}">(removed project)</option>`);
  }

  for (const [key, sel] of Object.entries(EDIT_INPUTS)) $(sel).value = values[key];
  editInitial = readEditForm(); // as the browser shows it, so untouched fields compare equal

  editQuotes = Array.isArray(item._quotes) ? item._quotes.slice() : [];
  renderEditQuotes();

  $('#edit-panel').classList.remove('hidden');
}

/** The quotes list in the edit panel, from the draft (editQuotes). */
function renderEditQuotes() {
  const quotes = editQuotes;
  const quotesSection = $('#edit-quotes-section');
  const quotesList = $('#edit-quotes-list');
  if (quotes.length > 0) {
    quotesSection.classList.remove('hidden');
    quotesList.innerHTML = quotes.map((q, i) => {
      const text = String(q?.text ?? q ?? '');
      return `
      <div class="px-2 py-1.5 rounded bg-zinc-50 dark:bg-zinc-800 text-xs border-l-2 border-saffron-400 flex items-start justify-between gap-1">
        <div class="min-w-0">
          <p class="italic text-zinc-600 dark:text-zinc-300">"${esc(text.length > 100 ? text.slice(0, 100) + '...' : text)}"</p>
          <p class="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">${q?.timestamp ? new Date(q.timestamp).toLocaleDateString() : ''}</p>
        </div>
        <button class="btn-delete-quote shrink-0 text-zinc-500 dark:text-zinc-400 hover:text-red-500" data-index="${i}" aria-label="Delete quote">
          <svg class="w-3 h-3" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M6 18L18 6M6 6l12 12"/></svg>
        </button>
      </div>`;
    }).join('');

    for (const btn of quotesList.querySelectorAll('.btn-delete-quote')) {
      btn.addEventListener('click', () => {
        const qi = parseInt(btn.dataset.index, 10);
        editQuotes = editQuotes.filter((_, j) => j !== qi);
        renderEditQuotes();
        $('#edit-save')?.focus();
      });
    }
  } else {
    quotesSection.classList.add('hidden');
  }
}

$('#edit-close').addEventListener('click', () => {
  $('#edit-panel').classList.add('hidden');
});

$('#edit-no-date').addEventListener('click', () => {
  $('#edit-date').value = '';
});

$('#edit-panel').addEventListener('click', (e) => {
  if (e.target === $('#edit-panel')) {
    $('#edit-panel').classList.add('hidden');
  }
});

$('#edit-save').addEventListener('click', async () => {
  if (!editRef || !editInitial) return;
  const current = readEditForm();
  const ref = editRef;
  const expected = editEntry;
  const quotesBefore = Array.isArray(expected?._quotes) ? expected._quotes : [];
  const quotesChanged = JSON.stringify(editQuotes) !== JSON.stringify(quotesBefore);
  let found = false;
  let item = null;
  let changed = [];
  await changeLibrary((list) => {
    const i = IbidUtils.indexOfRef(list, ref, expected);
    if (i < 0) return null;
    found = true;
    ({ item, changed } = IbidUtils.applyEditForm(list[i], editInitial, current));
    if (quotesChanged) {
      item = { ...item, _quotes: editQuotes.slice() };
      changed = [...changed, 'quotes'];
    }
    if (!changed.length) return null;
    list[i] = item;
    return list;
  });
  if (!found) {
    await ibidAlert('This citation was changed or removed in another Ibid window while you were editing it, so your edits were not saved.', 'error');
    $('#edit-panel').classList.add('hidden');
    return;
  }
  if (changed.length) {
    // Auto-create tags that don't exist yet (read fresh under the lock, so a tag made in
    // another window meanwhile isn't lost)
    if (changed.includes('tags') && Array.isArray(item._tags)) {
      const names = item._tags;
      await changeTags((tags) => {
        const missing = names.filter((t) => !tags.some((td) => td.name === t));
        if (!missing.length) return null;
        return [...tags, ...missing.map((name) => ({ id: crypto.randomUUID(), name, color: '#a1a1aa' }))];
      });
    }
  }

  // Show success
  const status = $('#edit-status');
  status.textContent = changed.length ? 'Saved!' : 'No changes';
  status.setAttribute('class', 'mt-1.5 text-xs rounded px-3 py-1.5 text-center bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400');
  setTimeout(() => {
    status.classList.add('hidden');
    $('#edit-panel').classList.add('hidden');
    applyFiltersAndRender();
  }, 800);
});

// Cancel edit
$('#edit-cancel').addEventListener('click', () => {
  $('#edit-panel').classList.add('hidden');
  $('#edit-status').classList.add('hidden');
});

// ---------------------------------------------------------------------------
// Search & filter
// ---------------------------------------------------------------------------

// Search — uses shared filter pipeline
$('#search').addEventListener('input', () => applyFiltersAndRender());

// Sort
$('#lib-sort').addEventListener('change', () => applyFiltersAndRender());

// Project filter
$('#lib-project-filter').addEventListener('change', () => {
  const val = $('#lib-project-filter').value;
  if (val === '__new__') {
    showNewProjectInput();
  } else {
    applyFiltersAndRender();
  }
  updateProjectActions();
});

function updateProjectActions() {
  const val = $('#lib-project-filter').value;
  const showActions = val !== 'all' && val !== 'default' && val !== '__new__';
  $('#project-actions')?.classList.toggle('hidden', !showActions);
}

// Project actions menu
$('#btn-project-actions')?.addEventListener('click', (e) => {
  e.stopPropagation();
  $('#project-actions-menu').classList.toggle('hidden');
});

document.addEventListener('click', (e) => {
  const menu = $('#project-actions-menu');
  if (menu && !menu.classList.contains('hidden') && !menu.contains(e.target) && e.target !== $('#btn-project-actions')) {
    menu.classList.add('hidden');
  }
});

$('#btn-rename-project')?.addEventListener('click', async () => {
  $('#project-actions-menu').classList.add('hidden');
  const projId = $('#lib-project-filter').value;
  const { projects = [] } = await chrome.storage.local.get(['projects']);
  const proj = projects.find(p => p.id === projId);
  if (!proj) return;

  const sel = $('#lib-project-filter');
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = 50;
  input.value = proj.name;
  input.setAttribute('class', sel.getAttribute('class') + ' text-xs');
  sel.parentNode.insertBefore(input, sel);
  sel.classList.add('hidden');
  $('#project-actions').classList.add('hidden');
  input.focus();
  input.select();

  let saved = false;
  async function save() {
    if (saved) return;
    saved = true;
    const name = input.value.trim().substring(0, 50);
    if (input.parentNode) input.remove();
    sel.classList.remove('hidden');
    $('#project-actions').classList.remove('hidden');

    if (name && name !== proj.name) {
      // Read the latest list under the lock: another window may have added a project meanwhile
      const updated = await IbidUtils.withLibraryLock(async () => {
        const { projects: latest = [] } = await chrome.storage.local.get(['projects']);
        const target = latest.find((p) => p.id === projId);
        if (!target || latest.some((p) => p.id !== projId && p.name.toLowerCase() === name.toLowerCase())) return null;
        const next = latest.map((p) => (p.id === projId ? { ...p, name } : p));
        await chrome.storage.local.set({ projects: next });
        return next;
      });
      if (!updated) return;
      populateProjectFilter(updated);
      sel.value = projId;
      updateProjectActions();
    }
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save();
    if (e.key === 'Escape') { input.value = proj.name; save(); }
  });
  input.addEventListener('blur', save);
});

$('#btn-delete-project')?.addEventListener('click', async () => {
  $('#project-actions-menu').classList.add('hidden');
  const projId = $('#lib-project-filter').value;
  const { projects = [] } = await chrome.storage.local.get(['projects']);
  const proj = projects.find(p => p.id === projId);
  if (!proj) return;

  const { citations = [] } = await chrome.storage.local.get(['citations']);
  const affectedCount = citations.filter(c =>
    c._projectIds?.includes(projId) || c._project === projId
  ).length;

  const message = affectedCount > 0
    ? `Delete "${proj.name}"? ${affectedCount} citation${affectedCount !== 1 ? 's' : ''} will be moved to My Bibliography.`
    : `Delete "${proj.name}"? This project has no citations.`;

  const confirmed = await ibidConfirm(
    'Delete Project',
    message,
    { confirmText: 'Delete', danger: true }
  );
  if (!confirmed) return;

  // Read again, holding the library lock: citations or projects saved while the dialog
  // was open must not be lost
  let moved;
  let updated;
  try {
    await IbidUtils.withLibraryLock(async () => {
      if (!(await IbidUtils.takeSnapshot(`Before deleting the project "${proj.name}"`))) {
        throw new Error('a backup of your library could not be saved first');
      }
      const fresh = await chrome.storage.local.get(['citations', 'projects']);
      const latest = Array.isArray(fresh.citations) ? fresh.citations : [];
      moved = latest.map((c) => {
        if (!c || typeof c !== 'object') return c;
        const inIds = Array.isArray(c._projectIds) && c._projectIds.includes(projId);
        if (!inIds && c._project !== projId) return c;
        const next = { ...c };
        if (inIds) {
          next._projectIds = c._projectIds.filter((id) => id !== projId);
          if (next._projectIds.length === 0) next._projectIds = ['default'];
        }
        if (next._project === projId) next._project = 'default';
        return next;
      });
      const remaining = (Array.isArray(fresh.projects) ? fresh.projects : []).filter(p => p.id !== projId);
      await chrome.storage.local.set({ projects: remaining, citations: moved });
      updated = remaining;
    });
  } catch (err) {
    await ibidAlert(`Could not delete the project: ${err.message || err}. Nothing was changed.`, 'error');
    return;
  }
  setCitations(moved);

  populateProjectFilter(updated);
  $('#lib-project-filter').value = 'all';
  $('#project-actions').classList.add('hidden');
  applyFiltersAndRender();
});

function showNewProjectInput() {
  const sel = $('#lib-project-filter');
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = 50;
  input.placeholder = 'Project name...';
  input.setAttribute('class', sel.getAttribute('class') + ' text-xs');
  sel.parentNode.insertBefore(input, sel);
  sel.classList.add('hidden');
  input.focus();

  let saved = false;
  async function save() {
    if (saved) return;
    saved = true;
    const name = input.value.trim().substring(0, 50);
    if (input.parentNode) input.remove();
    sel.classList.remove('hidden');

    if (!name) {
      sel.value = 'all';
      applyFiltersAndRender();
      return;
    }

    const id = 'proj_' + Date.now();
    // Read the latest list under the lock, so a project made in another window isn't lost
    const projects = await IbidUtils.withLibraryLock(async () => {
      const { projects: latest = [] } = await chrome.storage.local.get(['projects']);
      if (latest.some((p) => p.name.toLowerCase() === name.toLowerCase())) return null;
      const next = [...latest, { id, name, defaultStyle: 'apa' }];
      await chrome.storage.local.set({ projects: next });
      return next;
    });
    if (!projects) {
      sel.value = 'all';
      applyFiltersAndRender();
      return;
    }
    populateProjectFilter(projects);
    sel.value = id;
    applyFiltersAndRender();
    updateProjectActions();
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save();
    if (e.key === 'Escape') { input.value = ''; save(); }
  });
  input.addEventListener('blur', save);
}

// Filter chips — toggle on click
for (const chip of $$('.lib-chip')) {
  chip.addEventListener('click', () => {
    const val = chip.dataset.chip;
    if (activeChips.has(val)) {
      activeChips.delete(val);
      chip.classList.remove('bg-saffron-100','dark:bg-saffron-900/30','border-saffron-400','text-saffron-700','dark:text-saffron-400');
      chip.classList.add('border-zinc-200','dark:border-zinc-700','text-zinc-500','dark:text-zinc-400');
    } else {
      activeChips.add(val);
      chip.classList.add('bg-saffron-100','dark:bg-saffron-900/30','border-saffron-400','text-saffron-700','dark:text-saffron-400');
      chip.classList.remove('border-zinc-200','dark:border-zinc-700','text-zinc-500','dark:text-zinc-400');
    }
    applyFiltersAndRender();
  });
}

// Clear all filters
$('#btn-clear-filters').addEventListener('click', () => {
  activeChips.clear();
  activeTagFilters.clear();
  for (const chip of $$('.lib-chip')) {
    chip.classList.remove('bg-saffron-100','dark:bg-saffron-900/30','border-saffron-400','text-saffron-700','dark:text-saffron-400');
    chip.classList.add('border-zinc-200','dark:border-zinc-700','text-zinc-500','dark:text-zinc-400');
  }
  $('#search').value = '';
  $('#lib-project-filter').value = 'all';
  renderTagFilters();
  applyFiltersAndRender();
});

// ---------------------------------------------------------------------------
// Import tab
// ---------------------------------------------------------------------------

const dropZone = $('#drop-zone');

dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('border-saffron-400','bg-saffron-50','dark:bg-saffron-900/10');
});

dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('border-saffron-400','bg-saffron-50','dark:bg-saffron-900/10');
});

dropZone.addEventListener('drop', async (e) => {
  e.preventDefault();
  dropZone.classList.remove('border-saffron-400','bg-saffron-50','dark:bg-saffron-900/10');
  await previewFiles(e.dataTransfer.files);
});

/** Several files dropped or chosen together are previewed together, as one list. */
async function previewFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  // The selection takes its number now, before any file is read: a slow read that finishes
  // after a newer selection, an edit or Cancel changes nothing
  clearImportPreview();
  const request = ++importRequest;
  const current = () => request === importRequest;
  // Nothing can be imported until every file of the selection has been read and parsed
  const importBtn = $('#btn-import-selected');
  if (importBtn) importBtn.disabled = true;
  const failed = [];
  for (let i = 0; i < files.length; i++) {
    showImportStatus('info', files.length > 1 ? `Reading file ${i + 1} of ${files.length}...` : 'Reading...');
    let text;
    try {
      text = await files[i].text();
    } catch (err) {
      if (!current()) return;
      failed.push(`${files[i].name} could not be read (${err.message || err})`);
      continue;
    }
    if (!current()) return;
    const problems = [];
    // A file's preview isn't tied to the paste box: editing the box doesn't clear it
    const done = await parseAndPreview(text, detectFormatFromFilename(files[i].name),
      { append: i > 0, fromText: false, request, hold: true, problems });
    if (!done) return;
    if (problems.length) failed.push(`${files[i].name}: ${problems[0]}`);
  }
  if (!current()) return;
  if (importBtn) importBtn.disabled = false;
  if (failed.length) {
    const rest = parsedEntries.length
      ? ` The preview has the entries of the other file${files.length - failed.length === 1 ? '' : 's'}.`
      : '';
    showImportStatus('error', `${failed.join('. ')}.${rest}`);
  }
}

$('#btn-browse').addEventListener('click', () => $('#file-input').click());
$('#file-input').addEventListener('change', async (e) => {
  // Take the files, then clear the input at once: choosing the same file again (even while
  // a slow read is still running) must fire another change
  const files = Array.from(e.target.files || []);
  e.target.value = '';
  await previewFiles(files);
});

$('#btn-parse').addEventListener('click', async () => {
  const text = $('#import-text').value.trim();
  if (text) await parseAndPreview(text, 'auto');
  else clearImportPreview();
});

// A preview of pasted text stops being valid once the text changes: it must be parsed again.
// That includes a parse still running (say, resolving DOIs): its result is dropped.
let previewFromText = false;
let parsingText = false;
// Each parse takes a number; editing, Cancel or another parse moves it on, and a parse that
// finishes with an old number changes nothing (preview, entries, status or buttons)
let importRequest = 0;
$('#import-text').addEventListener('input', () => {
  if (previewFromText || parsingText) {
    clearImportPreview();
    $('#import-status').classList.add('hidden');
  }
});

/** Hide the preview and forget its entries, so nothing stale can be imported. */
function clearImportPreview() {
  importRequest++;
  parsedEntries = [];
  previewFromText = false;
  parsingText = false;
  $('#preview-list').innerHTML = '';
  $('#import-preview').classList.add('hidden');
  const importBtn = $('#btn-import-selected');
  if (importBtn) importBtn.disabled = false;
}

$('#btn-select-all').addEventListener('click', () => {
  for (const cb of $$('.import-checkbox')) cb.checked = true;
});
$('#btn-select-none').addEventListener('click', () => {
  for (const cb of $$('.import-checkbox')) cb.checked = false;
});
$('#btn-import-selected').addEventListener('click', importSelected);
$('#btn-import-cancel').addEventListener('click', () => {
  resetImportForm();
  showImportStatus('', '');
  $('#import-status').classList.add('hidden');
});

function detectFormatFromFilename(name) {
  const n = name.toLowerCase();
  if (n.endsWith('.bib') || n.endsWith('.bibtex')) return 'bibtex';
  if (n.endsWith('.ris') || n.endsWith('.enw')) return 'ris';
  if (n.endsWith('.json')) return 'json';
  if (n.endsWith('.xml')) return 'endnote-xml';
  if (n.endsWith('.nbib') || n.endsWith('.medline')) return 'medline';
  if (n.endsWith('.csv')) return 'csv';
  if (n.endsWith('.tsv')) return 'tsv';
  return 'auto';
}

/**
 * Parse text and show what it holds. Returns this parse's request number when it is still
 * the latest one, or 0 when something replaced it meanwhile (then it changed nothing).
 */
// hold: part of a file selection, which enables Import itself once every file is in.
// problems: collects what went wrong, for the selection to report together.
async function parseAndPreview(text, format, { append = false, fromText = !append, request: batch = 0, hold = false, problems = null } = {}) {
  // Files chosen together share the number their selection took (see previewFiles)
  if (batch && batch !== importRequest) return 0;
  const earlier = append ? parsedEntries : [];
  // A new parse replaces the preview: until it finishes there is nothing to import
  if (!append && !batch) clearImportPreview();
  const request = batch || ++importRequest;
  const current = () => request === importRequest;
  parsingText = fromText;
  showImportStatus('info', 'Parsing...');
  const importBtn = $('#btn-import-selected');
  if (importBtn) importBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ action: 'parseImport', text, format });
    if (!current()) return 0;
    if (res?.error) {
      problems?.push(res.error);
      showImportStatus('error', res.error);
      if (earlier.length) renderPreviewList(parsedEntries); // keep what the earlier files gave
      return request;
    }

    // Results stay in this parse until it is known to be the latest
    let entries = res.entries || [];
    const errCount = (res.errors || []).length;
    if (entries.length === 0) problems?.push(`no entries found${errCount ? ` (${errCount} error(s))` : ''}`);
    if (entries.length === 0 && earlier.length) {
      showImportStatus('error', `No entries found in one of the files.${errCount ? ` ${errCount} error(s).` : ''}`);
      renderPreviewList(parsedEntries);
      return request;
    }
    if (entries.length === 0) {
      showImportStatus('error', `No entries found.${errCount ? ` ${errCount} error(s).` : ''}`);
      return request;
    }

    // If entries are DOI/ISBN placeholders, resolve them
    if (res._doiList && entries.some(e => e._needsEnhance)) {
      showImportStatus('info', `Resolving ${entries.length} identifier(s)...`);
      const resolved = [];
      for (let i = 0; i < entries.length; i++) {
        const identifier = entries[i].DOI || entries[i].ISBN;
        try {
          const r = await chrome.runtime.sendMessage({ action: 'resolve', identifier });
          if (r?.resolved) {
            resolved.push({ id: identifier, ...r.resolved, DOI: entries[i].DOI, ISBN: entries[i].ISBN });
          } else {
            resolved.push(entries[i]); // keep placeholder
          }
        } catch {
          resolved.push(entries[i]);
        }
        if (!current()) return 0;
        // Rate limit
        if (i < entries.length - 1) {
          await new Promise(r => setTimeout(r, 500));
          if (!current()) return 0;
        }
      }
      entries = resolved;
    }
    parsedEntries = [...earlier, ...entries];

    showImportStatus('success', `Parsed ${parsedEntries.length} entr${parsedEntries.length === 1 ? 'y' : 'ies'}${errCount ? `, ${errCount} error(s)` : ''}`);
    previewFromText = fromText;
    renderPreviewList(parsedEntries);
    return request;
  } catch (err) {
    if (!current()) return 0;
    problems?.push(`parse failed (${err.message})`);
    showImportStatus('error', `Parse failed: ${err.message}`);
    return request;
  } finally {
    if (current()) {
      parsingText = false;
      if (importBtn && !hold) importBtn.disabled = false;
    }
  }
}

function renderPreviewList(entries) {
  // Rows already on screen keep the user's choice: a later file of the same selection only
  // adds rows at the end (a new preview starts from an empty list, see clearImportPreview)
  const unchecked = new Set(Array.from($$('.import-checkbox'))
    .filter((cb) => !cb.checked)
    .map((cb) => cb.dataset.index));
  $('#import-preview').classList.remove('hidden');
  $('#preview-count').textContent = entries.length;
  $('#preview-list').innerHTML = entries
    .map((item, i) => {
      const authors = (item.author || []).map((a) => a.family || a.literal || '').filter(Boolean).join(', ');
      const year = item.issued?.['date-parts']?.[0]?.[0] || '';
      const typeLabel = (item.type || 'document').replace(/-/g, ' ');
      const doi = item.DOI || item.doi || '';
      const doiLink = doi ? `<a href="https://doi.org/${esc(doi)}" target="_blank" class="text-[11px] text-saffron-700 dark:text-saffron-400 hover:text-saffron-700 truncate block" title="${esc(doi)}">doi:${esc(doi)}</a>` : '';
      return `
        <label class="flex items-start gap-2 px-2 py-2 rounded hover:bg-zinc-50 dark:hover:bg-zinc-800/50 cursor-pointer">
          <input type="checkbox" class="import-checkbox mt-0.5 rounded text-saffron-700 dark:text-saffron-400 focus:ring-saffron-500" data-index="${i}"${unchecked.has(String(i)) ? '' : ' checked'}>
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium truncate">${esc(item.title || 'Untitled')}</p>
            <p class="text-[11px] text-zinc-500 dark:text-zinc-400 truncate"><span class="uppercase bg-zinc-100 dark:bg-zinc-800 dark:text-zinc-400 px-1 rounded">${esc(typeLabel)}</span> ${esc(authors)}${year ? ` (${esc(year)})` : ''}</p>
            ${doiLink}
          </div>
        </label>`;
    })
    .join('');
}

async function importSelected() {
  // Only entries of the preview on screen (a stale checkbox has no entry behind it)
  const indices = Array.from($$('.import-checkbox:checked'))
    .map((cb) => parseInt(cb.dataset.index, 10))
    .filter((i) => Number.isInteger(i) && parsedEntries[i] && typeof parsedEntries[i] === 'object');
  if (indices.length === 0) { showImportStatus('error', 'No entries selected.'); return; }

  const importProjectId = $('#import-project')?.value || 'default';

  const toImport = indices.map((i) => ({
    ...parsedEntries[i],
    _dateAdded: new Date().toISOString(),
    _importSource: 'import',
    _projectIds: [importProjectId],
  }));

  // Duplicates of saved entries, or of entries earlier in this import, are skipped
  let dupCount = 0;
  let newItems = [];
  await changeLibrary((list) => {
    dupCount = 0;
    newItems = [];
    for (const item of toImport) {
      if (findDuplicate(item, list) || findDuplicate(item, newItems)) dupCount++;
      else newItems.push({ ...item });
    }
    // Keep the file's ID (often a citation key) unless it would clash with a saved entry
    const takenIds = new Set(list.map((c) => String(c?.id)));
    for (const item of newItems) item.id = IbidUtils.uniqueId(item.id, takenIds);
    return newItems.length ? [...list, ...newItems] : null;
  });

  if (newItems.length === 0 && dupCount > 0) {
    showImportStatus('info', `All ${dupCount} entries are duplicates. Nothing imported.`);
    resetImportForm();
    return;
  }

  const dupMsg = dupCount > 0 ? `, ${dupCount} duplicate${dupCount > 1 ? 's' : ''} skipped` : '';
  showImportStatus('success', `Imported ${newItems.length} entr${newItems.length === 1 ? 'y' : 'ies'}${dupMsg}.`);
  resetImportForm();
  loadCitations();
}

/** New entries go to the project being viewed, so they don't vanish from view. */
function manualEntryProject() {
  const viewing = $('#lib-project-filter').value;
  return viewing && viewing !== 'all' && viewing !== '__new__' ? viewing : 'default';
}

// Skipped without asking, so only certain matches count (see IbidUtils.findDuplicate)
function findDuplicate(newItem, existing) {
  return IbidUtils.findDuplicate(newItem, existing, { matchUrl: false, strict: true });
}

function resetImportForm() {
  clearImportPreview(); // also drops a parse still running
  $('#import-text').value = '';
}

function showImportStatus(type, message) {
  const el = $('#import-status');
  el.classList.remove('hidden');
  const colors = {
    success: 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400',
    error: 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400',
    info: 'bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400',
  };
  el.className = `text-xs rounded px-3 py-2 ${colors[type] || colors.info}`;
  el.textContent = message;
}

// ---------------------------------------------------------------------------
// Migration wizard
$('#btn-migration-toggle')?.addEventListener('click', () => {
  $('#migration-panel').classList.toggle('hidden');
  $('#migration-chevron').classList.toggle('rotate-180');
});

const MIGRATION_INSTRUCTIONS = {
  zotero: {
    title: 'Import from Zotero',
    steps: [
      'Open Zotero desktop app',
      'Select the library or collection you want to export',
      'Go to File → Export Library (or right-click → Export Collection)',
      'Choose format: <strong>BibTeX</strong> or <strong>CSL JSON</strong>',
      'Click OK and save the file',
      'Drag the saved file onto the drop zone above, or click "browse files"',
    ],
  },
  mendeley: {
    title: 'Import from Mendeley',
    steps: [
      'Open Mendeley Desktop or Mendeley Reference Manager',
      'Select the references you want to export',
      'Go to File → Export (or Tools → Export)',
      'Choose format: <strong>BibTeX (.bib)</strong> or <strong>RIS (.ris)</strong>',
      'Save the file',
      'Drag the saved file onto the drop zone above',
    ],
  },
  endnote: {
    title: 'Import from EndNote',
    steps: [
      'Open EndNote',
      'Select the references you want to export',
      'Go to File → Export',
      'Choose Output style: <strong>Show All Fields</strong>',
      'Save as: <strong>XML (*.xml)</strong> or <strong>RIS</strong>',
      'Drag the saved file onto the drop zone above',
      '<em>Tip: XML export preserves the most data</em>',
    ],
  },
};

for (const btn of $$('.migrate-btn')) {
  btn.addEventListener('click', () => {
    const tool = btn.dataset.tool;
    const info = MIGRATION_INSTRUCTIONS[tool];
    const el = $('#migration-instructions');
    el.classList.remove('hidden');
    el.innerHTML = `
      <p class="font-semibold text-zinc-700 dark:text-zinc-300 mb-1">${info.title}</p>
      <ol class="list-decimal list-inside space-y-0.5">
        ${info.steps.map(s => `<li>${s}</li>`).join('')}
      </ol>
    `;
  });
}

// Export tab
// ---------------------------------------------------------------------------

$('#export-format').addEventListener('change', () => {
  const fmt = $('#export-format').value;
  $('#export-bibtex-opts').classList.toggle('hidden', fmt !== 'bibtex');
  $('#export-style-picker').classList.toggle('hidden', !['text', 'html', 'markdown'].includes(fmt));
  updateExportCount();
});
$('#export-scope').addEventListener('change', updateExportCount);
$('#export-project').addEventListener('change', updateExportCount);

async function updateExportCount() {
  const items = await getExportItems();
  $('#export-count').textContent = `${items.length} citation${items.length !== 1 ? 's' : ''} will be exported`;
}

function populateImportProject() {
  const sel = $('#import-project');
  if (!sel) return;
  const current = sel.value;
  sel.innerHTML = '<option value="default">My Bibliography</option>';
  chrome.storage.local.get(['projects']).then(({ projects = [] }) => {
    for (const p of projects) {
      if (p.id === 'default') continue;
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    }
    sel.value = current || 'default';
  });
}

function populateExportProjects() {
  const sel = $('#export-project');
  const current = sel.value;
  sel.innerHTML = '<option value="all">All Projects</option><option value="default">My Bibliography</option>';
  // Reuse projects from storage
  chrome.storage.local.get(['projects']).then(({ projects = [] }) => {
    for (const p of projects) {
      if (p.id === 'default') continue;
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      sel.appendChild(opt);
    }
    sel.value = current || 'all';
  });
}

async function getExportItems() {
  // Use cached allCitations first, fall back to storage
  let citations = allCitations;
  if (!citations || citations.length === 0) {
    const stored = await chrome.storage.local.get(['citations']);
    citations = stored.citations || [];
  }

  // Apply project filter
  const projectId = $('#export-project').value;
  if (projectId !== 'all') {
    citations = citations.filter(c =>
      c._projectIds?.includes(projectId) ||
      c._project === projectId ||
      (!c._projectIds && !c._project && projectId === 'default')
    );
  }

  // Apply scope filter
  const scope = $('#export-scope').value;
  if (scope === 'starred') {
    citations = citations.filter(c => c._starred);
  } else if (scope !== 'all') {
    // Type filter (article-journal, book, webpage)
    citations = citations.filter(c => c.type === scope);
  }

  return citations;
}

$('#btn-export-download').addEventListener('click', async () => {
  const items = await getExportItems();
  if (items.length === 0) { showExportStatus('error', 'No citations to export.'); return; }
  const format = $('#export-format').value;
  const options = {
    includeAbstract: $('#export-opt-abstract')?.checked || false,
    includeKeywords: $('#export-opt-keywords')?.checked ?? true,
  };
  try {
    const res = await chrome.runtime.sendMessage({ action: 'export', items: items.map((c) => IbidUtils.toDisplayItem(c)), format, options, styleId: $('#export-style')?.value || 'apa' });
    if (res?.error) { showExportStatus('error', res.error); return; }
    const blob = new Blob([res.data], { type: res.mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.filename;
    a.click();
    URL.revokeObjectURL(url);
    showExportStatus('success', `Exported ${items.length} citation${items.length !== 1 ? 's' : ''}`);
  } catch (err) {
    showExportStatus('error', `Export failed: ${err.message}`);
  }
});

$('#btn-export-copy').addEventListener('click', async () => {
  const items = await getExportItems();
  if (items.length === 0) { showExportStatus('error', 'No citations to copy.'); return; }
  const format = $('#export-format').value;
  const options = {
    includeAbstract: $('#export-opt-abstract')?.checked || false,
    includeKeywords: $('#export-opt-keywords')?.checked ?? true,
  };
  try {
    const res = await chrome.runtime.sendMessage({ action: 'export', items: items.map((c) => IbidUtils.toDisplayItem(c)), format, options, styleId: $('#export-style')?.value || 'apa' });
    if (res?.error) { showExportStatus('error', res.error); return; }
    if (res.clipboardHtml && typeof ClipboardItem !== 'undefined') {
      // Formatted bibliographies paste with their italics into Word and Google Docs
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([res.clipboardHtml], { type: 'text/html' }),
        'text/plain': new Blob([res.clipboardText ?? res.data], { type: 'text/plain' }),
      })]);
    } else {
      await navigator.clipboard.writeText(res.clipboardText ?? res.data);
    }
    showExportStatus('success', 'Copied to clipboard!');
  } catch (err) {
    showExportStatus('error', `Copy failed: ${err.message}`);
  }
});

function showExportStatus(type, message) {
  const el = $('#export-status');
  el.classList.remove('hidden');
  const colors = {
    success: 'bg-emerald-50 dark:bg-emerald-900/20 text-emerald-700 dark:text-emerald-400',
    error: 'bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400',
  };
  el.className = `text-xs rounded px-3 py-2 ${colors[type] || colors.success}`;
  el.textContent = message;
  setTimeout(() => el.classList.add('hidden'), 4000);
}

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

function renderTagFilters() {
  const row = $('#tag-filter-row');
  const chips = $('#tag-chips');

  if (allTags.length === 0) {
    row.classList.add('hidden');
    return;
  }

  row.classList.remove('hidden');
  chips.innerHTML = allTags.map(t => {
    const active = activeTagFilters.has(t.name);
    return `<button class="tag-filter-chip inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[11px] font-medium border transition-colors ${active ? 'border-saffron-600 text-zinc-900 dark:text-zinc-50 bg-saffron-100 dark:bg-saffron-900/40' : 'border-zinc-300 dark:border-zinc-600 text-zinc-600 dark:text-zinc-300 hover:border-saffron-500'}" data-tag="${esc(t.name)}" aria-pressed="${active}"><span class="w-1.5 h-1.5 rounded-full shrink-0" style="background:${IbidUtils.safeColor(t.color)}"></span>${esc(t.name)}</button>`;
  }).join('');

  for (const btn of chips.querySelectorAll('.tag-filter-chip')) {
    btn.addEventListener('click', () => {
      const tag = btn.dataset.tag;
      if (activeTagFilters.has(tag)) activeTagFilters.delete(tag);
      else activeTagFilters.add(tag);
      renderTagFilters();
      applyFiltersAndRender();
    });
  }
}

// Tag management modal
$('#btn-manage-tags')?.addEventListener('click', () => {
  $('#tag-modal').classList.remove('hidden');
  renderTagList();
});
$('#tag-modal-close')?.addEventListener('click', () => $('#tag-modal').classList.add('hidden'));
$('#tag-modal')?.addEventListener('click', (e) => {
  if (e.target === $('#tag-modal')) $('#tag-modal').classList.add('hidden');
});

/** Change the tag list: read again under the library lock, so another page's change stays. */
async function changeTags(change) {
  const next = await IbidUtils.withLibraryLock(async () => {
    const { tags = [] } = await chrome.storage.local.get('tags');
    const updated = change(Array.isArray(tags) ? tags.slice() : []);
    if (updated) await chrome.storage.local.set({ tags: updated });
    return updated;
  });
  if (next) {
    allTags = next;
    renderTagList();
    renderTagFilters();
  }
  return next;
}

/** Rename or remove a tag on every citation that has it (an automatic backup is kept first). */
async function retagCitations(oldName, newName, reason) {
  return changeLibrary((list) => {
    let changed = false;
    const next = list.map((c) => {
      if (!Array.isArray(c?._tags) || !c._tags.includes(oldName)) return c;
      changed = true;
      const tags = c._tags.filter((t) => t !== oldName);
      if (newName && !tags.includes(newName)) tags.push(newName);
      return { ...c, _tags: tags };
    });
    return changed ? next : null;
  }, { snapshotReason: reason });
}

$('#btn-add-tag')?.addEventListener('click', async () => {
  const name = $('#new-tag-name').value.trim();
  if (!name) return;
  const color = IbidUtils.safeColor($('#new-tag-color').value);
  await changeTags((tags) => (tags.some((t) => t.name === name) ? null : [...tags, { id: crypto.randomUUID(), name, color }]));
  $('#new-tag-name').value = '';
});

$('#new-tag-name')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('#btn-add-tag').click();
});

function renderTagList() {
  const list = $('#tag-list');
  if (allTags.length === 0) {
    list.innerHTML = '<p class="text-xs text-zinc-500 dark:text-zinc-400 text-center py-2">No tags yet</p>';
    return;
  }
  const count = (name) => allCitations.filter((c) => Array.isArray(c?._tags) && c._tags.includes(name)).length;
  list.innerHTML = allTags.map(t => `
    <div class="flex items-center justify-between gap-2 px-2 py-1.5 rounded hover:bg-zinc-50 dark:hover:bg-zinc-800">
      <div class="flex items-center gap-2 min-w-0">
        <input type="color" class="tag-color w-4 h-4 p-0 border-0 rounded-full cursor-pointer bg-transparent" value="${esc(IbidUtils.safeColor(t.color))}" data-id="${esc(t.id)}" aria-label="Colour of ${esc(t.name)}">
        <span class="text-xs truncate">${esc(t.name)}</span>
        <span class="text-[11px] text-zinc-500 dark:text-zinc-400">${count(t.name)}</span>
      </div>
      <div class="flex items-center gap-1 shrink-0">
        <button class="btn-rename-tag text-[11px] px-1.5 py-0.5 rounded text-zinc-600 dark:text-zinc-300 hover:text-saffron-700 dark:hover:text-saffron-400" data-id="${esc(t.id)}">Rename</button>
        <button class="btn-delete-tag p-0.5 text-zinc-500 dark:text-zinc-400 hover:text-red-600 transition-colors" data-id="${esc(t.id)}" aria-label="Delete ${esc(t.name)}" title="Delete tag">
          <svg class="w-3 h-3" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M6 18L18 6M6 6l12 12"/></svg>
        </button>
      </div>
    </div>
  `).join('');

  const tagOf = (el) => allTags.find((t) => t.id === el.dataset.id);

  for (const input of list.querySelectorAll('.tag-color')) {
    input.addEventListener('change', async () => {
      const color = IbidUtils.safeColor(input.value);
      await changeTags((tags) => tags.map((t) => (t.id === input.dataset.id ? { ...t, color } : t)));
    });
  }

  for (const btn of list.querySelectorAll('.btn-rename-tag')) {
    btn.addEventListener('click', async () => {
      const tag = tagOf(btn);
      if (!tag) return;
      const name = (await ibidPrompt('Rename tag', 'Citations with this tag get the new name.', { value: tag.name, confirmText: 'Rename', maxLength: 50 }))?.trim();
      if (!name || name === tag.name) return;
      if (allTags.some((t) => t.name === name)) {
        await ibidAlert(`There is already a tag called "${name}".`, 'warning');
        return;
      }
      await retagCitations(tag.name, name);
      await changeTags((tags) => tags.map((t) => (t.id === tag.id ? { ...t, name } : t)));
      if (activeTagFilters.delete(tag.name)) activeTagFilters.add(name);
      applyFiltersAndRender();
    });
  }

  for (const btn of list.querySelectorAll('.btn-delete-tag')) {
    btn.addEventListener('click', async () => {
      const tag = tagOf(btn);
      if (!tag) return;
      const n = count(tag.name);
      const ok = await ibidConfirm(
        `Delete the tag "${tag.name}"?`,
        n ? `It will be taken off ${n} citation${n === 1 ? '' : 's'}; the citations stay. A copy of your library is kept under Automatic backups in Settings.` : 'No citations have this tag.',
        { confirmText: 'Delete tag', danger: true }
      );
      if (!ok) return;
      if (n) await retagCitations(tag.name, null, `Before deleting the tag "${tag.name}"`);
      await changeTags((tags) => tags.filter((t) => t.id !== tag.id));
      activeTagFilters.delete(tag.name);
      renderTagFilters();
      applyFiltersAndRender();
    });
  }
}

// Update edit panel to handle tags
const origOpenEditPanel = openEditPanel;

// Add tags to citation row display
function getCitationTags(item) {
  return (item._tags || []).map(t => {
    const tagDef = allTags.find(td => td.name === t);
    const color = IbidUtils.safeColor(tagDef?.color);
    // The tag's colour is a dot: a colour the user picks can't be relied on to be readable as text
    return `<span class="inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-200"><span class="w-1.5 h-1.5 rounded-full shrink-0" style="background:${color}"></span>${esc(t)}</span>`;
  }).join('');
}

// ---------------------------------------------------------------------------
// Duplicate scan and merge
// ---------------------------------------------------------------------------

$('#btn-find-dupes')?.addEventListener('click', () => {
  $('#dupe-modal').classList.remove('hidden');
  scanDuplicates();
});
$('#dupe-modal-close')?.addEventListener('click', () => $('#dupe-modal').classList.add('hidden'));
$('#dupe-modal')?.addEventListener('click', (e) => {
  if (e.target === $('#dupe-modal')) $('#dupe-modal').classList.add('hidden');
});

// Titles compare as IbidUtils does elsewhere: accents folded, any script, and short CJK
// titles count (they pack more into each character)
function normalizeForDupe(s) {
  return IbidUtils.normalizeTitle(s);
}

/** What duplicate matching compares in an entry, worked out once per entry. */
function dupeKeys(c) {
  const title = c.title ? normalizeForDupe(c.title) : '';
  return {
    doi: c.DOI ? String(c.DOI).toLowerCase() : '',
    // Only a whole volume is named by its ISBN; chapters and conference papers share theirs
    isbn: typeof c.ISBN === 'string' && IbidUtils.isbnNamesWork(c) ? c.ISBN.replace(/[-\s]/g, '') : '',
    // Stricter than at save time for Latin titles (a short one such as "Introduction" is
    // common to many works); a non-Latin title of 4+ characters counts, as elsewhere
    title: title.length > 15 || (IbidUtils.titleIsDistinctive(title) && /[^\x00-\x7f]/.test(title)) ? title : '',
    book: normalizeForDupe(c['container-title']),
  };
}

/** Why two entries (by their dupeKeys) look like the same work, or null. */
function dupeReason(a, b) {
  // Two different DOIs are two works, however alike the rest looks
  if (a.doi && b.doi) return a.doi === b.doi ? 'Same DOI' : null;
  if (a.isbn && a.isbn === b.isbn) return 'Same ISBN';
  if (a.title && a.title === b.title && !(a.book && b.book && a.book !== b.book)) return 'Same title';
  return null;
}

function scanDuplicates() {
  const content = $('#dupe-content');
  const list = allCitations;

  // Group matching entries by position, joining groups that share an entry
  // A group never holds two different DOIs: an entry without one that looks like two DOI'd
  // works joins only the first, instead of tying them into one group to merge
  const parent = list.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const groupDoi = list.map((c) => (c && c.DOI ? String(c.DOI).toLowerCase() : ''));
  const reasons = new Map();
  const keys = list.map((c) => (c && typeof c === 'object' ? dupeKeys(c) : null));
  // Only entries that share a DOI, ISBN or title can match: compare within those buckets
  const buckets = new Map();
  keys.forEach((k, i) => {
    if (!k) return;
    for (const key of [k.doi && `d:${k.doi}`, k.isbn && `i:${k.isbn}`, k.title && `t:${k.title}`]) {
      if (!key) continue;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(i);
    }
  });
  const pairs = new Set();
  for (const indices of buckets.values()) {
    for (let x = 0; x < indices.length; x++) {
      for (let y = x + 1; y < indices.length; y++) pairs.add(indices[x] * list.length + indices[y]);
    }
  }
  // In list order, as a scan of every pair would meet them
  for (const pair of [...pairs].sort((p, q) => p - q)) {
    const i = Math.floor(pair / list.length), j = pair % list.length;
    const reason = dupeReason(keys[i], keys[j]);
    if (!reason) continue;
    const ri = find(i), rj = find(j);
    if (ri === rj) continue;
    if (groupDoi[ri] && groupDoi[rj] && groupDoi[ri] !== groupDoi[rj]) continue;
    parent[rj] = ri;
    groupDoi[ri] = groupDoi[ri] || groupDoi[rj];
    if (!reasons.has(ri)) reasons.set(ri, reasons.get(rj) || reason);
  }
  const byRoot = new Map();
  for (let i = 0; i < list.length; i++) {
    const root = find(i);
    if (!byRoot.has(root)) byRoot.set(root, []);
    byRoot.get(root).push(i);
  }
  const groups = [...byRoot.entries()]
    .filter(([, indices]) => indices.length > 1)
    .map(([root, indices]) => ({
      reason: reasons.get(root) || reasons.get(find(root)) || 'Possible duplicate',
      refs: indices.map((i) => refOf(list[i])),
      items: indices.map((i) => list[i]),
    }));

  if (groups.length === 0) {
    content.innerHTML = `
      <div class="text-center py-6">
        <svg class="w-10 h-10 mx-auto text-emerald-400 mb-2" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24"><path d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
        <p class="text-sm font-medium text-emerald-700 dark:text-emerald-400">No duplicates found</p>
        <p class="text-xs text-zinc-500 dark:text-zinc-400 mt-1">${list.length} citations scanned</p>
      </div>`;
    return;
  }

  content.innerHTML = `
    <p class="text-xs text-zinc-500 dark:text-zinc-400 mb-3">${groups.length} duplicate group${groups.length > 1 ? 's' : ''} found</p>
    ${groups.map((g, gi) => {
      const keepPos = IbidUtils.mergeKeepIndex(g.items, g.items.map((_, i) => i)); // the entry a merge keeps
      return `
      <div class="mb-4 border border-zinc-200 dark:border-zinc-700 rounded-lg overflow-hidden">
        <div class="px-3 py-1.5 bg-amber-50 dark:bg-amber-900/10 text-[11px] font-medium text-amber-700 dark:text-amber-400 flex items-center justify-between">
          <span>Group ${gi + 1}: ${esc(g.reason)} (${g.items.length} items)</span>
          <button class="btn-merge-group text-[11px] px-2 py-0.5 rounded bg-saffron-500 text-zinc-900 hover:bg-saffron-600" data-group="${gi}">Merge</button>
        </div>
        ${g.items.map((item, ii) => {
          const authors = (Array.isArray(item.author) ? item.author : []).map(a => a?.family || a?.literal || '').filter(Boolean).join(', ');
          const year = item.issued?.['date-parts']?.[0]?.[0] || '';
          const fields = [item.title, authors, year, item['container-title'], item.DOI, item.URL].filter(Boolean).length;
          const isKept = ii === keepPos;
          return `
            <div class="px-3 py-2 border-t border-zinc-100 dark:border-zinc-800 flex items-start gap-2 ${isKept ? 'bg-emerald-50/50 dark:bg-emerald-900/5' : ''}">
              <div class="min-w-0 flex-1">
                <p class="text-xs font-medium truncate">${esc(item.title || 'Untitled')}</p>
                <p class="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">${esc(authors)}${year ? ` (${esc(year)})` : ''}</p>
                <p class="text-[11px] text-zinc-500 dark:text-zinc-400 break-all">${item.DOI ? `DOI ${esc(item.DOI)}` : 'No DOI'}</p>
                <p class="text-[11px] text-zinc-500 dark:text-zinc-400">${fields}/6 fields filled${isKept ? ' — kept when merging' : ''}</p>
              </div>
              <button class="btn-delete-dupe text-[11px] px-1.5 py-0.5 rounded border border-red-200 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/30" data-group="${gi}" data-item="${ii}">Remove</button>
            </div>`;
        }).join('')}
      </div>`;
    }).join('')}
    <p class="text-[11px] text-zinc-500 dark:text-zinc-400">Merging keeps the most complete entry, fills its gaps from the others, and keeps every tag, project, note, quote and star.</p>
  `;

  for (const btn of content.querySelectorAll('.btn-merge-group')) {
    btn.addEventListener('click', async () => {
      const group = groups[parseInt(btn.dataset.group, 10)];
      const ok = await ibidConfirm('Merge duplicates', `Merge these ${group.items.length} entries into one?`, { confirmText: 'Merge' });
      if (!ok) return;
      // The library is read again: it may have changed while the dialog was open
      selectedRefs.clear();
      let conflict = false;
      await changeLibrary((list) => {
        const indices = group.refs.map((ref, k) => IbidUtils.indexOfRef(list, ref, group.items[k])).filter((i) => i >= 0);
        // Checked on the whole group as saved now: two DOIs are two works, never merged
        const dois = new Set(indices.map((i) => list[i]?.DOI).filter(Boolean).map((d) => String(d).toLowerCase()));
        if (dois.size > 1) { conflict = true; return null; }
        return indices.length < 2 ? null : IbidUtils.mergeDuplicates(list, indices).citations;
      }, { snapshotReason: `Before merging ${group.items.length} duplicates` });
      if (conflict) await ibidAlert('These entries have different DOIs, so they are different works and were not merged.', 'error');
      scanDuplicates();
    });
  }

  for (const btn of content.querySelectorAll('.btn-delete-dupe')) {
    btn.addEventListener('click', async () => {
      const group = groups[parseInt(btn.dataset.group, 10)];
      const ii = parseInt(btn.dataset.item, 10);
      const title = String(group.items[ii]?.title || 'this citation');
      const ok = await ibidConfirm('Remove duplicate', `Remove "${title.length > 60 ? title.slice(0, 60) + '...' : title}"? Its tags, notes and quotes are removed with it.`, { confirmText: 'Remove', danger: true });
      if (!ok) return;
      selectedRefs.clear();
      await changeLibrary((list) => {
        const i = IbidUtils.indexOfRef(list, group.refs[ii], group.items[ii]);
        return i < 0 ? null : IbidUtils.removeIndices(list, [i]);
      });
      scanDuplicates();
    });
  }
}

// ---------------------------------------------------------------------------
// Format citation for copy (uses default toolbar style)
// ---------------------------------------------------------------------------

// Init
// ---------------------------------------------------------------------------

loadCitations();
updateExportCount();
initSidepanelSettings();
initManualEntry();
checkBulkImport();
checkLibrarySearch();

// The export style list has every style, and starts on the default style
chrome.storage.local.get('defaultStyle').then(({ defaultStyle }) =>
  CitationFormatter.populateStyleSelect($('#export-style'), defaultStyle || 'apa'));

// A search typed in the address bar ("cite <words>") opens the library searched for it
async function checkLibrarySearch() {
  const { ibid_library_search: request } = await chrome.storage.session.get('ibid_library_search');
  if (!request?.query || Date.now() - (request.at || 0) > 60 * 1000) return;
  await chrome.storage.session.remove('ibid_library_search');
  $('.tab-btn[data-tab="library"]')?.click();
  $('#search').value = String(request.query).slice(0, 100);
  applyFiltersAndRender();
}

chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.ibid_library_search?.newValue) checkLibrarySearch();
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.citations) {
    setCitations(changes.citations.newValue || []);
    applyFiltersAndRender();
    updateExportCount();
  }
  if (changes.tags) {
    allTags = changes.tags.newValue || [];
    renderTagFilters();
  }
  if (changes.projects) {
    populateProjectFilter(changes.projects.newValue || []);
    updateProjectActions();
  }
  // Sync theme from popup settings
  if (changes.theme) {
    const newTheme = changes.theme.newValue || 'system';
    applyTheme(newTheme);
    const themePicker = document.querySelector('#sp-pref-theme');
    if (themePicker) themePicker.value = newTheme;
  }
});

var _bulkLoadingShown = false;

// Listen for bulk import data arriving (when sidepanel is already open)
chrome.storage.session.onChanged.addListener((changes) => {
  if (changes.ibid_bulk_import && !changes.ibid_bulk_import.newValue && _bulkLoadingShown) {
    _bulkLoadingShown = false;
    showImportStatus('error', 'None of those DOIs could be resolved. Check your connection and try again.');
    return;
  }
  if (changes.ibid_bulk_import?.newValue) {
    const data = changes.ibid_bulk_import.newValue;
    // Check if it's a loading signal or actual data
    try {
      const parsed = JSON.parse(data);
      if (parsed._loading) {
        // Show loading state — switch to import tab with spinner
        _showBulkLoading(parsed.count);
        return; // don't consume — wait for actual data
      }
    } catch {}
    // Actual data arrived
    _bulkLoadingShown = false;
    chrome.storage.session.remove(['ibid_bulk_import']);
    _processBulkImport(data);
  }
});

// ---------------------------------------------------------------------------
// Sidepanel settings
// ---------------------------------------------------------------------------

async function initSidepanelSettings() {
  // Load saved preferences
  const prefs = await chrome.storage.local.get(['spDefaultSort', 'spCopyFormat', 'spTheme', 'theme']);

  if (prefs.spDefaultSort) {
    $('#sp-pref-sort').value = prefs.spDefaultSort;
    $('#lib-sort').value = prefs.spDefaultSort;
  }
  if (prefs.spCopyFormat) {
    $('#sp-pref-copy-format').value = prefs.spCopyFormat;
  }
  // Theme: the shared setting; an older side panel's own `spTheme` only if there is none
  const activeTheme = prefs.theme || prefs.spTheme || 'system';
  $('#sp-pref-theme').value = activeTheme;
  applyTheme(activeTheme);

  // Toggle dropdown
  $('#sp-settings-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    $('#sp-settings-dropdown').classList.toggle('hidden');
  });

  // Close on outside click
  document.addEventListener('click', (e) => {
    const dd = $('#sp-settings-dropdown');
    if (!dd.classList.contains('hidden') && !dd.contains(e.target) && e.target !== $('#sp-settings-btn')) {
      dd.classList.add('hidden');
    }
  });

  // Default sort
  $('#sp-pref-sort').addEventListener('change', (e) => {
    const val = e.target.value;
    chrome.storage.local.set({ spDefaultSort: val });
    $('#lib-sort').value = val;
    applyFiltersAndRender();
  });

  // Copy format
  $('#sp-pref-copy-format').addEventListener('change', (e) => {
    chrome.storage.local.set({ spCopyFormat: e.target.value });
  });

  // Theme
  $('#sp-pref-theme').addEventListener('change', (e) => {
    const val = e.target.value;
    chrome.storage.local.set({ spTheme: val, theme: val }); // sync both keys
    applyTheme(val);
  });

  // Open full options page
  $('#sp-open-options').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    $('#sp-settings-dropdown').classList.add('hidden');
  });
}

function applyTheme(theme) {
  window.IbidTheme?.apply(theme); // shared/theme.js: follows the system setting while open
}

// ---------------------------------------------------------------------------
// Manual entry
// ---------------------------------------------------------------------------

function initManualEntry() {
  $('#btn-add-manual').addEventListener('click', () => {
    const form = $('#manual-entry-form');
    const opening = form.classList.contains('hidden');
    form.classList.toggle('hidden');
    const btn = $('#btn-add-manual');
    if (opening) {
      btn.setAttribute('class', 'p-1 rounded border border-saffron-300 dark:border-saffron-700 bg-saffron-100 dark:bg-saffron-900/30 text-saffron-700 dark:text-saffron-400 transition-colors shrink-0');
    } else {
      btn.setAttribute('class', 'p-1 rounded border border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400 hover:text-saffron-600 hover:border-saffron-400 transition-colors shrink-0');
    }
  });

  $('#btn-cancel-manual').addEventListener('click', () => {
    $('#manual-entry-form').classList.add('hidden');
    $('#btn-add-manual').setAttribute('class', 'p-1 rounded border border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400 hover:text-saffron-600 hover:border-saffron-400 transition-colors shrink-0');
    clearManualForm();
  });

  // Enhance from DOI
  $('#btn-enhance-manual').addEventListener('click', async () => {
    const doiOrUrl = $('#manual-doi').value.trim();
    if (!doiOrUrl) return;
    $('#btn-enhance-manual').textContent = '...';
    try {
      const res = await chrome.runtime.sendMessage({ action: 'resolve', identifier: doiOrUrl });
      if (res?.resolved) {
        const r = res.resolved;
        if (r.title && !$('#manual-title').value) $('#manual-title').value = r.title;
        if (r.author?.length && !$('#manual-authors').value) {
          manualAuthors = r.author;
          $('#manual-authors').value = IbidUtils.authorsToText(r.author);
        }
        if (r.issued?.['date-parts']?.[0]?.[0] && !$('#manual-year').value) {
          $('#manual-year').value = r.issued['date-parts'][0][0];
        }
        if (r['container-title'] && !$('#manual-container').value) {
          $('#manual-container').value = r['container-title'];
        }
        if (r.volume && !$('#manual-volume').value) $('#manual-volume').value = r.volume;
        if (r.issue && !$('#manual-issue').value) $('#manual-issue').value = r.issue;
        if (r.page && !$('#manual-pages').value) $('#manual-pages').value = r.page;
        if (r.publisher && !$('#manual-publisher').value) $('#manual-publisher').value = r.publisher;
        const type = IbidUtils.normalizeType(r.type);
        if (type && $('#manual-type').querySelector(`option[value="${CSS.escape(type)}"]`)) $('#manual-type').value = type;
        if (!$('#manual-doi').value.trim() && r.DOI) $('#manual-doi').value = r.DOI;
        manualResolved = r;
      }
    } catch {}
    $('#btn-enhance-manual').textContent = 'Enhance';
  });

  // Save
  $('#btn-save-manual').addEventListener('click', async () => {
    const title = $('#manual-title').value.trim();
    if (!title) { $('#manual-title').focus(); return; }

    const item = {
      id: crypto.randomUUID(),
      type: $('#manual-type').value,
      title,
      'container-title': $('#manual-container').value.trim() || undefined,
      volume: $('#manual-volume').value.trim() || undefined,
      issue: $('#manual-issue').value.trim() || undefined,
      page: $('#manual-pages').value.trim() || undefined,
      publisher: $('#manual-publisher').value.trim() || undefined,
      _dateAdded: new Date().toISOString(),
      _projectIds: [manualEntryProject()],
    };

    // Parse authors
    const authorsStr = $('#manual-authors').value.trim();
    if (authorsStr) {
      item.author = IbidUtils.parseAuthorsText(authorsStr, manualAuthors);
    }

    // Parse year. A lookup's full date is kept when its year is the one in the field
    const year = $('#manual-year').value.trim();
    if (year) {
      const y = parseInt(year, 10);
      const found = manualResolved?.issued?.['date-parts']?.[0];
      if (!isNaN(y)) item.issued = { 'date-parts': [Array.isArray(found) && found[0] === y ? found : [y]] };
    }

    // Details the lookup found that the form has no field for (editors, ISSN, edition, …)
    if (manualResolved) {
      for (const [key, value] of Object.entries(IbidUtils.pickExtras(manualResolved))) {
        if (item[key] === undefined) item[key] = value;
      }
    }

    // DOI, ISBN, PMID or URL
    const identifier = IbidUtils.classifyIdentifier($('#manual-doi').value);
    if (identifier.kind === 'doi') item.DOI = identifier.value;
    else if (identifier.kind === 'isbn') item.ISBN = identifier.value;
    else if (identifier.kind === 'pmid') item.PMID = identifier.value;
    else if (identifier.kind === 'arxiv') item.URL = identifier.url;
    else if (identifier.value) item.URL = identifier.value; // a web address, or text kept as typed

    // Save
    await changeLibrary((list) => [...list, item]);

    // Done
    $('#manual-entry-form').classList.add('hidden');
    $('#btn-add-manual').setAttribute('class', 'p-1 rounded border border-zinc-200 dark:border-zinc-700 text-zinc-500 dark:text-zinc-400 hover:text-saffron-600 hover:border-saffron-400 transition-colors shrink-0');
    clearManualForm();
  });
}

async function checkBulkImport() {
  const { ibid_bulk_import } = await chrome.storage.session.get(['ibid_bulk_import']);
  if (!ibid_bulk_import) return;
  // Check if still loading
  try {
    const parsed = JSON.parse(ibid_bulk_import);
    if (parsed._loading) {
      const stale = !parsed.startedAt || Date.now() - parsed.startedAt > 10 * 60 * 1000;
      if (!stale) {
        _showBulkLoading(parsed.count);
        return; // storage listener will pick up the real data
      }
      // The lookup never finished. Offer anything that was waiting, and stop the spinner.
      await chrome.storage.session.remove(['ibid_bulk_import']);
      if (parsed.pending?.length) await _processBulkImport(JSON.stringify(parsed.pending, null, 2));
      return;
    }
  } catch {}
  await chrome.storage.session.remove(['ibid_bulk_import']);
  await _processBulkImport(ibid_bulk_import);
}

function _showBulkLoading(count) {
  _bulkLoadingShown = true;
  // Switch to import tab
  for (const b of $$('.tab-btn')) b.classList.remove('active','bg-saffron-100','dark:bg-saffron-900/30','text-saffron-700','dark:text-saffron-400');
  $('[data-tab="import"]')?.classList.add('active','bg-saffron-100','dark:bg-saffron-900/30','text-saffron-700','dark:text-saffron-400');
  for (const tc of $$('.tab-content')) tc.classList.add('hidden');
  $('#tab-import')?.classList.remove('hidden');
  const searchBar = $('#search')?.closest('.border-b');
  if (searchBar) searchBar.classList.add('hidden');
  showImportStatus('info', `Resolving ${count} DOI(s) via CrossRef... Please wait.`);
}

async function _processBulkImport(ibid_bulk_import) {
  try {

    // Switch to import tab
    for (const b of $$('.tab-btn')) b.classList.remove('active','bg-saffron-100','dark:bg-saffron-900/30','text-saffron-700','dark:text-saffron-400');
    const importBtn = $('[data-tab="import"]');
    importBtn?.classList.add('active','bg-saffron-100','dark:bg-saffron-900/30','text-saffron-700','dark:text-saffron-400');
    for (const tc of $$('.tab-content')) tc.classList.add('hidden');
    $('#tab-import')?.classList.remove('hidden');
    const searchBar = $('#search')?.closest('.border-b');
    if (searchBar) searchBar.classList.add('hidden');

    // Prefill textarea and auto-parse
    $('#import-text').value = ibid_bulk_import;
    // Detect format — if it starts with [ it's CSL-JSON (resolved DOIs)
    const format = ibid_bulk_import.trimStart().startsWith('[') ? 'json' : 'auto';
    await parseAndPreview(ibid_bulk_import, format);
  } catch {}
}

function clearManualForm() {
  manualResolved = null;
  manualAuthors = [];
  $('#manual-title').value = '';
  $('#manual-authors').value = '';
  $('#manual-year').value = '';
  $('#manual-container').value = '';
  $('#manual-doi').value = '';
  $('#manual-volume').value = '';
  $('#manual-issue').value = '';
  $('#manual-pages').value = '';
  $('#manual-publisher').value = '';
  $('#manual-type').value = 'article-journal';
}
