// Fake chrome.* API so the real popup.html / options.html can be rendered for
// store screenshots outside the extension. Scenario chosen with ?s=...
(() => {
  const scenario = new URLSearchParams(location.search).get('s') || 'list';
  const ago = (min) => Date.now() - min * 60000;

  const accounts = [
    { id: 'a1', name: 'Work', color: 'blue', updatedAt: ago(2), inTabs: 0 },
    { id: 'a2', name: 'Personal', color: 'red', updatedAt: ago(35), inTabs: 1 },
    { id: 'a3', name: 'Freelance', color: 'green', updatedAt: ago(180), inTabs: 0 },
    { id: 'a4', name: 'Client - Acme', color: 'orange', updatedAt: ago(60 * 26), inTabs: 0 },
    { id: 'a5', name: 'Shop admin', color: 'purple', updatedAt: ago(60 * 50), inTabs: 0 },
    { id: 'a6', name: 'Testing', color: null, updatedAt: ago(60 * 24 * 6), inTabs: 0 }
  ];

  const states = {
    list: {
      supported: true, domain: 'group:demo', label: 'Example Suite: example.com, example-mail.com',
      activeId: 'a1', tabSid: null, sessions: accounts
    },
    separate: {
      supported: true, domain: 'group:demo', label: 'Example Suite: example.com, example-mail.com',
      activeId: 'a1', tabSid: 'a2', sessions: accounts.slice(0, 4)
    }
  };

  const groups = [
    { id: 'g1', name: 'Example Suite', domains: ['example.com', 'example-mail.com', 'example-video.com'] },
    { id: 'g2', name: 'Office tools', domains: ['office-example.com', 'docs-example.net'] }
  ];

  const results = {
    getState: () => states[scenario] || states.list,
    getGroups: () => groups
  };

  const fake = {
    runtime: {
      lastError: null,
      sendMessage(msg, cb) {
        const fn = results[msg.type];
        cb({ ok: true, result: fn ? fn() : null });
      },
      openOptionsPage() {}
    },
    tabs: { query: async () => [{ id: 1 }] }
  };
  Object.defineProperty(window, 'chrome', { value: fake, configurable: true, writable: true });
})();
