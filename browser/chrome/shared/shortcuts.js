// Shows the user's own keyboard shortcuts in [data-shortcut="<command>"] elements.
// Shortcuts can be changed by the user, and installs from before 0.2.0 keep their old ones,
// so the page asks the browser instead of printing the defaults.
(function () {
  const commands = globalThis.chrome?.commands;
  if (!commands?.getAll) return;
  const builtIn = { 'open-side-panel': ['_execute_sidebar_action', '_execute_side_panel'] };
  commands.getAll().then((list) => {
    const keys = Object.fromEntries(list.map((c) => [c.name, c.shortcut]));
    for (const el of document.querySelectorAll('[data-shortcut]')) {
      const name = el.dataset.shortcut;
      const shortcut = [name, ...(builtIn[name] || [])].map((n) => keys[n]).find(Boolean);
      el.textContent = shortcut || 'not set';
      if (!shortcut) el.title = 'Set a shortcut on your browser\'s extension shortcuts page';
    }
  }).catch(() => {});
})();
