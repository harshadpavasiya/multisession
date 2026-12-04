// Separate account per tab.
// A "separate" tab is tied to one saved session. For that tab only:
//  - declarativeNetRequest session rules (one per domain of the site/group) replace the
//    Cookie request header with the session's cookies and strip Set-Cookie, so Chrome's
//    shared cookie jar is untouched;
//  - a webRequest listener reads Set-Cookie headers and stores them in the session;
//  - page-hook.js gives the page its own document.cookie and localStorage;
//  - bridge.js adds the account name to the tab title.
// Loaded by background.js via importScripts; uses its helpers (loadSite, saveSite, ...).

const CU = self.__msCookieUtils;

const ISO_RESOURCE_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'other'
];
const ISO_COLOR = '#16a34a';
const RULES_PER_TAB = 20; // must be >= MAX_GROUP_DOMAINS; rule ids are tabId * RULES_PER_TAB + i

const isoTabs = new Map();   // tabId -> { key, domains, sid }
const isoStores = new Map(); // sid -> { key, name, color, cookies }
const isoDirty = new Set();
let isoFlushTimer = null;

const isoReady = (async () => {
  try {
    const r = await chrome.storage.session.get('isoTabs');
    for (const [k, v] of Object.entries(r.isoTabs || {})) isoTabs.set(Number(k), v);
  } catch (e) {
    console.warn('MultiSession: could not load tab state', e);
  }
})();

const hostWithin = (host, domain) => host === domain || host.endsWith('.' + domain);
const hostInSite = (host, domains) => domains.some((d) => hostWithin(host, d));
function urlInSite(u, domains) {
  try { return hostInSite(new URL(u).hostname, domains); } catch { return false; }
}

function saveIsoTabs() {
  return chrome.storage.session.set({ isoTabs: Object.fromEntries(isoTabs) });
}

function isoTabsFor(sid) {
  return [...isoTabs].filter(([, t]) => t.sid === sid).map(([id]) => id);
}

function isoInUse(sid) {
  return isoTabsFor(sid).length > 0;
}

async function isoStore(key, sid) {
  if (!isoStores.has(sid)) {
    const data = await loadSite(key);
    const s = data.sessions.find((x) => x.id === sid);
    isoStores.set(sid, { key, name: s ? s.name : '', color: s ? s.color || null : null, cookies: s ? (s.cookies || []) : [] });
  }
  return isoStores.get(sid);
}

// What the page is allowed to see: no HttpOnly cookies.
function visibleState(sid) {
  const st = isoStores.get(sid);
  const label = st && msColor(st.color);
  return {
    sid,
    name: st ? st.name : '',
    emoji: label ? label.emoji : '',
    cookies: st ? st.cookies.filter((c) => !c.httpOnly) : []
  };
}

function broadcastIso(sid) {
  const state = visibleState(sid);
  for (const id of isoTabsFor(sid)) chrome.tabs.sendMessage(id, { type: 'ms-state', state }).catch(() => {});
}

// Called by background.js after a rename or colour change, so tab titles update.
function isoMetaChanged(sid, patch) {
  const st = isoStores.get(sid);
  if (!st) return;
  Object.assign(st, patch);
  broadcastIso(sid);
  isoTabsFor(sid).forEach((id) => updateBadge(id));
}

// ---------- Saving tab cookies back into the saved session ----------

function markIsoDirty(sid) {
  isoDirty.add(sid);
  clearTimeout(isoFlushTimer);
  isoFlushTimer = setTimeout(() => exclusive(flushIso), 800);
}

// Write changed tab cookies to chrome.storage. Call only inside exclusive().
async function flushIso() {
  clearTimeout(isoFlushTimer);
  const sids = [...isoDirty];
  isoDirty.clear();
  const byKey = new Map();
  for (const sid of sids) {
    const st = isoStores.get(sid);
    if (!st) continue;
    if (!byKey.has(st.key)) byKey.set(st.key, []);
    byKey.get(st.key).push(sid);
  }
  for (const [key, list] of byKey) {
    const data = await loadSite(key);
    for (const sid of list) {
      const s = data.sessions.find((x) => x.id === sid);
      if (!s) continue; // session was deleted
      s.cookies = isoStores.get(sid).cookies;
      s.updatedAt = Date.now();
    }
    await saveSite(key, data);
  }
}

async function releaseIsoStore(sid) {
  if (isoInUse(sid)) return;
  if (isoDirty.has(sid)) await flushIso();
  isoStores.delete(sid);
}

// ---------- Network rules ----------

const ruleIdsFor = (tabId) => Array.from({ length: RULES_PER_TAB }, (_, i) => tabId * RULES_PER_TAB + i);

async function applyIsoRule(tabId) {
  const t = isoTabs.get(tabId);
  if (!t) return;
  const st = await isoStore(t.key, t.sid);
  const now = Date.now() / 1000;
  st.cookies = st.cookies.filter((c) => !CU.isExpired(c, now));

  // One rule per domain, each sending only that domain's cookies.
  const addRules = t.domains.slice(0, RULES_PER_TAB).map((domain, i) => {
    const value = CU.cookieHeader(st.cookies.filter((c) => hostWithin(c.domain.replace(/^\./, ''), domain)));
    return {
      id: tabId * RULES_PER_TAB + i,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: value
          ? [{ header: 'cookie', operation: 'set', value }]
          : [{ header: 'cookie', operation: 'remove' }],
        responseHeaders: [{ header: 'set-cookie', operation: 'remove' }]
      },
      condition: { tabIds: [tabId], requestDomains: [domain], resourceTypes: ISO_RESOURCE_TYPES }
    };
  });
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ruleIdsFor(tabId), addRules });
}

async function isoStoreChanged(sid) {
  markIsoDirty(sid);
  await Promise.all(isoTabsFor(sid).map((id) => applyIsoRule(id).catch((e) => console.warn('rule update failed', e))));
  broadcastIso(sid);
}

// ---------- Content scripts (only registered for sites with separate tabs) ----------

async function syncIsoContentScripts() {
  const domains = [...new Set([...isoTabs.values()].flatMap((t) => t.domains))];
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: ['ms-hook', 'ms-bridge'] });
  if (existing.length) await chrome.scripting.unregisterContentScripts({ ids: existing.map((s) => s.id) });
  if (!domains.length) return;
  const matches = domains.flatMap((d) => [`*://${d}/*`, `*://*.${d}/*`]);
  await chrome.scripting.registerContentScripts([
    {
      id: 'ms-hook', js: ['cookie-utils.js', 'page-hook.js'], matches, runAt: 'document_start',
      allFrames: true, world: 'MAIN', persistAcrossSessions: false
    },
    {
      id: 'ms-bridge', js: ['bridge.js'], matches, runAt: 'document_start',
      allFrames: true, persistAcrossSessions: false
    }
  ]);
}

// Write (or clear) the per-tab marker that page-hook.js reads synchronously on page load.
async function setTabMarker(tabId, domains, state) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      args: [domains, state, '__multisession__'],
      func: (ds, s, key) => {
        const h = location.hostname;
        if (!ds.some((d) => h === d || h.endsWith('.' + d))) return;
        try {
          if (s) sessionStorage.setItem(key, JSON.stringify(s));
          else sessionStorage.removeItem(key);
        } catch { /* ignore */ }
      }
    });
  } catch { /* page not scriptable (e.g. about:blank) */ }
}

// ---------- Tab operations ----------

async function isolateTab(tabId, site, sid) {
  const prev = isoTabs.get(tabId);
  isoTabs.set(tabId, { key: site.key, domains: site.domains, sid });
  await saveIsoTabs();
  await isoStore(site.key, sid);
  await applyIsoRule(tabId);
  await syncIsoContentScripts();
  if (prev && prev.sid !== sid) await releaseIsoStore(prev.sid);
}

async function unisolateTab(tabId) {
  const t = isoTabs.get(tabId);
  if (!t) return;
  isoTabs.delete(tabId);
  await saveIsoTabs();
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ruleIdsFor(tabId) });
  await syncIsoContentScripts();
  await releaseIsoStore(t.sid);
}

// Open a page of the site in a new tab that uses its own account.
// sid = null creates a new empty account; url defaults to the source tab's page.
async function openInNewTab(tabId, sid, url) {
  await isoReady;
  const src = await chrome.tabs.get(tabId);
  const targetUrl = url || src.url;
  const site = await resolveSite(targetUrl);
  if (!site) throw new Error('This page is not supported. Open a normal http/https website.');
  const data = await loadSite(site.key);

  let session;
  if (sid) {
    session = data.sessions.find((s) => s.id === sid);
    if (!session) throw new Error('Session not found');
    if (session.id === data.activeId) {
      throw new Error('This account is already used by your normal tabs. Pick another account.');
    }
  } else {
    session = { id: newId(), name: nextName(data.sessions), cookies: [], web: {}, updatedAt: Date.now() };
    data.sessions.push(session);
    await saveSite(site.key, data);
  }

  // Start on a blank page so the rules are in place before the first request to the site.
  const tab = await chrome.tabs.create({ url: 'about:blank', index: src.index + 1, windowId: src.windowId, active: true });
  await isolateTab(tab.id, site, session.id);
  await chrome.tabs.update(tab.id, { url: targetUrl });
  await updateBadge(tab.id);
}

// Change which account a separate tab uses.
async function isoSwitchTab(tabId, sid) {
  const t = isoTabs.get(tabId);
  if (t.sid === sid) return;
  const data = await loadSite(t.key);
  const target = data.sessions.find((s) => s.id === sid);
  if (!target) throw new Error('Session not found');
  if (sid === data.activeId) {
    throw new Error('This account is already used by your normal tabs. Pick another account.');
  }
  await isolateTab(tabId, t, sid);
  await setTabMarker(tabId, t.domains, visibleState(sid));
  await chrome.tabs.reload(tabId);
}

async function returnTabToNormal(tabId) {
  await isoReady;
  const t = isoTabs.get(tabId);
  if (!t) return;
  await unisolateTab(tabId);
  await setTabMarker(tabId, t.domains, null);
  await chrome.tabs.reload(tabId);
}

// ---------- Messages from bridge.js ----------

async function isoHello(sender) {
  await isoReady;
  const tabId = sender.tab && sender.tab.id;
  const t = isoTabs.get(tabId);
  if (!t || !urlInSite(sender.url, t.domains)) return null;
  await isoStore(t.key, t.sid);
  return visibleState(t.sid);
}

async function isoPageSetCookie(m, sender) {
  await isoReady;
  const tabId = sender.tab && sender.tab.id;
  const t = isoTabs.get(tabId);
  if (!t || typeof m.header !== 'string') return;
  let url;
  try { url = new URL(sender.url); } catch { return; }
  if (!hostInSite(url.hostname, t.domains)) return;
  const c = CU.parseSetCookie(m.header, url);
  if (!c || c.httpOnly) return;
  const st = await isoStore(t.key, t.sid);
  const existing = st.cookies.find((x) => CU.sameCookie(x, c));
  if (existing && existing.httpOnly) return;
  st.cookies = CU.applyCookie(st.cookies, c);
  await isoStoreChanged(t.sid);
}

// ---------- Capturing cookies the server sets ----------

// A login often answers with "302 + Set-Cookie". Chrome may follow the redirect before
// our rule is updated; if so, we load the redirect target again with the new cookies.
const isoRedirects = new Map(); // requestId -> { tabId, done, sentEarly, url }
const isoLastAutoReload = new Map();

chrome.webRequest.onSendHeaders.addListener((d) => {
  const r = isoRedirects.get(d.requestId);
  if (r && !r.done) { r.sentEarly = true; r.url = d.url; }
}, { urls: ['<all_urls>'], types: ['main_frame'] });

chrome.webRequest.onHeadersReceived.addListener((d) => {
  if (d.tabId < 0) return;
  const lines = (d.responseHeaders || [])
    .filter((h) => h.name.toLowerCase() === 'set-cookie')
    .flatMap((h) => String(h.value || '').split('\n'))
    .filter(Boolean);
  if (!lines.length) return;

  // Register synchronously, before the redirect can be followed.
  let redirect = null;
  if (d.type === 'main_frame' && d.statusCode >= 300 && d.statusCode < 400) {
    redirect = { tabId: d.tabId, done: false, sentEarly: false, url: null };
    isoRedirects.set(d.requestId, redirect);
  }
  handleIsoResponse(d, lines, redirect).catch((e) => console.warn('MultiSession: cookie capture failed', e));
}, { urls: ['<all_urls>'] }, ['responseHeaders', 'extraHeaders']);

async function handleIsoResponse(d, lines, redirect) {
  await isoReady;
  const t = isoTabs.get(d.tabId);
  let url;
  try { url = new URL(d.url); } catch { url = null; }
  if (!t || !url || !hostInSite(url.hostname, t.domains)) {
    if (redirect) isoRedirects.delete(d.requestId);
    return;
  }
  const st = await isoStore(t.key, t.sid);
  for (const line of lines) {
    const c = CU.parseSetCookie(line, url);
    if (c) st.cookies = CU.applyCookie(st.cookies, c);
  }
  await isoStoreChanged(t.sid);

  if (redirect) {
    redirect.done = true;
    setTimeout(() => isoRedirects.delete(d.requestId), 30000);
    const last = isoLastAutoReload.get(d.tabId) || 0;
    if (redirect.sentEarly && redirect.url && Date.now() - last > 10000) {
      isoLastAutoReload.set(d.tabId, Date.now());
      chrome.tabs.update(d.tabId, { url: redirect.url }).catch(() => {});
    }
  }
}

// ---------- Tab lifecycle ----------

chrome.tabs.onRemoved.addListener((tabId) => {
  exclusive(async () => {
    await isoReady;
    if (isoTabs.has(tabId)) await unisolateTab(tabId);
  });
});

// Links opened from a separate tab (new tab / window.open) keep the same account.
chrome.tabs.onCreated.addListener((tab) => {
  if (tab.openerTabId == null) return;
  exclusive(async () => {
    await isoReady;
    const parent = isoTabs.get(tab.openerTabId);
    if (!parent || isoTabs.has(tab.id)) return;
    await isolateTab(tab.id, parent, parent.sid);
    // The first request may have gone out before the rules existed; load it again.
    const fresh = await chrome.tabs.get(tab.id).catch(() => null);
    const u = fresh && (fresh.pendingUrl || fresh.url);
    if (u && urlInSite(u, parent.domains)) await chrome.tabs.update(tab.id, { url: u });
    await updateBadge(tab.id);
  });
});
