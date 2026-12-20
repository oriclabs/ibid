// Ibid — Options Page Script

const $ = (sel) => document.querySelector(sel);

document.addEventListener('DOMContentLoaded', () => {
  loadSettings();

  // Save on change
  $('#opt-style').addEventListener('change', () => {
    chrome.storage.local.set({ defaultStyle: $('#opt-style').value });
  });

  $('#opt-locale').addEventListener('change', () => {
    chrome.storage.local.set({ defaultLocale: $('#opt-locale').value });
  });


  $('#opt-autolookup').addEventListener('change', () => {
    chrome.storage.local.set({ autoLookup: $('#opt-autolookup').checked });
  });
  $('#opt-autoadd').addEventListener('change', () => {
    chrome.storage.local.set({ autoAddToProject: $('#opt-autoadd').checked });
  });

  // Scholarly API access (see IbidUtils.hasScholarlyAccess)

  function updateApiStatus(granted) {
    const btn = $('#btn-grant-api');
    const status = $('#api-status');
    btn.disabled = false;
    btn.classList.remove('opacity-50');
    btn.textContent = granted ? 'Turn off' : 'Allow access';
    btn.dataset.granted = granted ? '1' : '';
    status.textContent = granted ? 'Allowed: arXiv, doi.org, Semantic Scholar, Wikipedia' : 'Not allowed. Lookups use Crossref, OpenAlex, Open Library and NCBI only.';
    status.classList.toggle('text-emerald-700', granted);
    status.classList.toggle('dark:text-emerald-400', granted);
    status.classList.toggle('text-zinc-500', !granted);
    status.classList.toggle('dark:text-zinc-400', !granted);
  }

  IbidUtils.hasScholarlyAccess().then(updateApiStatus);

  $('#btn-grant-api').addEventListener('click', async () => {
    if ($('#btn-grant-api').dataset.granted) {
      await IbidUtils.revokeScholarlyAccess();
    } else {
      await IbidUtils.requestScholarlyAccess();
    }
    updateApiStatus(await IbidUtils.hasScholarlyAccess());
  });

  // Backup
  $('#btn-backup').addEventListener('click', async () => {
    const data = await chrome.storage.local.get(null);
    delete data.librarySnapshots; // copies kept on this device; the file has the library itself
    delete data.scholarlyAccessOptIn;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ibid-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // Restore
  $('#btn-restore').addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      let data;
      try {
        data = JSON.parse(await file.text());
      } catch {
        await ibidAlert('This file could not be read as a backup. Your library was not changed.', 'error');
        return;
      }

      const check = IbidUtils.validateBackup(data);
      if (!check.ok) {
        await ibidAlert(`${check.error} Your library was not changed.`, 'error');
        return;
      }

      // The library sections this file replaces: each is confirmed and backed up first,
      // even when the file holds only one of them (a file with just projects replaces them).
      const current = await chrome.storage.local.get(['citations', 'projects', 'tags']);
      const count = (v) => (Array.isArray(v) ? v.length : 0);
      const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
      const sections = [
        ['citations', 'saved citation', 'saved citations'],
        ['projects', 'project', 'projects'],
        ['tags', 'tag', 'tags'],
      ].filter(([key]) => key in data);
      // Projects the library will still use but the file leaves out are kept, so no citation
      // is left filed under a project that no longer exists
      const keptProjects = projectsStillUsed(data, current);
      if (sections.length) {
        const lines = sections.map(([key, one, many]) =>
          `your ${plural(count(current[key]), one, many)} will be replaced by the ${count(data[key])} in this file`);
        if (keptProjects.length) {
          lines.push(`${plural(keptProjects.length, 'project', 'projects')} not in the file (${keptProjects.map((p) => `"${p.name}"`).join(', ')}) ${keptProjects.length === 1 ? 'is' : 'are'} kept, since citations are filed in ${keptProjects.length === 1 ? 'it' : 'them'}`);
        }
        const ok = await ibidConfirm(
          'Replace your library?',
          `From this backup, ${lines.join('; ')}. A copy of your current library is kept under Automatic backups.`,
          { confirmText: 'Replace Library', danger: true }
        );
        if (!ok) return;
      }

      // Only what Ibid itself stores is restored: the library, its settings, and downloaded
      // styles under a valid style name. Automatic backups, the scholarly-access choice and a
      // kept damaged copy belong to this device, and any other key in the file is ignored.
      // (floatButton* are from 0.1.0's unused floating button; kept so old backups round-trip)
      const SETTINGS_KEYS = ['autoLookup', 'autoAddToProject', 'floatButtonEnabled', 'floatButtonPosition',
        'spCopyFormat', 'spDefaultSort', 'spTheme', 'lastProject'];
      const allowed = new Set([...IbidUtils.BACKUP_KEYS, ...SETTINGS_KEYS]);
      const restore = {};
      for (const [key, value] of Object.entries(data)) {
        if (allowed.has(key)) restore[key] = value;
        else if (/^csl_cache_[a-z0-9._-]+$/i.test(key) && typeof value === 'string') restore[key] = value;
      }
      if ('defaultStyle' in restore && !(typeof restore.defaultStyle === 'string' && /^[a-z0-9._-]+$/i.test(restore.defaultStyle))) delete restore.defaultStyle;
      try {
        await IbidUtils.withLibraryLock(async () => {
          if (sections.length && !(await IbidUtils.takeSnapshot('Before restoring a backup file'))) {
            throw new Error('a backup of your current library could not be saved first');
          }
          // Read again under the lock: the library may have changed while the dialog was open
          const latest = await chrome.storage.local.get(['citations', 'projects']);
          const keep = projectsStillUsed(data, latest);
          if (keep.length) restore.projects = [...(Array.isArray(restore.projects) ? restore.projects : []), ...keep];
          await chrome.storage.local.set(restore);
        });
      } catch (err) {
        await ibidAlert(`The backup could not be restored: ${err.message || err}. Your library was not changed.`, 'error');
        return;
      }
      loadSettings();
      renderSnapshots();
      await ibidAlert('Library restored successfully.', 'success');
    });
    input.click();
  });

  // Automatic backups
  $('#snapshot-list').addEventListener('click', async (e) => {
    const btn = e.target instanceof Element ? e.target.closest('.btn-restore-snapshot') : null;
    if (!btn) return;
    const ok = await ibidConfirm(
      'Put back this backup?',
      'Your library, projects and tags will be replaced by this copy. A copy of your current library is kept first, so you can switch back.',
      { confirmText: 'Put Back', danger: true }
    );
    if (!ok) return;
    try {
      await IbidUtils.restoreSnapshot(btn.dataset.at);
    } catch (err) {
      await ibidAlert(`${err.message || err} Your library was not changed.`, 'error');
      return;
    }
    renderSnapshots();
    await ibidAlert('Library put back.', 'success');
  });
  renderSnapshots();
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.librarySnapshots) renderSnapshots();
  });

  // Clear: a copy of the library is kept under Automatic backups, so this can be undone
  $('#btn-clear').addEventListener('click', async () => {
    const ok = await ibidConfirm(
      'Clear all data?',
      'This deletes your citations, projects, tags and settings. A copy of your library is kept under Automatic backups, where you can put it back.',
      { confirmText: 'Clear all data', danger: true }
    );
    if (!ok) return;
    try {
      await IbidUtils.withLibraryLock(async () => {
        if (!(await IbidUtils.takeSnapshot('Before clearing all data'))) {
          throw new Error('A backup of your library could not be saved first, so nothing was cleared.');
        }
        // The library becomes an empty list before anything else goes (a missing one would be
        // restored from the backups), and the backups themselves are never removed here.
        await chrome.storage.local.set({ citations: [] });
        const all = await chrome.storage.local.get(null);
        const drop = Object.keys(all).filter((key) => key !== 'citations' && key !== 'librarySnapshots');
        if (drop.length) await chrome.storage.local.remove(drop);
      });
    } catch (err) {
      await ibidAlert(err.message || String(err), 'error');
      return;
    }
    await loadSettings();
    await renderSnapshots();
    await ibidAlert('All data cleared. A copy of your library is under Automatic backups.', 'success');
  });

  // Delete the automatic backups, for a device with nothing left on it
  $('#btn-delete-snapshots').addEventListener('click', async () => {
    const ok = await ibidConfirm(
      'Delete all automatic backups?',
      'The copies kept before big changes are deleted for good. Your library itself is not changed.',
      { confirmText: 'Delete backups', danger: true }
    );
    if (!ok) return;
    await IbidUtils.withLibraryLock(() => chrome.storage.local.set({ librarySnapshots: [] }));
    await renderSnapshots();
  });

  // Theme
  $('#opt-theme').addEventListener('change', () => {
    const theme = $('#opt-theme').value;
    chrome.storage.local.set({ theme, spTheme: theme }); // the side panel's own older key too
    window.IbidTheme?.apply(theme);
  });

  // Shortcuts: the browser's own page for changing them
  $('#btn-shortcuts').addEventListener('click', async () => {
    const hint = $('#shortcuts-hint');
    try {
      if (chrome.commands?.openShortcutSettings) { await chrome.commands.openShortcutSettings(); return; }
      const edge = navigator.userAgent.includes('Edg/');
      await chrome.tabs.create({ url: edge ? 'edge://extensions/shortcuts' : 'chrome://extensions/shortcuts' });
    } catch {
      hint.textContent = 'Open your browser\'s extensions page and choose Keyboard shortcuts (in Firefox: Add-ons, the gear menu, Manage Extension Shortcuts).';
      hint.classList.remove('hidden');
    }
  });

  // Version and engine status
  chrome.runtime.sendMessage({ action: 'getVersion' }, (res) => {
    if (res?.version) {
      $('#version').textContent = `Citation Manager v${res.version}`;
      const vEl = $('#about-version');
      if (vEl) vEl.textContent = `v${res.version}`;
    }

    const dot = $('#about-engine-dot');
    const text = $('#about-engine-text');
    const parsers = $('#about-parsers');

    if (dot && text) {
      if (res?.wasmReady) {
        dot.className = 'w-2 h-2 rounded-full bg-emerald-400';
        text.textContent = 'Rust/WASM active';
        text.className = 'text-emerald-700 dark:text-emerald-400 font-medium';
        if (parsers) parsers.textContent = 'Rust/WASM (7 formats)';
      } else if (res?.wasmError) {
        dot.className = 'w-2 h-2 rounded-full bg-red-400';
        text.textContent = 'WASM failed — JavaScript fallback';
        text.className = 'text-red-600 dark:text-red-400';
        if (parsers) parsers.textContent = 'JavaScript fallback (3 formats)';
      } else {
        dot.className = 'w-2 h-2 rounded-full bg-amber-400';
        text.textContent = 'Loading...';
        text.className = 'text-amber-600 dark:text-amber-400';
        if (parsers) parsers.textContent = 'Loading...';
      }
    }
  });

  // Storage usage
  // Firefox has no getBytesInUse for local storage: estimate from the stored data's size
  const bytesInUse = chrome.storage.local.getBytesInUse
    ? (done) => chrome.storage.local.getBytesInUse(null, done)
    : (done) => chrome.storage.local.get(null).then((all) => done(new Blob([JSON.stringify(all)]).size));
  bytesInUse((bytes) => {
    const el = $('#about-storage');
    if (el) {
      if (bytes < 1024) el.textContent = `${bytes} B`;
      else if (bytes < 1048576) el.textContent = `${(bytes / 1024).toFixed(1)} KB`;
      else el.textContent = `${(bytes / 1048576).toFixed(1)} MB`;
    }
  });
});

/**
 * Current projects that citations will still be filed in after restoring `data`, but that
 * `data` itself doesn't list. Only matters when the file replaces the projects.
 */
function projectsStillUsed(data, current) {
  if (!('projects' in data)) return [];
  const citations = 'citations' in data ? data.citations : current.citations;
  const restored = new Set((Array.isArray(data.projects) ? data.projects : []).map((p) => p?.id));
  const used = new Set();
  for (const c of Array.isArray(citations) ? citations : []) {
    if (!c || typeof c !== 'object') continue;
    for (const id of [...(Array.isArray(c._projectIds) ? c._projectIds : []), c._project]) {
      if (id && id !== 'default' && !restored.has(id)) used.add(id);
    }
  }
  return (Array.isArray(current.projects) ? current.projects : []).filter((p) => p && used.has(p.id));
}

async function loadSettings() {
  const settings = await chrome.storage.local.get([
    'defaultStyle',
    'defaultLocale',
    'autoAddToProject',
    'autoLookup',
    'theme',
    'spTheme',
  ]);

  // Every style is listed; an ID saved by an older version selects its current style
  await CitationFormatter.populateStyleSelect($('#opt-style'), settings.defaultStyle || 'apa');
  if (settings.defaultLocale) $('#opt-locale').value = settings.defaultLocale;
  $('#opt-autoadd').checked = settings.autoAddToProject ?? false;
  $('#opt-autolookup').checked = settings.autoLookup !== false; // on unless turned off
  $('#opt-theme').value = settings.theme || settings.spTheme || 'system';
}

async function renderSnapshots() {
  const list = document.querySelector('#snapshot-list');
  if (!list) return;
  const snapshots = await IbidUtils.listSnapshots();
  list.replaceChildren();
  if (snapshots.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'text-xs text-zinc-500 dark:text-zinc-400';
    empty.textContent = 'None yet.';
    list.append(empty);
    return;
  }
  for (const snap of snapshots) {
    const li = document.createElement('li');
    li.className = 'flex items-center justify-between gap-2 text-xs';
    const label = document.createElement('span');
    label.className = 'text-zinc-600 dark:text-zinc-300';
    const when = new Date(snap.at);
    const count = snap.citations.length;
    label.textContent = `${isNaN(when) ? snap.at : when.toLocaleString()} · ${snap.reason} · ${count} citation${count === 1 ? '' : 's'}`;
    const btn = document.createElement('button');
    btn.className = 'btn-restore-snapshot px-2 py-0.5 rounded border border-zinc-200 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 shrink-0';
    btn.dataset.at = snap.at;
    btn.textContent = 'Put back';
    li.append(label, btn);
    list.append(li);
  }
}
