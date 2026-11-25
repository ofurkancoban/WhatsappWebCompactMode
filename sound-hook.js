// Runs in the page's main world. Swaps WhatsApp's own alert for the chosen
// notification sound, globally or per contact. Settings and "who just
// wrote" hints arrive from compact.js (isolated world) via postMessage.
//
// What counts as an alert:
//   - an <audio> WhatsApp creates off-DOM, not looping, not a blob/data
//     URL (voice notes are blobs, ringtones loop), at most 4s long
//   - a Web Audio buffer source shorter than 2.5s that does not loop
//
// Quiet hours: inside the window the alert is dropped, unless the sender
// is a favorite and favorites are allowed to ring.
//
// Per contact: WhatsApp does not say which chat an alert is for. This file
// watches the chat list itself (a MutationObserver: unlike timers and
// animation frames it is not throttled in a background tab) and notes the
// chat whose unread count just went up. If that is not known yet when the
// alert comes, the alert waits up to HOLD_MS on a MessageChannel loop
// (also not throttled) for the list to catch up.
//
// WhatsApp only plays its own alert along with a desktop notification (so
// not while its window is in front, nor with notifications off). So this
// file also rings by itself: when a chat's unread count goes up (a new
// message), the chosen sound plays right away. WhatsApp's own alert, if it
// comes too, is then swallowed so nothing rings twice.
(() => {
  'use strict';
  const S = globalThis.__tickerSounds;
  if (!S) return;

  const HOLD_MS = 450;      // max wait for the chat list to name the sender
  const SENDER_WINDOW = 3000;
  const UNREAD_RE = /(\d+)\s*(unread|okunmam|no le[ií]d|ungelesen|non lu)/i;
  const MUTED_RE = /^(muted|muted chat|sessize al[ıi]nm[ıi][sş]( sohbet)?|stummgeschaltet|silenciad[oa]|en sourdine)$/i;

  const cfg = {
    sound: 'default', volume: 0.8, custom: '', contacts: {}, favorites: [],
    quiet: { on: false, from: '23:00', to: '08:00', fav: true }
  };
  let sender = { name: '', at: 0 };

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data) return;
    const d = e.data;
    if (d.__ticker === 'sound') {
      if (typeof d.sound === 'string') cfg.sound = d.sound;
      if (typeof d.volume === 'number') cfg.volume = d.volume;
      if (typeof d.custom === 'string') cfg.custom = d.custom;
      if (d.contacts && typeof d.contacts === 'object') cfg.contacts = d.contacts;
      if (Array.isArray(d.favorites)) cfg.favorites = d.favorites;
      if (d.quiet && typeof d.quiet === 'object') cfg.quiet = d.quiet;
      S.prepare(cfg.sound);
      Object.values(cfg.contacts).forEach((n) => S.prepare(n));
    } else if (d.__ticker === 'sender' && typeof d.name === 'string') {
      sender = { name: d.name, at: Date.now() };
    } else if (d.__ticker === 'preview' && typeof d.sound === 'string') {
      if (d.sound !== 'default') S.play(d.sound, cfg.volume, cfg.custom);
    }
  });

  const usable = (name) => !!name && name !== 'default' && !(name === 'custom' && !cfg.custom);
  const anyContact = () => Object.keys(cfg.contacts).some((k) => usable(cfg.contacts[k]) || cfg.contacts[k] === 'default');
  const active = () => usable(cfg.sound) || anyContact() || !!cfg.quiet.on;

  const minutes = (hhmm) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
    return m ? (+m[1]) * 60 + (+m[2]) : null;
  };

  function inQuiet() {
    if (!cfg.quiet.on) return false;
    const a = minutes(cfg.quiet.from);
    const b = minutes(cfg.quiet.to);
    if (a === null || b === null || a === b) return false;
    const d = new Date();
    const now = d.getHours() * 60 + d.getMinutes();
    return a < b ? now >= a && now < b : now >= a || now < b; // may wrap midnight
  }

  function pick() {
    const fresh = Date.now() - sender.at < SENDER_WINDOW;
    if (inQuiet()) {
      const favOk = cfg.quiet.fav && fresh && cfg.favorites.includes(sender.name);
      if (!favOk) return 'silent';
    }
    const own = fresh && sender.name ? cfg.contacts[sender.name] : undefined;
    if (own !== undefined && (own === 'default' || usable(own))) return own;
    return usable(cfg.sound) ? cfg.sound : 'default';
  }

  // ---- who just wrote: watch the chat list ----
  const counts = new Map();
  let lastTop = '';
  let scanQueued = false;

  function rowName(row) {
    const t = row.querySelector('[data-testid="cell-frame-title"] span[title]') ||
      row.querySelector('[data-testid="cell-frame-title"]');
    return t ? (t.getAttribute('title') || t.textContent || '').trim() : '';
  }

  function rowCount(row) {
    for (const el of row.querySelectorAll('[aria-label]')) {
      const m = UNREAD_RE.exec(el.getAttribute('aria-label') || '');
      if (m) return parseInt(m[1], 10) || 1;
    }
    return 0;
  }

  function rowMuted(row) {
    for (const el of row.querySelectorAll('[aria-label], [title]')) {
      if (MUTED_RE.test(el.getAttribute('aria-label') || el.getAttribute('title') || '')) return true;
    }
    return false;
  }

  // a new message arrived in `name`: ring now (our sound) if one is chosen
  let rangAt = -Infinity;
  let ownAt = -Infinity; // when we rang (or silenced) a message ourselves
  function incoming(name, row) {
    sender = { name, at: Date.now() };
    if (rowMuted(row)) return;
    const now = performance.now();
    // WhatsApp already alerted for this one: the alert path handles it
    if (now - nativeAt < 2500) return;
    if (now - rangAt < 600) return; // one sound per burst
    const choice = pick();
    rangAt = now;
    if (choice === 'default') {
      // WhatsApp's own sound: wait briefly for WhatsApp to play it; if it
      // does not (window in front, notifications off), replay its file
      const seen = nativeAt;
      waitUntil(() => nativeAt !== seen, 900).then(() => {
        if (nativeAt !== seen) return;
        if (!nativeSrc) { report('WhatsApp sound not known yet, pick a sound', name); return; }
        ownAt = performance.now();
        const a = new Audio(nativeSrc);
        a.volume = Math.max(0, Math.min(1, cfg.volume));
        origPlay.call(a).then(() => report('WhatsApp sound (replayed)', name), () => report('WhatsApp sound could not start', name));
      });
      return;
    }
    last = now;
    ownAt = now; // a WhatsApp alert right after this one is ours already
    if (choice === 'silent') { report('silenced (quiet hours)', name); return; }
    S.play(choice, cfg.volume, cfg.custom).then((ok) => report(ok ? choice : `${choice} could not start`, name));
  }

  function scanList() {
    scanQueued = false;
    const pane = document.getElementById('pane-side');
    if (!pane) return;
    const paneTop = pane.getBoundingClientRect().top;
    let top = '';
    let topY = Infinity;
    for (const row of pane.querySelectorAll('[role="row"]')) {
      const name = rowName(row);
      if (!name) continue;
      const c = rowCount(row);
      const prev = counts.get(name);
      counts.set(name, c);
      const y = row.getBoundingClientRect().top;
      if (y < topY) { topY = y; top = name; }
      if (prev !== undefined) {
        if (c > prev) incoming(name, row);
      } else if (c > 0 && lastTop && y - paneTop < 8 && name !== lastTop) {
        // a chat that jumped to the top from below the fold
        incoming(name, row);
      }
    }
    if (top) lastTop = top;
  }

  new MutationObserver((muts) => {
    // first sight of the list: learn the counts before judging changes
    if (!counts.size && document.getElementById('pane-side')) scanList();
    if (scanQueued) return;
    const pane = document.getElementById('pane-side');
    if (!pane || !muts.some((m) => pane.contains(m.target))) return;
    scanQueued = true;
    queueMicrotask(scanList);
  }).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['aria-label'] });

  // Wait on a MessageChannel loop (not throttled in background tabs) until
  // `done()` holds or `ms` passes.
  function waitUntil(done, ms) {
    return new Promise((resolve) => {
      const end = performance.now() + ms;
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        if (done() || performance.now() >= end) { ch.port1.close(); resolve(); } else ch.port2.postMessage(0);
      };
      ch.port2.postMessage(0);
    });
  }

  const senderFresh = (ms) => Date.now() - sender.at < ms;

  const report = (result, who) => window.postMessage({ __ticker: 'alert', result, sender: who || '' }, location.origin);

  let last = -Infinity;
  let nativeAt = -Infinity;
  // WhatsApp's alert file: an https static URL; remembered for replays
  let nativeSrc = '';
  try { nativeSrc = sessionStorage.getItem('__tickerNativeSrc') || ''; } catch (err) { /* blocked */ }
  // Decide which sound this alert gets; `native` replays WhatsApp's own.
  function handle(native) {
    const now = performance.now();
    if (now - last < 400) return; // one sound per burst of alerts
    last = now;
    const decide = () => {
      const name = pick();
      const who = Date.now() - sender.at < SENDER_WINDOW ? sender.name : '';
      if (name === 'silent') { report('silenced (quiet hours)', who); return; }
      if (name === 'default') { native(); report('WhatsApp sound', who); return; }
      // if ours cannot start (autoplay blocked, bad file), fall back to WhatsApp's
      S.play(name, cfg.volume, cfg.custom).then((ok) => {
        if (!ok) native();
        report(ok ? name : `${name} failed, WhatsApp sound`, who);
      });
    };
    const needSender = Object.keys(cfg.contacts).length > 0 || (cfg.quiet.on && cfg.quiet.fav);
    if (!needSender || senderFresh(1500)) { decide(); return; }
    const before = sender.at;
    waitUntil(() => sender.at !== before, HOLD_MS).then(decide);
  }

  function isAlert(el) {
    if (!(el instanceof HTMLAudioElement)) return false;
    if (S.isOwn(el) || el.loop || el.isConnected) return false;
    const src = el.currentSrc || el.src || '';
    if (!src || /^(blob|data|mediastream):/i.test(src)) return false;
    if (Number.isFinite(el.duration) && el.duration > 4) return false;
    return true;
  }

  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function play(...args) {
    const alert = isAlert(this);
    if (alert) {
      nativeAt = performance.now();
      const src = this.currentSrc || this.src;
      if (/^https:/i.test(src) && src !== nativeSrc) {
        nativeSrc = src;
        try { sessionStorage.setItem('__tickerNativeSrc', src); } catch (err) { /* blocked */ }
      }
      // already rung for this message by the list watcher
      if (performance.now() - ownAt < 2500) return Promise.resolve();
    }
    if (alert && !active()) report('WhatsApp sound', sender.name && Date.now() - sender.at < SENDER_WINDOW ? sender.name : '');
    if (active() && alert) {
      const el = this;
      handle(() => { origPlay.apply(el, args).catch(() => {}); });
      return Promise.resolve();
    }
    return origPlay.apply(this, args);
  };

  if (typeof AudioBufferSourceNode !== 'undefined') {
    const origStart = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function start(...args) {
      if (active() && !this.loop && this.buffer && this.buffer.duration < 2.5) {
        const node = this;
        // the original start time is in the past by now: start right away
        handle(() => { try { origStart.call(node); } catch (err) { /* already used */ } });
        return undefined;
      }
      return origStart.apply(this, args);
    };
  }
})();
