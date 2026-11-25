// Welcome guide: four steps, opened once on install (background.js) and
// from the popup footer. Choices are saved right away.
(() => {
  'use strict';

  const steps = Array.from(document.querySelectorAll('.step'));
  const dots = document.getElementById('dots');
  const next = document.getElementById('next');
  const back = document.getElementById('back');
  let at = 0;

  steps.forEach((_, i) => {
    const d = document.createElement('button');
    d.type = 'button';
    d.setAttribute('aria-label', `Step ${i + 1}`);
    d.addEventListener('click', () => go(i));
    dots.appendChild(d);
  });

  function go(i) {
    at = Math.max(0, Math.min(steps.length - 1, i));
    steps.forEach((s, k) => s.classList.toggle('on', k === at));
    Array.from(dots.children).forEach((d, k) => d.classList.toggle('on', k === at));
    back.style.visibility = at === 0 ? 'hidden' : 'visible';
    next.textContent = at === steps.length - 1 ? 'Open WhatsApp Web' : 'Next';
    document.getElementById('progress').style.width = `${((at + 1) / steps.length) * 100}%`;
  }

  function finish() {
    window.location.href = 'https://web.whatsapp.com/';
  }

  next.addEventListener('click', () => (at === steps.length - 1 ? finish() : go(at + 1)));
  back.addEventListener('click', () => go(at - 1));
  document.getElementById('skip').addEventListener('click', finish);
  document.addEventListener('keydown', (e) => {
    if (e.target.matches('input')) return;
    if (e.key === 'ArrowRight') go(at + 1);
    if (e.key === 'ArrowLeft') go(at - 1);
  });

  // ---- sound ----
  const S = globalThis.__tickerSounds;
  let volume = 0.8;
  const box = document.getElementById('sounds');
  const names = { default: 'WhatsApp', ...(S ? S.NAMES : {}) };

  function paintSound(cur) {
    box.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.v === cur));
  }

  for (const [key, label] of Object.entries(names)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.v = key;
    b.textContent = label;
    b.addEventListener('click', () => {
      chrome.storage.sync.set({ sound: key });
      paintSound(key);
      if (key !== 'default' && S) S.play(key, volume);
    });
    box.appendChild(b);
  }

  const vol = document.getElementById('vol');
  vol.addEventListener('change', () => {
    volume = Number(vol.value);
    chrome.storage.sync.set({ soundVolume: volume });
    const cur = box.querySelector('.on');
    if (cur && cur.dataset.v !== 'default' && S) S.play(cur.dataset.v, volume);
  });

  chrome.storage.sync.get({ sound: 'default', soundVolume: 0.8, autoBlurAway: false }, (s) => {
    volume = s.soundVolume;
    vol.value = String(volume);
    paintSound(s.sound);
    document.getElementById('autoBlurAway').checked = !!s.autoBlurAway;
  });

  // ---- privacy ----
  document.getElementById('autoBlurAway').addEventListener('change', (e) => {
    chrome.storage.sync.set({ autoBlurAway: e.target.checked });
  });

  const pinMsg = (text, ok) => {
    const m = document.getElementById('pinMsg');
    m.textContent = text;
    m.className = 'msg ' + (ok ? 'ok' : 'bad');
  };

  chrome.storage.local.get({ lockHash: '' }, (l) => {
    if (!l.lockHash) return;
    // changing an existing PIN needs the current one: that lives in the popup
    document.getElementById('pinState').textContent = 'A PIN is already set. Change it from the toolbar icon.';
    document.querySelector('.pinrow').hidden = true;
  });

  document.getElementById('pinSave').addEventListener('click', async () => {
    const input = document.getElementById('pin');
    const err = await savePin(input.value);
    if (err) { pinMsg(err); return; }
    input.value = '';
    document.querySelector('.pinrow').hidden = true;
    pinMsg('PIN saved. Press Alt L on WhatsApp Web to lock.', true);
  });
  document.getElementById('pin').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') document.getElementById('pinSave').click();
  });

  go(0);
})();
