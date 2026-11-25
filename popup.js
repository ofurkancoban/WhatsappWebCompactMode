'use strict';

const DEFAULTS = {
  enabled: true,
  mode: 'auto',
  aura: true,
  blur: false,
  sound: 'default',
  soundVolume: 0.8,
  contactSounds: {},
  contactColors: {},
  favorites: [],
  focus: false,
  collapseLong: true,
  tabBadge: true,
  textScale: 1,
  msgGap: 0,
  quietOn: false,
  quietFrom: '23:00',
  quietTo: '08:00',
  quietFav: true,
  autoBlurAway: false,
  autoBlurIdle: 0,
  lockIdle: 0,
  statusSaver: true,
  statusAutoSave: false,
  quickReplies: ['On my way!', "I'll call you back.", 'Thanks!', 'Sounds good 👍'],
  chatTheme: null
};

const MAX_SOUND_BYTES = 1.5 * 1024 * 1024;
let customSound = '';


function paint(s) {
  document.getElementById('foot').textContent = 'Below 900px wide: single pane, tab bar, avatar rail · Alt T turns it off';
  document.getElementById('enabled').checked = s.enabled;
  document.getElementById('aura').checked = s.aura !== false;
  document.getElementById('blur').checked = !!s.blur;
  document.querySelectorAll('.seg').forEach((seg) => {
    seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === s[seg.dataset.key]));
  });
  document.querySelectorAll('#sounds button').forEach((b) => b.classList.toggle('on', b.dataset.v === s.sound));
  document.getElementById('vol').value = String(s.soundVolume);
  current = s;
  paintContacts(s.contactSounds || {});
  paintExtras(s);
}

let current = DEFAULTS;

function preview(name) {
  if (name === 'default') return;
  globalThis.__tickerSounds?.play(name, current.soundVolume, customSound);
}

// The toolbar popup closes when a file dialog opens, losing the pick:
// uploads happen in a tab copy of this page instead.
const inTab = location.hash === '#upload';

function pickFile() {
  if (inTab) document.getElementById('file').click();
  else chrome.tabs.create({ url: chrome.runtime.getURL('popup.html#upload') });
}

const CHECKS = ['focus', 'collapseLong', 'tabBadge', 'quietOn', 'quietFav', 'autoBlurAway', 'statusSaver', 'statusAutoSave'];
const OFF_BY_DEFAULT = ['focus', 'quietOn', 'autoBlurAway', 'statusAutoSave'];
const PICKS = ['autoBlurIdle', 'lockIdle'];

function paintExtras(s) {
  for (const k of CHECKS) document.getElementById(k).checked = OFF_BY_DEFAULT.includes(k) ? !!s[k] : s[k] !== false;
  for (const k of PICKS) document.getElementById(k).value = String(Number(s[k]) || 0);
  for (const k of ['quietFrom', 'quietTo']) {
    const el = document.getElementById(k);
    if (document.activeElement !== el) el.value = s[k];
  }
  document.getElementById('textScale').value = String(s.textScale);
  document.getElementById('textScaleV').textContent = Math.round(s.textScale * 100) + '%';
  document.getElementById('msgGap').value = String(s.msgGap);
  document.getElementById('msgGapV').textContent = s.msgGap + 'px';
  const qr = document.getElementById('quickReplies');
  if (document.activeElement !== qr) qr.value = (s.quickReplies || []).join('\n');
  const box = document.getElementById('favs');
  box.textContent = '';
  for (const name of s.favorites || []) {
    const row = document.createElement('div');
    row.className = 'per-row';
    const label = document.createElement('span');
    label.className = 'per-name';
    label.textContent = '★ ' + name;
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'per-rm';
    rm.textContent = '✕';
    rm.addEventListener('click', () => set({ favorites: (current.favorites || []).filter((x) => x !== name) }));
    row.append(label, rm);
    box.appendChild(row);
  }
  box.hidden = !(s.favorites || []).length;
}

function bindExtras() {
  for (const k of CHECKS) document.getElementById(k).addEventListener('change', (e) => set({ [k]: e.target.checked }));
  for (const k of PICKS) document.getElementById(k).addEventListener('change', (e) => set({ [k]: Number(e.target.value) }));
  bindPin();
  for (const k of ['quietFrom', 'quietTo']) document.getElementById(k).addEventListener('change', (e) => set({ [k]: e.target.value }));
  document.getElementById('textScale').addEventListener('input', (e) => set({ textScale: Number(e.target.value) }));
  document.getElementById('msgGap').addEventListener('input', (e) => set({ msgGap: Number(e.target.value) }));
  const qr = document.getElementById('quickReplies');
  const saveQr = () => set({ quickReplies: qr.value.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 30) });
  qr.addEventListener('change', saveQr);
  qr.addEventListener('blur', saveQr);
}

function soundOptions() {
  return { default: 'WhatsApp', ...(globalThis.__tickerSounds?.NAMES || {}), custom: 'Custom' };
}

// per contact list: name, sound picker (plays on change), remove
function paintContacts(map) {
  const box = document.getElementById('per');
  box.textContent = '';
  const names = Object.keys(map).sort((a, b) => a.localeCompare(b));
  box.hidden = !names.length;
  for (const name of names) {
    const row = document.createElement('div');
    row.className = 'per-row';
    const label = document.createElement('span');
    label.className = 'per-name';
    label.textContent = name;
    label.title = name;
    const sel = document.createElement('select');
    for (const [key, text] of Object.entries(soundOptions())) {
      const o = document.createElement('option');
      o.value = key;
      o.textContent = text;
      o.selected = map[name] === key;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => {
      set({ contactSounds: { ...current.contactSounds, [name]: sel.value } });
      preview(sel.value);
    });
    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'per-rm';
    rm.title = 'Remove';
    rm.textContent = '✕';
    rm.addEventListener('click', () => {
      const next = { ...current.contactSounds };
      delete next[name];
      set({ contactSounds: next });
    });
    row.append(label, sel, rm);
    box.appendChild(row);
  }
}

function buildSounds() {
  if (inTab) document.body.classList.add('tab');
  const box = document.getElementById('sounds');
  const names = { default: 'WhatsApp', ...(globalThis.__tickerSounds?.NAMES || {}), custom: 'Custom' };
  for (const [key, label] of Object.entries(names)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.v = key;
    b.textContent = label;
    b.addEventListener('click', () => {
      if (key === 'custom' && !customSound) { pickFile(); return; }
      set({ sound: key });
      preview(key);
    });
    box.appendChild(b);
  }
  document.getElementById('vol').addEventListener('change', (e) => set({ soundVolume: Number(e.target.value) }));
  document.getElementById('test').addEventListener('click', () => preview(current.sound));
  document.getElementById('upload').addEventListener('click', pickFile);
  document.getElementById('file').addEventListener('change', (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    const label = document.getElementById('fileName');
    if (f.size > MAX_SOUND_BYTES) { label.textContent = 'too big (max 1.5 MB)'; return; }
    const r = new FileReader();
    r.onload = () => {
      customSound = String(r.result);
      chrome.storage.local.set({ customSound, customSoundName: f.name }, () => {
        label.textContent = f.name;
        set({ sound: 'custom' });
        preview('custom');
      });
    };
    r.readAsDataURL(f);
  });
  chrome.storage.local.get({ customSound: '', customSoundName: '' }, (l) => {
    customSound = l.customSound;
    if (l.customSoundName) document.getElementById('fileName').textContent = l.customSoundName;
  });
}

function set(patch) {
  chrome.storage.sync.set(patch);
}

chrome.storage.sync.get(DEFAULTS, (s) => {
  document.querySelectorAll('.seg').forEach((seg) => {
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) set({ [seg.dataset.key]: b.dataset.v });
    });
  });

  document.getElementById('enabled').addEventListener('change', (e) => set({ enabled: e.target.checked }));
  document.getElementById('aura').addEventListener('change', (e) => set({ aura: e.target.checked }));
  document.getElementById('blur').addEventListener('change', (e) => set({ blur: e.target.checked }));
  buildSounds();
  bindExtras();

  paint(s);
});

chrome.storage.onChanged.addListener((_, area) => {
  if (area === 'sync') chrome.storage.sync.get(DEFAULTS, paint);
});

// ---- screen lock PIN ----
// Stored in chrome.storage.local only, as SHA-256(salt + PIN).

// sha256 / randomSalt come from pin.js

let pinHash = '';
let pinSalt = '';

function paintPin() {
  const has = !!pinHash;
  document.getElementById('pinState').textContent = has ? 'Set' : 'Not set';
  document.getElementById('pinOld').hidden = !has;
  document.getElementById('pinRemove').hidden = !has;
  document.getElementById('pinSave').textContent = has ? 'Change PIN' : 'Set PIN';
  document.getElementById('lockNow').disabled = !has;
  document.getElementById('lockIdle').disabled = !has;
}

function pinMsg(text, ok) {
  const m = document.getElementById('pinMsg');
  m.textContent = text;
  m.className = 'note ' + (ok ? 'ok' : 'bad');
}

async function checkOld() {
  if (!pinHash) return true;
  const old = document.getElementById('pinOld').value;
  return !!old && (await sha256(pinSalt + old)) === pinHash;
}

function bindPin() {
  chrome.storage.local.get({ lockHash: '', lockSalt: '' }, (l) => {
    pinHash = l.lockHash;
    pinSalt = l.lockSalt;
    paintPin();
  });
  document.getElementById('pinSave').addEventListener('click', async () => {
    const pin = document.getElementById('pinNew').value;
    if (!/^\d{4,12}$/.test(pin)) { pinMsg('Use 4 to 12 digits'); return; }
    if (!(await checkOld())) { pinMsg('Current PIN is wrong'); return; }
    const salt = randomSalt();
    const hash = await sha256(salt + pin);
    chrome.storage.local.set({ lockHash: hash, lockSalt: salt, lockLen: pin.length }, () => {
      pinHash = hash;
      pinSalt = salt;
      document.getElementById('pinNew').value = '';
      document.getElementById('pinOld').value = '';
      paintPin();
      pinMsg('PIN saved', true);
    });
  });
  document.getElementById('pinRemove').addEventListener('click', async () => {
    if (!(await checkOld())) { pinMsg('Enter your current PIN to remove it'); return; }
    chrome.storage.local.set({ lockHash: '', lockSalt: '', lockLen: 0, locked: false }, () => {
      pinHash = '';
      pinSalt = '';
      document.getElementById('pinOld').value = '';
      set({ lockIdle: 0 });
      paintPin();
      pinMsg('PIN removed', true);
    });
  });
  document.getElementById('lockNow').addEventListener('click', () => {
    if (!pinHash) return;
    chrome.storage.local.set({ locked: true }, () => window.close());
  });
}

// ---- WhatsApp page check (compact.js "health") ----
// Shows what Compact could not find on WhatsApp's page at its last check.
function paintHealth(h) {
  const el = document.getElementById('health');
  el.hidden = !h || h.ok;
  if (el.hidden) return;
  el.textContent = 'WhatsApp changed its page; Compact may not work fully. Missing: ' + h.missing.join(', ') + '.';
}
chrome.storage.local.get({ health: null }, (l) => paintHealth(l.health));
chrome.storage.onChanged.addListener((c, area) => { if (area === 'local' && c.health) paintHealth(c.health.newValue); });
