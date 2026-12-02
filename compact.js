/* ==================================================================
   Compact design for WhatsApp Web - content script

   A phone-app style single pane stack (tab bar, avatar rail, back
   arrow) in WhatsApp's own look.

   The script tags layout columns with data-tk-col, mirrors app state
   into body classes and builds the few elements CSS cannot (tab bar,
   back arrow, bell). Everything visual lives in the CSS.
   ================================================================== */
(() => {
  'use strict';

  // accounts.js runs an account switch on a parked page: stay out of it
  if (window.__tkParked) return;

  const DEFAULTS = {
    enabled: true,
    mode: 'auto',       // auto | ink | paper
    aura: true,         // chat background from the contact's photo (app design)
    blur: false,        // privacy blur: names, photos, previews, messages
    sound: 'default',   // default | a preset in sounds.js | custom
    soundVolume: 0.8,
    contactSounds: {},  // chat title -> sound name ('default' = WhatsApp's own)
    contactColors: {},  // chat title -> '#rrggbb' chat color
    favorites: [],      // chat titles pinned on the rail
    focus: false,       // fade chats that are neither unread nor pinned
    collapseLong: true, // fold long text messages
    tabBadge: true,     // unread count on the tab icon
    textScale: 1,       // message text size
    msgGap: 0,          // extra px between messages
    quietOn: false,     // quiet hours: no alert sound in the window
    quietFrom: '23:00',
    quietTo: '08:00',
    quietFav: true,     // favorites still ring in quiet hours
    autoBlurAway: false, // blur when the window loses focus
    autoBlurIdle: 0,    // blur after N idle minutes (0 = off)
    lockIdle: 0,        // lock after N idle minutes (0 = off, needs a PIN)
    statusSaver: true,  // a save button on photo / video statuses
    statusAutoSave: false, // download every photo / video status you view
    quickReplies: ['On my way!', "I'll call you back.", 'Thanks!', 'Sounds good 👍'],
    // chat theme (popup): null = WhatsApp's own colors (with the photo aura),
    // else { id, bg, bg2, in, out, pattern 0-100, radius px, shape }
    chatTheme: null
  };

  const NARROW_BELOW = 900;
  const UNREAD_RE = /(\d+)\s*(unread|okunmam|no le[ií]d|ungelesen|non lu)/i;
  const NEW_CHAT_RE = /^(new chat|yeni sohbet|neuer chat|nuevo chat|nouvelle discussion)$/i;

  // Primary tabs, matched on native nav buttons by aria-label.
  // data-navbar-item-index is NOT stable: WhatsApp renumbers the items
  // when a drawer opens, so it cannot identify a destination.
  const PRIMARY_TABS = [
    { key: 'chats', label: /^(chats|sohbetler|chats?|chat|discussions|conversas)$/i, fallback: 0 },
    { key: 'status', label: /^(status|durum|estado|statut|updates|g[üu]ncellemeler)$/i },
    { key: 'communities', label: /^(communities|topluluklar|communitys|comunidades|communaut[ée]s)$/i },
    { key: 'calls', label: /^(calls|aramalar|anrufe|llamadas|appels|chamadas)$/i }
  ];

  const ICON_BACK = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 4l1.4 1.4L7.8 11H20v2H7.8l5.6 5.6L12 20l-8-8 8-8z"/></svg>';
  const ICON_NEW = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 3H5a2 2 0 0 0-2 2v14l4-4h12a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zm-3 7h-3v3h-2v-3H8V8h3V5h2v3h3v2z"/></svg>';

  let settings = { ...DEFAULTS };
  let listCol = null;
  let scheduled = false;
  let chatHidden = false;
  let lastChatKey = '';

  const body = () => document.body;
  const isApp = () => !!settings.enabled;

  // ---------- settings ---------------------------------------------

  // sound-hook.js reports each alert; counted while the lock screen is up
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.__ticker !== 'alert') return;
    if (locked) { lockAlerts++; lockNotice(); }
  });

  // Hand the notification sound choice to sound-hook.js (main world).
  // The custom file is a data URL in storage.local (too big for sync).
  function pushSound(withCustom) {
    const send = (custom) => {
      const msg = {
        __ticker: 'sound',
        sound: settings.sound || 'default',
        volume: Number(settings.soundVolume) || 0.8,
        contacts: settings.contactSounds || {},
        favorites: settings.favorites || [],
        quiet: { on: !!settings.quietOn, from: settings.quietFrom, to: settings.quietTo, fav: settings.quietFav !== false }
      };
      if (typeof custom === 'string') msg.custom = custom;
      window.postMessage(msg, location.origin);
    };
    if (!withCustom) { send(); return; }
    try {
      chrome.storage.local.get({ customSound: '' }, (l) => send(l.customSound || ''));
    } catch (e) {
      send();
    }
  }

  function load() {
    try {
      chrome.storage.sync.get(DEFAULTS, (s) => {
        settings = { ...DEFAULTS, ...s };
        applySettings();
        pushSound(true);
      });
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local') {
          if (changes.customSound) pushSound(true);
          lockStorageChanged(changes);
          return;
        }
        if (area !== 'sync') return;
        for (const k of Object.keys(changes)) settings[k] = changes[k].newValue;
        applySettings();
        if (['sound', 'soundVolume', 'contactSounds', 'favorites', 'quietOn', 'quietFrom', 'quietTo', 'quietFav'].some((k) => changes[k])) pushSound(false);
      });
    } catch (e) {
      applySettings();
    }
  }

  function save(patch) {
    Object.assign(settings, patch);
    try { chrome.storage.sync.set(patch); } catch (e) { /* context invalidated */ }
    applySettings();
  }


  // WhatsApp's theme is a set of --WDS-* variables on <html>, set by a
  // hashed "system" class: light rules plus a prefers-color-scheme: dark
  // copy. An explicit light/dark choice (app design) copies the matching
  // set from WhatsApp's own stylesheet onto <html> with higher priority,
  // so WhatsApp's colors and ours always agree. "auto" leaves it alone.
  // Class names change between WhatsApp builds: sets are found by content.
  let themeSets = null;

  function findThemeSets() {
    const lum = (hex) => {
      const m = /^#?([0-9a-f]{6})$/i.exec((hex || '').trim());
      if (!m) return -1;
      const n = parseInt(m[1], 16);
      return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    };
    const plain = [];
    const darkMedia = [];
    const walk = (rules, inDarkMedia) => {
      for (const r of rules) {
        if (r.cssRules && !r.style) {
          const cond = r.conditionText || (r.media && r.media.mediaText) || '';
          walk(r.cssRules, inDarkMedia || /prefers-color-scheme:\s*dark/i.test(cond));
        } else if (r.style && r.style.getPropertyValue('--WDS-surface-default')) {
          (inDarkMedia ? darkMedia : plain).push(r);
        }
      }
    };
    for (const sh of document.styleSheets) {
      let rules;
      try { rules = sh.cssRules; } catch (e) { continue; }
      if (rules) walk(rules, false);
    }
    const surf = (r) => lum(r.style.getPropertyValue('--WDS-surface-default'));
    // prefer the system class: its light half and its dark media half
    const sys = darkMedia.find((d) => plain.some((p) => p.selectorText === d.selectorText));
    let light = sys && plain.find((p) => p.selectorText === sys.selectorText);
    let dark = sys;
    if (!light || surf(light) < 0.5) light = plain.find((p) => surf(p) > 0.8);
    if (!dark || surf(dark) > 0.5) dark = plain.find((p) => surf(p) >= 0 && surf(p) < 0.2);
    if (!light || !dark) return null;
    const decls = (r) => {
      const out = [];
      for (let i = 0; i < r.style.length; i++) {
        const k = r.style[i];
        if (k.startsWith('--')) out.push(`${k}:${r.style.getPropertyValue(k)}`);
      }
      return out.join(';');
    };
    return { light: decls(light), dark: decls(dark) };
  }

  let themeTriedAt = 0;

  function ensureThemeStyle() {
    if (document.getElementById('tk-theme')) return true;
    if (!themeSets) {
      // stylesheets may still be loading: retry, but not on every pass
      const now = Date.now();
      if (now - themeTriedAt < 2000) return false;
      themeTriedAt = now;
      themeSets = findThemeSets();
    }
    if (!themeSets || !document.head) return false;
    const st = document.createElement('style');
    st.id = 'tk-theme';
    // (0,4,0) beats WhatsApp's ".x.x:root" (0,3,0)
    st.textContent =
      `:root:root[data-tk-theme="light"][data-tk-theme]{${themeSets.light}}` +
      `:root:root[data-tk-theme="dark"][data-tk-theme]{${themeSets.dark}}` +
      // popups and menus render in their own layer, which may carry its
      // own theme class: hand them the same set
      `:root[data-tk-theme="light"] :is([role="dialog"], [role="application"], [role="menu"]){${themeSets.light}}` +
      `:root[data-tk-theme="dark"] :is([role="dialog"], [role="application"], [role="menu"]){${themeSets.dark}}`;
    document.head.appendChild(st);
    return true;
  }

  // WhatsApp's own (unforced) theme, read from the live variables
  function nativeIsDark() {
    const root = document.documentElement;
    const forced = root.getAttribute('data-tk-theme');
    if (forced) root.removeAttribute('data-tk-theme');
    const v = getComputedStyle(root).getPropertyValue('--WDS-surface-default').trim();
    if (forced) root.setAttribute('data-tk-theme', forced);
    const m = /^#?([0-9a-f]{6})$/i.exec(v);
    if (!m) return !!body() && body().classList.contains('dark');
    const n = parseInt(m[1], 16);
    return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255 < 0.5;
  }

  function resolvedMode() {
    if (settings.mode === 'ink' || settings.mode === 'paper') return settings.mode;
    return nativeIsDark() ? 'ink' : 'paper';
  }

  function syncNativeTheme() {
    const root = document.documentElement;
    const explicit = settings.mode === 'ink' || settings.mode === 'paper';
    let want = '';
    if (settings.enabled && isApp() && explicit && ensureThemeStyle()) want = settings.mode === 'ink' ? 'dark' : 'light';
    if ((root.getAttribute('data-tk-theme') || '') === want) return;
    if (want) root.setAttribute('data-tk-theme', want);
    else root.removeAttribute('data-tk-theme');
  }

  try {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => applySettings());
  } catch (e) { /* old browser */ }

  function applySettings() {
    const b = body();
    if (!b) return;
    const on = !!settings.enabled;
    // the screen lock works even with the design switched off
    b.classList.toggle('tk-locked', locked);
    syncNativeTheme();
    const mode = resolvedMode();
    b.classList.toggle('tk', on);
    b.classList.toggle('tk-app', isApp());
    b.classList.toggle('tk-ticker', false);
    // one skin left: WhatsApp's own look
    b.classList.toggle('tk-skin-wa', isApp());
    b.classList.remove('tk-skin-nebula', 'tk-skin-tg');
    b.classList.toggle('tk-ink', on && mode === 'ink');
    b.classList.toggle('tk-paper', on && mode === 'paper');
    b.classList.toggle('tk-blur', on && (!!settings.blur || autoBlurred));
    b.classList.toggle('tk-focus', on && isApp() && !!settings.focus);
    b.classList.toggle('tk-collapse', on && isApp() && settings.collapseLong !== false);
    const fs = Number(settings.textScale) || 1;
    const gap = Number(settings.msgGap) || 0;
    b.classList.toggle('tk-fs', on && isApp() && fs !== 1);
    b.classList.toggle('tk-gap', on && isApp() && gap > 0);
    b.style.setProperty('--tk-fs', String(fs));
    b.style.setProperty('--tk-gap', `${gap}px`);
    applyChatTheme();
    if (!isApp()) clearAppState();
    schedule();
  }

  // ---------- layout tagging ---------------------------------------

  function directChildOf(el, parent) {
    while (el && el.parentElement !== parent) el = el.parentElement;
    return el;
  }

  function isFloating(el) {
    const p = getComputedStyle(el).position;
    return p === 'absolute' || p === 'fixed';
  }

  function setCol(el, name) {
    document.querySelectorAll(`[data-tk-col="${name}"]`).forEach((n) => {
      if (n !== el) n.removeAttribute('data-tk-col');
    });
    if (el && el.getAttribute('data-tk-col') !== name) el.setAttribute('data-tk-col', name);
  }

  function tagColumns() {
    const side = document.getElementById('side');
    const main = document.getElementById('main');
    const root = (side && side.closest('.two, .three')) ||
                 (main && main.closest('.two, .three')) ||
                 document.querySelector('.two, .three');
    if (!root) return null;
    if (!root.hasAttribute('data-tk-root')) root.setAttribute('data-tk-root', '');

    const kids = Array.from(root.children);
    const nav = kids.find((c) => c.tagName === 'HEADER');
    setCol(nav, 'nav');

    let list = side ? directChildOf(side, root) : null;
    if (!list && listCol && listCol.parentElement === root) list = listCol;
    if (list !== listCol) {
      if (listCol) unbindList(listCol);
      listCol = list || null;
      if (listCol) bindList(listCol);
    }
    setCol(listCol, 'list');

    // With no chat open the column holds the intro panel instead of #main.
    // Pick it by position, never by size: the app design hides this column,
    // and a size based pick would untag/retag it on every pass (feedback loop
    // with WhatsApp's own re-rendering that froze the page).
    let chat = main ? directChildOf(main, root) : null;
    if (!chat) {
      const li = kids.indexOf(listCol);
      chat = kids.find((c, i) => i > li && c.tagName === 'DIV' &&
        !c.dataset.testid?.startsWith('drawer') && !isFloating(c)) || null;
    }
    setCol(chat, 'chat');

    const dl = document.querySelector('[data-testid="drawer-left"]');
    setCol(dl ? directChildOf(dl, root) : null, 'drawers');

    return root;
  }

  // ==================================================================
  // APP design
  // ==================================================================

  const APP_IDS = ['tk-favs', 'tk-peek', 'tk-bell', 'tk-bellmenu', 'tk-toast', 'tk-home', 'tk-tabs', 'tk-burger', 'tk-menu', 'tk-scrim', 'tk-fab', 'tk-back'];

  function clearAppState() {
    const b = body();
    ['tk-dprim', 'tk-scrolled', 'tk-nolist', 'tk-typing', 'tk-narrow', 'tk-chat', 'tk-drawer', 'tk-drawer-mid', 'tk-right', 'tk-menu', 'tk-aura', 'tk-aura-light', 'tk-hdr-noimg']
      .forEach((c) => b.classList.toggle(c, false));
    heroSrc = null;
    b.style.removeProperty('--tk-hdr-img');
    b.style.removeProperty('--tk-aura');
    APP_IDS.forEach((id) => document.getElementById(id)?.remove());
    document.querySelectorAll('[data-tk-b]').forEach((n) => n.removeAttribute('data-tk-b'));
  }

  function navItems() {
    const nav = document.querySelector('[data-tk-col="nav"]');
    return nav ? Array.from(nav.querySelectorAll('[data-navbar-item]')) : [];
  }

  // Opens every chat at its newest message. In the narrow layout a chat
  // mounts while its column is still display:none (it shows on the next
  // pass), so WhatsApp's own jump can hit a box with no size; messages and
  // images that load after it can also push the end out of view, and with
  // unread messages WhatsApp stops at the "unread" divider. This keeps the
  // view at the end while the content still grows (it stops once the
  // height holds for 700 ms, after 5 s at most) and lets go the moment
  // you scroll, press a scroll key or touch.
  let pinRun = 0;

  function pinChatBottom() {
    const run = ++pinRun;
    const start = Date.now();
    let settleAt = start + 700;
    let lastH = -1;
    const stop = () => { if (run === pinRun) pinRun++; };
    const opts = { capture: true, passive: true, once: true };
    window.addEventListener('wheel', stop, opts);
    window.addEventListener('touchstart', stop, opts);
    window.addEventListener('keydown', (e) => { if (/^(Page|Arrow|Home|End)/.test(e.key)) stop(); }, opts);
    const tick = () => {
      if (run !== pinRun) return;
      const now = Date.now();
      if (now > settleAt || now - start > 5000) return;
      const p = document.querySelector('#main [data-testid="conversation-panel-messages"]');
      if (p && p.clientHeight) {
        if (p.scrollHeight !== lastH) {
          lastH = p.scrollHeight;
          settleAt = now + 700;
        }
        p.scrollTop = p.scrollHeight;
      } else {
        settleAt = now + 700; // not shown yet: wait for it
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function chatKey(main) {
    const h = main.querySelector('header [data-testid="conversation-info-header"]') || main.querySelector('header');
    return (h && h.textContent || '').slice(0, 80);
  }

  // In the avatar rail only chat rows belong. Personal accounts add list
  // footers (the end-to-end encryption note, a "Get WhatsApp for Mac"
  // banner...) that squeeze into the 72px column: hide every block with
  // text or an image that is not a chat row and holds none. Blocks with
  // neither (the list's own spacers) stay. "Archived" stays as an icon.
  const ARCHIVED_RE = /^(archived|ar[sş]ivlen(mi[sş])?|ar[sş]iv)/i;

  function syncRailExtras(rail) {
    const col = listCol;
    document.querySelectorAll('[data-tk-railhide]').forEach((el) => {
      if (!rail || !col || !col.contains(el)) el.removeAttribute('data-tk-railhide');
    });
    if (!rail || !col) return;
    const walk = (el) => {
      for (const c of el.children) {
        if (c.getAttribute('role') === 'row') continue;
        if (c.querySelector('[role="row"]')) { walk(c); continue; }
        const text = (c.textContent || '').trim();
        const visual = !!text || !!c.querySelector('svg, img');
        const want = visual && !ARCHIVED_RE.test(text) && !(c.id || '').startsWith('tk-');
        if (want !== c.hasAttribute('data-tk-railhide')) c.toggleAttribute('data-tk-railhide', want);
      }
    };
    walk(col);
  }

  let chatOverDrawer = false;

  function syncAppState() {
    const b = body();
    // explicit theme not applied yet (stylesheets were still loading)
    if ((settings.mode === 'ink' || settings.mode === 'paper') && !document.documentElement.hasAttribute('data-tk-theme')) syncNativeTheme();
    const narrow = window.innerWidth < NARROW_BELOW;
    b.classList.toggle('tk-narrow', narrow);

    const dl = document.querySelector('[data-testid="drawer-left"]');
    const dm = document.querySelector('[data-testid="drawer-middle"]');
    const nativeDrawer = !!dl && !!dl.querySelector('[data-testid$="-drawer"]');

    const main = document.getElementById('main');
    if (main) {
      const key = chatKey(main);
      if (key !== lastChatKey) {
        lastChatKey = key;
        chatHidden = false;
        pinChatBottom();
        healthOnChat();
        // a chat opened from a drawer (Archived, a community...) goes on
        // top of it; closing the chat shows the drawer again
        chatOverDrawer = nativeDrawer;
      }
    } else {
      lastChatKey = '';
      chatHidden = false;
      chatOverDrawer = false;
    }
    if (!nativeDrawer) chatOverDrawer = false;
    b.classList.toggle('tk-chat', !!main && !chatHidden);
    syncRailExtras(narrow && !!main && !chatHidden);
    // no chat list (loading, "open in another window"...): no tab bar
    b.classList.toggle('tk-nolist', !document.getElementById('pane-side'));

    const drawerOpen = nativeDrawer && !(chatOverDrawer && !!main && !chatHidden);
    b.classList.toggle('tk-dchat', nativeDrawer && !drawerOpen);
    const midOpen = drawerOpen && !!dm &&
      // the empty middle pane: a blank state, or (personal accounts) the
      // intro panel with its feature promos
      !dm.querySelector('[data-testid="empty-state-drawer"], [data-testid="intro-panel"]') &&
      !!dm.querySelector('[data-testid]');
    b.classList.toggle('tk-drawer', drawerOpen);
    b.classList.toggle('tk-drawer-mid', midOpen);
    const dr = document.querySelector('[data-testid="drawer-right"]');
    b.classList.toggle('tk-right', !!dr && !!dr.querySelector('[data-testid]'));

    syncHero(main);
    tagBubbles(main);
    precacheVisible();
    syncRowState();

    renderBell(narrow);
    syncExtras(main, narrow);
    if (!narrow) {
      closeMenu();
      APP_IDS.forEach((id) => { if (id !== 'tk-bell' && id !== 'tk-bellmenu') document.getElementById(id)?.remove(); });
      return;
    }
    document.getElementById('tk-burger')?.remove();
    renderTabs();
    renderMenu();
    document.getElementById('tk-fab')?.remove();
    renderBack(main);
    renderHome();
  }


  // ---- hero header photo + chat aura ----
  // The header photo is mirrored into --tk-hdr-img (blurred backdrop) and
  // its dominant color into --tk-aura (header base + chat background).

  let heroSrc = null;
  const auraCache = new Map();

  const pending = new Map();

  function dominantColor(src) {
    if (auraCache.has(src)) return Promise.resolve(auraCache.get(src));
    if (pending.has(src)) return pending.get(src);
    const job = new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        let rgb = null;
        try {
          const c = document.createElement('canvas');
          c.width = c.height = 24;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, 24, 24);
          const d = ctx.getImageData(0, 0, 24, 24).data;
          // weight vivid mid-tones so the aura is not a muddy average
          let r = 0, g = 0, bl = 0, w = 0;
          for (let i = 0; i < d.length; i += 4) {
            const R = d[i], G = d[i + 1], B = d[i + 2];
            const mx = Math.max(R, G, B), mn = Math.min(R, G, B);
            const l = (mx + mn) / 510;
            const sat = mx === mn ? 0 : (mx - mn) / (255 - Math.abs(mx + mn - 255));
            const wt = 0.08 + sat * (1 - Math.abs(2 * l - 1));
            r += R * wt; g += G * wt; bl += B * wt; w += wt;
          }
          rgb = [Math.round(r / w), Math.round(g / w), Math.round(bl / w)];
        } catch (e) { /* tainted canvas: no aura */ }
        auraCache.set(src, rgb);
        pending.delete(src);
        resolve(rgb);
      };
      img.onerror = () => { auraCache.set(src, null); pending.delete(src); resolve(null); };
      img.src = src;
    });
    pending.set(src, job);
    return job;
  }

  // a chat's own color choice wins over its photo: undefined = none set,
  // null = "no color" (plain WhatsApp background), else [r, g, b]
  function chatColorOverride() {
    const v = (settings.contactColors || {})[openChatName()];
    if (v === 'none') return null;
    return hexRgb(v) || undefined;
  }

  function setAura(rgb) {
    const forced = document.getElementById('main') ? chatColorOverride() : undefined;
    if (forced !== undefined) rgb = forced;
    const b = body();
    const on = !!rgb && settings.aura !== false && !themeOn();
    b.classList.toggle('tk-aura', on);
    if (rgb) {
      b.style.setProperty('--tk-aura', rgb.join(', '));
      const L = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
      const light = L > 0.6;
      b.classList.toggle('tk-aura-light', light);
      // doodle tones: lifted for dark backgrounds, deepened for light ones
      // (CSS picks one by the resolved mode, not by the photo's lightness)
      b.style.setProperty('--tk-doodle-lift', rgb.map((v) => Math.round(v + (255 - v) * 0.6)).join(', '));
      b.style.setProperty('--tk-doodle-deep', rgb.map((v) => Math.round(v * 0.42)).join(', '));
    } else {
      b.style.removeProperty('--tk-aura');
      b.style.removeProperty('--tk-doodle-lift');
      b.style.removeProperty('--tk-doodle-deep');
      b.classList.toggle('tk-aura-light', false);
    }
  }

  // ---- chat themes ----
  // A theme repaints the conversation through WhatsApp's own --WDS-systems
  // bubble / wallpaper variables (scoped to #main), so every bubble kind
  // follows. Text colors are derived from each surface's lightness. The
  // "in" / "out" bubbles have no stable marker in WhatsApp's markup, so
  // tagBubbles() marks them by their painted color (data-tk-b).

  const HEX_RE = /^#[0-9a-f]{6}$/i;
  // bubble shapes (app.css: body.tk-shape-*); "rounded" is the default
  const SHAPES = ['classic', 'rounded', 'pill', 'square', 'leaf', 'soft', 'glass', 'outline', 'minimal'];
  let themeSig = '';
  let themeRgb = null; // { in, out } as the browser prints them

  const themeOn = () => isApp() && !!validTheme(settings.chatTheme);

  function validTheme(t) {
    if (!t || typeof t !== 'object') return null;
    if (![t.bg, t.in, t.out].every((c) => HEX_RE.test(c || ''))) return null;
    return t;
  }

  const lum = (hex) => {
    const [r, g, bl] = hexRgb(hex);
    return (0.299 * r + 0.587 * g + 0.114 * bl) / 255;
  };
  const inkFor = (hex) => (lum(hex) > 0.6 ? '#161a1d' : '#f4f6f7');
  const metaFor = (hex) => (lum(hex) > 0.6 ? 'rgba(22, 26, 29, .58)' : 'rgba(244, 246, 247, .62)');
  const tintFor = (hex) => (lum(hex) > 0.6 ? 'rgba(0, 0, 0, .06)' : 'rgba(255, 255, 255, .09)');

  function cssRgb(hex) {
    const [r, g, bl] = hexRgb(hex);
    return `rgb(${r}, ${g}, ${bl})`;
  }

  function applyChatTheme() {
    const b = body();
    const t = themeOn() ? settings.chatTheme : null;
    const sig = t ? JSON.stringify(t) : '';
    if (sig === themeSig) return;
    themeSig = sig;
    b.classList.toggle('tk-theme', !!t);
    const shape = t && SHAPES.includes(t.shape) ? t.shape : 'rounded';
    for (const s of SHAPES) b.classList.toggle('tk-shape-' + s, !!t && s === shape);
    // a new theme paints new colors: bubbles get tagged again
    document.querySelectorAll('[data-tk-b]').forEach((n) => n.removeAttribute('data-tk-b'));
    const props = ['bg', 'bg2', 'in', 'out', 'in-ink', 'out-ink', 'in-meta', 'out-meta', 'in-tint', 'out-tint', 'pattern', 'radius', 'bg-ink', 'bg-meta', 'bg-tint', 'in-edge', 'out-edge', 'sys'];
    if (!t) {
      props.forEach((k) => b.style.removeProperty('--tk-th-' + k));
      themeRgb = null;
      heroSrc = null; // the photo aura comes back on the next pass
      schedule();
      return;
    }
    const bg2 = HEX_RE.test(t.bg2 || '') ? t.bg2 : t.bg;
    const strength = Math.max(0, Math.min(100, Number(t.pattern) || 0)) / 100;
    const lightBg = (lum(t.bg) + lum(bg2)) / 2 > 0.55;
    const set = (k, v) => b.style.setProperty('--tk-th-' + k, v);
    set('bg', t.bg);
    set('bg2', bg2);
    set('in', t.in);
    set('out', t.out);
    set('in-ink', inkFor(t.in));
    set('out-ink', inkFor(t.out));
    set('in-meta', metaFor(t.in));
    set('out-meta', metaFor(t.out));
    set('in-tint', tintFor(t.in));
    set('out-tint', tintFor(t.out));
    set('pattern', lightBg ? `rgba(0, 0, 0, ${(strength * 0.22).toFixed(3)})` : `rgba(255, 255, 255, ${(strength * 0.16).toFixed(3)})`);
    set('radius', Math.max(0, Math.min(24, Number(t.radius) || 0)) + 'px');
    set('bg-ink', lightBg ? '#161a1d' : '#f4f6f7');
    set('bg-meta', lightBg ? 'rgba(22, 26, 29, .7)' : 'rgba(244, 246, 247, .75)');
    set('bg-tint', lightBg ? 'rgba(0, 0, 0, .06)' : 'rgba(255, 255, 255, .08)');
    // a bubble color close to the background gets a hairline so it still reads
    const bgL = (lum(t.bg) + lum(bg2)) / 2;
    const edge = lightBg ? 'rgba(0, 0, 0, .12)' : 'rgba(255, 255, 255, .14)';
    set('in-edge', Math.abs(lum(t.in) - bgL) < 0.08 ? `inset 0 0 0 1px ${edge}` : 'none');
    set('out-edge', Math.abs(lum(t.out) - bgL) < 0.08 ? `inset 0 0 0 1px ${edge}` : 'none');
    // date chips and notices: a glassy take on the background
    set('sys', lightBg ? 'rgba(255, 255, 255, .78)' : 'rgba(0, 0, 0, .38)');
    themeRgb = { in: cssRgb(t.in), out: cssRgb(t.out) };
    setAura(null);
    schedule();
  }

  function tagBubbles(main) {
    if (!main || !themeRgb || !body().classList.contains('tk-theme')) return;
    for (const el of main.querySelectorAll('[data-testid="msg-container"] > div:not([data-tk-b])')) {
      const bg = getComputedStyle(el).backgroundColor;
      // other surfaces (deleted, system...) are marked too, so they are not re-read
      el.setAttribute('data-tk-b', bg === themeRgb.out ? 'out' : bg === themeRgb.in ? 'in' : 'x');
    }
  }

  function applyHero(src, hasChat) {
    const b = body();
    heroSrc = hasChat ? src || 'none' : '';
    b.classList.toggle('tk-hdr-noimg', hasChat && !src);
    if (!src) {
      b.style.removeProperty('--tk-hdr-img');
      setAura(null);
      return;
    }
    b.style.setProperty('--tk-hdr-img', `url("${src.replace(/"/g, '%22')}")`);
    // cached colors apply synchronously, in the same frame as the photo
    if (auraCache.has(src)) setAura(auraCache.get(src));
    else dominantColor(src).then((rgb) => { if (heroSrc === src) setAura(rgb); });
  }

  function syncHero(main) {
    const b = body();
    const img = main && main.querySelector(':scope > header [data-testid="conversation-header-avatar"] img');
    const src = (img && img.src) || '';
    const key = main ? src || 'none' : '';
    if (key === heroSrc) {
      if (main) b.classList.toggle('tk-aura', settings.aura !== false && !themeOn() && b.style.getPropertyValue('--tk-aura') !== '');
      return;
    }
    // right after a pick the header may not have its photo yet: keep the
    // primed one instead of flashing the "no photo" state
    if (main && !src && performance.now() - pickAt < 1500) return;
    applyHero(src, !!main);
  }

  // Pointer-down on a chat row: prime header photo + aura from the row's
  // own avatar (same URL as the header's) before WhatsApp renders the chat.
  let pickAt = 0;

  function primeFromRow(e) {
    if (!isApp() || e.button !== 0) return;
    const row = e.target.closest && e.target.closest('#pane-side [role="row"]');
    if (!row) return;
    const img = row.querySelector('img');
    pickAt = performance.now();
    applyHero(img ? img.src : '', true);
  }

  // warm the color cache while the pointer travels over the list
  function precacheRow(e) {
    if (!isApp()) return;
    const row = e.target.closest && e.target.closest('#pane-side [role="row"]');
    const img = row && row.querySelector('img');
    if (img && img.complete && img.src && !auraCache.has(img.src)) dominantColor(img.src);
  }

  function precacheVisible() {
    let started = 0;
    for (const img of document.querySelectorAll('#pane-side [role="row"] img')) {
      if (started >= 4) break;
      if (img.complete && img.src && !auraCache.has(img.src) && !pending.has(img.src)) {
        started++;
        dominantColor(img.src);
      }
    }
  }

  // names as native tooltips for the avatar rail
  function syncRowState() {
    document.querySelectorAll('#pane-side [role="row"]').forEach((row) => {
      if (row.title) return;
      const t = row.querySelector('[data-testid="cell-frame-title"] span[title]') ||
                row.querySelector('[data-testid="cell-frame-title"]');
      const name = t && (t.getAttribute('title') || t.textContent || '').trim();
      if (name) row.title = name;
    });
    syncRows();
  }

  // ---- hamburger + drawer menu ----

  const ICON_BURGER = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="3" y="6" width="18" height="2.2" rx="1.1"/><rect x="3" y="11" width="12" height="2.2" rx="1.1"/><rect x="3" y="16" width="16" height="2.2" rx="1.1"/></svg>';
  const ICON_SUN = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="4.5"/><g stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></g></svg>';
  const ICON_MOON = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M20.5 14.6A8.5 8.5 0 0 1 9.4 3.5a8.5 8.5 0 1 0 11.1 11.1z"/></svg>';
  const ICON_PALETTE = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3a9 9 0 0 0 0 18c.9 0 1.5-.7 1.5-1.5 0-.4-.2-.8-.4-1-.3-.3-.4-.6-.4-1 0-.8.7-1.5 1.5-1.5H16a5 5 0 0 0 5-5c0-4.4-4-8-9-8zm-5.5 9a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm3 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z"/></svg>';
  const ICON_CLOSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>';

  // ---- bottom tab bar ----
  // Main tabs mirror the native nav in phone-app order; "More" opens the
  // sheet with everything else (profile, channels, settings...).

  const ICON_MORE = '<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2.2"/><circle cx="12" cy="12" r="2.2"/><circle cx="19" cy="12" r="2.2"/></svg>';

  function tabItems() {
    const items = navItems();
    const out = [];
    for (const t of PRIMARY_TABS) {
      const n = items.find((x) => t.label.test((x.getAttribute('aria-label') || '').trim()));
      if (n) out.push(n);
      else if (t.fallback !== undefined && items[t.fallback] && !out.includes(items[t.fallback])) out.push(items[t.fallback]);
    }
    return out;
  }

  const isSelected = (n) => n.dataset.navbarItemSelected === 'true' || n.getAttribute('aria-pressed') === 'true';

  function renderTabs() {
    let bar = document.getElementById('tk-tabs');
    if (!bar) {
      bar = document.createElement('nav');
      bar.id = 'tk-tabs';
      bar.innerHTML = '<div class="tk-tl"></div>' +
        '<button type="button" class="tk-tab tk-tab-more"><span class="tk-ti">' + ICON_MORE + '</span><span class="tk-tt">More</span></button>';
      const you = bar.querySelector('.tk-tab-more');
      // long press (or right click) on "You" opens the account switcher
      let lpTimer = 0;
      let lpFired = false;
      const openAccounts = () => {
        closeMenu();
        const img = profileItem()?.querySelector('img');
        window.tkAccounts?.open({ avatar: img ? img.src : '' });
      };
      you.addEventListener('pointerdown', (e) => {
        if (e.button) return;
        lpFired = false;
        clearTimeout(lpTimer);
        you.classList.add('tk-press');
        lpTimer = setTimeout(() => {
          lpFired = true;
          you.classList.remove('tk-press');
          openAccounts();
        }, 480);
      });
      for (const t of ['pointerup', 'pointerleave', 'pointercancel']) {
        you.addEventListener(t, () => { clearTimeout(lpTimer); you.classList.remove('tk-press'); });
      }
      you.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        clearTimeout(lpTimer);
        if (!lpFired) openAccounts();
      });
      you.addEventListener('click', (e) => {
        e.stopPropagation();
        if (lpFired) { lpFired = false; return; }
        if (body().classList.contains('tk-menu')) closeMenu();
        else openMenu();
      });
      document.body.appendChild(bar);
    }
    // phone app order: Updates, Calls, Communities, Chats (then You)
    const prim = tabItems();
    const chats = prim[0];
    const tabs = [...prim.slice(1, 2), ...prim.slice(3), ...prim.slice(2, 3), chats].filter(Boolean);
    const box = bar.querySelector('.tk-tl');
    while (box.children.length > tabs.length) box.lastChild.remove();
    while (box.children.length < tabs.length) {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'tk-tab';
      el.innerHTML = '<span class="tk-ti"></span><span class="tk-tt"></span><b class="tk-tb"></b>';
      el.addEventListener('click', () => { closeMenu(); menuPick(el.dataset.tkLabel); });
      box.appendChild(el);
    }
    let anyOn = false;
    tabs.forEach((n, i) => {
      const el = box.children[i];
      const label = (n.getAttribute('aria-label') || '').trim();
      el.dataset.tkLabel = label;
      el.title = label;
      const tt = el.querySelector('.tk-tt');
      if (tt.textContent !== label) tt.textContent = label;
      const svg = n.querySelector('svg');
      const html = svg ? svg.outerHTML : '';
      const ti = el.querySelector('.tk-ti');
      if (ti.dataset.src !== html) { ti.innerHTML = html; ti.dataset.src = html; }
      // unread count / dot from the native item
      const badge = Array.from(n.querySelectorAll('span, div')).find((x) => !x.children.length && /^\d+\+?$/.test(x.textContent.trim()));
      const tb = el.querySelector('.tk-tb');
      const count = badge ? badge.textContent.trim() : '';
      if (tb.textContent !== count) tb.textContent = count;
      tb.hidden = !count;
      const on = isSelected(n);
      anyOn = anyOn || on;
      el.classList.toggle('on', on);
    });
    // "You": your photo; opens the sheet. Lit when one of its places is open.
    const more = bar.querySelector('.tk-tab-more');
    more.classList.toggle('on', !anyOn && navItems().some(isSelected));
    const meTt = more.querySelector('.tk-tt');
    if (meTt.textContent !== 'You') meTt.textContent = 'You';
    const prof = profileItem();
    const pimg = prof && prof.querySelector('img');
    const meHtml = pimg ? `<img class="tk-me-av" src="${pimg.src.replace(/"/g, '%22')}" alt="">` : ICON_MORE;
    const meTi = more.querySelector('.tk-ti');
    if (meTi.dataset.src !== meHtml) { meTi.innerHTML = meHtml; meTi.dataset.src = meHtml; }
    // big list title (phone app "Chats"), from the localized tab name
    const listHeader = listCol && listCol.querySelector(':scope > header');
    const title = chats ? (chats.getAttribute('aria-label') || '').trim() : '';
    if (listHeader && title && listHeader.getAttribute('data-tk-title') !== title) listHeader.setAttribute('data-tk-title', title);
    // tags the native new chat button so CSS can style it in the header
    nativeNewChat();
  }

  // Your own profile in the native nav. Matched by its label first; other
  // items can carry an image too (Meta AI has a picture icon on personal
  // accounts), so the picture fallback takes the LAST one with an image
  // (the profile sits at the bottom of the nav) and never Meta AI.
  const PROFILE_RE = /^(profile|profil|perfil|you|sen)$/i;
  const META_AI_RE = /meta\s*ai/i;

  function profileItem(items = navItems()) {
    const lbl = (n) => (n.getAttribute('aria-label') || '').trim();
    const byLabel = items.find((n) => PROFILE_RE.test(lbl(n)));
    if (byLabel) return byLabel;
    const withImg = items.filter((n) => n.querySelector('img') && !META_AI_RE.test(lbl(n)));
    return withImg[withImg.length - 1] || null;
  }


  const isPrimary = (label) => PRIMARY_TABS.some((t) => t.label.test(label));

  function menuButton(nav) {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'tk-mi';
    el.innerHTML = '<span class="tk-ico"></span><span class="tk-lbl"></span>';
    el.addEventListener('click', () => {
      const tile = el.dataset.tkTile && SETTING_TILES.find((t) => t.label === el.dataset.tkLabel);
      if (tile) { closeMenu(); openSetting(tile); return; }
      menuPick(el.dataset.tkLabel);
    });
    nav.appendChild(el);
    return el;
  }

  // ---- settings shortcuts for the More sheet ----
  // Business accounts have a Settings item in the native nav. Personal
  // accounts keep settings inside the "You" drawer instead, so the sheet
  // gets its own tiles there: each opens the You drawer and then, where
  // given, the matching row in it (found by its data-testid).
  const SETTINGS_RE = /^(settings|ayarlar|einstellungen|ajustes|configura[cç][õo]es|param[eè]tres)$/i;
  const ICON_GEAR = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19.14 12.94c.04-.3.06-.61.06-.94s-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.47.47 0 0 0-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.48.48 0 0 0-.59.22L2.74 8.87a.47.47 0 0 0 .12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.48.48 0 0 0-.12-.61l-2.01-1.58zM12 15.6a3.6 3.6 0 1 1 0-7.2 3.6 3.6 0 0 1 0 7.2z"/></svg>';
  const ICON_KEY = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12.6 10A6 6 0 1 0 12.6 14H17v4h4v-4h2v-4H12.6zM7 14a2 2 0 1 1 0-4 2 2 0 0 1 0 4z"/></svg>';
  const ICON_SHIELD = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5l-8-3zm-1 14-4-4 1.4-1.4 2.6 2.6 5.6-5.6L18 9l-7 7z"/></svg>';
  const ICON_BELL_S = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 22a2.5 2.5 0 0 0 2.4-2h-4.8A2.5 2.5 0 0 0 12 22zm7-6V11a7 7 0 0 0-5.5-6.8V3.5a1.5 1.5 0 0 0-3 0v.7A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2z"/></svg>';
  const SETTING_TILES = [
    { label: 'Settings', icon: ICON_GEAR, testid: '' },
    { label: 'Account', icon: ICON_KEY, testid: 'li-account' },
    { label: 'Privacy', icon: ICON_SHIELD, testid: 'settings-drawer-item-privacy' },
    { label: 'Notifications', icon: ICON_BELL_S, testid: 'li-notifications' }
  ];

  function settingTiles(items) {
    const lbl = (n) => (n.getAttribute('aria-label') || '').trim();
    if (items.some((n) => SETTINGS_RE.test(lbl(n)))) return []; // native Settings item exists
    return profileItem(items) ? SETTING_TILES : [];
  }

  function openSetting(tile) {
    const prof = profileItem();
    if (!prof) return;
    const meOpen = () => document.querySelector('[data-testid="drawer-left"] [data-testid="me-tab-drawer"]');
    if (!meOpen()) prof.click();
    if (!tile.testid) return;
    // wait for the drawer, then open the row inside it
    let tries = 0;
    const step = () => {
      const row = meOpen() && document.querySelector(`[data-testid="drawer-left"] [data-testid="${tile.testid}"]`);
      if (row) {
        const hit = row.querySelector('[data-testid="cell-frame-container"]') || row;
        hit.click();
        return;
      }
      if (++tries < 30) setTimeout(step, 50);
    };
    step();
  }

  function fillSection(nav, list, offset) {
    while (nav.children.length > list.length) nav.lastChild.remove();
    while (nav.children.length < list.length) menuButton(nav);
    list.forEach((n, i) => {
      const el = nav.children[i];
      if (n.tile) {
        // one of our settings shortcuts, not a native nav item
        const ico = el.querySelector('.tk-ico');
        if (ico.dataset.src !== n.icon) { ico.innerHTML = n.icon; ico.dataset.src = n.icon; }
        const lbl = el.querySelector('.tk-lbl');
        if (lbl.textContent !== n.label) lbl.textContent = n.label;
        el.dataset.tkLabel = n.label;
        el.dataset.tkTile = '1';
        el.style.setProperty('--i', String(offset + i));
        el.classList.toggle('on', false);
        return;
      }
      delete el.dataset.tkTile;
      const label = (n.getAttribute('aria-label') || '').trim();
      const svg = n.querySelector('svg');
      const img = !svg && n.querySelector('img');
      const ico = el.querySelector('.tk-ico');
      // Meta AI and the like have a picture instead of an svg icon
      const iconHtml = svg ? svg.outerHTML
        : img ? `<img class="tk-ico-img" src="${img.src.replace(/"/g, '%22')}" alt="">` : '';
      if (ico.dataset.src !== iconHtml) { ico.innerHTML = iconHtml; ico.dataset.src = iconHtml; }
      const lbl = el.querySelector('.tk-lbl');
      if (lbl.textContent !== label) lbl.textContent = label;
      el.dataset.tkLabel = label;
      el.style.setProperty('--i', String(offset + i));
      el.classList.toggle('on', n.dataset.navbarItemSelected === 'true' || n.getAttribute('aria-pressed') === 'true');
    });
  }

  function renderMenu() {
    let menu = document.getElementById('tk-menu');
    if (!menu) {
      menu = document.createElement('aside');
      menu.id = 'tk-menu';
      menu.innerHTML =
        '<div class="tk-mh">' +
          '<div class="tk-mh-bg"></div>' +
          '<button type="button" class="tk-x" title="Close">' + ICON_CLOSE + '</button>' +
          '<div class="tk-me"></div>' +
          '<div class="tk-who"><div class="tk-brand">WhatsApp</div><div class="tk-sub"></div></div>' +
        '</div>' +
        '<div class="tk-mb">' +
          '<nav class="tk-mn tk-mn-main"></nav>' +
          '<div class="tk-sep"></div>' +
          '<nav class="tk-mn tk-mn-more"></nav>' +
        '</div>' +
        '<div class="tk-mf">' +
          '<label class="tk-row tk-tog"><span class="tk-rico">' + ICON_PALETTE + '</span><span class="tk-tog-lbl">Chat color</span><input type="checkbox"><i></i></label>' +
          '<label class="tk-row tk-tog tk-tog-blur"><span class="tk-rico">' + ICON_EYE_OFF + '</span><span class="tk-tog-lbl">Blur <kbd>Alt B</kbd></span><input type="checkbox"><i></i></label>' +
          '<label class="tk-row tk-tog tk-tog-focus"><span class="tk-rico">' + ICON_FOCUS + '</span><span class="tk-tog-lbl">Focus <kbd>Alt F</kbd></span><input type="checkbox"><i></i></label>' +
          '<div class="tk-row"><span class="tk-rico">' + ICON_MOON + '</span><span class="tk-tog-lbl">Theme</span>' +
            '<span class="tk-seg"><button type="button" data-m="paper">' + ICON_SUN + '</button><button type="button" data-m="ink">' + ICON_MOON + '</button></span>' +
          '</div>' +
        '</div>';
      menu.querySelector('.tk-x').addEventListener('click', (e) => { e.stopPropagation(); closeMenu(); });
      const openProfile = () => {
        const p = profileItem();
        closeMenu();
        p?.click();
      };
      menu.querySelector('.tk-me').addEventListener('click', openProfile);
      menu.querySelector('.tk-who').addEventListener('click', openProfile);
      menu.querySelector('.tk-tog input').addEventListener('change', (e) => save({ aura: e.target.checked }));
      menu.querySelector('.tk-tog-blur input').addEventListener('change', (e) => setBlur(e.target.checked));
      menu.querySelector('.tk-tog-focus input').addEventListener('change', (e) => save({ focus: e.target.checked }));
      menu.querySelectorAll('.tk-seg button').forEach((btn) => {
        btn.title = btn.dataset.m === 'ink' ? 'Dark' : 'Light';
        btn.addEventListener('click', () => save({ mode: btn.dataset.m }));
      });
      document.body.appendChild(menu);

      const scrim = document.createElement('div');
      scrim.id = 'tk-scrim';
      scrim.addEventListener('click', closeMenu);
      document.body.appendChild(scrim);
    }

    // header: own profile photo, also blurred as the header backdrop
    const items = navItems();
    const prof = profileItem(items);
    const me = menu.querySelector('.tk-me');
    const img = prof && prof.querySelector('img');
    const meHtml = img ? `<img src="${img.src}" alt="">` : (prof?.querySelector('svg')?.outerHTML || '');
    if (me.dataset.src !== meHtml) {
      me.innerHTML = meHtml;
      me.dataset.src = meHtml;
      const bg = menu.querySelector('.tk-mh-bg');
      if (img) bg.style.backgroundImage = `url("${img.src.replace(/"/g, '%22')}")`;
      else bg.style.removeProperty('background-image');
      menu.classList.toggle('tk-noimg', !img);
    }
    const sub = menu.querySelector('.tk-sub');
    const subText = prof ? (prof.getAttribute('aria-label') || '') : '';
    if (sub.textContent !== subText) sub.textContent = subText;

    // items mirror the native nav (minus the profile, shown in the header):
    // the main tabs first, everything else below a divider
    const list = items.filter((n) => n !== prof);
    const label = (n) => (n.getAttribute('aria-label') || '').trim();
    const tabSet = new Set(tabItems());
    const main = list.filter((n) => tabSet.has(n) || isPrimary(label(n)));
    const more = list.filter((n) => !main.includes(n));
    fillSection(menu.querySelector('.tk-mn-main'), main, 0);
    const tiles = settingTiles(items).map((t) => ({ ...t, tile: true }));
    fillSection(menu.querySelector('.tk-mn-more'), [...more, ...tiles], 0);
    menu.querySelector('.tk-sep').hidden = !main.length || !more.length;

    const tog = menu.querySelector('.tk-tog input');
    if (tog.checked !== (settings.aura !== false)) tog.checked = settings.aura !== false;
    const blurTog = menu.querySelector('.tk-tog-blur input');
    if (blurTog.checked !== !!settings.blur) blurTog.checked = !!settings.blur;
    const focusTog = menu.querySelector('.tk-tog-focus input');
    if (focusTog.checked !== !!settings.focus) focusTog.checked = !!settings.focus;
    const mode = resolvedMode();
    menu.querySelectorAll('.tk-seg button').forEach((btn) => btn.classList.toggle('on', btn.dataset.m === mode));
  }

  function menuPick(label) {
    const n = navItems().find((x) => (x.getAttribute('aria-label') || '').trim() === label);
    closeMenu();
    if (!n) return;
    const isChats = PRIMARY_TABS[0].label.test(label) || navItems().indexOf(n) === 0;
    if (isChats && document.getElementById('main')) goBack();
    n.click();
  }

  function openMenu() {
    renderMenu();
    body().classList.toggle('tk-menu', true);
  }

  function closeMenu() {
    body()?.classList.toggle('tk-menu', false);
  }

  // ---- floating new chat ----

  function nativeNewChat() {
    const header = listCol && listCol.querySelector(':scope > header');
    if (!header) return null;
    const btns = Array.from(header.querySelectorAll('button, [role="button"]'));
    const hit = btns.find((b) => NEW_CHAT_RE.test((b.getAttribute('aria-label') || b.title || '').trim()));
    if (hit && !hit.hasAttribute('data-tk-newchat')) hit.setAttribute('data-tk-newchat', '');
    if (hit) {
      // tag the outermost box holding only this button: CSS orders it
      // before its sibling (the menu) in the header's action row
      let box = hit;
      while (box.parentElement && box.parentElement !== header &&
        box.parentElement.querySelectorAll('button, [role="button"]').length === 1) box = box.parentElement;
      if (box !== hit && !box.hasAttribute('data-tk-ncbox')) box.setAttribute('data-tk-ncbox', '');
      const row = box.parentElement;
      if (row && row !== header && !row.hasAttribute('data-tk-actions')) row.setAttribute('data-tk-actions', '');
    }
    return hit || null;
  }

  function renderFab() {
    let fab = document.getElementById('tk-fab');
    if (!fab) {
      fab = document.createElement('button');
      fab.id = 'tk-fab';
      fab.type = 'button';
      fab.innerHTML = ICON_NEW;
      fab.addEventListener('click', () => nativeNewChat()?.click());
      document.body.appendChild(fab);
    }
    const n = nativeNewChat();
    fab.title = n ? (n.getAttribute('aria-label') || 'New chat') : 'New chat';
  }

  // ---- home (top of the avatar rail while a chat is open) ----

  const ICON_HOME = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3.2 2.8 11a1 1 0 0 0 1.3 1.5l.9-.8V19a2 2 0 0 0 2 2h3.5v-5.5h3V21H17a2 2 0 0 0 2-2v-7.3l.9.8a1 1 0 0 0 1.3-1.5z"/></svg>';

  function renderHome() {
    if (document.getElementById('tk-home')) return;
    const btn = document.createElement('button');
    btn.id = 'tk-home';
    btn.type = 'button';
    btn.title = 'Chats';
    btn.innerHTML = ICON_HOME;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeMenu();
      const chats = tabItems()[0];
      if (document.getElementById('main')) goBack();
      if (chats && !isSelected(chats)) setTimeout(() => chats.click(), 180);
    });
    document.body.appendChild(btn);
  }

  // ---- back arrow ----

  // The arrow lives on <body>, floated over the header: inserting nodes
  // into React-owned markup breaks WhatsApp's own re-renders.
  function renderBack(main) {
    let back = document.getElementById('tk-back');
    if (!main) { back?.remove(); return; }
    if (!back) {
      back = document.createElement('button');
      back.id = 'tk-back';
      back.type = 'button';
      back.title = 'Back';
      back.innerHTML = ICON_BACK;
      back.addEventListener('click', goBack);
      document.body.appendChild(back);
    }
    const header = main.querySelector(':scope > header');
    if (header) {
      const r = header.getBoundingClientRect();
      // pinned to the header's top-left corner: the hero header is tall
      const top = Math.round(r.top + 13) + 'px';
      const left = Math.round(r.left + 4) + 'px';
      if (back.style.top !== top) back.style.top = top;
      if (back.style.left !== left) back.style.left = left;
    }
  }

  // WhatsApp's own "Close chat" from the chat header's menu. Used when a
  // drawer (Archived, a community) is open under the chat: there Esc
  // closes the drawer instead of the chat.
  const CLOSE_CHAT_RE = /^(close chat|sohbeti kapat|chat schlie(ß|ss)en|cerrar chat|fermer la discussion|fechar conversa)$/i;
  const HEADER_MENU_RE = /^(menu|men[üu]|more options|daha fazla se[cç]enek|weitere optionen|m[aá]s opciones|plus d'options|mais op[cç][õo]es)$/i;
  const itemLabel = (el) => (el.textContent || '').replace(/^(wds-)?ic-[a-z0-9-]*?(?=[A-Z])/, '').trim();

  async function closeChatFromMenu() {
    const header = document.querySelector('#main > header');
    if (!header) return false;
    const btn = Array.from(header.querySelectorAll('button, [role="button"]'))
      .filter((b) => HEADER_MENU_RE.test((b.getAttribute('aria-label') || b.title || '').trim())).pop();
    if (!btn) return false;
    btn.click();
    for (let i = 0; i < 15; i++) {
      await sleep(40);
      const item = Array.from(document.querySelectorAll('[role="application"] li, [role="menu"] li, [role="menuitem"], li[role="button"]'))
        .find((el) => CLOSE_CHAT_RE.test(itemLabel(el)));
      if (item) {
        (item.querySelector('div, span') || item).click();
        return true;
      }
    }
    // no such item: close the menu again
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    return false;
  }

  async function goBack() {
    if (chatOverDrawer && document.getElementById('main')) {
      document.activeElement?.blur?.();
      if (await closeChatFromMenu()) { schedule(); return; }
      // could not close it: hide it and show the drawer it came from
      chatHidden = true;
      schedule();
      return;
    }
    // Esc is WhatsApp's own "close chat"; fall back to hiding it locally
    const esc = () => document.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true
    }));
    document.activeElement?.blur?.();
    esc();
    setTimeout(() => {
      if (document.getElementById('main')) {
        chatHidden = true;
        schedule();
      }
    }, 160);
  }

  // re-open a chat that was hidden with the back arrow
  function onPick(e) {
    if (e.button !== 0 || !isApp()) return;
    if (!e.target.closest('#pane-side [role="row"]')) return;
    chatHidden = false;
    schedule();
  }

  // a chat picked inside a drawer (Archived, a community) opens on top of it
  // (a new chat is handled by the chat key change; this covers picking
  // the same chat again after it was hidden)
  function onDrawerPick(e) {
    if (e.button !== 0 || !isApp() || !chatHidden || !document.getElementById('main')) return;
    const row = e.target.closest('[data-testid="drawer-left"] [role="row"], [data-testid="drawer-left"] [role="listitem"]');
    const title = row && row.querySelector('[data-testid="cell-frame-title"]');
    if (!title || (title.textContent || '').trim() !== openChatName()) return;
    chatHidden = false;
    chatOverDrawer = true;
    schedule();
  }

  const bindList = (col) => col.addEventListener('pointerup', onPick);
  const unbindList = (col) => col.removeEventListener('pointerup', onPick);

  // A typing line is short and only says who is typing:
  // "typing…", "Ali is typing…", "Ali yazıyor…", "recording audio…".
  const TYPING_LINE_RE = /^(?:[^:]{1,40}?(?:\s+is|\s+are)?\s+|[^:]{1,40}:\s*)?(?:typing|recording(?: audio)?|yaz[ıi]yor|ses kaydediyor|kaydediyor|escribiendo|grabando(?: audio)?|tippt|nimmt audio auf|[ée]crit|enregistre)\s*(?:…|\.{3})?$/i;

  function rowTyping(row) {
    const title = row.querySelector('[data-testid="cell-frame-title"]');
    for (const el of row.querySelectorAll('span')) {
      if (title && title.contains(el)) continue;
      const t = (el.textContent || '').trim();
      if (!t || t.length > 60) continue;
      if (TYPING_LINE_RE.test(t)) return true;
    }
    return false;
  }

  function headerTyping() {
    // WhatsApp's own in-chat bubble is the surest signal
    if (document.querySelector('#main [data-testid^="typing-indicator"]')) return true;
    const sub = document.querySelector('#main > header [data-testid="chat-subtitle"]') ||
      document.querySelector('#main > header [data-testid="conversation-info-header-content"]');
    if (!sub) return false;
    for (const el of sub.querySelectorAll('span')) {
      const t = (el.textContent || '').trim();
      if (t && t.length <= 60 && TYPING_LINE_RE.test(t)) return true;
    }
    return false;
  }

  const PINNED_RE = /^(pinned chat|sabitlenmi[sş] sohbet|angeheftet|fijado|[ée]pingl[ée])$/i;

  // ---- who just wrote (for per contact sounds) ----
  // A chat "just wrote" when its unread count goes up, or when it shows up
  // at the very top of the list with unread messages (a chat that jumps
  // from below the fold is a fresh row). The open chat counts when its
  // row changes without being a typing line.
  const rowSeen = new Map(); // title -> { count, text }
  let seenTop = '';

  function rowTitle(row) {
    if (row.title) return row.title;
    const t = row.querySelector('[data-testid="cell-frame-title"] span[title]') ||
      row.querySelector('[data-testid="cell-frame-title"]');
    return (t && (t.getAttribute('title') || t.textContent || '').trim()) || '';
  }

  function reportSender(name) {
    window.postMessage({ __ticker: 'sender', name }, location.origin);
  }

  function trackSender(row, count, selected, paneTop) {
    const name = rowTitle(row);
    if (!name) return;
    const text = row.textContent || '';
    const prev = rowSeen.get(name);
    rowSeen.set(name, { count, text });
    if (!prev) {
      const atTop = row.getBoundingClientRect().top - paneTop < 8;
      if (atTop && count > 0 && seenTop && seenTop !== name) reportSender(name);
      return;
    }
    if (count > prev.count) { reportSender(name); return; }
    if (selected && text !== prev.text && !rowTyping(row)) reportSender(name);
  }

  // Tag the square box around a row's photo: rings go on it. Found by
  // measuring, not by a fixed path, since accounts nest the avatar in a
  // different number of boxes (personal accounts add a status ring box).
  function tagAvatar(row) {
    if (row.querySelector('[data-tk-av]')) return;
    const col = row.querySelector('[role="gridcell"] > div > div > div:first-child') || row;
    const pic = col.querySelector('img') || col.querySelector('svg');
    if (!pic) return;
    let best = null;
    for (let el = pic.parentElement; el && el !== col; el = el.parentElement) {
      const r = el.getBoundingClientRect();
      if (r.width > 8 && Math.abs(r.width - r.height) <= 2) best = el; // outermost square
    }
    if (best) best.setAttribute('data-tk-av', '');
  }

  function syncRows() {
    const pane = document.getElementById('pane-side');
    const paneTop = pane ? pane.getBoundingClientRect().top : 0;
    let topName = '';
    let topY = Infinity;
    const openTyping = headerTyping();
    const b = body();
    if (b && b.classList.contains('tk-typing') !== openTyping) b.classList.toggle('tk-typing', openTyping);
    document.querySelectorAll('#pane-side [role="row"]').forEach((row) => {
      tagAvatar(row);
      const cell = row.querySelector(':scope > [role="gridcell"]');
      let count = 0;
      const badge = Array.from(row.querySelectorAll('[aria-label]'))
        .find((el) => UNREAD_RE.test(el.getAttribute('aria-label')));
      if (badge) {
        const m = UNREAD_RE.exec(badge.getAttribute('aria-label'));
        count = m ? parseInt(m[1], 10) : 1;
      }
      if (count > 0) {
        const label = count > 99 ? '99+' : String(count);
        if (row.getAttribute('data-tk-unread') !== label) row.setAttribute('data-tk-unread', label);
        if (cell && cell.getAttribute('data-tk-count') !== label) cell.setAttribute('data-tk-count', label);
      } else if (row.hasAttribute('data-tk-unread')) {
        row.removeAttribute('data-tk-unread');
        cell?.removeAttribute('data-tk-count');
      }

      const selected = !!row.querySelector('[aria-selected="true"]');
      const typing = rowTyping(row) || (selected && openTyping);
      if (typing !== row.hasAttribute('data-tk-typing')) row.toggleAttribute('data-tk-typing', typing);

      trackSender(row, count, selected, paneTop);
      const pinned = Array.from(row.querySelectorAll('[aria-label], [title]'))
        .some((el) => PINNED_RE.test(el.getAttribute('aria-label') || el.getAttribute('title') || ''));
      if (pinned !== row.hasAttribute('data-tk-pinned')) row.toggleAttribute('data-tk-pinned', pinned);
      const nm = rowTitle(row);
      const fav = !!nm && (settings.favorites || []).includes(nm);
      if (fav !== row.hasAttribute('data-tk-fav')) row.toggleAttribute('data-tk-fav', fav);
      const y = row.getBoundingClientRect().top;
      if (y < topY) { topY = y; topName = rowTitle(row); }
    });
    seenTop = topName || seenTop;
  }

  // ---------- scheduler --------------------------------------------

  function tick() {
    scheduled = false;
    if (!settings.enabled || !body()) return;
    if (!tagColumns()) {
      // no app layout (loading, "open in another window"): drop the chat
      // state so floating buttons do not linger over an empty screen
      if (isApp()) {
        const b = body();
        b.classList.toggle('tk-nolist', true);
        b.classList.toggle('tk-chat', false);
        closeMenu();
        closeBellMenu();
      }
      syncStatusSaver(); // the status viewer may cover the columns
      return;
    }
    if (isApp()) syncAppState();
    syncStatusSaver();
  }

  // Circuit breaker: if passes ever start feeding each other (our DOM
  // changes -> WhatsApp re-render -> mutations -> pass), cap them at
  // 20 per second and cool down instead of pegging the page.
  let burst = 0;
  let burstStart = 0;
  let cooldown = null;

  function schedule() {
    if (scheduled || cooldown) return;
    const now = performance.now();
    if (now - burstStart > 1000) { burstStart = now; burst = 0; }
    if (++burst > 20) {
      cooldown = setTimeout(() => { cooldown = null; schedule(); }, 1000);
      return;
    }
    scheduled = true;
    // animation frames never fire in a background tab: use a timer there,
    // or passes (unread state, tab badge) would stop until the tab is shown
    if (document.hidden) setTimeout(tick, 30);
    else requestAnimationFrame(() => setTimeout(tick, 30));
  }

  // ---------- keyboard ---------------------------------------------
  // Alt+T  toggle on / off

  // ---- per contact sound (bell over the chat header) ----

  const ICON_BELL = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 22a2.5 2.5 0 0 0 2.4-2h-4.8A2.5 2.5 0 0 0 12 22zm7-6V11a7 7 0 0 0-5.5-6.8V3.5a1.5 1.5 0 0 0-3 0v.7A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2z"/></svg>';
  const SOUND_NAMES = {
    chime: 'Chime', pop: 'Pop', ding: 'Ding', bubble: 'Bubble', glass: 'Glass', marimba: 'Marimba', radar: 'Radar'
  };
  let hasCustom = false;
  const CHAT_COLORS = ['#25d366', '#3b9bff', '#a774ff', '#ff5c8a', '#ff9f2e', '#f5c400', '#1fc7c1', '#8e8e93'];

  function openChatName() {
    const sel = document.querySelector('#pane-side [role="row"] [aria-selected="true"]');
    const row = sel && sel.closest('[role="row"]');
    if (row) return rowTitle(row);
    const t = document.querySelector('#main > header [data-testid="conversation-info-header-chat-title-name"]');
    return t ? (t.getAttribute('title') || t.textContent || '').trim() : '';
  }

  function renderBell(narrow) {
    const main = document.getElementById('main');
    let bell = document.getElementById('tk-bell');
    if (!main) { bell?.remove(); closeBellMenu(); return; }
    if (!bell) {
      bell = document.createElement('button');
      bell.id = 'tk-bell';
      bell.type = 'button';
      bell.innerHTML = ICON_BELL;
      bell.addEventListener('click', (e) => {
        e.stopPropagation();
        if (document.getElementById('tk-bellmenu')) closeBellMenu();
        else openBellMenu();
      });
      document.body.appendChild(bell);
    }
    const name = openChatName();
    const own = name && settings.contactSounds ? settings.contactSounds[name] : undefined;
    const label = own === undefined ? '' : own === 'default' ? 'WhatsApp' : own === 'custom' ? 'Custom' : (SOUND_NAMES[own] || own);
    bell.classList.toggle('on', own !== undefined);
    // the sound name only shows as a tooltip; the button stays icon only
    bell.title = name ? `Notification sound for ${name}${label ? ': ' + label : ''}` : 'Notification sound';
    bell.dataset.tkChat = name;
    const header = main.querySelector(':scope > header');
    if (header) {
      const r = header.getBoundingClientRect();
      let top = r.top + 13;
      let right = window.innerWidth - r.right + 10;
      if (!narrow) {
        // one row header: sit just left of WhatsApp's own action buttons,
        // vertically centered on the row (the fade padding is below it)
        const info = header.querySelector('[data-testid="conversation-info-header"]');
        let left = Infinity;
        let row = null;
        for (const btn of header.querySelectorAll('button, [role="button"]')) {
          if (info && info.contains(btn)) continue;
          const br = btn.getBoundingClientRect();
          if (!br.width) continue;
          if (br.left < left) { left = br.left; row = br; }
        }
        if (row) {
          right = window.innerWidth - left + 8;
          top = row.top + row.height / 2 - 18;
        } else {
          top = r.top + 12;
        }
      }
      top = Math.round(top) + 'px';
      right = Math.round(right) + 'px';
      if (bell.style.top !== top) bell.style.top = top;
      if (bell.style.right !== right) bell.style.right = right;
    }
  }

  function setContactSound(name, sound) {
    const map = { ...(settings.contactSounds || {}) };
    if (sound === null) delete map[name];
    else map[name] = sound;
    save({ contactSounds: map });
  }

  function openBellMenu() {
    const bell = document.getElementById('tk-bell');
    const name = bell && bell.dataset.tkChat;
    if (!name) return;
    try {
      chrome.storage.local.get({ customSound: '' }, (l) => { hasCustom = !!l.customSound; build(); });
    } catch (e) { build(); }

    function build() {
      closeBellMenu();
      const own = (settings.contactSounds || {})[name];
      const m = document.createElement('div');
      m.id = 'tk-bellmenu';
      const head = document.createElement('div');
      head.className = 'tk-bm-head';
      head.textContent = name;
      m.appendChild(head);
      const opts = [[null, 'Same as everyone'], ['default', 'WhatsApp'], ...Object.entries(SOUND_NAMES)];
      if (hasCustom) opts.push(['custom', 'Custom']);
      for (const [key, label] of opts) {
        const it = document.createElement('button');
        it.type = 'button';
        it.className = 'tk-bm-item';
        it.textContent = label;
        const isOn = key === null ? own === undefined : own === key;
        it.classList.toggle('on', isOn);
        it.addEventListener('click', (e) => {
          e.stopPropagation();
          setContactSound(name, key);
          if (key && key !== 'default') window.postMessage({ __ticker: 'preview', sound: key }, location.origin);
          m.querySelectorAll('.tk-bm-item').forEach((x) => x.classList.toggle('on', x === it));
          setTimeout(closeBellMenu, 450);
        });
        m.appendChild(it);
      }

      // chat color
      const ch = document.createElement('div');
      ch.className = 'tk-bm-head';
      ch.textContent = 'Chat color';
      m.appendChild(ch);
      const sw = document.createElement('div');
      sw.className = 'tk-bm-sw';
      const cur = (settings.contactColors || {})[name] || '';
      for (const hex of ['', 'none', ...CHAT_COLORS]) {
        const c = document.createElement('button');
        c.type = 'button';
        const kind = hex === '' ? ' auto' : hex === 'none' ? ' none' : '';
        c.className = 'tk-bm-c' + (hex === cur ? ' on' : '') + kind;
        c.title = hex === '' ? 'From photo' : hex === 'none' ? 'No color' : hex;
        if (kind === '') c.style.background = hex;
        c.addEventListener('click', (e) => {
          e.stopPropagation();
          const map = { ...(settings.contactColors || {}) };
          if (hex) map[name] = hex;
          else delete map[name];
          save({ contactColors: map });
          sw.querySelectorAll('.tk-bm-c').forEach((x) => x.classList.toggle('on', x === c));
        });
        sw.appendChild(c);
      }
      m.appendChild(sw);

      // favorite
      const favs = settings.favorites || [];
      const isFav = favs.includes(name);
      const fav = document.createElement('button');
      fav.type = 'button';
      fav.className = 'tk-bm-item tk-bm-fav' + (isFav ? ' on' : '');
      fav.innerHTML = ICON_STAR + '<span></span>';
      fav.querySelector('span').textContent = isFav ? 'Remove from favorites' : 'Add to favorites';
      fav.addEventListener('click', async (e) => {
        e.stopPropagation();
        closeBellMenu();
        // a favorite is a WhatsApp pinned chat: it moves to the top of the
        // list (and the rail) once, instead of showing up twice
        const row = listRows().find((x) => rowTitle(x) === name);
        const pinned = row && row.hasAttribute('data-tk-pinned');
        let ok = true;
        if (row && !isFav && !pinned) ok = await runRowAction(row, 'pin', true);
        if (row && isFav && pinned) ok = await runRowAction(row, 'unpin', true);
        if (!ok && !isFav) { toast('WhatsApp pins up to 3 chats', ICON_STAR); return; }
        save({ favorites: isFav ? favs.filter((x) => x !== name) : [...favs, name] });
        toast(isFav ? 'Removed from favorites' : 'Added to favorites', ICON_STAR);
      });
      m.appendChild(fav);

      const r = bell.getBoundingClientRect();
      m.style.top = Math.round(r.bottom + 6) + 'px';
      m.style.right = Math.round(window.innerWidth - r.right) + 'px';
      document.body.appendChild(m);
      setTimeout(() => document.addEventListener('click', closeBellMenu, { once: true }), 0);
    }
  }

  function closeBellMenu() {
    document.getElementById('tk-bellmenu')?.remove();
  }

  // ---- privacy blur ----

  const ICON_EYE_OFF = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 6.5c3.8 0 7.2 2.1 8.9 5.5-.6 1.3-1.5 2.4-2.5 3.3l1.4 1.4c1.4-1.2 2.5-2.8 3.2-4.7C21.3 7.6 17 4.5 12 4.5c-1.3 0-2.5.2-3.7.6l1.7 1.6c.7-.1 1.3-.2 2-.2zM2.7 3.3 1.3 4.7l2.4 2.4A11.7 11.7 0 0 0 1 12c1.7 4.4 6 7.5 11 7.5 1.6 0 3.1-.3 4.4-.8l3.4 3.4 1.4-1.4L2.7 3.3zm7.5 7.5 3 3c-.4.1-.8.2-1.2.2a2.5 2.5 0 0 1-2.5-2.5c0-.3.1-.5.2-.7zM12 17.5c-3.8 0-7.2-2.1-8.9-5.5.6-1.3 1.4-2.3 2.4-3.2l1.8 1.8c-.2.5-.3 1-.3 1.4a5 5 0 0 0 6.4 4.8l1 1c-.8.2-1.6.2-2.4.2z"/></svg>';

  function setBlur(on) {
    save({ blur: on });
    toast(on ? 'Blur on' : 'Blur off');
  }

  let toastTimer = 0;
  const ICON_CHECK = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6 11-11-1.4-1.4z"/></svg>';
  const ICON_STAR = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 17.3 18.2 21l-1.6-7L22 9.2l-7.2-.6L12 2 9.2 8.6 2 9.2 7.5 14l-1.7 7z"/></svg>';
  const ICON_FOCUS = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM5 15H3v4a2 2 0 0 0 2 2h4v-2H5v-4zM5 5h4V3H5a2 2 0 0 0-2 2v4h2V5zm14-2h-4v2h4v4h2V5a2 2 0 0 0-2-2zm0 16h-4v2h4a2 2 0 0 0 2-2v-4h-2v4z"/></svg>';

  function toast(text, icon = ICON_EYE_OFF) {
    let t = document.getElementById('tk-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'tk-toast';
      document.body.appendChild(t);
    }
    t.innerHTML = icon + '<span></span>';
    t.querySelector('span').textContent = text;
    t.classList.toggle('on', true);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.toggle('on', false), 1400);
  }

  function onKey(e) {
    if (e.key === 'Escape' && document.getElementById('tk-keys')) { document.getElementById('tk-keys').remove(); return; }
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.code === 'KeyT') {
      e.preventDefault();
      save({ enabled: !settings.enabled });
    } else if (e.code === 'KeyL') {
      e.preventDefault();
      lockNow();
    } else if (e.code === 'KeyA' && !locked) {
      e.preventDefault();
      const img = profileItem()?.querySelector('img');
      window.tkAccounts?.open({ avatar: img ? img.src : '' });
    } else if (e.code === 'KeyB' && settings.enabled) {
      e.preventDefault();
      setBlur(!settings.blur);
    } else if (e.code === 'KeyF' && isApp()) {
      e.preventDefault();
      save({ focus: !settings.focus });
      toast(settings.focus ? 'Focus on' : 'Focus off', ICON_FOCUS);
    } else if (e.code === 'KeyN' && isApp()) {
      e.preventDefault();
      const n = nativeNewChat();
      if (n) n.click();
      else { const chats = tabItems()[0]; chats?.click(); setTimeout(() => nativeNewChat()?.click(), 250); }
    } else if (e.code === 'Slash' && isApp()) {
      e.preventDefault();
      if (e.shiftKey) toggleKeys();
      else focusSearch();
    } else if ((e.code === 'ArrowDown' || e.code === 'ArrowUp') && isApp()) {
      e.preventDefault();
      jumpUnread(e.code === 'ArrowDown' ? 1 : -1);
    }
  }

  // =================================================================
  // EXTRAS (app design): drawer titles, collapsing list title, row
  // swipes, quick replies, long messages, text size, focus mode, tab
  // badge, chat colors, favorites, shortcuts, rail peek.
  // Quiet hours live in sound-hook.js (it owns the alert).
  // =================================================================

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // Open a chat row the way a click does (WhatsApp reacts to mousedown).
  function openRow(row) {
    const target = row.querySelector('[role="gridcell"] > div') || row;
    const r = target.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, button: 0, clientX: r.left + 20, clientY: r.top + r.height / 2 };
    target.dispatchEvent(new PointerEvent('pointerdown', opts));
    target.dispatchEvent(new MouseEvent('mousedown', opts));
    target.dispatchEvent(new PointerEvent('pointerup', opts));
    target.dispatchEvent(new MouseEvent('mouseup', opts));
    target.dispatchEvent(new MouseEvent('click', opts));
  }

  const listRows = () => Array.from(document.querySelectorAll('#pane-side [role="row"]'))
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);

  // ---- big titles on Updates / Calls / Communities ----
  function syncPrimaryDrawer() {
    const b = body();
    const prim = tabItems();
    const on = b.classList.contains('tk-drawer') && !b.classList.contains('tk-drawer-mid') &&
      prim.slice(1).some(isSelected);
    if (b.classList.contains('tk-dprim') !== on) b.classList.toggle('tk-dprim', on);
  }

  // ---- big "Chats" title folds into the top row on scroll ----
  let scrollPane = null;
  function bindListScroll() {
    const p = document.getElementById('pane-side');
    if (p === scrollPane) return;
    scrollPane = p;
    if (!p) return;
    p.addEventListener('scroll', () => {
      const b = body();
      const on = b.classList.contains('tk-scrolled');
      if (!on && p.scrollTop > 56) b.classList.toggle('tk-scrolled', true);
      else if (on && p.scrollTop < 8) b.classList.toggle('tk-scrolled', false);
    }, { passive: true });
  }

  // ---- row swipes: right = read / unread, left = archive ----
  // Drag with the mouse, or swipe sideways on a trackpad. The action is
  // WhatsApp's own, picked from the row's right click menu.
  const SWIPE_AT = 84;
  const MENU_RE = {
    archive: /^(archive chat|archive|sohbeti ar[sş]ivle|ar[sş]ivle)$/i,
    read: /^(mark as read|okundu olarak i[sş]aretle)$/i,
    unread: /^(mark as unread|okunmad[ıi] olarak i[sş]aretle)$/i,
    pin: /^(pin chat|sohbeti sabitle|sabitle)$/i,
    unpin: /^(unpin chat|sohbetin sabitlemesini kald[ıi]r|sabitlemeyi kald[ıi]r)$/i
  };
  let sw = null;
  let wheelSw = null;

  const swipeAllowed = () => isApp() && !(body().classList.contains('tk-narrow') && body().classList.contains('tk-chat'));

  function paintSwipe(row, dx) {
    const kind = dx > 0 ? (row.hasAttribute('data-tk-unread') ? 'Read' : 'Unread') : 'Archive';
    row.style.setProperty('--tk-sx', `${Math.round(dx)}px`);
    if (row.getAttribute('data-tk-swipe') !== (dx > 0 ? 'right' : 'left')) row.setAttribute('data-tk-swipe', dx > 0 ? 'right' : 'left');
    if (row.getAttribute('data-tk-swipe-label') !== kind) row.setAttribute('data-tk-swipe-label', kind);
    row.toggleAttribute('data-tk-armed', Math.abs(dx) >= SWIPE_AT);
  }

  function endSwipe(row, dx) {
    row.style.setProperty('--tk-sx', '0px');
    row.removeAttribute('data-tk-armed');
    setTimeout(() => {
      row.removeAttribute('data-tk-swipe');
      row.removeAttribute('data-tk-swipe-label');
      row.style.removeProperty('--tk-sx');
    }, 220);
    if (Math.abs(dx) < SWIPE_AT) return;
    const kind = dx < 0 ? 'archive' : (row.hasAttribute('data-tk-unread') ? 'read' : 'unread');
    runRowAction(row, kind);
  }

  // menu item text carries the icon's name first ("ic-archiveArchive chat")
  const itemText = (el) => (el.textContent || '').replace(/^(wds-)?ic-[a-z0-9-]*?(?=[A-Z])/, '').trim();

  async function runRowAction(row, kind, quiet = false) {
    // the row's inner frame owns the context menu handler
    const frame = row.querySelector('[data-testid="cell-frame-container"], [data-testid="message-yourself-row"]') ||
      row.querySelector('[role="gridcell"] [aria-selected] > div') || row.querySelector('[role="gridcell"]') || row;
    const r = frame.getBoundingClientRect();
    const at = { bubbles: true, cancelable: true, button: 2, buttons: 2, clientX: r.left + 60, clientY: r.top + r.height / 2 };
    frame.dispatchEvent(new MouseEvent('mousedown', at));
    frame.dispatchEvent(new MouseEvent('contextmenu', at));
    for (let i = 0; i < 12; i++) {
      await sleep(60);
      const item = Array.from(document.querySelectorAll('[role="application"] li, [role="menu"] li, [role="menuitem"], li[role="button"]'))
        .find((el) => MENU_RE[kind].test(itemText(el)));
      if (item) {
        (item.querySelector('div, span') || item).click();
        if (!quiet) toast(kind === 'archive' ? 'Archived' : kind === 'read' ? 'Marked as read' : 'Marked as unread', ICON_CHECK);
        return true;
      }
    }
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    return false;
  }

  function swipeDown(e) {
    if (e.button !== 0 || !swipeAllowed()) return;
    const row = e.target.closest && e.target.closest('#pane-side [role="row"]');
    if (row) sw = { row, x0: e.clientX, y0: e.clientY, dx: 0, active: false };
  }

  function swipeMove(e) {
    if (!sw) return;
    const dx = e.clientX - sw.x0;
    const dy = e.clientY - sw.y0;
    if (!sw.active) {
      if (Math.abs(dy) > 10) { sw = null; return; }
      if (Math.abs(dx) < 10) return;
      sw.active = true;
    }
    sw.dx = Math.max(-150, Math.min(150, dx));
    paintSwipe(sw.row, sw.dx);
  }

  function swipeUp() {
    if (!sw) return;
    const s = sw;
    sw = null;
    if (!s.active) return;
    // a drag is not a click: keep WhatsApp from opening the chat
    const stop = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
    document.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', stop, { capture: true }), 300);
    endSwipe(s.row, s.dx);
  }

  function swipeWheel(e) {
    if (!swipeAllowed() || Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.5) return;
    const row = e.target.closest && e.target.closest('#pane-side [role="row"]');
    if (!row) return;
    if (!wheelSw || wheelSw.row !== row) wheelSw = { row, dx: 0, t: 0 };
    wheelSw.dx = Math.max(-150, Math.min(150, wheelSw.dx - e.deltaX));
    paintSwipe(row, wheelSw.dx);
    clearTimeout(wheelSw.t);
    const s = wheelSw;
    s.t = setTimeout(() => { if (wheelSw === s) wheelSw = null; endSwipe(s.row, s.dx); }, 160);
  }

  // ---- quick replies: "/" in the composer ----
  let qrIndex = 0;
  const composer = () => document.querySelector('#main footer [contenteditable="true"]');

  function qrMatches() {
    const c = composer();
    if (!c) return null;
    const t = c.textContent || '';
    if (!t.startsWith('/') || t.length > 40 || /\n/.test(t)) return null;
    const q = t.slice(1).toLowerCase();
    const list = (settings.quickReplies || []).filter((x) => x && x.toLowerCase().includes(q));
    return list.length ? list : null;
  }

  function renderQr() {
    const list = qrMatches();
    let box = document.getElementById('tk-qr');
    if (!list) { box?.remove(); return; }
    if (!box) {
      box = document.createElement('div');
      box.id = 'tk-qr';
      document.body.appendChild(box);
    }
    qrIndex = Math.min(qrIndex, list.length - 1);
    box.textContent = '';
    const head = document.createElement('div');
    head.className = 'tk-qr-head';
    head.textContent = 'Quick replies';
    box.appendChild(head);
    list.forEach((text, i) => {
      const it = document.createElement('button');
      it.type = 'button';
      it.className = 'tk-qr-item' + (i === qrIndex ? ' on' : '');
      it.textContent = text;
      it.addEventListener('mousedown', (e) => { e.preventDefault(); insertQr(text); });
      box.appendChild(it);
    });
    const f = document.querySelector('#main footer');
    if (f) {
      const r = f.getBoundingClientRect();
      box.style.left = Math.round(r.left + 12) + 'px';
      box.style.width = Math.round(Math.min(360, r.width - 24)) + 'px';
      box.style.bottom = Math.round(window.innerHeight - r.top + 6) + 'px';
    }
  }

  function insertQr(text) {
    const c = composer();
    document.getElementById('tk-qr')?.remove();
    if (!c) return;
    c.focus();
    document.execCommand('selectAll', false);
    document.execCommand('insertText', false, text);
  }

  function qrKey(e) {
    const box = document.getElementById('tk-qr');
    if (!box || !composer() || !composer().contains(document.activeElement)) return;
    const list = qrMatches();
    if (!list) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      qrIndex = (qrIndex + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
      renderQr();
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      insertQr(list[qrIndex]);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      box.remove();
    }
  }

  function qrInput(e) {
    const c = composer();
    if (c && c.contains(e.target)) { qrIndex = 0; renderQr(); }
  }

  // ---- long messages fold ----
  function syncLong(main) {
    if (!main || settings.collapseLong === false) return;
    for (const m of main.querySelectorAll('[data-testid="msg-container"]:not([data-tk-m])')) {
      m.setAttribute('data-tk-m', '');
      const t = m.querySelector('.selectable-text');
      if (t && t.getBoundingClientRect().height > 240) m.setAttribute('data-tk-long', '');
    }
  }

  function longClick(e) {
    const m = e.target.closest && e.target.closest('[data-tk-long]:not([data-tk-open])');
    if (m && body().classList.contains('tk-collapse')) m.setAttribute('data-tk-open', '');
  }

  // ---- tab icon badge ----
  let iconOrig = null;
  let iconMade = '';
  let iconCount = -1;

  function chatsUnread() {
    const chats = tabItems()[0];
    if (!chats) return 0;
    const badge = Array.from(chats.querySelectorAll('span, div')).find((x) => !x.children.length && /^\d+\+?$/.test(x.textContent.trim()));
    return badge ? parseInt(badge.textContent, 10) || 0 : 0;
  }

  function syncFavicon() {
    if (locked) return; // the lock screen owns the tab icon
    const link = document.querySelector('link[rel~="icon"]');
    if (!link) return;
    const count = settings.tabBadge === false ? 0 : chatsUnread();
    if (link.href !== iconMade) { iconOrig = link.href; iconCount = -1; }
    if (count === iconCount) return;
    iconCount = count;
    if (!count) {
      if (iconOrig && link.href !== iconOrig) link.href = iconOrig;
      iconMade = iconOrig || '';
      return;
    }
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const g = cv.getContext('2d');
    const draw = (img) => {
      g.clearRect(0, 0, 64, 64);
      if (img) g.drawImage(img, 0, 0, 64, 64);
      else { g.fillStyle = '#25d366'; g.beginPath(); g.arc(32, 32, 30, 0, Math.PI * 2); g.fill(); }
      const label = count > 99 ? '99+' : String(count);
      g.fillStyle = '#ff3b30';
      g.beginPath();
      g.arc(44, 20, 19, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#fff';
      g.font = `bold ${label.length > 2 ? 18 : 24}px system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(label, 44, 21);
      try {
        iconMade = cv.toDataURL('image/png');
        link.href = iconMade;
      } catch (err) { /* tainted canvas */ }
    };
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => { try { draw(img); } catch (err) { draw(null); } };
    img.onerror = () => draw(null);
    img.src = iconOrig || '';
  }

  // ---- per chat color ----
  let colorForced = false;

  function hexRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [n >> 16, (n >> 8) & 255, n & 255];
  }

  function syncChatColor(main) {
    const own = main ? chatColorOverride() : undefined;
    if (own !== undefined) {
      colorForced = true;
      const want = own ? own.join(', ') : '';
      if (body().style.getPropertyValue('--tk-aura') !== want) setAura(own);
    } else if (colorForced) {
      colorForced = false;
      heroSrc = null; // let the photo color come back
    }
  }

  // ---- favorites strip (rail, while a chat is open) ----
  const favSrc = {};
  let favSrcLoaded = false;

  function loadFavSrc() {
    if (favSrcLoaded) return;
    favSrcLoaded = true;
    try { chrome.storage.local.get({ favSrc: {} }, (l) => Object.assign(favSrc, l.favSrc || {})); } catch (e) { /* no storage */ }
  }

  function noteFavSrc(name, row) {
    if (!(settings.favorites || []).includes(name)) return;
    const img = row.querySelector('img');
    if (img && img.src && favSrc[name] !== img.src) {
      favSrc[name] = img.src;
      try { chrome.storage.local.set({ favSrc }); } catch (e) { /* no storage */ }
    }
  }

  async function openChatByName(name) {
    const find = () => listRows().find((r) => rowTitle(r) === name);
    let row = find();
    const p = document.getElementById('pane-side');
    if (!row && p) {
      const back = p.scrollTop;
      p.scrollTop = 0;
      for (let i = 0; i < 40 && !row; i++) {
        await sleep(90);
        row = find();
        if (row) break;
        if (p.scrollTop + p.clientHeight >= p.scrollHeight - 2) break;
        p.scrollTop += p.clientHeight * 0.8;
      }
      if (!row) p.scrollTop = back;
    }
    if (row) openRow(row);
    else toast(`${name} not in the list`, ICON_STAR);
  }

  function renderFavs(narrow) {
    const favs = settings.favorites || [];
    let strip = document.getElementById('tk-favs');
    const show = narrow && favs.length && body().classList.contains('tk-chat');
    document.documentElement.style.setProperty('--tk-favs-h', show ? `${favs.length * 54 + 12}px` : '0px');
    if (!show) { strip?.remove(); return; }
    if (!strip) {
      strip = document.createElement('div');
      strip.id = 'tk-favs';
      document.body.appendChild(strip);
    }
    const open = openChatName();
    const key = favs.map((n) => `${n}|${favSrc[n] || ''}|${n === open}`).join('/');
    if (strip.dataset.key === key) return;
    strip.dataset.key = key;
    strip.textContent = '';
    for (const name of favs) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'tk-fav' + (name === open ? ' on' : '');
      b.title = name;
      if (favSrc[name]) {
        const img = document.createElement('img');
        img.src = favSrc[name];
        img.alt = '';
        img.onerror = () => { img.remove(); b.textContent = name.trim().charAt(0).toUpperCase(); };
        b.appendChild(img);
      } else {
        b.textContent = name.trim().charAt(0).toUpperCase();
      }
      b.addEventListener('click', (e) => { e.stopPropagation(); if (name !== openChatName()) openChatByName(name); });
      strip.appendChild(b);
    }
  }

  // ---- rail peek: hover an avatar to see the last message ----
  let peekTimer = 0;

  function rowPeek(row) {
    const name = rowTitle(row);
    const titled = Array.from(row.querySelectorAll('[title]')).map((el) => el.getAttribute('title')).filter((t) => t && t !== name);
    const preview = titled.length ? titled[titled.length - 1] : '';
    const time = (row.querySelector('[data-testid="cell-frame-primary-detail"]') || {}).textContent || '';
    return { name, preview, time: time.trim(), unread: row.getAttribute('data-tk-unread') || '' };
  }

  function peekOver(e) {
    const b = body();
    if (!isApp() || !b.classList.contains('tk-narrow') || !b.classList.contains('tk-chat')) return;
    const row = e.target.closest && e.target.closest('#pane-side [role="row"]');
    clearTimeout(peekTimer);
    if (!row) { document.getElementById('tk-peek')?.remove(); return; }
    peekTimer = setTimeout(() => {
      const info = rowPeek(row);
      let p = document.getElementById('tk-peek');
      if (!p) {
        p = document.createElement('div');
        p.id = 'tk-peek';
        p.innerHTML = '<div class="tk-pk-top"><b></b><time></time></div><p></p><i></i>';
        document.body.appendChild(p);
      }
      p.querySelector('b').textContent = info.name;
      p.querySelector('time').textContent = info.time;
      p.querySelector('p').textContent = info.preview || '...';
      const badge = p.querySelector('i');
      badge.textContent = info.unread ? `${info.unread} unread` : '';
      badge.hidden = !info.unread;
      const r = row.getBoundingClientRect();
      p.style.top = Math.round(Math.max(8, r.top + r.height / 2 - 34)) + 'px';
      p.style.left = Math.round(r.right + 8) + 'px';
    }, 320);
  }

  // ---- keyboard shortcuts ----
  const SHORTCUTS = [
    ['Alt ↓ / Alt ↑', 'Next / previous unread chat'],
    ['Alt /', 'Search chats'],
    ['Alt N', 'New chat'],
    ['Alt F', 'Focus mode'],
    ['Alt B', 'Privacy blur'],
    ['Alt L', 'Lock screen'],
    ['Alt A', 'Switch account'],
    ['Alt T', 'Compact on / off'],
    ['/ in a message', 'Quick replies'],
    ['Alt ?', 'This list']
  ];

  function jumpUnread(dir) {
    const rows = listRows().filter((r) => r.hasAttribute('data-tk-unread'));
    if (!rows.length) { toast('No unread chats', ICON_CHECK); return; }
    const sel = document.querySelector('#pane-side [role="row"] [aria-selected="true"]');
    const y = sel ? sel.closest('[role="row"]').getBoundingClientRect().top : (dir > 0 ? -Infinity : Infinity);
    const next = dir > 0
      ? rows.find((r) => r.getBoundingClientRect().top > y + 1) || rows[0]
      : rows.slice().reverse().find((r) => r.getBoundingClientRect().top < y - 1) || rows[rows.length - 1];
    openRow(next);
  }

  function focusSearch() {
    if (document.getElementById('main') && body().classList.contains('tk-narrow')) goBack();
    setTimeout(() => {
      const s = document.querySelector('[data-testid="chat-list-search-container"] [contenteditable="true"], [data-testid="chat-list-search-container"] input, [data-testid="chat-list-search"]');
      s?.focus();
    }, 200);
  }

  function toggleKeys() {
    const ex = document.getElementById('tk-keys');
    if (ex) { ex.remove(); return; }
    const o = document.createElement('div');
    o.id = 'tk-keys';
    const card = document.createElement('div');
    card.className = 'tk-keys-card';
    const h = document.createElement('h3');
    h.textContent = 'Shortcuts';
    card.appendChild(h);
    for (const [k, v] of SHORTCUTS) {
      const row = document.createElement('div');
      const kb = document.createElement('kbd');
      kb.textContent = k;
      const sp = document.createElement('span');
      sp.textContent = v;
      row.append(sp, kb);
      card.appendChild(row);
    }
    o.appendChild(card);
    o.addEventListener('click', () => o.remove());
    document.body.appendChild(o);
  }

  // ---- one pass ----
  function syncExtras(main, narrow) {
    loadFavSrc();
    bindListScroll();
    if (narrow) syncPrimaryDrawer();
    else body().classList.toggle('tk-dprim', false);
    syncLong(main);
    syncFavicon();
    syncChatColor(main);
    document.getElementById('tk-favs')?.remove();
    document.documentElement.style.setProperty('--tk-favs-h', '0px');
    if (!main) document.getElementById('tk-qr')?.remove();
  }


  // ==================================================================
  // STATUS SAVER
  // While a photo or video status is on screen, a save button appears;
  // in auto mode every new one is downloaded as it is viewed. The status
  // viewer is told apart from the chat media viewer by the native Status
  // tab being the selected one. Only media WhatsApp has already decrypted
  // into a blob: URL can be saved; text statuses have no file.
  // ==================================================================

  const STATUS_RE = /^(status|durum|estado|statut|updates|g[üu]ncellemeler)$/i;
  const ICON_DOWNLOAD = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M11 4h2v9.2l3.3-3.3 1.4 1.4L12 17l-5.7-5.7 1.4-1.4 3.3 3.3V4zM5 19h14v2H5z"/></svg>';
  const statusSaved = new Set(); // blob URLs saved in this session
  let statusTimer = 0;

  function statusTabOpen() {
    const n = navItems().find((x) => STATUS_RE.test((x.getAttribute('aria-label') || '').trim()));
    return !!n && isSelected(n);
  }

  // the biggest on-screen photo / video with a decrypted (blob:) source
  function statusMedia() {
    let best = null;
    let bestArea = 0;
    for (const el of document.querySelectorAll('img[src^="blob:"], video[src^="blob:"]')) {
      if (el.closest('#main, #pane-side, #tk-menu')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < innerWidth * 0.25 || r.height < innerHeight * 0.25) continue;
      if (r.bottom < 0 || r.top > innerHeight) continue;
      const area = r.width * r.height;
      if (area > bestArea) { best = el; bestArea = area; }
    }
    return best;
  }

  function stamp() {
    const d = new Date();
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
  }

  async function saveStatus(el, quiet) {
    const src = el.currentSrc || el.src;
    if (!src) return;
    try {
      const blob = await (await fetch(src)).blob();
      const type = blob.type || (el.tagName === 'VIDEO' ? 'video/mp4' : 'image/jpeg');
      const ext = (type.split('/')[1] || 'bin').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `WhatsApp Status ${stamp()}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      statusSaved.add(src);
      if (!quiet) toast('Status saved', ICON_DOWNLOAD);
      const btn = document.getElementById('tk-ssave');
      if (btn) btn.classList.toggle('done', true);
    } catch (e) {
      // a video streamed through MediaSource has no fetchable file
      if (!quiet) toast('This status cannot be saved', ICON_DOWNLOAD);
    }
  }

  function syncStatusSaver() {
    const on = settings.enabled && (settings.statusSaver !== false || settings.statusAutoSave) && !locked;
    const el = on && statusTabOpen() ? statusMedia() : null;
    let btn = document.getElementById('tk-ssave');
    if (!el) {
      btn?.remove();
      clearInterval(statusTimer);
      statusTimer = 0;
      return;
    }
    // statuses advance by themselves: keep checking while one is open
    if (!statusTimer) statusTimer = setInterval(syncStatusSaver, 700);
    const src = el.currentSrc || el.src;
    if (settings.statusAutoSave && src && !statusSaved.has(src)) {
      statusSaved.add(src);
      saveStatus(el, true);
    }
    if (settings.statusSaver === false) { btn?.remove(); return; }
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'tk-ssave';
      btn.title = 'Save this status';
      btn.innerHTML = ICON_DOWNLOAD;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        e.preventDefault();
        const m = statusMedia();
        if (m) saveStatus(m, false);
      });
      // keep the viewer from pausing / advancing on our click
      for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) btn.addEventListener(t, (e) => e.stopPropagation());
      document.body.appendChild(btn);
    }
    if (btn.dataset.src !== src) {
      btn.dataset.src = src;
      btn.classList.toggle('done', statusSaved.has(src));
    }
    btn.classList.toggle('auto', !!settings.statusAutoSave);
  }


  // ==================================================================
  // AUTO BLUR + SCREEN LOCK
  // Auto blur: the privacy blur turns on by itself when the window loses
  // focus and / or after some idle minutes, and goes away on the next
  // click or key press here. It never touches the saved blur setting.
  // Screen lock: Alt+L (or the popup, or idle minutes) covers WhatsApp
  // with a PIN screen. The PIN lives only in this browser
  // (chrome.storage.local) as a salted SHA-256 hash; the locked state is
  // stored too, so a reload does not open it. It is a privacy screen,
  // not encryption: anyone with access to the browser's dev tools or
  // extension settings can get past it.
  // ==================================================================

  let autoBlurred = false;
  let lastActive = Date.now();
  // Activity in any WhatsApp tab, shared through storage: the lock covers
  // every tab, so a tab left in the background must not lock the one in use.
  let sharedActive = 0;
  let sharedWrite = 0;
  const SHARE_ACTIVE_MS = 10000;
  let locked = false;
  let lockHash = '';
  let lockSalt = '';
  let lockLen = 0;     // PIN length (0: unknown, a PIN set before it was stored)
  let lockFails = 0;
  let lockWaitUntil = 0;

  const ICON_LOCK = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M17 9h-1V7a4 4 0 0 0-8 0v2H7a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2zm-7-2a2 2 0 0 1 4 0v2h-4V7zm2 10.5a1.75 1.75 0 1 1 0-3.5 1.75 1.75 0 0 1 0 3.5z"/></svg>';

  function setAutoBlur(on) {
    if (autoBlurred === on) return;
    autoBlurred = on;
    applySettings();
  }

  function activity(e) {
    lastActive = Date.now();
    if (lastActive - sharedWrite > SHARE_ACTIVE_MS) {
      sharedWrite = lastActive;
      try { chrome.storage.local.set({ activeAt: lastActive }); } catch (err) { /* context invalidated */ }
    }
    // a real click or key press here brings the page back into view
    if (autoBlurred && !locked && e && (e.type === 'pointerdown' || e.type === 'keydown')) setAutoBlur(false);
  }

  function idleCheck() {
    const now = Date.now();
    // blur is about this tab's view: its own activity counts
    const idleMin = (now - lastActive) / 60000;
    // the lock is shared: the latest activity in any WhatsApp tab counts
    const lockIdleMin = (now - Math.max(lastActive, sharedActive)) / 60000;
    const blurAfter = Number(settings.autoBlurIdle) || 0;
    const lockAfter = Number(settings.lockIdle) || 0;
    if (settings.enabled && blurAfter > 0 && idleMin >= blurAfter) setAutoBlur(true);
    if (lockAfter > 0 && lockHash && !locked && lockIdleMin >= lockAfter) lockNow(true);
  }

  async function sha256(text) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
  }

  function loadLock() {
    try {
      chrome.storage.local.get({ lockHash: '', lockSalt: '', lockLen: 0, locked: false, activeAt: 0 }, (l) => {
        sharedActive = Number(l.activeAt) || 0;
        lockHash = l.lockHash || '';
        lockSalt = l.lockSalt || '';
        lockLen = Number(l.lockLen) || 0;
        if (l.locked && lockHash) showLock();
      });
    } catch (e) { /* no storage */ }
  }

  // ---- while locked the tab shows nothing either: no "(3)" in the
  // title, no unread badge on the icon, just a lock ----
  let lockIconUrl = '';
  let savedIcon = '';
  let waTitle = '';

  function lockIcon() {
    if (lockIconUrl) return lockIconUrl;
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const g = cv.getContext('2d');
    g.fillStyle = '#00a884';
    g.beginPath();
    g.arc(32, 32, 30, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#fff';
    g.strokeStyle = '#fff';
    g.lineWidth = 5;
    g.beginPath();
    g.arc(32, 26, 9, Math.PI, 0);
    g.stroke();
    g.fillRect(19, 26, 26, 20);
    lockIconUrl = cv.toDataURL('image/png');
    return lockIconUrl;
  }

  function maskTab() {
    if (!locked) return;
    const t = document.title;
    const clean = t.replace(/^\(\d+\+?\)\s*/, '');
    if (t !== clean) {
      waTitle = t;
      document.title = clean;
    } else if (!waTitle) waTitle = t;
    const url = lockIcon();
    document.querySelectorAll('link[rel~="icon"]').forEach((link) => {
      if (link.href === url) return;
      // remember the newest icon WhatsApp set (not our badge copy)
      savedIcon = link.href === iconMade && iconOrig ? iconOrig : link.href;
      link.href = url;
    });
  }

  function unmaskTab() {
    const url = lockIconUrl;
    document.querySelectorAll('link[rel~="icon"]').forEach((link) => {
      if (url && link.href === url && savedIcon) link.href = savedIcon;
    });
    if (waTitle && document.title !== waTitle) document.title = waTitle;
    savedIcon = '';
    waTitle = '';
    // let the unread badge redraw from WhatsApp's own icon
    iconMade = '';
    iconOrig = '';
    iconCount = -1;
    schedule();
  }

  function lockStorageChanged(changes) {
    if (changes.lockHash) lockHash = changes.lockHash.newValue || '';
    if (changes.lockSalt) lockSalt = changes.lockSalt.newValue || '';
    if (changes.lockLen) { lockLen = Number(changes.lockLen.newValue) || 0; paintPinBoxes(); }
    if (changes.activeAt) sharedActive = Number(changes.activeAt.newValue) || 0;
    if (changes.locked) {
      // locked or unlocked from the popup or another WhatsApp tab
      if (changes.locked.newValue && lockHash) showLock();
      else if (!changes.locked.newValue) hideLock();
    }
    if (!lockHash && locked) hideLock();
  }

  function lockNow(quiet) {
    if (!lockHash) {
      if (!quiet) toast('Set a PIN in the extension popup first', ICON_LOCK);
      return;
    }
    showLock();
    try { chrome.storage.local.set({ locked: true }); } catch (e) { /* no storage */ }
  }

  function showLock() {
    if (!locked) { lockAlerts = 0; lockBase = -1; }
    locked = true;
    closeMenu();
    closeBellMenu();
    let ov = document.getElementById('tk-lock');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'tk-lock';
      ov.setAttribute('role', 'dialog');
      ov.setAttribute('aria-modal', 'true');
      ov.setAttribute('aria-label', 'Locked');
      ov.innerHTML =
        '<div class="tk-lk-card">' +
          '<div class="tk-lk-ico">' + ICON_LOCK + '</div>' +
          '<div class="tk-lk-t">WhatsApp is locked</div>' +
          '<div class="tk-lk-s">Enter your PIN</div>' +
          '<div class="tk-lk-new" hidden><i></i><span></span></div>' +
          '<div class="tk-lk-field">' +
            // one box per digit, drawn from the input sitting invisibly on top
            '<div class="tk-lk-boxes" aria-hidden="true"></div>' +
            // type="text" masked by CSS: a password field draws the browser's
            // reveal button and password manager icons, which ignore the theme
            '<input class="tk-lk-in" type="text" inputmode="numeric" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="12" aria-label="PIN" ' +
              'data-1p-ignore data-lpignore="true" data-bwignore data-form-type="other">' +
          '</div>' +
          '<div class="tk-lk-err" aria-live="polite"></div>' +
        '</div>';
      ov.addEventListener('pointerdown', (e) => {
        if (!e.target.closest('.tk-lk-in')) { e.preventDefault(); ov.querySelector('.tk-lk-in').focus(); }
      });
      const inp0 = ov.querySelector('.tk-lk-in');
      inp0.addEventListener('focus', paintPinBoxes);
      inp0.addEventListener('blur', paintPinBoxes);
      // Unlocks as soon as the PIN is typed, no Enter needed. With the
      // PIN length known (stored with the PIN) the check runs once the
      // input reaches it and a miss counts as a try, like a phone. A PIN
      // saved before the length was stored is checked quietly from 4
      // digits on; its length is learned at the first unlock.
      ov.querySelector('.tk-lk-in').addEventListener('input', async (e) => {
        const inp = e.currentTarget;
        const pin = inp.value.replace(/\D/g, '');
        if (pin !== inp.value) inp.value = pin;
        paintPinBoxes();
        if (!lockHash) return;
        if (lockLen) {
          if (pin.length === lockLen) tryUnlock();
          return;
        }
        if (pin.length < 4 || Date.now() < lockWaitUntil) return;
        const ok = (await sha256(lockSalt + pin)) === lockHash;
        if (ok && locked && inp.value === pin) unlockNow(pin);
      });
      document.body.appendChild(ov);
    }
    lockNotice();
    body()?.classList.toggle('tk-locked', true);
    maskTab();
    paintPinBoxes();
    const input = ov.querySelector('.tk-lk-in');
    setTimeout(() => input.focus(), 0);
  }

  // Boxes need the PIN length (stored with the PIN); a PIN saved before
  // that, or a very long one, keeps the single field.
  const BOX_MAX = 8;
  function paintPinBoxes() {
    const ov = document.getElementById('tk-lock');
    if (!ov) return;
    const field = ov.querySelector('.tk-lk-field');
    const wrap = ov.querySelector('.tk-lk-boxes');
    const inp = ov.querySelector('.tk-lk-in');
    const n = lockLen >= 1 && lockLen <= BOX_MAX ? lockLen : 0;
    field.classList.toggle('tk-lk-boxed', !!n);
    inp.maxLength = n || 12;
    if (!n) { wrap.textContent = ''; return; }
    if (wrap.children.length !== n) wrap.innerHTML = '<span></span>'.repeat(n);
    const v = inp.value;
    const focused = document.activeElement === inp;
    Array.from(wrap.children).forEach((s, i) => {
      s.classList.toggle('on', i < v.length);
      s.classList.toggle('cur', focused && i === Math.min(v.length, n - 1) && v.length < n);
    });
  }

  function hideLock() {
    locked = false;
    lockFails = 0;
    lockShown = 0;
    document.getElementById('tk-lock')?.remove();
    body()?.classList.toggle('tk-locked', false);
    unmaskTab();
    lastActive = Date.now();
  }

  function unlockNow(pin) {
    if (pin && !lockLen) {
      lockLen = pin.length;
      try { chrome.storage.local.set({ lockLen }); } catch (e) { /* no storage */ }
    }
    hideLock();
    setAutoBlur(false);
    try { chrome.storage.local.set({ locked: false }); } catch (e) { /* no storage */ }
  }

  // New messages while locked: a count and a pulse on the lock, never who
  // sent them. Counted from alert sounds (sound-hook.js) and from the
  // number of unread chats, whichever is higher (an alert can be muted,
  // and a second message in an unread chat does not raise the chat count).
  let lockAlerts = 0;
  let lockBase = -1;
  let lockShown = 0;
  let lockNoticeTimer = 0;

  function lockNotice() {
    const ov = document.getElementById('tk-lock');
    if (!ov || !locked) return;
    // after a reload under the lock WhatsApp is still loading: the chat
    // count only counts once the nav is there, so old unread is not "new"
    const ready = !!tabItems()[0];
    const chats = ready ? chatsUnread() : 0;
    // chats read on the phone lower the count: rebase so they do not hide new ones
    if (ready && (lockBase < 0 || chats < lockBase)) lockBase = chats;
    const n = Math.max(lockAlerts, ready && lockBase >= 0 ? chats - lockBase : 0);
    const box = ov.querySelector('.tk-lk-new');
    box.hidden = !n;
    if (!n) return;
    box.querySelector('span').textContent = n === 1 ? '1 new message' : n + ' new messages';
    if (n > lockShown) {
      const card = ov.querySelector('.tk-lk-card');
      card.classList.remove('tk-lk-ping');
      void card.offsetWidth;
      card.classList.add('tk-lk-ping');
    }
    lockShown = n;
  }

  // the page keeps updating under the lock: recount shortly after
  function lockNoticeSoon() {
    clearTimeout(lockNoticeTimer);
    lockNoticeTimer = setTimeout(lockNotice, 400);
  }

  async function tryUnlock() {
    const ov = document.getElementById('tk-lock');
    if (!ov) return;
    const input = ov.querySelector('.tk-lk-in');
    const err = ov.querySelector('.tk-lk-err');
    const now = Date.now();
    if (now < lockWaitUntil) {
      err.textContent = `Too many tries, wait ${Math.ceil((lockWaitUntil - now) / 1000)}s`;
      input.value = '';
      paintPinBoxes();
      return;
    }
    const pin = input.value;
    if (!pin) return;
    if ((await sha256(lockSalt + pin)) === lockHash) {
      unlockNow(pin);
      return;
    }
    lockFails++;
    if (lockFails % 5 === 0) lockWaitUntil = Date.now() + 30000;
    input.value = '';
    paintPinBoxes();
    err.textContent = lockFails % 5 === 0 ? 'Too many tries, wait 30s' : 'Wrong PIN';
    const card = ov.querySelector('.tk-lk-card');
    card.classList.remove('shake');
    void card.offsetWidth;
    card.classList.add('shake');
  }

  // While locked nothing reaches WhatsApp: keys typed into the PIN box
  // still type (no preventDefault) but stop before any page listener.
  function lockKeys(e) {
    if (!locked) return;
    const inBox = e.target && e.target.classList && e.target.classList.contains('tk-lk-in');
    if (inBox) {
      if (e.type === 'keydown' && e.key === 'Enter') { e.preventDefault(); tryUnlock(); }
      e.stopImmediatePropagation();
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    document.querySelector('#tk-lock .tk-lk-in')?.focus();
  }

  function lockFocus(e) {
    if (!locked) return;
    if (e.target && e.target.classList && e.target.classList.contains('tk-lk-in')) return;
    setTimeout(() => document.querySelector('#tk-lock .tk-lk-in')?.focus(), 0);
  }

  function bootGuard() {
    // registered before every other key listener
    for (const t of ['keydown', 'keypress', 'keyup']) window.addEventListener(t, lockKeys, true);
    document.addEventListener('focusin', lockFocus, true);
    for (const t of ['pointerdown', 'keydown']) window.addEventListener(t, activity, { capture: true, passive: true });
    window.addEventListener('mousemove', activity, { passive: true });
    window.addEventListener('wheel', activity, { passive: true });
    window.addEventListener('blur', () => { if (settings.autoBlurAway && settings.enabled) setAutoBlur(true); });
    setInterval(idleCheck, 15000);
    // WhatsApp rewrites the title and icon on each message: mask again
    new MutationObserver(maskTab).observe(document.head, {
      childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href']
    });
    loadLock();
  }

  // ---------- health check -----------------------------------------
  // Compact leans on a few stable anchors in WhatsApp's page. When a
  // WhatsApp update removes one, features stop silently; this check
  // names what is missing in a dismissible banner (once per set of
  // missing parts) and in chrome.storage.local "health" for the popup.

  const HEALTH = [
    ['layout', 'layout columns', () => !!document.querySelector('.two, .three')],
    ['side', 'chat list column', () => !!document.getElementById('side')],
    ['pane', 'chat list', () => !!document.getElementById('pane-side')],
    // an account with no chats has no rows: only an empty grid counts as broken
    ['rows', 'chat rows', () => {
      const pane = document.getElementById('pane-side');
      return !pane || !!pane.querySelector('[role="row"]') || !pane.querySelector('[role="grid"]');
    }],
    ['nav', 'navigation bar', () => navItems().length > 0],
    ['chats', 'Chats tab', () => !!tabItems()[0]],
    ['theme', 'theme colors', () => !!getComputedStyle(document.documentElement).getPropertyValue('--WDS-content-default').trim()],
    // the chat view (photo header, chat themes, bubble tagging): judged
    // only while a chat is open, so nothing counts as missing without one
    ['chathdr', 'chat header', () => { const m = document.getElementById('main'); return !m || !!m.querySelector(':scope > header [data-testid="conversation-info-header"]'); }],
    ['bubbles', 'message bubbles', () => {
      const m = document.getElementById('main');
      if (!m) return true;
      const panel = m.querySelector('[data-testid="conversation-panel-messages"]');
      if (!panel) return false;
      // a new or system-only chat has no bubbles: only a filled one counts
      return panel.querySelectorAll('[role="row"]').length < 3 || !!panel.querySelector('[data-testid="msg-container"] > div');
    }],
    ['bubblecolors', 'bubble colors', () => {
      const m = document.getElementById('main');
      if (!m) return true;
      const cs = getComputedStyle(m);
      return ['--WDS-systems-bubble-surface-incoming', '--WDS-systems-bubble-surface-outgoing', '--WDS-systems-chat-background-wallpaper']
        .every((v) => !!cs.getPropertyValue(v).trim());
    }]
  ];
  const HEALTH_FIRST_MS = 20000;   // WhatsApp needs a while to load
  const HEALTH_EVERY_MS = 600000;
  const bootAt = Date.now();
  let healthChatAt = 0;

  // the chat checks need an open chat: run once soon after one opens
  function healthOnChat() {
    if (Date.now() - healthChatAt < HEALTH_EVERY_MS) return;
    healthChatAt = Date.now();
    setTimeout(healthCheck, 3000);
  }

  function healthCheck() {
    if (!settings.enabled || locked) return;
    // not signed in (QR code) or still loading: nothing to judge yet
    if (document.querySelector('[data-ref] canvas, canvas[aria-label]')) return;
    if (!document.getElementById('side') && Date.now() - bootAt < 60000) return;
    const missing = HEALTH.filter(([, , ok]) => { try { return !ok(); } catch (e) { return true; } });
    const sig = missing.map(([k]) => k).join(',');
    const report = { ok: !missing.length, missing: missing.map(([, label]) => label), at: Date.now(), version: chrome.runtime.getManifest().version };
    try { chrome.storage.local.set({ health: report }); } catch (e) { /* context invalidated */ }
    if (!missing.length) { document.getElementById('tk-health')?.remove(); return; }
    console.warn('[Compact] WhatsApp page changed, missing:', report.missing);
    try {
      chrome.storage.local.get({ healthAck: '' }, (l) => { if (l.healthAck !== sig) showHealth(report.missing, sig); });
    } catch (e) { /* context invalidated */ }
  }

  function showHealth(missing, sig) {
    let bar = document.getElementById('tk-health');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'tk-health';
      bar.setAttribute('role', 'status');
      bar.innerHTML = '<span class="tk-hl-ico">!</span><span class="tk-hl-txt"></span><button type="button" class="tk-hl-x" title="Dismiss">' + ICON_CLOSE + '</button>';
      document.body.appendChild(bar);
    }
    bar.querySelector('.tk-hl-txt').textContent =
      'WhatsApp changed its page; Compact may not work fully. Missing: ' + missing.join(', ') + '.';
    bar.querySelector('.tk-hl-x').onclick = () => {
      bar.remove();
      try { chrome.storage.local.set({ healthAck: sig }); } catch (e) { /* context invalidated */ }
    };
  }

  // ---------- boot -------------------------------------------------

  function boot() {
    bootGuard();
    load();
    new MutationObserver(() => {
      // the lock screen comes back if anything removes it
      if (locked && !document.getElementById('tk-lock')) showLock();
      if (locked) lockNoticeSoon();
      schedule();
    }).observe(document.body, {
      childList: true, subtree: true, characterData: true,
      attributes: true, attributeFilter: ['data-navbar-item-selected', 'aria-pressed']
    });
    // follow WhatsApp's own dark / light switch in auto mode
    // Only react when WhatsApp's own `dark` class flips. Reacting to every
    // class write would loop on our own tk-* class updates.
    // WhatsApp also rewrites body.className wholesale, dropping our state
    // classes; a pass restores them (passes only write on real changes).
    let wasDark = document.body.classList.contains('dark');
    new MutationObserver(() => {
      const dark = document.body.classList.contains('dark');
      if (dark !== wasDark) {
        wasDark = dark;
        applySettings();
        return;
      }
      if (settings.enabled && !document.body.classList.contains('tk')) applySettings();
      else schedule();
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', primeFromRow, { capture: true, passive: true });
    document.addEventListener('pointerup', onDrawerPick, { capture: true, passive: true });
    document.addEventListener('mouseover', precacheRow, { passive: true });
    document.addEventListener('mouseover', peekOver, { passive: true });
    document.addEventListener('pointerdown', swipeDown, { passive: true });
    document.addEventListener('pointermove', swipeMove, { passive: true });
    document.addEventListener('pointerup', swipeUp, { passive: true });
    document.addEventListener('pointercancel', () => { if (sw && sw.active) endSwipe(sw.row, 0); sw = null; });
    document.addEventListener('wheel', swipeWheel, { passive: true });
    window.addEventListener('keydown', qrKey, true);
    document.addEventListener('input', qrInput, true);
    document.addEventListener('click', longClick, true);
    window.addEventListener('resize', schedule, { passive: true });
    setTimeout(healthCheck, HEALTH_FIRST_MS);
    setInterval(healthCheck, HEALTH_EVERY_MS);
    // a pass queued on an animation frame just before the tab was hidden
    // would wait until the tab is shown again: requeue it on a timer
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && scheduled) { scheduled = false; schedule(); }
    });
    // Esc closes our drawer menu first, without reaching WhatsApp
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && body().classList.contains('tk-menu')) {
        e.stopPropagation();
        e.preventDefault();
        closeMenu();
      }
    }, true);
  }

  if (document.body) boot();
  else document.addEventListener('DOMContentLoaded', boot, { once: true });
})();
