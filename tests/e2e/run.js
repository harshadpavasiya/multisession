// End-to-end test: runs the real extension in real Chrome against tests/e2e/server.js.
// No npm packages needed (Node 22+). Usage:
//   node tests/e2e/run.js [path-to-chrome] [--headed]
//
// Chrome is controlled over the DevTools protocol (--remote-debugging-pipe), which can
// also load an unpacked extension (Extensions.loadUnpacked). Each test step calls the
// same background handlers the popup buttons call, then reads what the page really
// shows: the server-side user, the /api result, document.cookie, localStorage, title.
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { start } = require('./server');

const EXT_DIR = path.resolve(__dirname, '..', '..');
const PORT = 8090;
const BASE = `http://app.example.test:${PORT}`;
const API_HOST = `http://api.example.test:${PORT}`;

// ---------- DevTools protocol over a pipe ----------

class CDP {
  constructor(proc) {
    this.out = proc.stdio[3];
    this.in = proc.stdio[4];
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = [];
    let buf = '';
    this.in.on('data', (chunk) => {
      buf += chunk.toString();
      let i;
      while ((i = buf.indexOf('\0')) >= 0) {
        const msg = JSON.parse(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve, reject } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
        } else if (msg.method) {
          this.listeners.forEach((fn) => fn(msg));
        }
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    this.out.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
}

// ---------- Test bookkeeping ----------

let failures = 0;
function check(name, ok, detail) {
  if (ok) console.log(`  PASS  ${name}`);
  else { failures++; console.log(`  FAIL  ${name}${detail !== undefined ? '  -> ' + JSON.stringify(detail) : ''}`); }
}
const section = (t) => console.log(`\n${t}`);

// Helpers installed in the extension's service worker.
const SW_HELPERS = `
globalThis.T = {
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  async load(tabId) {
    await T.sleep(250);
    for (let i = 0; i < 150; i++) {
      const t = await chrome.tabs.get(tabId);
      if (t.status === 'complete' && !t.pendingUrl && t.url !== 'about:blank') { await T.sleep(250); return; }
      await T.sleep(100);
    }
    throw new Error('tab did not finish loading: ' + tabId);
  },
  async nav(tabId, url) { await chrome.tabs.update(tabId, { url }); await T.load(tabId); },
  async read(tabId) {
    let last = null;
    for (let i = 0; i < 60; i++) {
      try {
        const [r] = await chrome.scripting.executeScript({
          target: { tabId }, world: 'MAIN',
          func: () => ({
            url: location.href,
            who: document.getElementById('who') && document.getElementById('who').textContent,
            api: document.getElementById('api') && document.getElementById('api').textContent,
            cookie: document.cookie,
            note: localStorage.getItem('note'),
            title: document.title
          })
        });
        last = r.result;
        if (last && last.api) return last;
      } catch (e) { last = String(e); }
      await T.sleep(100);
    }
    return last;
  },
  call(type, m) { return handlers[type](m); },
  async state(tabId) { return getState(tabId); },
  async isolated() { await isoReady; return [...isoTabs.entries()]; }
};
'ok';`;

async function main() {
  const chrome = process.argv.slice(2).find((a) => !a.startsWith('--')) ||
    ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
      .map((c) => { try { return execSync(`command -v ${c}`).toString().trim(); } catch { return null; } })
      .find(Boolean);
  if (!chrome) throw new Error('Chrome not found');
  const headed = process.argv.includes('--headed');

  const server = await start(PORT);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-e2e-'));
  const proc = spawn(chrome, [
    ...(headed ? [] : ['--headless=new']),
    '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    `--host-resolver-rules=MAP *.example.test 127.0.0.1, MAP example.test 127.0.0.1`,
    'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });

  const cdp = new CDP(proc);
  const swErrors = [];
  try {
    const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: EXT_DIR });
    console.log(`Chrome: ${(await cdp.send('Browser.getVersion')).product}, extension ${extId}`);

    // Attach to the extension's service worker.
    let sw = null;
    for (let i = 0; i < 50 && !sw; i++) {
      const { targetInfos } = await cdp.send('Target.getTargets');
      sw = targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(extId));
      if (!sw) await new Promise((r) => setTimeout(r, 200));
    }
    if (!sw) throw new Error('service worker not found');
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: sw.targetId, flatten: true });
    cdp.listeners.push((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Runtime.exceptionThrown') swErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
      if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
        swErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
      }
    });
    await cdp.send('Runtime.enable', {}, sessionId);

    const sw$ = async (body) => {
      const r = await cdp.send('Runtime.evaluate', {
        expression: `(async () => { ${body} })()`, awaitPromise: true, returnByValue: true
      }, sessionId);
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const swTry = async (body) => { try { await sw$(body); return null; } catch (e) { return e.message; } };
    await sw$(SW_HELPERS.replace(/'ok';$/, "return 'ok';"));

    // ================= A. Normal tabs: switching accounts =================
    section('A. Normal tabs: save and switch accounts');
    const t1 = await sw$(`const t = await chrome.tabs.create({ url: '${BASE}/' }); await T.load(t.id); return t.id;`);
    check('large real tab id (the bug)', t1 > 0, t1);
    await sw$(`await T.nav(${t1}, '${BASE}/login?u=alice');`);
    let r = await sw$(`return T.read(${t1});`);
    check('logged in as alice', r.who === 'alice' && r.api === 'alice', r);

    await sw$(`await T.call('newSession', { tabId: ${t1} }); await T.load(${t1});`);
    r = await sw$(`return T.read(${t1});`);
    check('"+ New session" logs out', r.who === 'anonymous' && r.api === 'anonymous', r);
    check('"+ New session" clears page storage', !r.note && !/pref=/.test(r.cookie), r);

    await sw$(`await T.nav(${t1}, '${BASE}/login?u=bob');`);
    r = await sw$(`return T.read(${t1});`);
    check('logged in as bob', r.who === 'bob' && r.api === 'bob', r);

    let st = await sw$(`return T.state(${t1});`);
    const acc1 = st.sessions[0].id;
    const acc2 = st.sessions[1].id;
    check('two accounts saved, second active', st.sessions.length === 2 && st.activeId === acc2, st);

    await sw$(`await T.call('switchTo', { tabId: ${t1}, id: '${acc1}' }); await T.load(${t1});`);
    r = await sw$(`return T.read(${t1});`);
    check('switch to Account 1 -> alice', r.who === 'alice' && r.api === 'alice' && r.note === 'note-alice', r);
    await sw$(`await T.call('switchTo', { tabId: ${t1}, id: '${acc2}' }); await T.load(${t1});`);
    r = await sw$(`return T.read(${t1});`);
    check('switch back to Account 2 -> bob', r.who === 'bob' && r.api === 'bob' && r.note === 'note-bob', r);

    // ================= B. Separate tab with a new account =================
    section('B. "+ New separate tab": two logins side by side');
    await sw$(`await T.call('openInNewTab', { tabId: ${t1} });`);
    let iso = await sw$(`return T.isolated();`);
    check('separate tab created', iso.length === 1, iso);
    const t2 = iso[0][0];
    const acc3 = iso[0][1].sid;
    await sw$(`await T.load(${t2});`);
    r = await sw$(`return T.read(${t2});`);
    check('separate tab starts logged out', r.who === 'anonymous' && r.api === 'anonymous', r);

    await sw$(`await T.nav(${t2}, '${BASE}/login?u=carol');`);
    r = await sw$(`return T.read(${t2});`);
    check('login inside separate tab works (Set-Cookie captured)', r.who === 'carol', r);
    check('API calls in separate tab use its account', r.api === 'carol', r);
    check('document.cookie is separate', /pref=carol/.test(r.cookie) && !/pref=bob/.test(r.cookie), r.cookie);
    check('localStorage is separate', r.note === 'note-carol', r.note);
    check('tab title shows account', /^\[Account 3\] /.test(r.title), r.title);

    await sw$(`await chrome.tabs.reload(${t1}); await T.load(${t1});`);
    r = await sw$(`return T.read(${t1});`);
    check('normal tab still bob after separate login (your bug)', r.who === 'bob' && r.api === 'bob', r);
    check('normal tab storage untouched', r.note === 'note-bob' && /pref=bob/.test(r.cookie) && !/carol/.test(r.cookie), r);

    await sw$(`await chrome.tabs.reload(${t2}); await T.load(${t2});`);
    r = await sw$(`return T.read(${t2});`);
    check('separate tab keeps carol after reload', r.who === 'carol' && r.note === 'note-carol', r);

    await sw$(`await T.nav(${t2}, '${API_HOST}/');`);
    r = await sw$(`return T.read(${t2});`);
    check('separate account works on other subdomain', r.who === 'carol', r);
    await sw$(`await T.nav(${t2}, '${BASE}/');`);

    // ================= C. Change account inside a separate tab =================
    section('C. Switch account inside a separate tab');
    await sw$(`await T.call('switchTo', { tabId: ${t2}, id: '${acc1}' }); await T.load(${t2});`);
    r = await sw$(`return T.read(${t2});`);
    check('separate tab switched to alice (the error you saw)', r.who === 'alice' && r.api === 'alice', r);
    check('title follows the switch', /^\[Account 1\] /.test(r.title), r.title);
    let err = await swTry(`await T.call('switchTo', { tabId: ${t2}, id: '${acc2}' });`);
    check("can't pick the normal tabs' account in a separate tab", /normal tabs/.test(err || ''), err);
    err = await swTry(`await T.call('switchTo', { tabId: ${t1}, id: '${acc1}' });`);
    check("can't switch normal tabs to an account open in a separate tab", /separate tab/.test(err || ''), err);
    r = await sw$(`return T.read(${t1});`);
    check('normal tab still bob', r.who === 'bob', r);

    // ================= C2. New account inside a separate tab =================
    section('C2. "+ New account in this tab"');
    err = await swTry(`await T.call('newAccountInTab', { tabId: ${t1} });`);
    check('not offered in a normal tab', /normal tab/.test(err || ''), err);
    await sw$(`await T.call('newAccountInTab', { tabId: ${t2} }); await T.load(${t2});`);
    r = await sw$(`return T.read(${t2});`);
    check('separate tab now logged out with a new account', r.who === 'anonymous' && r.api === 'anonymous' && !r.note, r);
    check('title shows the new account', /^\[Account 4\] /.test(r.title), r.title);
    await sw$(`await T.nav(${t2}, '${BASE}/login?u=dave');`);
    r = await sw$(`return T.read(${t2});`);
    check('log in as dave in that tab', r.who === 'dave' && r.api === 'dave' && r.note === 'note-dave', r);
    r = await sw$(`await chrome.tabs.reload(${t1}); await T.load(${t1}); return T.read(${t1});`);
    check('normal tab still bob', r.who === 'bob' && r.note === 'note-bob', r);
    st = await sw$(`return T.state(${t1});`);
    check('4 accounts saved', st.sessions.length === 4, st.sessions.map((s) => s.name));
    await sw$(`await T.call('switchTo', { tabId: ${t2}, id: '${acc1}' }); await T.load(${t2});`);
    r = await sw$(`return T.read(${t2});`);
    check('switch that tab back to alice', r.who === 'alice', r);

    // ================= D. Links opened from a separate tab =================
    section('D. Links opened from a separate tab keep its account');
    await sw$(`await chrome.scripting.executeScript({ target: { tabId: ${t2} }, func: () => document.getElementById('newtab').click() });`);
    await sw$(`await T.sleep(800);`);
    iso = await sw$(`return T.isolated();`);
    const t3 = iso.map(([id]) => id).find((id) => id !== t2);
    check('new tab from link is separate too', iso.length === 2 && !!t3, iso);
    if (t3) {
      await sw$(`await T.load(${t3});`);
      r = await sw$(`return T.read(${t3});`);
      check('link tab uses alice', r.who === 'alice' && r.api === 'alice', r);
      await sw$(`await chrome.tabs.remove(${t3}); await T.sleep(300);`);
    }

    // ================= E. Logout in separate tab, back to normal =================
    section('E. Logout in separate tab, then make it a normal tab');
    await sw$(`await T.nav(${t2}, '${BASE}/logout');`);
    r = await sw$(`return T.read(${t2});`);
    check('logout in separate tab', r.who === 'anonymous', r);
    r = await sw$(`await chrome.tabs.reload(${t1}); await T.load(${t1}); return T.read(${t1});`);
    check('normal tab not logged out', r.who === 'bob', r);
    await sw$(`await T.nav(${t2}, '${BASE}/login?u=alice');`);
    await sw$(`await T.call('returnToNormal', { tabId: ${t2} }); await T.load(${t2});`);
    r = await sw$(`return T.read(${t2});`);
    check('"Make it a normal tab" -> shared login (bob)', r.who === 'bob' && r.note === 'note-bob' && !/^\[/.test(r.title), r);
    iso = await sw$(`return T.isolated();`);
    check('no separate tabs left', iso.length === 0, iso);
    let rules = await sw$(`return (await chrome.declarativeNetRequest.getSessionRules()).length;`);
    check('network rules cleaned up', rules === 0, rules);

    // ================= F. Saved separate account survives closing the tab =================
    section('F. Reopen a saved account in a separate tab');
    await sw$(`await T.call('openInNewTab', { tabId: ${t1}, id: '${acc3}' });`);
    iso = await sw$(`return T.isolated();`);
    const t4 = iso[0] && iso[0][0];
    await sw$(`await T.load(${t4});`);
    r = await sw$(`return T.read(${t4});`);
    check('Account 3 still logged in as carol', r.who === 'carol' && r.note === 'note-carol', r);
    await sw$(`await chrome.tabs.remove(${t4}); await T.sleep(1200);`);
    st = await sw$(`return T.state(${t1});`);
    check('closing tab keeps the account saved', st.sessions.some((s) => s.id === acc3), st.sessions.map((s) => s.name));
    rules = await sw$(`return (await chrome.declarativeNetRequest.getSessionRules()).length;`);
    check('rules removed when tab closed', rules === 0, rules);

    // Right-click "Open link in new tab as" uses openInNewTab with the link URL.
    await sw$(`await T.call('openInNewTab', { tabId: ${t1}, id: '${acc1}' }); await T.sleep(100);`);
    iso = await sw$(`return T.isolated();`);
    const t5 = iso[0] && iso[0][0];
    await sw$(`await T.load(${t5});`);
    r = await sw$(`return T.read(${t5});`);
    check('two separate tabs at once possible (alice)', r.who === 'alice', r);
    await sw$(`await openInNewTab(${t1}, '${acc3}', '${BASE}/?from=link'); await T.sleep(100);`);
    iso = await sw$(`return T.isolated();`);
    const t6 = iso.map(([id]) => id).find((id) => id !== t5);
    await sw$(`await T.load(${t6});`);
    r = await sw$(`return T.read(${t6});`);
    check('right-click "open link as" opens the link as carol', r.who === 'carol' && /from=link/.test(r.url), r);
    r = await sw$(`return T.read(${t5});`);
    check('alice tab unaffected by carol tab', r.who === 'alice', r);
    r = await sw$(`await chrome.tabs.reload(${t1}); await T.load(${t1}); return T.read(${t1});`);
    check('normal tab still bob with two separate tabs open', r.who === 'bob', r);

    // ================= G. Backup =================
    section('G. Backup export / import');
    const backup = await sw$(`return T.call('exportAll', {});`);
    const count = Object.values(backup.sites).reduce((n, s) => n + s.sessions.length, 0);
    check('export contains 4 accounts', count === 4, count);
    const res = await sw$(`return T.call('importAll', { backup: ${JSON.stringify(backup)}, replace: false });`);
    check('import of same backup updates, adds none', res.added === 0, res);
  } finally {
    section('Service worker errors/warnings');
    const relevant = swErrors.filter((e) => !/readWebStorage failed|writeWebStorage failed/.test(e));
    if (relevant.length) relevant.forEach((e) => console.log('  ' + e)); else console.log('  none');
    // Close Chrome cleanly, then remove its temporary profile (helper processes may
    // still be writing for a moment, so retry and never fail the run on cleanup).
    const exited = new Promise((r) => proc.once('exit', r));
    await Promise.race([cdp.send('Browser.close').catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
    await Promise.race([exited, new Promise((r) => setTimeout(r, 5000))]);
    proc.kill();
    server.close();
    for (let i = 0; i < 10; i++) {
      try { fs.rmSync(profile, { recursive: true, force: true }); break; } catch {
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    if (fs.existsSync(profile)) console.log(`(could not remove temporary profile ${profile})`);
  }
  console.log(`\n${failures ? failures + ' FAILED' : 'ALL PASSED'}`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error('ERROR', e); process.exit(2); });
