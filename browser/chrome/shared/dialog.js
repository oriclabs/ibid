// Ibid — Custom dialog system (replaces native confirm/alert)
// Usage:
//   const ok = await ibidConfirm('Delete 3 citations?', 'This cannot be undone.', { confirmText: 'Delete', danger: true });
//   await ibidAlert('Imported 5 citations!', 'success');
//
// Dialogs follow the page's light or dark theme, keep keyboard focus inside while open, and
// put it back where it was when they close. A dangerous confirm starts on Cancel, so pressing
// Enter can't delete anything by accident.

let dialogContainer = null;

function ensureContainer() {
  if (dialogContainer) return;
  dialogContainer = document.createElement('div');
  dialogContainer.id = 'ibid-dialog-container';
  document.body.appendChild(dialogContainer);
}

const isDark = () => document.documentElement.classList.contains('dark');

function palette() {
  return isDark()
    ? { panel: '#27272a', title: '#fafafa', detail: '#d4d4d8', cancelBg: '#27272a', cancelText: '#e4e4e7', cancelBorder: '#71717a', shade: 'rgba(0,0,0,0.6)' }
    : { panel: '#ffffff', title: '#18181b', detail: '#52525b', cancelBg: '#ffffff', cancelText: '#3f3f46', cancelBorder: '#a1a1aa', shade: 'rgba(0,0,0,0.3)' };
}

let dialogCount = 0;

/**
 * Show a dialog built by `render(ids, colours)`. Handles focus, Tab, Escape and cleanup.
 * `onKey(e, close)` may handle extra keys. Resolves with whatever `close` is called with.
 */
function openDialog({ render, initialFocus, escapeValue, onKey }) {
  ensureContainer();
  return new Promise((resolve) => {
    const n = ++dialogCount;
    const ids = { title: `ibid-dlg-title-${n}`, detail: `ibid-dlg-detail-${n}` };
    const c = palette();
    const previous = document.activeElement;

    const overlay = document.createElement('div');
    overlay.className = 'ibid-dialog-overlay';
    overlay.style.cssText = `position:fixed;inset:0;background:${c.shade};z-index:99999;display:flex;align-items:center;justify-content:center;animation:ibidFadeIn 0.1s ease;`;
    overlay.innerHTML = render(ids, c);
    const box = overlay.firstElementChild;
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', ids.title);
    if (box.querySelector(`#${ids.detail}`)) box.setAttribute('aria-describedby', ids.detail);

    let done = false;
    const close = (value) => {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', keydown, true);
      overlay.style.opacity = '0';
      setTimeout(() => overlay.remove(), 100);
      if (previous && typeof previous.focus === 'function' && document.contains(previous)) previous.focus();
      resolve(value);
    };

    const keydown = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(escapeValue); return; }
      if (e.key === 'Tab') {
        // Keep focus inside the dialog
        const buttons = [...box.querySelectorAll('input, button')];
        const i = buttons.indexOf(document.activeElement);
        const next = e.shiftKey ? (i <= 0 ? buttons.length - 1 : i - 1) : (i === buttons.length - 1 ? 0 : i + 1);
        e.preventDefault();
        buttons[next].focus();
        return;
      }
      onKey?.(e, close);
    };
    document.addEventListener('keydown', keydown, true);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(escapeValue); });

    dialogContainer.appendChild(overlay);
    for (const btn of box.querySelectorAll('button[data-value]')) {
      btn.addEventListener('click', () => close(JSON.parse(btn.dataset.value)));
    }
    const input = box.querySelector('#ibid-dlg-input');
    if (input) box.querySelector('#ibid-dlg-confirm')?.addEventListener('click', () => close(input.value));
    box.querySelector(initialFocus)?.focus();
  });
}

const BOX = (c, extra = '') => `background:${c.panel};border-radius:12px;padding:20px;max-width:320px;width:90%;box-shadow:0 20px 40px rgba(0,0,0,0.25);font-family:Inter,system-ui,sans-serif;animation:ibidScaleIn 0.15s ease;${extra}`;
const BUTTON = 'padding:6px 16px;border-radius:6px;font-size:12px;cursor:pointer;';

// ---------------------------------------------------------------------------
// Modals and menus the pages show by removing the `hidden` class. These watch the class, so
// every way a page opens or closes them gets the same behaviour.
// ---------------------------------------------------------------------------

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const visibleIn = (el) => [...el.querySelectorAll(FOCUSABLE)].filter((n) => n.offsetParent !== null || n === document.activeElement);
const isOpen = (el) => !el.classList.contains('hidden');

/**
 * A modal: when shown, focus moves into it and Tab stays inside; Escape closes it; when it
 * closes, focus goes back to where it was. `close` defaults to adding `hidden`.
 * `box` is the visible panel inside a full-screen backdrop (defaults to its first child).
 */
window.ibidManageModal = function (el, { label, close, box } = {}) {
  if (!el || el._ibidModal) return;
  el._ibidModal = true;
  const panel = box || el.firstElementChild || el;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  if (label) panel.setAttribute('aria-label', label);
  const doClose = close || (() => el.classList.add('hidden'));
  let previous = null;

  const keydown = (e) => {
    if (!isOpen(el)) return;
    if (document.querySelector('.ibid-dialog-overlay')) return; // a confirm on top handles its own keys
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); doClose(); return; }
    if (e.key !== 'Tab') return;
    const items = visibleIn(panel);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    if (!panel.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  const sync = () => {
    if (isOpen(el)) {
      if (previous) return;
      previous = document.activeElement;
      document.addEventListener('keydown', keydown, true);
      // After the page's own code has filled the panel and chosen a field to focus
      setTimeout(() => {
        if (isOpen(el) && !panel.contains(document.activeElement)) {
          const items = visibleIn(panel);
          (items.find((n) => /^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName)) || items[0] || panel)?.focus?.();
        }
      }, 0);
    } else if (previous) {
      document.removeEventListener('keydown', keydown, true);
      const back = previous;
      previous = null;
      if (back && document.contains(back) && typeof back.focus === 'function') back.focus();
    }
  };
  if (!panel.hasAttribute('tabindex')) panel.setAttribute('tabindex', '-1');
  new MutationObserver(sync).observe(el, { attributes: true, attributeFilter: ['class'] });
  sync();
};

/**
 * A menu opened by a button: the button says whether it is open (aria-expanded), Escape
 * closes it and puts focus back on the button, and Up/Down move between its items.
 */
window.ibidManageMenu = function (button, menu, { close } = {}) {
  if (!button || !menu || menu._ibidMenu) return;
  menu._ibidMenu = true;
  button.setAttribute('aria-haspopup', 'true');
  if (menu.id) button.setAttribute('aria-controls', menu.id);
  const doClose = close || (() => menu.classList.add('hidden'));
  const sync = () => button.setAttribute('aria-expanded', String(isOpen(menu)));
  new MutationObserver(sync).observe(menu, { attributes: true, attributeFilter: ['class'] });
  sync();
  document.addEventListener('keydown', (e) => {
    if (!isOpen(menu)) return;
    if (document.querySelector('.ibid-dialog-overlay')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      doClose();
      button.focus();
      return;
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && (menu.contains(document.activeElement) || document.activeElement === button)) {
      // Lists and fields inside the menu keep their own arrow keys
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
      const items = visibleIn(menu);
      if (!items.length) return;
      e.preventDefault();
      const i = items.indexOf(document.activeElement);
      const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i <= 0 ? items.length - 1 : i - 1);
      items[next].focus();
    }
  }, true);
};

/**
 * Custom confirm dialog — returns Promise<boolean>
 * @param {string} title - Main message
 * @param {string} [detail] - Secondary detail text
 * @param {object} [opts] - { confirmText, cancelText, danger }
 */
window.ibidConfirm = function (title, detail, opts = {}) {
  const esc = window.IbidUtils.escapeHtml;
  const danger = !!opts.danger;
  return openDialog({
    escapeValue: false,
    // A dangerous action is never one keypress away
    initialFocus: danger ? '#ibid-dlg-cancel' : '#ibid-dlg-confirm',
    render: (ids, c) => `
      <div style="${BOX(c)}">
        <p id="${ids.title}" style="font-size:14px;font-weight:600;color:${c.title};margin:0 0 ${detail ? '6px' : '16px'};">${esc(title)}</p>
        ${detail ? `<p id="${ids.detail}" style="font-size:12px;color:${c.detail};margin:0 0 16px;line-height:1.5;">${esc(detail)}</p>` : ''}
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button id="ibid-dlg-cancel" type="button" data-value="false" style="${BUTTON}border:1px solid ${c.cancelBorder};background:${c.cancelBg};font-weight:500;color:${c.cancelText};">${esc(opts.cancelText || 'Cancel')}</button>
          <button id="ibid-dlg-confirm" type="button" data-value="true" style="${BUTTON}border:none;font-weight:600;${danger ? 'background:#dc2626;color:#ffffff;' : 'background:#f49707;color:#18181b;'}">${esc(opts.confirmText || 'Confirm')}</button>
        </div>
      </div>`,
  });
};

/**
 * Ask for a line of text — returns Promise<string|null> (null when cancelled)
 * @param {object} [opts] - { value, confirmText, maxLength }
 */
window.ibidPrompt = function (title, detail, opts = {}) {
  const esc = window.IbidUtils.escapeHtml;
  return openDialog({
    escapeValue: null,
    initialFocus: '#ibid-dlg-input',
    onKey: (e, close) => {
      if (e.key === 'Enter' && e.target?.id === 'ibid-dlg-input') {
        e.preventDefault();
        close(e.target.value);
      }
    },
    render: (ids, c) => `
      <div style="${BOX(c)}">
        <p id="${ids.title}" style="font-size:14px;font-weight:600;color:${c.title};margin:0 0 ${detail ? '6px' : '12px'};">${esc(title)}</p>
        ${detail ? `<p id="${ids.detail}" style="font-size:12px;color:${c.detail};margin:0 0 12px;line-height:1.5;">${esc(detail)}</p>` : ''}
        <input id="ibid-dlg-input" type="text" maxlength="${Number(opts.maxLength) || 100}" value="${esc(opts.value || '')}" aria-labelledby="${ids.title}"
          style="width:100%;box-sizing:border-box;padding:6px 8px;margin:0 0 16px;border-radius:6px;font-size:13px;border:1px solid ${c.cancelBorder};background:${c.cancelBg};color:${c.title};">
        <div style="display:flex;gap:8px;justify-content:flex-end;">
          <button id="ibid-dlg-cancel" type="button" data-value="null" style="${BUTTON}border:1px solid ${c.cancelBorder};background:${c.cancelBg};font-weight:500;color:${c.cancelText};">Cancel</button>
          <button id="ibid-dlg-confirm" type="button" style="${BUTTON}border:none;font-weight:600;background:#f49707;color:#18181b;">${esc(opts.confirmText || 'Save')}</button>
        </div>
      </div>`,
  }).then((v) => (typeof v === 'string' ? v : null));
};

/**
 * Custom alert dialog — returns Promise<void>
 * @param {string} message
 * @param {string} [type] - 'success' | 'error' | 'info' | 'warning'
 */
window.ibidAlert = function (message, type = 'info') {
  const light = {
    success: { bg: '#ecfdf5', border: '#a7f3d0', text: '#065f46', icon: '✓' },
    error: { bg: '#fef2f2', border: '#fecaca', text: '#991b1b', icon: '✕' },
    warning: { bg: '#fffbeb', border: '#fde68a', text: '#92400e', icon: '!' },
    info: { bg: '#eff6ff', border: '#bfdbfe', text: '#1e40af', icon: 'i' },
  };
  const dark = {
    success: { bg: '#064e3b', border: '#047857', text: '#a7f3d0', icon: '✓' },
    error: { bg: '#7f1d1d', border: '#b91c1c', text: '#fecaca', icon: '✕' },
    warning: { bg: '#78350f', border: '#b45309', text: '#fde68a', icon: '!' },
    info: { bg: '#1e3a8a', border: '#1d4ed8', text: '#bfdbfe', icon: 'i' },
  };
  return openDialog({
    escapeValue: undefined,
    initialFocus: '#ibid-dlg-ok',
    render: (ids, c) => {
      const t = (isDark() ? dark : light)[type] || (isDark() ? dark : light).info;
      return `
      <div style="${BOX(c, 'text-align:center;')}">
        <div aria-hidden="true" style="width:36px;height:36px;border-radius:50%;background:${t.bg};border:1px solid ${t.border};color:${t.text};display:flex;align-items:center;justify-content:center;margin:0 auto 12px;font-weight:700;font-size:16px;">${t.icon}</div>
        <p id="${ids.title}" style="font-size:13px;color:${c.title};margin:0 0 16px;line-height:1.5;">${window.IbidUtils.escapeHtml(message)}</p>
        <button id="ibid-dlg-ok" type="button" data-value="null" style="${BUTTON}padding:6px 24px;border:none;background:#f49707;color:#18181b;font-weight:600;">OK</button>
      </div>`;
    },
  }).then(() => undefined);
};

// Add animation styles
const style = document.createElement('style');
style.textContent = `
  @keyframes ibidFadeIn { from { opacity: 0; } to { opacity: 1; } }
  @keyframes ibidScaleIn { from { transform: scale(0.95); opacity: 0; } to { transform: scale(1); opacity: 1; } }
  @media (prefers-reduced-motion: reduce) { .ibid-dialog-overlay, .ibid-dialog-overlay > div { animation: none !important; } }
`;
document.head.appendChild(style);
