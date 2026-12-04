// Tiny test website for end-to-end tests. Behaves like a typical web app:
//  - GET /login?u=NAME  -> 302 redirect to / with an HttpOnly session cookie (Domain=example.test)
//  - GET /logout        -> clears the cookie
//  - GET /              -> page showing who is logged in (server-side), plus page JS that
//                          writes document.cookie and localStorage and calls /api/whoami
//  - GET /api/whoami    -> JSON { user }
//  - GET /popup         -> page that opens a link in a new tab (window.open)
// Hostnames like app.example.test are mapped to 127.0.0.1 by Chrome's --host-resolver-rules.
const http = require('http');

function userFrom(req) {
  const m = /(?:^|;\s*)sid=tok-([a-z0-9]+)/i.exec(req.headers.cookie || '');
  return m ? m[1] : 'anonymous';
}

function page(user) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Dev Console</title></head><body>
<h1>Dev Console</h1>
<div id="who">${user}</div>
<div id="api"></div>
<div id="cookie"></div>
<a id="newtab" href="/" target="_blank">open in new tab</a>
<script>
  // Page scripts commonly keep state in document.cookie and localStorage.
  if (${JSON.stringify(user)} !== 'anonymous') {
    document.cookie = 'pref=' + ${JSON.stringify(user)} + '; path=/';
    localStorage.setItem('note', 'note-' + ${JSON.stringify(user)});
  }
  document.getElementById('cookie').textContent = document.cookie;
  fetch('/api/whoami').then(r => r.json()).then(j => { document.getElementById('api').textContent = j.user; });
</script></body></html>`;
}

function start(port) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/login') {
      const u = (url.searchParams.get('u') || '').replace(/[^a-z0-9]/gi, '');
      res.writeHead(302, {
        'Set-Cookie': `sid=tok-${u}; Domain=example.test; Path=/; HttpOnly; SameSite=Lax`,
        Location: '/'
      });
      return res.end();
    }
    if (url.pathname === '/logout') {
      res.writeHead(302, { 'Set-Cookie': 'sid=; Domain=example.test; Path=/; Max-Age=0', Location: '/' });
      return res.end();
    }
    if (url.pathname === '/api/whoami') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ user: userFrom(req) }));
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(page(userFrom(req)));
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

module.exports = { start };
