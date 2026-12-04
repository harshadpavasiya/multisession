const $ = (id) => document.getElementById(id);

function send(type, extra = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ type, ...extra }, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res || !res.ok) return reject(new Error(res ? res.error : 'No response'));
      resolve(res.result);
    });
  });
}

function status(msg, ok) {
  const el = $('status');
  el.textContent = msg;
  el.className = `status ${ok ? 'ok' : 'err'}`;
  el.hidden = false;
}

function busy(b) {
  document.querySelectorAll('button').forEach((x) => { x.disabled = b; });
}

// ---------- Encryption (PBKDF2-SHA256 -> AES-256-GCM) ----------

const KDF_ITERATIONS = 600000;

function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function fromB64(b64) {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
}

async function deriveKey(password, salt, iterations) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptBackup(backup, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, KDF_ITERATIONS);
  const plain = new TextEncoder().encode(JSON.stringify(backup));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
  return {
    app: backup.app,
    version: backup.version,
    exportedAt: backup.exportedAt,
    encrypted: true,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: KDF_ITERATIONS, salt: toB64(salt) },
    cipher: { name: 'AES-GCM', iv: toB64(iv) },
    data: toB64(cipher)
  };
}

async function decryptBackup(file, password) {
  if (!file.kdf || !file.cipher || typeof file.data !== 'string') {
    throw new Error('The backup file is damaged.');
  }
  const key = await deriveKey(password, fromB64(file.kdf.salt), file.kdf.iterations);
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(file.cipher.iv) }, key, fromB64(file.data));
  } catch {
    throw new Error('Wrong password, or the backup file is damaged.');
  }
  return JSON.parse(new TextDecoder().decode(plain));
}

// ---------- Export ----------

$('encrypt').addEventListener('change', () => {
  const on = $('encrypt').checked;
  $('pwFields').hidden = !on;
  $('plainWarn').hidden = on;
});

$('exportBtn').addEventListener('click', async () => {
  const encrypt = $('encrypt').checked;
  const pw = $('pw').value;
  if (encrypt) {
    if (pw.length < 8) return status('The password must be at least 8 characters.', false);
    if (pw !== $('pw2').value) return status('The two passwords do not match.', false);
  }

  busy(true);
  try {
    const backup = await send('exportAll');
    const sites = Object.keys(backup.sites).length;
    const accounts = Object.values(backup.sites).reduce((n, s) => n + s.sessions.length, 0);
    if (!accounts) return status('There are no saved accounts to export yet.', false);

    const out = encrypt ? await encryptBackup(backup, pw) : backup;
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `multisession-backup-${new Date().toISOString().slice(0, 10)}${encrypt ? '-protected' : ''}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $('pw').value = '';
    $('pw2').value = '';
    status(`Exported ${accounts} account(s) across ${sites} site(s)${encrypt ? ', protected with your password' : ''}.`, true);
  } catch (e) {
    status(e.message, false);
  } finally {
    busy(false);
  }
});

// ---------- Import ----------

$('importBtn').addEventListener('click', () => $('file').click());

$('file').addEventListener('change', async () => {
  const file = $('file').files[0];
  $('file').value = '';
  if (!file) return;
  const replace = $('replace').checked;

  busy(true);
  try {
    let backup;
    try { backup = JSON.parse(await file.text()); } catch { throw new Error('The file is not valid JSON.'); }

    if (backup && backup.encrypted) {
      const pw = $('importPw').value;
      if (!pw) throw new Error('This backup is password protected. Enter its password above, then choose the file again.');
      backup = await decryptBackup(backup, pw);
    }

    if (replace && !confirm('This deletes all accounts you have saved now and replaces them with the backup. Continue?')) return;

    const r = await send('importAll', { backup, replace });
    $('importPw').value = '';
    status(`Imported ${r.sites} site(s): ${r.added} account(s) added, ${r.updated} updated.`, true);
  } catch (e) {
    status(e.message, false);
  } finally {
    busy(false);
  }
});

// ---------- Site groups ----------

function groupStatus(msg, ok) {
  const el = $('groupStatus');
  el.textContent = msg;
  el.className = `status ${ok ? 'ok' : 'err'}`;
  el.hidden = !msg;
}

function addGroupCard(g = { id: '', name: '', domains: [] }) {
  const card = document.createElement('div');
  card.className = 'group';
  card.dataset.id = g.id || '';

  const head = document.createElement('div');
  head.className = 'group-head';
  const name = document.createElement('input');
  name.className = 'g-name';
  name.placeholder = 'Group name, e.g. Google';
  name.value = g.name;
  const remove = document.createElement('button');
  remove.className = 'remove-btn';
  remove.textContent = 'Remove';
  remove.addEventListener('click', () => card.remove());
  head.append(name, remove);

  const domains = document.createElement('textarea');
  domains.className = 'g-domains';
  domains.placeholder = 'google.com\nyoutube.com';
  domains.value = g.domains.join('\n');

  card.append(head, domains);
  $('groups').appendChild(card);
  return card;
}

function readGroupCards() {
  return [...document.querySelectorAll('#groups .group')].map((card) => ({
    id: card.dataset.id,
    name: card.querySelector('.g-name').value,
    domains: card.querySelector('.g-domains').value.split(/[\n,\s]+/).filter(Boolean)
  }));
}

async function loadGroups() {
  $('groups').innerHTML = '';
  const groups = await send('getGroups');
  groups.forEach((g) => addGroupCard(g));
}

$('addGroupBtn').addEventListener('click', () => addGroupCard().querySelector('.g-name').focus());

$('saveGroupsBtn').addEventListener('click', async () => {
  busy(true);
  try {
    await send('saveGroups', { groups: readGroupCards() });
    await loadGroups();
    groupStatus('Groups saved.', true);
  } catch (e) {
    groupStatus(e.message, false);
  } finally {
    busy(false);
  }
});

loadGroups().catch((e) => groupStatus(e.message, false));
