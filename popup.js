const $ = (id) => document.getElementById(id);
// Avatar colours for accounts without a colour label.
const COLORS = ['#4f46e5', '#0891b2', '#16a34a', '#ea580c', '#db2777', '#7c3aed', '#ca8a04', '#dc2626'];
const SEARCH_MIN_ACCOUNTS = 5;

let tabId = null;
let state = null;
let openPaletteFor = null; // account id whose colour picker is open

function send(type, extra = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, tabId, ...extra }, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res || !res.ok) return reject(new Error(res ? res.error : 'No response'));
      resolve(res.result);
    });
  });
}

function showError(msg) {
  $('error').textContent = msg;
  $('error').hidden = !msg;
}

function timeAgo(ts) {
  if (!ts) return '';
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

function setBusy(busy) {
  document.querySelectorAll('button').forEach((b) => { b.disabled = busy; });
  document.body.style.pointerEvents = busy ? 'none' : '';
}

async function run(type, extra, closeAfter) {
  showError('');
  setBusy(true);
  try {
    await send(type, extra);
    if (closeAfter) return window.close();
    await refresh();
  } catch (e) {
    showError(e.message);
  } finally {
    setBusy(false);
  }
}

function startRename(li, s) {
  const nameEl = li.querySelector('.name');
  const input = document.createElement('input');
  input.className = 'name-input';
  input.value = s.name;
  nameEl.replaceWith(input);
  input.focus();
  input.select();
  input.addEventListener('click', (e) => e.stopPropagation());
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    if (save && input.value.trim() && input.value.trim() !== s.name) {
      run('rename', { domain: state.domain, id: s.id, name: input.value });
    } else {
      refresh();
    }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

function iconButton(label, title, onClick) {
  const b = document.createElement('button');
  b.className = 'icon-btn';
  b.title = title;
  b.textContent = label;
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick(b); });
  return b;
}

function render() {
  const list = $('list');
  list.innerHTML = '';
  $('empty').hidden = state.sessions.length > 0;

  const separateTab = !!state.tabSid;
  $('tabBanner').hidden = !separateTab;
  if (separateTab) {
    const mine = state.sessions.find((s) => s.id === state.tabSid);
    $('tabAccount').textContent = mine ? mine.name : '';
  }

  const query = $('search').value.trim().toLowerCase();
  const matches = (s) => !query || s.name.toLowerCase().includes(query) ||
    (msColor(s.color) && msColor(s.color).name.toLowerCase() === query);
  $('noMatch').hidden = !query || state.sessions.some(matches);

  state.sessions.forEach((s, i) => {
    if (!matches(s)) return;
    const isGlobal = s.id === state.activeId;     // used by normal tabs
    const isThisTab = s.id === state.tabSid;      // used by this separate tab
    const current = separateTab ? isThisTab : isGlobal;
    // In a separate tab you can't pick the normal tabs' account; in a normal tab you
    // can't pick an account that is open in a separate tab.
    const locked = !current && (separateTab ? isGlobal : s.inTabs > 0);

    const li = document.createElement('li');
    if (current) li.classList.add('active');
    if (locked) li.classList.add('locked');

    const avatar = document.createElement('div');
    avatar.className = 'avatar';
    const label = msColor(s.color);
    avatar.style.background = label ? label.hex : COLORS[i % COLORS.length];
    if (label) {
      avatar.classList.add('labelled');
      avatar.style.setProperty('--label', label.hex);
    }
    avatar.title = label ? `${label.name} label. Click to change.` : 'Click to add a colour label';
    avatar.textContent = (s.name.trim()[0] || '?').toUpperCase();
    avatar.addEventListener('click', (e) => {
      e.stopPropagation();
      openPaletteFor = openPaletteFor === s.id ? null : s.id;
      render();
    });

    const info = document.createElement('div');
    info.className = 'info';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = s.name;
    const addTag = (text, cls) => {
      const tag = document.createElement('span');
      tag.className = `tag ${cls || ''}`;
      tag.textContent = text;
      name.appendChild(tag);
    };
    if (separateTab) {
      if (isThisTab) addTag('THIS TAB', 'tab');
      if (isGlobal) addTag('NORMAL TABS');
    } else if (isGlobal) {
      addTag('ACTIVE');
    }

    const meta = document.createElement('div');
    meta.className = 'meta';
    if (current) meta.textContent = 'Currently in use';
    else if (s.inTabs > 0) meta.textContent = `Open in ${s.inTabs} separate tab${s.inTabs > 1 ? 's' : ''}`;
    else if (separateTab && isGlobal) meta.textContent = 'Used by your normal tabs';
    else meta.textContent = `Saved ${timeAgo(s.updatedAt)}`;
    info.append(name, meta);

    li.append(avatar, info);

    if (!isGlobal) {
      li.appendChild(iconButton('⧉', 'Open this account in a new separate tab',
        () => run('openInNewTab', { id: s.id }, true)));
    }
    li.appendChild(iconButton('✎', 'Rename', () => startRename(li, s)));
    if (!current && !s.inTabs) {
      li.appendChild(iconButton('🗑', 'Delete saved session', (b) => {
        if (!b.classList.contains('confirm')) {
          b.classList.add('confirm');
          b.textContent = 'Delete?';
          setTimeout(() => { b.classList.remove('confirm'); b.textContent = '🗑'; }, 3000);
          return;
        }
        run('delete', { domain: state.domain, id: s.id });
      }));
    }

    if (!current && !locked) {
      li.dataset.switchable = '1';
      li.addEventListener('click', () => run('switchTo', { id: s.id }, true));
    }
    list.appendChild(li);
    if (openPaletteFor === s.id) list.appendChild(paletteRow(s));
  });
}

function paletteRow(s) {
  const row = document.createElement('li');
  row.className = 'palette-row';
  const pick = (color) => { openPaletteFor = null; run('setColor', { domain: state.domain, id: s.id, color }); };

  const none = document.createElement('button');
  none.className = `swatch none${s.color ? '' : ' selected'}`;
  none.title = 'No colour';
  none.textContent = '×';
  none.addEventListener('click', () => pick(null));
  row.appendChild(none);

  for (const c of MS_PALETTE) {
    const b = document.createElement('button');
    b.className = `swatch${s.color === c.id ? ' selected' : ''}`;
    b.style.background = c.hex;
    b.title = c.name;
    b.addEventListener('click', () => pick(c.id));
    row.appendChild(b);
  }
  return row;
}

async function refresh() {
  state = await send('getState');
  $('unsupported').hidden = state.supported;
  $('content').hidden = !state.supported;
  $('actions').hidden = !state.supported;
  if (!state.supported) return;
  $('domain').textContent = state.label || state.domain;
  const separateTab = !!state.tabSid;
  $('newBtn').hidden = separateTab;
  $('newInTabBtn').hidden = !separateTab;
  // The live login is auto-saved once a session is active.
  $('saveBtn').hidden = separateTab || !!state.activeId;
  const showSearch = state.sessions.length >= SEARCH_MIN_ACCOUNTS;
  $('searchBox').hidden = !showSearch;
  if (!showSearch) $('search').value = '';
  render();
  if (showSearch && document.activeElement === document.body) $('search').focus();
}

$('search').addEventListener('input', () => { openPaletteFor = null; render(); });
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    // Switch to the first matching account.
    const first = $('list').querySelector('li[data-switchable]');
    if (first) first.click();
  } else if (e.key === 'Escape' && $('search').value) {
    e.preventDefault();
    $('search').value = '';
    render();
  }
});

$('newBtn').addEventListener('click', () => run('newSession', {}, true));
$('saveBtn').addEventListener('click', () => run('saveCurrent'));
$('newTabBtn').addEventListener('click', () => run('openInNewTab', {}, true));
$('newInTabBtn').addEventListener('click', () => run('newAccountInTab', {}, true));
$('normalBtn').addEventListener('click', () => run('returnToNormal', {}, true));
$('backupBtn').addEventListener('click', () => { chrome.runtime.openOptionsPage(); window.close(); });

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab.id;
  try { await refresh(); } catch (e) { showError(e.message); }
})();
