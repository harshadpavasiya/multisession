// Right-click menu: "Open link in new tab as… <account>" and "Open this page in new tab as… <account>".
// Chrome can't build a menu on the fly when it opens, so the items always list the
// accounts of the site in the active tab, and the link menu only appears on links to
// that same site (or site group). The menu is rebuilt when the active tab or the saved
// accounts change.
// Loaded by background.js via importScripts; uses its helpers.

const MENU_MAX_ACCOUNTS = 20;
let menuSiteKey = null;
let menuChain = Promise.resolve();
let menuTimer = null;

function sitePatterns(domains) {
  return domains.flatMap((d) => [`*://${d}/*`, `*://*.${d}/*`]);
}

function scheduleMenuRebuild() {
  clearTimeout(menuTimer);
  menuTimer = setTimeout(() => {
    menuChain = menuChain.then(rebuildMenus).catch((e) => console.warn('MultiSession: menu rebuild failed', e));
  }, 150);
}

async function rebuildMenus() {
  await chrome.contextMenus.removeAll();
  menuSiteKey = null;

  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const site = await siteForTab(tab);
  if (!site) return;
  await isoReady;
  const data = await loadSite(site.key);
  menuSiteKey = site.key;
  const patterns = sitePatterns(site.domains);
  const accounts = data.sessions.slice(0, MENU_MAX_ACCOUNTS);

  const parents = [
    { kind: 'link', title: 'Open link in new tab as', contexts: ['link'], targetUrlPatterns: patterns },
    { kind: 'page', title: 'Open this page in new tab as', contexts: ['page'], documentUrlPatterns: patterns }
  ];

  for (const p of parents) {
    const parentId = `ms|${p.kind}`;
    const base = { contexts: p.contexts };
    if (p.targetUrlPatterns) base.targetUrlPatterns = p.targetUrlPatterns;
    if (p.documentUrlPatterns) base.documentUrlPatterns = p.documentUrlPatterns;

    chrome.contextMenus.create({ id: parentId, title: p.title, ...base });
    for (const s of accounts) {
      const isNormal = s.id === data.activeId;
      const label = msColor(s.color);
      const name = label ? `${label.emoji} ${s.name}` : s.name;
      chrome.contextMenus.create({
        id: `ms|${p.kind}|${isNormal ? 'normal' : 'sep'}|${s.id}`,
        parentId,
        title: isNormal ? `${name} (normal tabs)` : `${name} (separate tab)`,
        ...base
      });
    }
    if (accounts.length) {
      chrome.contextMenus.create({ id: `ms|${p.kind}|line`, parentId, type: 'separator', ...base });
    }
    chrome.contextMenus.create({ id: `ms|${p.kind}|new|`, parentId, title: 'New account (separate tab)', ...base });
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const [prefix, kind, action, sid] = String(info.menuItemId).split('|');
  if (prefix !== 'ms' || !tab) return;
  const url = kind === 'link' ? info.linkUrl : (info.pageUrl || tab.url);
  if (!url) return;

  exclusive(async () => {
    const site = await resolveSite(url);
    // The menu may be out of date if the tab changed since it was built.
    if (!site || site.key !== menuSiteKey) { scheduleMenuRebuild(); return; }
    if (action === 'normal') {
      // The normal tabs' account is Chrome's shared login, so a plain new tab is enough.
      await chrome.tabs.create({ url, index: tab.index + 1, windowId: tab.windowId });
    } else if (action === 'sep') {
      await openInNewTab(tab.id, sid, url);
    } else if (action === 'new') {
      await openInNewTab(tab.id, null, url);
    }
  }).catch((e) => console.warn('MultiSession: menu action failed', e.message));
});

chrome.runtime.onInstalled.addListener(scheduleMenuRebuild);
chrome.runtime.onStartup.addListener(scheduleMenuRebuild);
chrome.tabs.onActivated.addListener(scheduleMenuRebuild);
chrome.windows.onFocusChanged.addListener(scheduleMenuRebuild);
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (tab.active && (info.url || info.status === 'complete')) scheduleMenuRebuild();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && Object.keys(changes).some((k) => k.startsWith('site:') || k === 'siteGroups')) {
    scheduleMenuRebuild();
  }
});
