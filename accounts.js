/* ==================================================================
   Multi account - content script (isolated world, before compact.js)

   WhatsApp Web keeps its session in this origin's IndexedDB and
   localStorage, and a browser profile has one such store per origin,
   so only one account can be open at a time. Switching swaps the
   stores:

   1. The tab moves to /robots.txt?tk-switch: same origin, plain text,
      no WhatsApp code running, so nothing writes while we copy.
   2. save:    every live database is copied into "tk-acct.<id>.<name>"
               (same origin, so CryptoKey values survive the copy) and
               localStorage goes to chrome.storage.local.
   3. wipe:    live databases are emptied (not deleted: WhatsApp's
               service worker keeps them open, which blocks a delete)
               and localStorage is cleared.
   4. restore: the target account's copies are written into the live
               databases.

   The phase is stored before each step, so a closed or crashed tab
   resumes where it stopped on the next load. Other WhatsApp tabs park
   on /robots.txt?tk-wait while a switch runs.
   ================================================================== */
(() => {
  'use strict';

  const PARK_PATH = '/robots.txt';
  const BK = 'tk-acct.';
  const BATCH = 1000;
  const mode = location.pathname === PARK_PATH ? (location.search.match(/[?&]tk-(switch|wait)\b/) || [])[1] : '';
  if (mode) window.__tkParked = true;

  const store = {
    get: (d) => new Promise((r) => chrome.storage.local.get(d, r)),
    set: (o) => new Promise((r) => chrome.storage.local.set(o, r)),
    del: (k) => new Promise((r) => chrome.storage.local.remove(k, r))
  };
  const req = (r) => new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const bkName = (id, name) => BK + id + '.' + name;

  // ---------- IndexedDB copy ----------------------------------------

  let onBlocked = () => {};

  // A database that stays locked (a request stuck behind a connection
  // that never closes) must not hang the whole switch: requests give up
  // after a while and the caller skips that database.
  const LOCK_MS = window.__tkLockMs || 4000; // the tests shorten it
  const lockError = (name) => Object.assign(new Error('Locked: ' + name), { locked: true });

  function openDb(name, version, upgrade) {
    return new Promise((res, rej) => {
      let late = false;
      const timer = setTimeout(() => { late = true; rej(lockError(name)); }, LOCK_MS);
      const r = version ? indexedDB.open(name, version) : indexedDB.open(name);
      r.onupgradeneeded = () => { if (upgrade) upgrade(r.result); };
      r.onsuccess = () => {
        clearTimeout(timer);
        const db = r.result;
        if (late) { db.close(); return; }
        db.onversionchange = () => db.close();
        res(db);
      };
      r.onerror = () => { clearTimeout(timer); rej(r.error); };
      r.onblocked = () => onBlocked();
    });
  }

  function deleteDb(name) {
    return new Promise((res, rej) => {
      const timer = setTimeout(() => rej(lockError(name)), LOCK_MS);
      const r = indexedDB.deleteDatabase(name);
      r.onsuccess = () => { clearTimeout(timer); res(); };
      r.onerror = () => { clearTimeout(timer); rej(r.error); };
      r.onblocked = () => onBlocked();
    });
  }

  // Runs one per-database step; a locked database is noted and skipped.
  const skipped = [];
  async function each(name, fn) {
    try {
      await fn();
    } catch (e) {
      if (!e || !e.locked) throw e;
      skipped.push(name);
    }
  }

  async function allDbs() {
    return (await indexedDB.databases()).map((d) => d.name).filter(Boolean);
  }
  const liveDbs = async () => (await allDbs()).filter((n) => !n.startsWith(BK));

  function txDone(tx) {
    return new Promise((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
      tx.onabort = () => rej(tx.error);
    });
  }

  function schemaOf(db) {
    const names = Array.from(db.objectStoreNames).sort();
    if (!names.length) return [];
    const tx = db.transaction(names, 'readonly');
    return names.map((n) => {
      const s = tx.objectStore(n);
      return {
        name: n,
        keyPath: s.keyPath,
        autoIncrement: s.autoIncrement,
        indexes: Array.from(s.indexNames).sort().map((i) => {
          const x = s.index(i);
          return { name: x.name, keyPath: x.keyPath, unique: x.unique, multiEntry: x.multiEntry };
        })
      };
    });
  }

  // Empties every store of a database without deleting it. Deleting a
  // live database waits for every open connection to close, and
  // WhatsApp's service worker keeps one open, so live ones are only
  // ever cleared and refilled in place.
  async function clearDb(name) {
    const db = await openDb(name);
    try {
      const names = Array.from(db.objectStoreNames);
      if (!names.length) return;
      const tx = db.transaction(names, 'readwrite', { durability: 'relaxed' });
      for (const n of names) tx.objectStore(n).clear();
      await txDone(tx);
    } finally {
      db.close();
    }
  }

  // Copies one database (schema, version and records) over another. A
  // target with the same version and schema (the usual case: both come
  // from the same WhatsApp build) is cleared and refilled in place; that
  // skips rebuilding WhatsApp's 100+ stores and never needs a delete.
  async function copyDb(srcName, dstName, existing) {
    const src = await openDb(srcName);
    try {
      const schema = schemaOf(src);
      let dst = null;
      if (existing.has(dstName)) {
        const cur = await openDb(dstName);
        if (cur.version === src.version && JSON.stringify(schemaOf(cur)) === JSON.stringify(schema)) {
          const names = Array.from(cur.objectStoreNames);
          if (names.length) {
            const tx = cur.transaction(names, 'readwrite', { durability: 'relaxed' });
            for (const n of names) tx.objectStore(n).clear();
            await txDone(tx);
          }
          dst = cur;
        } else {
          cur.close();
        }
      }
      if (!dst) {
        await deleteDb(dstName);
        dst = await openDb(dstName, src.version, (db) => {
          for (const s of schema) {
            const os = db.createObjectStore(s.name, { keyPath: s.keyPath, autoIncrement: s.autoIncrement });
            for (const i of s.indexes) os.createIndex(i.name, i.keyPath, { unique: i.unique, multiEntry: i.multiEntry });
          }
        });
      }
      try {
        for (const s of schema) {
          let lower;
          for (;;) {
            const range = lower === undefined ? null : IDBKeyRange.lowerBound(lower, true);
            const os = src.transaction(s.name, 'readonly').objectStore(s.name);
            const [keys, vals] = await Promise.all([req(os.getAllKeys(range, BATCH)), req(os.getAll(range, BATCH))]);
            if (!keys.length) break;
            const tx = dst.transaction(s.name, 'readwrite', { durability: 'relaxed' });
            const out = tx.objectStore(s.name);
            for (let i = 0; i < keys.length; i++) {
              if (s.keyPath === null) out.put(vals[i], keys[i]);
              else out.put(vals[i]);
            }
            await txDone(tx);
            if (keys.length < BATCH) break;
            lower = keys[keys.length - 1];
          }
        }
      } finally {
        dst.close();
      }
    } finally {
      src.close();
    }
  }

  function snapshotLS() {
    const o = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      o[k] = localStorage.getItem(k);
    }
    return o;
  }

  function restoreLS(o) {
    localStorage.clear();
    for (const [k, v] of Object.entries(o || {})) localStorage.setItem(k, v);
  }

  // ---------- park page (switch / wait) ------------------------------

  function parkUi() {
    const root = document.documentElement;
    root.classList.add('tk-park');
    const build = () => {
      document.body.replaceChildren();
      const box = document.createElement('div');
      box.id = 'tk-park';
      box.innerHTML =
        '<div class="tk-pk-spin"></div>' +
        '<div class="tk-pk-title"></div>' +
        '<div class="tk-pk-sub"></div>' +
        '<div class="tk-pk-bar"><i></i></div>' +
        '<div class="tk-pk-act"></div>';
      document.body.appendChild(box);
    };
    if (document.body) build();
    else document.addEventListener('DOMContentLoaded', build, { once: true });
  }

  function status(title, sub = '', pct = -1) {
    lastStatus = Date.now();
    const box = document.getElementById('tk-park');
    if (!box) return;
    box.querySelector('.tk-pk-act').replaceChildren();
    box.querySelector('.tk-pk-title').textContent = title;
    box.querySelector('.tk-pk-sub').textContent = sub;
    const bar = box.querySelector('.tk-pk-bar');
    bar.hidden = pct < 0;
    if (pct >= 0) bar.querySelector('i').style.width = Math.round(pct * 100) + '%';
  }

  function actions(list) {
    const act = document.getElementById('tk-park')?.querySelector('.tk-pk-act');
    if (!act) return;
    act.replaceChildren();
    for (const [label, fn] of list) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', fn);
      act.appendChild(b);
    }
  }

  const label = (a) => (a && (a.profileName || (a.phone ? '+' + a.phone : ''))) || 'New account';

  // The account's own WhatsApp profile name ("pushname"): WhatsApp keeps
  // it on the account's own record in model-storage / contact, keyed by
  // "<number>@s.whatsapp.net", the older "<number>@c.us", or (newer
  // builds) the account's LID from localStorage "WALid".
  async function profileName(phone) {
    const lid = ((localStorage.getItem('WALid') || '').match(/(\d{6,20})(?::\d+)?@lid/) || [])[1];
    const keys = [];
    if (phone) keys.push(phone + '@s.whatsapp.net', phone + '@c.us');
    if (lid) keys.push(lid + '@lid');
    if (!keys.length) return '';
    try {
      const db = await openDb('model-storage');
      try {
        if (!db.objectStoreNames.contains('contact')) return '';
        const os = db.transaction('contact', 'readonly').objectStore('contact');
        const recs = await Promise.all(keys.map((k) => req(os.get(k))));
        const me = recs.find((r) => r && r.pushname) || recs.find((r) => r && r.name);
        return ((me && (me.pushname || me.name)) || '').trim().slice(0, 60);
      } finally {
        db.close();
      }
    } catch (e) {
      return '';
    }
  }

  // Per account extension settings: chat sounds, colors and favorites are
  // keyed by chat name, so each account keeps its own. They are swapped
  // in and out of the shared settings with the session itself.
  const PREF_SYNC = { contactSounds: {}, contactColors: {}, favorites: [] };
  const PREF_LOCAL = { favSrc: {} };
  async function savePrefs(id) {
    const [sync, local] = await Promise.all([
      new Promise((r) => chrome.storage.sync.get(PREF_SYNC, r)),
      store.get(PREF_LOCAL)
    ]);
    await store.set({ ['acctPrefs:' + id]: { sync, local } });
  }
  async function loadPrefs(id) {
    const k = 'acctPrefs:' + id;
    const p = (await store.get({ [k]: null }))[k] || {};
    await new Promise((r) => chrome.storage.sync.set({ ...PREF_SYNC, ...(p.sync || {}) }, r));
    await store.set({ ...PREF_LOCAL, ...(p.local || {}) });
  }

  // own number, from WhatsApp's localStorage ("last-wid-md" and kin)
  function currentPhone() {
    const re = /"?(\d{6,15})(?::\d+)?@(?:c\.us|s\.whatsapp\.net)/;
    for (const k of ['last-wid-md', 'last-wid']) {
      const m = (localStorage.getItem(k) || '').match(re);
      if (m) return m[1];
    }
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!/wid/i.test(k)) continue;
      const m = (localStorage.getItem(k) || '').match(re);
      if (m) return m[1];
    }
    return '';
  }

  // Every WhatsApp tab comes here when a switch starts; a Web Lock lets
  // exactly one run it while the others wait, then find it done.
  function runSwitchOnce() {
    if (!navigator.locks) return runSwitch();
    return navigator.locks.request('tk-acct-switch', { ifAvailable: true }, async (lock) => {
      if (lock) return runSwitch();
      status('Switching account', 'Another WhatsApp tab is doing the switch.');
      return navigator.locks.request('tk-acct-switch', () => location.replace('/'));
    });
  }

  async function runSwitch() {
    const st = await store.get({ acctSwitch: null, accounts: [] });
    const sw = st.acctSwitch;
    if (!sw) { location.replace('/'); return; }
    const accounts = st.accounts;
    const find = (id) => accounts.find((a) => a.id === id);
    const to = find(sw.to);
    onBlocked = () => status('Waiting for other WhatsApp tabs', 'Close any other web.whatsapp.com tab to continue.');

    // databases are independent, so each phase runs them side by side
    // All run to the end before an error surfaces: a failure thrown while
    // the others still run would be painted over by their progress, and
    // the error screen (Retry / Cancel) would never stay up.
    let failed = false;
    const parallel = async (title, names, fn) => {
      let done = 0;
      status(title, '', 0);
      const results = await Promise.allSettled(names.map((n) => each(n, fn.bind(null, n)).then(() => {
        done++;
        if (!failed) status(title, n, done / names.length);
      }, (err) => { failed = true; throw err; })));
      const bad = results.find((r) => r.status === 'rejected');
      if (bad) throw bad.reason;
    };
    // what the target account will refill; the wipe leaves those to the
    // restore, which clears them anyway
    const existing = new Set(await allDbs());
    const restorable = ((to && to.dbs) || []).filter((n) => existing.has(bkName(to.id, n)));

    if (sw.phase === 'save') {
      // a signed-in session never gets wiped unsaved: if it has no entry
      // (switch started from the popup before WhatsApp registered it), make one
      if (!sw.from && currentPhone()) {
        const fresh = { id: newId(), phone: currentPhone(), dbs: [] };
        accounts.push(fresh);
        sw.from = fresh.id;
      }
      const from = sw.from && find(sw.from);
      if (from) {
        const live = await liveDbs();
        // a copy of a database WhatsApp has since dropped must not return
        const gone = (from.dbs || []).filter((n) => !live.includes(n));
        await parallel('Saving ' + label(from), gone, (n) => deleteDb(bkName(from.id, n)));
        await parallel('Saving ' + label(from), live, (n) => copyDb(n, bkName(from.id, n), existing));
        from.dbs = live.filter((n) => !skipped.includes(n));
        from.profileName = (await profileName(currentPhone() || from.phone)) || from.profileName || '';
        from.savedAt = Date.now();
        await store.set({ accounts, ['acctLS:' + from.id]: snapshotLS() });
        await savePrefs(from.id);
      }
      sw.phase = 'wipe';
      await store.set({ acctSwitch: sw });
    }

    if (sw.phase === 'wipe') {
      const extra = (await liveDbs()).filter((n) => !restorable.includes(n));
      await parallel('Clearing session', extra, (n) => clearDb(n));
      localStorage.clear();
      sw.phase = 'restore';
      await store.set({ acctSwitch: sw });
    }

    if (sw.phase === 'restore') {
      await parallel('Opening ' + label(to), restorable, (n) => copyDb(bkName(to.id, n), n, existing));
      if (to) {
        const k = 'acctLS:' + to.id;
        restoreLS((await store.get({ [k]: {} }))[k]);
        await loadPrefs(to.id);
      }
      status('Opening ' + label(to), '', 1);
      await store.set({ activeAccount: sw.to });
      await store.del('acctSwitch');
      if (skipped.length) console.warn('[tk-acct] skipped locked databases:', [...new Set(skipped)]);
      location.replace('/');
    }
  }

  async function runWait() {
    status('Switching account', 'This tab reloads when the switch is done.');
    const { acctSwitch } = await store.get({ acctSwitch: null });
    if (!acctSwitch) { location.replace('/'); return; }
    chrome.storage.onChanged.addListener((c, area) => {
      if (area === 'local' && c.acctSwitch && !c.acctSwitch.newValue) location.replace('/');
    });
  }

  // A step that makes no progress for a while gets a hint and a way out.
  let lastStatus = Date.now();
  function watchdog() {
    setInterval(async () => {
      if (Date.now() - lastStatus < 20000) return;
      const act = document.getElementById('tk-park')?.querySelector('.tk-pk-act');
      if (!act || act.children.length) return;
      const sub = document.getElementById('tk-park').querySelector('.tk-pk-sub');
      sub.textContent = 'Still waiting. Close every other web.whatsapp.com tab, then retry.';
      const { acctSwitch } = await store.get({ acctSwitch: null });
      const list = [['Retry', () => location.reload()]];
      if (acctSwitch && acctSwitch.phase === 'save') {
        list.push(['Cancel', async () => { await store.del('acctSwitch'); location.replace('/'); }]);
      }
      actions(list);
    }, 3000);
  }

  if (mode) {
    parkUi();
    const go = async () => {
      status(mode === 'wait' ? 'Switching account' : 'Preparing switch');
      watchdog();
      if (mode === 'wait') { runWait(); return; }
      runSwitchOnce().catch(async (err) => {
        const { acctSwitch } = await store.get({ acctSwitch: null });
        status('Switch failed', String(err && (err.message || err.name) || err));
        const list = [['Retry', () => location.reload()]];
        // before the wipe the live session is intact, so cancel is safe
        if (acctSwitch && acctSwitch.phase === 'save') {
          list.push(['Cancel', async () => { await store.del('acctSwitch'); location.replace('/'); }]);
        }
        actions(list);
      });
    };
    if (document.body) go();
    else document.addEventListener('DOMContentLoaded', go, { once: true });
    return;
  }

  // ---------- WhatsApp page ------------------------------------------

  // a switch left unfinished (tab closed mid-way) resumes before anything else
  store.get({ acctSwitch: null }).then(({ acctSwitch }) => {
    if (acctSwitch) location.replace(PARK_PATH + '?tk-switch');
  });

  chrome.storage.onChanged.addListener((c, area) => {
    if (area !== 'local' || !c.acctSwitch || !c.acctSwitch.newValue || c.acctSwitch.oldValue) return;
    location.replace(PARK_PATH + '?tk-switch');
  });

  const loggedIn = () => !!document.getElementById('side');

  async function toDataUrl(src) {
    if (!src) return '';
    if (src.startsWith('data:')) return src;
    try {
      const b = await (await fetch(src)).blob();
      if (b.size > 300000) return '';
      return await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(fr.result);
        fr.onerror = () => r('');
        fr.readAsDataURL(b);
      });
    } catch (e) {
      return src.startsWith('blob:') ? '' : src;
    }
  }

  // Makes sure the open session has an entry and refreshes its number
  // and photo. Returns { accounts, active }.
  async function syncActive(avatar) {
    const st = await store.get({ accounts: [], activeAccount: '' });
    const accounts = st.accounts;
    let act = accounts.find((a) => a.id === st.activeAccount);
    if (!act) {
      act = { id: newId(), phone: '', dbs: [] };
      accounts.push(act);
    }
    const phone = currentPhone();
    if (phone) act.phone = phone;
    const pn = await profileName(phone || act.phone);
    if (pn) act.profileName = pn;
    if (avatar) {
      const url = await toDataUrl(avatar);
      if (url) act.avatar = url;
    }
    await store.set({ accounts, activeAccount: act.id });
    return { accounts, active: act };
  }

  async function switchTo(toId, accounts, active) {
    let from = active.id;
    // an account that never got past the QR code has nothing to keep
    if (!loggedIn() && !active.phone && !(active.dbs || []).length) {
      accounts = accounts.filter((a) => a.id !== active.id);
      from = '';
    }
    await store.set({ accounts, acctSwitch: { from, to: toId, phase: 'save', at: Date.now() } });
    // the storage listener navigates; this is a fallback if it does not fire
    setTimeout(() => location.replace(PARK_PATH + '?tk-switch'), 600);
  }

  async function removeAccount(id) {
    const st = await store.get({ accounts: [] });
    const a = st.accounts.find((x) => x.id === id);
    if (!a) return;
    for (const n of a.dbs || []) await each(n, () => deleteDb(bkName(a.id, n)));
    await store.del(['acctLS:' + a.id, 'acctPrefs:' + a.id]);
    await store.set({ accounts: st.accounts.filter((x) => x.id !== id) });
  }

  // ---------- picker sheet -------------------------------------------

  const ICON_ADD = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg>';
  const ICON_CHECK = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9.5 16.2 5.3 12l-1.4 1.4 5.6 5.6 11-11-1.4-1.4z"/></svg>';
  const ICON_TRASH = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9 3h6l1 2h4v2H4V5h4l1-2zm-3 6h12l-1 12H7L6 9z"/></svg>';
  const STALE_DAYS = 10;

  // second line of a row; accounts unused for long get a warning, since
  // WhatsApp unlinks devices that stay offline for weeks
  function subLine(a, on, sm) {
    const days = a.savedAt ? (Date.now() - a.savedAt) / 86400000 : 0;
    const stale = !on && days >= STALE_DAYS;
    sm.classList.toggle('tk-awarn', stale);
    const num = a.profileName && a.phone ? '+' + a.phone + ' · ' : '';
    if (on) sm.textContent = num + 'Open now';
    else if (!a.savedAt) sm.textContent = 'Not signed in';
    else sm.textContent = num + 'Last used ' + ago(a.savedAt) + (stale ? '. Open it soon or WhatsApp may unlink it' : '');
  }

  const ICON_USER = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zm0 2c-4.4 0-8 2.2-8 5v2h16v-2c0-2.8-3.6-5-8-5z"/></svg>';

  function ago(t) {
    if (!t) return '';
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    if (h < 24) return h + ' h ago';
    return Math.round(h / 24) + ' d ago';
  }

  function close() {
    document.getElementById('tk-acct')?.classList.remove('on');
    document.getElementById('tk-acct-scrim')?.remove();
    setTimeout(() => {
      const s = document.getElementById('tk-acct');
      if (s && !s.classList.contains('on')) s.remove();
    }, 300);
    window.removeEventListener('keydown', onEsc, true);
  }

  function onEsc(e) {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    e.preventDefault();
    close();
  }

  async function open(opts = {}) {
    let { accounts, active } = await syncActive(opts.avatar);
    document.getElementById('tk-acct')?.remove();
    document.getElementById('tk-acct-scrim')?.remove();

    const scrim = document.createElement('div');
    scrim.id = 'tk-acct-scrim';
    scrim.addEventListener('click', close);
    const sheet = document.createElement('div');
    sheet.id = 'tk-acct';
    sheet.setAttribute('role', 'dialog');
    sheet.innerHTML =
      '<div class="tk-ag"></div>' +
      '<div class="tk-ah">Accounts</div>' +
      '<div class="tk-al"></div>' +
      '<button type="button" class="tk-arow tk-aadd"><span class="tk-aav">' + ICON_ADD + '</span><span class="tk-atx"><b>Add account</b><small>Opens a new QR code</small></span></button>' +
      '<p class="tk-anote">One account is open at a time; switching reloads WhatsApp. Others still get their messages when you switch back.</p>';

    const list = sheet.querySelector('.tk-al');
    for (const a of accounts) {
      const on = a.id === active.id;
      const row = document.createElement('div');
      row.className = 'tk-arow' + (on ? ' on' : '');
      row.tabIndex = 0;
      const av = document.createElement('span');
      av.className = 'tk-aav';
      if (a.avatar) {
        const img = document.createElement('img');
        img.alt = '';
        img.src = a.avatar;
        img.onerror = () => { av.innerHTML = ICON_USER; };
        av.appendChild(img);
      } else av.innerHTML = ICON_USER;
      const tx = document.createElement('span');
      tx.className = 'tk-atx';
      const b = document.createElement('b');
      b.textContent = label(a);
      const sm = document.createElement('small');
      subLine(a, on, sm);
      tx.append(b, sm);
      row.append(av, tx);
      if (on) {
        const ck = document.createElement('span');
        ck.className = 'tk-ack';
        ck.innerHTML = ICON_CHECK;
        row.appendChild(ck);
      } else {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'tk-adel';
        del.title = 'Remove from this browser';
        del.innerHTML = ICON_TRASH;
        del.addEventListener('click', async (e) => {
          e.stopPropagation();
          // two taps: the first arms, the second removes
          if (!del.classList.contains('arm')) {
            del.classList.add('arm');
            sm.textContent = 'Tap again to remove';
            setTimeout(() => { del.classList.remove('arm'); subLine(a, false, sm); }, 2500);
            return;
          }
          row.classList.add('busy');
          await removeAccount(a.id);
          row.remove();
          accounts = accounts.filter((x) => x.id !== a.id);
        });
        row.appendChild(del);
        const pick = () => {
          sheet.classList.add('busy');
          switchTo(a.id, accounts, active);
        };
        row.addEventListener('click', pick);
        row.addEventListener('keydown', (e) => { if (e.key === 'Enter') pick(); });
      }
      list.appendChild(row);
    }

    sheet.querySelector('.tk-aadd').addEventListener('click', () => {
      sheet.classList.add('busy');
      const id = newId();
      switchTo(id, [...accounts, { id, phone: '', dbs: [] }], active);
    });

    document.body.append(scrim, sheet);
    requestAnimationFrame(() => sheet.classList.add('on'));
    window.addEventListener('keydown', onEsc, true);
  }

  // keep the open account's number fresh once WhatsApp has loaded
  setTimeout(() => { if (loggedIn()) syncActive().catch(() => {}); }, 10000);

  window.tkAccounts = { open, close };
})();
