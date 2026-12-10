// Ibid — applies the light or dark theme on every page. Loaded in <head>, so the page is
// painted in the right theme from the start: the last theme used is kept in localStorage,
// which can be read straight away, and then checked against the saved setting.
(function () {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  let current = 'system';

  function apply(theme) {
    current = theme === 'dark' || theme === 'light' ? theme : 'system';
    const dark = current === 'dark' || (current === 'system' && media.matches);
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem('ibid-theme', current); } catch { /* storage blocked */ }
  }

  try { apply(localStorage.getItem('ibid-theme') || 'system'); } catch { apply('system'); }

  // "System" follows the computer's setting while the page is open
  media.addEventListener?.('change', () => { if (current === 'system') apply('system'); });

  if (globalThis.chrome?.storage?.local) {
    // `theme` is the setting; older side panels saved their own `spTheme`, used if `theme` is missing
    chrome.storage.local.get(['theme', 'spTheme'])
      .then(({ theme, spTheme }) => apply(theme || spTheme || 'system')).catch(() => {});
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.theme) apply(changes.theme.newValue || 'system');
    });
  }

  window.IbidTheme = { apply, get: () => current };
})();
