// Ibid — applies the saved theme on pages that don't manage it themselves.
(function () {
  const apply = (theme) => {
    const dark = theme === 'dark'
      || (theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('dark', dark);
  };
  chrome.storage.local.get(['theme']).then(({ theme }) => apply(theme || 'system')).catch(() => {});
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.theme) apply(changes.theme.newValue || 'system');
  });
})();
