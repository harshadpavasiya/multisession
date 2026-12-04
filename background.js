// MultiSession background service worker.
// How it works: each "session" is a saved snapshot of a site's cookies plus
// localStorage/sessionStorage. Switching = save the live state into the active
// session, wipe it, then restore the target session and reload the tab.
//
// A "site" is either one registrable domain (key "example.com") or a site group
// such as Google = google.com + youtube.com + gmail.com (key "group:<id>").
// All domains of a group are saved and switched together.

importScripts('palette.js', 'cookie-utils.js', 'tab-isolation.js', 'menus.js');

// ---------- Domain helpers ----------

// Common two-part public suffixes, so "mail.example.co.uk" groups under "example.co.uk".
const MULTI_PART_TLDS = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk',
  'com.au', 'net.au', 'org.au', 'edu.au',
  'co.in', 'net.in', 'org.in', 'firm.in', 'gen.in', 'ind.in',
  'co.jp', 'ne.jp', 'or.jp', 'co.nz', 'co.za', 'co.kr', 'co.id', 'co.th',
  'com.br', 'com.mx', 'com.ar', 'com.sg', 'com.cn', 'com.hk', 'com.tr',
  'com.my', 'com.ph', 'com.pk', 'com.sa', 'com.tw', 'com.vn', 'com.eg',
  'com.ng', 'com.bd', 'com.np', 'com.co', 'com.pe', 'com.ua'
]);

function baseDomain(hostname) {
  if (hostname === 'localhost' || /^[\d.]+$/.test(hostname) || hostname.includes(':')) {
    return hostname;
  }
  const parts = hostname.split('.');
  if (parts.length <= 2) return hostname;
  const lastTwo = parts.slice(-2).join('.');
  return MULTI_PART_TLDS.has(lastTwo) ? parts.slice(-3).join('.') : lastTwo;
}

// ---------- Site groups ----------

const MAX_GROUP_DOMAINS = 20;
const DEFAULT_GROUPS = [
  { name: 'Google', domains: ['google.com', 'youtube.com', 'gmail.com'] },
  { name: 'Microsoft', domains: ['live.com', 'microsoft.com', 'microsoftonline.com', 'office.com', 'outlook.com'] },
  { name: 'Meta', domains: ['facebook.com', 'messenger.com'] }
];

let groupsCache = null;

async function getGroups() {
  if (!groupsCache) {
    const r = await chrome.storage.local.get('siteGroups');
    groupsCache = Array.isArray(r.siteGroups) ? r.siteGroups : [];
  }
  return groupsCache;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.siteGroups) groupsCache = null;
});

const groupKey = (g) => `group:${g.id}`;

// Resolve a URL to the site it belongs to.
async function resolveSite(urlString) {
  let url;
  try { url = new URL(urlString); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const base = baseDomain(url.hostname);
  const group = (await getGroups()).find((g) => g.domains.includes(base));
  return group
    ? { key: groupKey(group), domains: group.domains, label: group.name, origin: url.origin }
    : { key: base, domains: [base], label: base, origin: url.origin };
}

function siteForTab(tab) {
  return tab && tab.url ? resolveSite(tab.url) : Promise.resolve(null);
}

async function domainsForKey(key) {
  if (!key.startsWith('group:')) return [key];
  const g = (await getGroups()).find((x) => groupKey(x) === key);
  return g ? g.domains : [];
}

// Turn "https://www.Mail.Google.com/x" into "google.com".
function normalizeDomain(input) {
  let s = String(input).trim().toLowerCase();
  if (!s) return '';
  s = s.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^\*\./, '');
  if (!/^[a-z0-9.-]+$/.test(s) || !s.includes('.') && s !== 'localhost') return null;
  return baseDomain(s);
}

// Move accounts saved for a single domain into the group that now contains it.
async function adoptIntoGroup(group) {
  const key = groupKey(group);
  const target = await loadSite(key);
  let changed = false;
  for (const d of group.domains) {
    const res = await chrome.storage.local.get(keyFor(d));
    const single = res[keyFor(d)];
    if (!single) continue;
    for (const s of single.sessions || []) {
      if (!target.sessions.some((x) => x.id === s.id)) target.sessions.push(s);
    }
    if (!target.activeId && single.activeId) target.activeId = single.activeId;
    await chrome.storage.local.remove(keyFor(d));
    changed = true;
  }
  if (changed) await saveSite(key, target);
}

// When a group is deleted, keep its accounts under its first domain.
async function releaseGroup(group) {
  const key = groupKey(group);
  const res = await chrome.storage.local.get(keyFor(key));
  const data = res[keyFor(key)];
  if (!data) return;
  const fallback = group.domains[0];
  if (fallback) {
    const target = await loadSite(fallback);
    for (const s of data.sessions || []) {
      if (!target.sessions.some((x) => x.id === s.id)) target.sessions.push(s);
    }
    if (!target.activeId) target.activeId = data.activeId;
    await saveSite(fallback, target);
  }
  await chrome.storage.local.remove(keyFor(key));
}

// Validate and save groups coming from the options page.
async function saveGroups(input) {
  await isoReady;
  if (isoTabs.size) throw new Error('Close all separate-account tabs before changing site groups.');
  if (!Array.isArray(input)) throw new Error('Invalid groups.');

  const seen = new Map();
  const groups = [];
  for (const raw of input) {
    const name = String((raw && raw.name) || '').trim().slice(0, 40);
    if (!name) throw new Error('Every group needs a name.');
    const domains = [];
    for (const entry of (raw.domains || [])) {
      const d = normalizeDomain(entry);
      if (d === '') continue;
      if (d === null) throw new Error(`"${entry}" in "${name}" is not a valid website.`);
      if (domains.includes(d)) continue;
      if (seen.has(d)) throw new Error(`${d} is in both "${seen.get(d)}" and "${name}". A website can only be in one group.`);
      seen.set(d, name);
      domains.push(d);
    }
    if (domains.length < 2) throw new Error(`"${name}" needs at least two websites.`);
    if (domains.length > MAX_GROUP_DOMAINS) throw new Error(`"${name}" can have at most ${MAX_GROUP_DOMAINS} websites.`);
    groups.push({ id: typeof raw.id === 'string' && raw.id ? raw.id : newId(), name, domains });
  }

  const old = await getGroups();
  for (const g of old) {
    if (!groups.some((x) => x.id === g.id)) await releaseGroup(g);
  }
  await chrome.storage.local.set({ siteGroups: groups });
  groupsCache = groups;
  for (const g of groups) await adoptIntoGroup(g);
  return groups;
}

chrome.runtime.onInstalled.addListener(() => {
  exclusive(async () => {
    const r = await chrome.storage.local.get('siteGroups');
    if (Array.isArray(r.siteGroups)) return;
    const groups = DEFAULT_GROUPS.map((g) => ({ id: newId(), ...g }));
    await chrome.storage.local.set({ siteGroups: groups });
    groupsCache = groups;
    for (const g of groups) await adoptIntoGroup(g);
  });
});

async function storeIdForTab(tabId) {
  const stores = await chrome.cookies.getAllCookieStores();
  const store = stores.find((s) => s.tabIds.includes(tabId));
  return store ? store.id : '0';
}

// ---------- Cookies ----------

function cookieUrl(c) {
  const host = c.domain.startsWith('.') ? c.domain.slice(1) : c.domain;
  return `http${c.secure ? 's' : ''}://${host}${c.path}`;
}

async function getCookies(domains, storeId) {
  const lists = await Promise.all(domains.map((domain) => chrome.cookies.getAll({ domain, storeId })));
  const out = [];
  for (const c of lists.flat()) {
    if (!out.some((x) => CU.sameCookie(x, c))) out.push(c);
  }
  return out;
}

async function clearCookies(domains, storeId) {
  const cookies = await getCookies(domains, storeId);
  await Promise.all(cookies.map((c) =>
    chrome.cookies.remove({ url: cookieUrl(c), name: c.name, storeId }).catch(() => {})
  ));
}

async function restoreCookies(cookies, storeId) {
  const now = Date.now() / 1000;
  await Promise.all(cookies.map((c) => {
    if (!c.session && c.expirationDate && c.expirationDate < now) return null; // expired
    const details = {
      url: cookieUrl(c),
      name: c.name,
      value: c.value,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
      storeId
    };
    if (!c.hostOnly) details.domain = c.domain;
    if (!c.session && c.expirationDate) details.expirationDate = c.expirationDate;
    return chrome.cookies.set(details).catch((e) => console.warn('cookie set failed', c.name, e));
  }));
}

// ---------- localStorage / sessionStorage (current origin only) ----------

async function readWebStorage(tabId) {
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const own = (k) => !k.startsWith('__ms:') && k !== '__multisession__'; // reserved for separate tabs
        const dump = (s) => Object.fromEntries(Object.keys(s).filter(own).map((k) => [k, s.getItem(k)]));
        return { local: dump(localStorage), session: dump(sessionStorage) };
      }
    });
    return res.result;
  } catch (e) {
    console.warn('readWebStorage failed', e);
    return null;
  }
}

async function writeWebStorage(tabId, data) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      args: [data || null],
      func: (d) => {
        // Keep keys used by separate-account tabs.
        const own = (k) => !k.startsWith('__ms:') && k !== '__multisession__';
        for (const s of [localStorage, sessionStorage]) Object.keys(s).filter(own).forEach((k) => s.removeItem(k));
        if (!d) return;
        for (const [k, v] of Object.entries(d.local || {})) localStorage.setItem(k, v);
        for (const [k, v] of Object.entries(d.session || {})) sessionStorage.setItem(k, v);
      }
    });
  } catch (e) {
    console.warn('writeWebStorage failed', e);
  }
}

// ---------- Persistence ----------

const keyFor = (siteKey) => `site:${siteKey}`;

async function loadSite(siteKey) {
  const k = keyFor(siteKey);
  const res = await chrome.storage.local.get(k);
  return res[k] || { activeId: null, sessions: [] };
}

async function saveSite(siteKey, data) {
  await chrome.storage.local.set({ [keyFor(siteKey)]: data });
}

// Serialize all mutating operations so two clicks can't interleave.
let queue = Promise.resolve();
function exclusive(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function nextName(sessions) {
  let n = sessions.length + 1;
  while (sessions.some((s) => s.name === `Account ${n}`)) n++;
  return `Account ${n}`;
}

// ---------- Core operations ----------

// Copy the browser's live state into a session object.
async function captureInto(session, ctx) {
  session.cookies = await getCookies(ctx.domains, ctx.storeId);
  const web = await readWebStorage(ctx.tabId);
  session.web = session.web || {};
  if (web) session.web[ctx.origin] = web;
  session.updatedAt = Date.now();
}

// Make sure the live login is saved before we wipe it.
async function preserveLive(data, ctx) {
  const active = data.sessions.find((s) => s.id === data.activeId);
  if (active) {
    await captureInto(active, ctx);
    return;
  }
  // No active session but the user is logged in: keep it as a new session.
  const cookies = await getCookies(ctx.domains, ctx.storeId);
  if (cookies.length) {
    const s = { id: newId(), name: nextName(data.sessions), cookies: [], web: {} };
    await captureInto(s, ctx);
    data.sessions.push(s);
  }
}

async function wipeLive(ctx) {
  await clearCookies(ctx.domains, ctx.storeId);
  await writeWebStorage(ctx.tabId, null);
}

async function contextFor(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const site = await siteForTab(tab);
  if (!site) throw new Error('This page is not supported. Open a normal http/https website.');
  await isoReady;
  if (isoTabs.has(tabId)) throw new Error('This tab uses a separate account. Use a normal tab for this.');
  return { tabId, ...site, storeId: await storeIdForTab(tabId) };
}

async function getState(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const site = await siteForTab(tab);
  if (!site) return { supported: false };
  await isoReady;
  const data = await loadSite(site.key);
  const iso = isoTabs.get(tabId);
  return {
    supported: true,
    domain: site.key,
    label: site.domains.length > 1 ? `${site.label}: ${site.domains.join(', ')}` : site.label,
    activeId: data.activeId,
    tabSid: iso && iso.key === site.key ? iso.sid : null,
    sessions: data.sessions.map((s) => ({
      id: s.id, name: s.name, color: s.color || null, updatedAt: s.updatedAt, inTabs: isoTabsFor(s.id).length
    }))
  };
}

async function newSession(tabId, name) {
  const ctx = await contextFor(tabId);
  const data = await loadSite(ctx.key);
  await preserveLive(data, ctx);
  await wipeLive(ctx);
  const s = { id: newId(), name: name || nextName(data.sessions), cookies: [], web: {}, updatedAt: Date.now() };
  data.sessions.push(s);
  data.activeId = s.id;
  await saveSite(ctx.key, data);
  await chrome.tabs.reload(tabId);
}

async function switchTo(tabId, id) {
  await isoReady;
  if (isoTabs.has(tabId)) return isoSwitchTab(tabId, id);
  const ctx = await contextFor(tabId);
  const data = await loadSite(ctx.key);
  if (data.activeId === id) return;
  const target = data.sessions.find((s) => s.id === id);
  if (!target) throw new Error('Session not found');
  if (isoInUse(id)) throw new Error('This account is open in a separate tab. Close that tab first.');
  await preserveLive(data, ctx);
  await wipeLive(ctx);
  await restoreCookies(target.cookies || [], ctx.storeId);
  await writeWebStorage(tabId, (target.web || {})[ctx.origin]);
  data.activeId = id;
  await saveSite(ctx.key, data);
  await chrome.tabs.reload(tabId);
}

async function saveCurrent(tabId) {
  const ctx = await contextFor(tabId);
  const data = await loadSite(ctx.key);
  const hadActive = !!data.activeId;
  await preserveLive(data, ctx);
  if (!hadActive && data.sessions.length) {
    data.activeId = data.sessions[data.sessions.length - 1].id;
  }
  await saveSite(ctx.key, data);
}

async function renameSession(siteKey, id, name) {
  const data = await loadSite(siteKey);
  const s = data.sessions.find((x) => x.id === id);
  if (s && name.trim()) s.name = name.trim().slice(0, 40);
  await saveSite(siteKey, data);
  if (s) isoMetaChanged(id, { name: s.name });
}

async function setSessionColor(siteKey, id, color) {
  if (color !== null && !msColor(color)) throw new Error('Unknown colour.');
  const data = await loadSite(siteKey);
  const s = data.sessions.find((x) => x.id === id);
  if (!s) throw new Error('Session not found');
  s.color = color;
  await saveSite(siteKey, data);
  isoMetaChanged(id, { color });
}

async function deleteSession(siteKey, id) {
  await isoReady;
  if (isoInUse(id)) throw new Error('This account is open in a separate tab. Close that tab first.');
  const data = await loadSite(siteKey);
  data.sessions = data.sessions.filter((s) => s.id !== id);
  // Deleting the active session keeps the live login in the browser; it just becomes unsaved.
  if (data.activeId === id) data.activeId = null;
  await saveSite(siteKey, data);
}

// ---------- Backup: export / import ----------

const BACKUP_APP = 'MultiSession';
const BACKUP_VERSION = 1;

async function exportAll() {
  await isoReady;
  await flushIso();
  const all = await chrome.storage.local.get(null);
  const sites = {};
  for (const [k, data] of Object.entries(all)) {
    if (!k.startsWith('site:')) continue;
    const siteKey = k.slice(5);
    // The active session's live cookies may be newer than its last snapshot.
    const active = data.sessions.find((s) => s.id === data.activeId);
    const domains = await domainsForKey(siteKey);
    if (active && domains.length) {
      active.cookies = await getCookies(domains, '0');
      active.updatedAt = Date.now();
      await saveSite(siteKey, data);
    }
    sites[siteKey] = data;
  }
  return {
    app: BACKUP_APP,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    groups: await getGroups(),
    sites
  };
}

function validSession(s) {
  return s && typeof s.id === 'string' && typeof s.name === 'string' && Array.isArray(s.cookies);
}

// Map a site key from a backup onto this browser's groups.
async function mapImportedKey(siteKey, backupGroups) {
  const groups = await getGroups();
  let firstDomain = siteKey;
  if (siteKey.startsWith('group:')) {
    const bg = backupGroups.find((g) => groupKey(g) === siteKey);
    if (!bg || !Array.isArray(bg.domains) || !bg.domains.length) return siteKey;
    firstDomain = bg.domains[0];
  }
  const local = groups.find((g) => g.domains.includes(firstDomain));
  return local ? groupKey(local) : firstDomain;
}

async function importAll(backup, replace) {
  if (!backup || backup.app !== BACKUP_APP || typeof backup.sites !== 'object') {
    throw new Error('This is not a MultiSession backup file.');
  }
  if (backup.version > BACKUP_VERSION) {
    throw new Error('This backup was made by a newer version of the extension.');
  }
  await isoReady;
  const backupGroups = Array.isArray(backup.groups) ? backup.groups : [];

  if (replace) {
    const all = await chrome.storage.local.get(null);
    await chrome.storage.local.remove(Object.keys(all).filter((k) => k.startsWith('site:')));
  }

  // Add groups from the backup that don't overlap with groups here.
  const groups = [...await getGroups()];
  let groupsChanged = false;
  for (const bg of backupGroups) {
    if (!bg || typeof bg.name !== 'string' || !Array.isArray(bg.domains) || bg.domains.length < 2) continue;
    if (groups.some((g) => g.id === bg.id || g.domains.some((d) => bg.domains.includes(d)))) continue;
    groups.push({ id: String(bg.id), name: bg.name.slice(0, 40), domains: bg.domains.slice(0, MAX_GROUP_DOMAINS).map(String) });
    groupsChanged = true;
  }
  if (groupsChanged) {
    await chrome.storage.local.set({ siteGroups: groups });
    groupsCache = groups;
  }

  let sitesCount = 0;
  let added = 0;
  let updated = 0;
  for (const [rawKey, incoming] of Object.entries(backup.sites)) {
    const sessions = (incoming && Array.isArray(incoming.sessions) ? incoming.sessions : []).filter(validSession);
    if (!sessions.length) continue;
    sitesCount++;
    const siteKey = await mapImportedKey(rawKey, backupGroups);
    // The browser's live login isn't any imported session, so imported sites start with no active one.
    const data = await loadSite(siteKey);
    for (const s of sessions) {
      const i = data.sessions.findIndex((x) => x.id === s.id);
      if (i >= 0) {
        // Don't overwrite a session that's live right now.
        if (s.id === data.activeId || isoInUse(s.id)) continue;
        data.sessions[i] = s;
        updated++;
      } else {
        data.sessions.push(s);
        added++;
      }
    }
    await saveSite(siteKey, data);
  }
  return { sites: sitesCount, added, updated };
}

// ---------- Badge (shows active account on the toolbar icon) ----------

async function updateBadge(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const site = await siteForTab(tab);
    let text = '';
    let color = '#4f46e5';
    let title = 'MultiSession';
    if (site) {
      await isoReady;
      const iso = isoTabs.get(tabId);
      const data = await loadSite(site.key);
      const id = iso && iso.key === site.key ? iso.sid : data.activeId;
      const s = data.sessions.find((x) => x.id === id);
      if (s) {
        text = s.name.replace(/^Account\s+/i, '#').slice(0, 3);
        title = `MultiSession: ${s.name}${iso ? ' (separate tab)' : ''}`;
      }
      if (iso) color = ISO_COLOR;
      const label = s && msColor(s.color);
      if (label) color = label.hex;
    }
    await chrome.action.setBadgeText({ tabId, text });
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setTitle({ tabId, title });
  } catch { /* tab closed */ }
}

chrome.tabs.onActivated.addListener(({ tabId }) => updateBadge(tabId));
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.status === 'complete' || info.url) updateBadge(tabId);
});

// ---------- Messaging ----------

const handlers = {
  getState: (m) => getState(m.tabId),
  newSession: (m) => exclusive(() => newSession(m.tabId, m.name)),
  switchTo: (m) => exclusive(() => switchTo(m.tabId, m.id)),
  saveCurrent: (m) => exclusive(() => saveCurrent(m.tabId)),
  rename: (m) => exclusive(() => renameSession(m.domain, m.id, m.name)),
  setColor: (m) => exclusive(() => setSessionColor(m.domain, m.id, m.color || null)),
  delete: (m) => exclusive(() => deleteSession(m.domain, m.id)),
  exportAll: () => exclusive(() => exportAll()),
  importAll: (m) => exclusive(() => importAll(m.backup, m.replace)),
  openInNewTab: (m) => exclusive(() => openInNewTab(m.tabId, m.id || null)),
  returnToNormal: (m) => exclusive(() => returnTabToNormal(m.tabId)),
  newAccountInTab: (m) => exclusive(() => newAccountInTab(m.tabId)),
  getGroups: () => getGroups(),
  saveGroups: (m) => exclusive(() => saveGroups(m.groups))
};

// Messages from bridge.js running in web pages. Only these two are allowed from pages.
const pageHandlers = {
  hookHello: (_m, sender) => isoHello(sender),
  pageSetCookie: (m, sender) => isoPageSetCookie(m, sender)
};

const EXT_ORIGIN = chrome.runtime.getURL('');

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return false;
  const fromExtensionPage = (sender.url || '').startsWith(EXT_ORIGIN);
  const handler = fromExtensionPage ? handlers[msg.type] : pageHandlers[msg.type];
  if (!handler) return false;
  if (!fromExtensionPage) {
    Promise.resolve(handler(msg, sender))
      .then((result) => sendResponse({ ok: true, result }))
      .catch((e) => sendResponse({ ok: false, error: e.message || String(e) }));
    return true;
  }
  Promise.resolve(handler(msg))
    .then(async (result) => {
      if (msg.tabId) await updateBadge(msg.tabId);
      sendResponse({ ok: true, result });
    })
    .catch((e) => sendResponse({ ok: false, error: e.message || String(e) }));
  return true; // async response
});
