// Runs in the page's own JavaScript world (MAIN) at document_start, only on sites
// that have a separate-account tab open. In such a tab it gives the page its own
// document.cookie and localStorage, so the page's scripts see that tab's account.
(() => {
  if (window.__msHookInstalled) return;
  Object.defineProperty(window, '__msHookInstalled', { value: true });

  const U = self.__msCookieUtils;
  try { delete self.__msCookieUtils; } catch { /* ignore */ }
  if (!U) return;

  const TAG = '__multisession';
  const KEY = '__multisession__'; // sessionStorage is per tab, so it remembers this tab's account across page loads
  const cookieDesc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
  let realLS = null;
  try { realLS = window.localStorage; } catch { /* storage blocked */ }

  let state = null; // { sid, cookies } when this tab uses a separate account
  let lsProxy = null;
  let installed = false;

  function visibleCookieString() {
    const now = Date.now() / 1000;
    const host = location.hostname;
    const path = location.pathname || '/';
    const https = location.protocol === 'https:';
    return state.cookies
      .filter((c) => !c.httpOnly && !U.isExpired(c, now) && U.domainMatch(c, host) &&
        U.pathMatch(c.path, path) && (!c.secure || https || host === 'localhost'))
      .sort((a, b) => b.path.length - a.path.length)
      .map((c) => (c.name ? `${c.name}=${c.value}` : c.value))
      .join('; ');
  }

  // localStorage stand-in that keeps this account's keys under a private prefix.
  function makeStorage(real, prefix) {
    const keys = () => {
      const out = [];
      for (let i = 0; i < real.length; i++) {
        const k = real.key(i);
        if (k && k.startsWith(prefix)) out.push(k.slice(prefix.length));
      }
      return out;
    };
    const api = {
      getItem(k) { return real.getItem(prefix + String(k)); },
      setItem(k, v) { real.setItem(prefix + String(k), String(v)); },
      removeItem(k) { real.removeItem(prefix + String(k)); },
      clear() { keys().forEach((k) => real.removeItem(prefix + k)); },
      key(i) { const ks = keys(); return i >= 0 && i < ks.length ? ks[i] : null; },
      get length() { return keys().length; }
    };
    return new Proxy(api, {
      get(t, p) {
        if (typeof p === 'symbol' || p in t) return Reflect.get(t, p);
        const v = real.getItem(prefix + p);
        return v === null ? undefined : v;
      },
      set(t, p, v) {
        if (typeof p === 'symbol') return false;
        real.setItem(prefix + p, String(v));
        return true;
      },
      has(t, p) { return p in t || (typeof p === 'string' && real.getItem(prefix + p) !== null); },
      deleteProperty(t, p) { if (typeof p === 'string') real.removeItem(prefix + p); return true; },
      ownKeys() { return keys(); },
      getOwnPropertyDescriptor(t, p) {
        if (typeof p !== 'string') return undefined;
        const v = real.getItem(prefix + p);
        return v === null ? undefined : { value: v, writable: true, enumerable: true, configurable: true };
      }
    });
  }

  function saveMarker() {
    try {
      if (state) sessionStorage.setItem(KEY, JSON.stringify(state));
      else sessionStorage.removeItem(KEY);
    } catch { /* ignore */ }
  }

  function install() {
    if (installed) return;
    installed = true;
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      enumerable: true,
      get() { return state ? visibleCookieString() : cookieDesc.get.call(document); },
      set(v) {
        if (!state) { cookieDesc.set.call(document, v); return; }
        const c = U.parseSetCookie(String(v), location);
        if (!c || c.httpOnly) return; // scripts can't set HttpOnly cookies
        const existing = state.cookies.find((x) => U.sameCookie(x, c));
        if (existing && existing.httpOnly) return; // nor overwrite them
        state.cookies = U.applyCookie(state.cookies, c);
        saveMarker();
        window.postMessage({ tag: TAG, dir: 'toExt', kind: 'setCookie', header: String(v) }, '*');
      }
    });
    if (realLS) {
      Object.defineProperty(window, 'localStorage', {
        configurable: true,
        enumerable: true,
        get() { return state ? lsProxy : realLS; }
      });
    }
  }

  function setState(s) {
    const prevSid = state && state.sid;
    state = s && s.sid ? { sid: s.sid, cookies: Array.isArray(s.cookies) ? s.cookies : [] } : null;
    if (state && state.sid !== prevSid && realLS) lsProxy = makeStorage(realLS, `__ms:${state.sid}:`);
    if (state) install();
    saveMarker();
  }

  // Activate immediately (before the page's scripts) if this tab already has an account.
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) setState(JSON.parse(raw));
  } catch { /* ignore */ }

  // Updates from the extension, relayed by bridge.js.
  window.addEventListener('message', (e) => {
    if (e.source !== window) return;
    const d = e.data;
    if (!d || d.tag !== TAG || d.dir !== 'toPage' || d.kind !== 'state') return;
    setState(d.state);
  });
})();
