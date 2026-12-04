// Cookie helpers shared by the background worker and the in-page hook.
// Cookies use the same shape as chrome.cookies.Cookie
// (name, value, domain, hostOnly, path, secure, httpOnly, sameSite, session, expirationDate).
(function (root) {
  function defaultPath(pathname) {
    if (!pathname || pathname[0] !== '/') return '/';
    const i = pathname.lastIndexOf('/');
    return i <= 0 ? '/' : pathname.slice(0, i);
  }

  // Parse one Set-Cookie line (or a document.cookie assignment) for the given URL.
  // Returns null if the cookie is invalid or not allowed for that host.
  function parseSetCookie(str, url) {
    const parts = String(str).split(';');
    const nv = parts.shift();
    const eq = nv.indexOf('=');
    const name = eq < 0 ? '' : nv.slice(0, eq).trim();
    const value = (eq < 0 ? nv : nv.slice(eq + 1)).trim();
    if (!name && !value) return null;

    const host = String(url.hostname).toLowerCase();
    const c = {
      name, value, domain: host, hostOnly: true, path: defaultPath(url.pathname),
      secure: false, httpOnly: false, sameSite: 'unspecified', session: true
    };
    let maxAge = null;
    let expires = null;

    for (const p of parts) {
      const i = p.indexOf('=');
      const k = (i < 0 ? p : p.slice(0, i)).trim().toLowerCase();
      const v = i < 0 ? '' : p.slice(i + 1).trim();
      switch (k) {
        case 'domain': {
          const d = v.replace(/^\./, '').toLowerCase();
          if (!d) break;
          if (host !== d && !host.endsWith('.' + d)) return null; // not allowed for this host
          c.domain = '.' + d;
          c.hostOnly = false;
          break;
        }
        case 'path': if (v.startsWith('/')) c.path = v; break;
        case 'secure': c.secure = true; break;
        case 'httponly': c.httpOnly = true; break;
        case 'samesite': {
          const s = v.toLowerCase();
          c.sameSite = s === 'lax' ? 'lax' : s === 'strict' ? 'strict' : s === 'none' ? 'no_restriction' : 'unspecified';
          break;
        }
        case 'max-age': if (/^-?\d+$/.test(v)) maxAge = parseInt(v, 10); break;
        case 'expires': { const t = Date.parse(v); if (!isNaN(t)) expires = t / 1000; break; }
      }
    }
    if (maxAge !== null) {
      c.session = false;
      c.expirationDate = maxAge <= 0 ? 0 : Date.now() / 1000 + maxAge;
    } else if (expires !== null) {
      c.session = false;
      c.expirationDate = expires;
    }
    return c;
  }

  function isExpired(c, now) {
    return !c.session && typeof c.expirationDate === 'number' && c.expirationDate <= now;
  }

  const sameCookie = (a, b) => a.name === b.name && a.domain === b.domain && a.path === b.path;

  // Return a new list with cookie c added/replaced (or removed if it is already expired).
  function applyCookie(list, c) {
    const out = list.filter((x) => !sameCookie(x, c));
    if (!isExpired(c, Date.now() / 1000)) out.push(c);
    return out;
  }

  function domainMatch(c, host) {
    const d = c.domain.replace(/^\./, '');
    return c.hostOnly ? host === d : host === d || host.endsWith('.' + d);
  }

  function pathMatch(cookiePath, path) {
    if (path === cookiePath) return true;
    if (!path.startsWith(cookiePath)) return false;
    return cookiePath.endsWith('/') || path[cookiePath.length] === '/';
  }

  // Build a Cookie header from a list (longest paths first, as browsers do).
  function cookieHeader(list) {
    const now = Date.now() / 1000;
    return list
      .filter((c) => !isExpired(c, now))
      .sort((a, b) => b.path.length - a.path.length)
      .map((c) => (c.name ? `${c.name}=${c.value}` : c.value))
      .join('; ');
  }

  root.__msCookieUtils = { parseSetCookie, applyCookie, isExpired, sameCookie, domainMatch, pathMatch, cookieHeader };
})(self);
