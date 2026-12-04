// Content script (isolated world). Relays messages between page-hook.js, which
// runs in the page and cannot reach the extension, and the background worker.
// In a separate-account tab it also shows the account name in the tab title,
// e.g. "🔵 [Work] Inbox".
(() => {
  const TAG = '__multisession';
  const isTop = window.top === window;

  // ---------- Tab title ----------

  let label = null;   // account name, or null for a normal tab
  let emoji = '';     // colour label emoji
  let applied = '';   // prefix we currently put on the title
  let watchedTitle = null;
  const titleObserver = new MutationObserver(applyTitle);
  const headObserver = new MutationObserver(watchTitle);

  function applyTitle() {
    if (!isTop) return;
    const current = document.title;
    const base = applied && current.startsWith(applied) ? current.slice(applied.length) : current;
    applied = label ? `${emoji ? emoji + ' ' : ''}[${label}] ` : '';
    const wanted = applied + base;
    if (current !== wanted) document.title = wanted;
  }

  // Follow the <title> element, including when the page replaces it.
  function watchTitle() {
    const t = document.querySelector('title');
    if (t && t !== watchedTitle) {
      watchedTitle = t;
      titleObserver.disconnect();
      titleObserver.observe(t, { childList: true, characterData: true, subtree: true });
    }
    applyTitle();
  }

  function setLabel(name, colorEmoji) {
    if (!isTop) return;
    label = name || null;
    emoji = colorEmoji || '';
    if (label && document.head) headObserver.observe(document.head, { childList: true });
    watchTitle();
  }

  document.addEventListener('DOMContentLoaded', () => {
    if (isTop && label && document.head) headObserver.observe(document.head, { childList: true });
    watchTitle();
  });

  // ---------- Relay ----------

  const post = (state) => {
    window.postMessage({ tag: TAG, dir: 'toPage', kind: 'state', state }, '*');
    setLabel(state && state.name, state && state.emoji);
  };

  // Ask whether this tab uses a separate account (null = normal tab).
  chrome.runtime.sendMessage({ type: 'hookHello' }, (res) => {
    if (chrome.runtime.lastError) return;
    if (res && res.ok) post(res.result || null);
  });

  chrome.runtime.onMessage.addListener((m) => {
    if (m && m.type === 'ms-state') post(m.state);
  });

  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.tag !== TAG || d.dir !== 'toExt') return;
    if (d.kind === 'setCookie' && typeof d.header === 'string') {
      chrome.runtime.sendMessage({ type: 'pageSetCookie', header: d.header.slice(0, 8192) }, () => {
        void chrome.runtime.lastError;
      });
    }
  });
})();
