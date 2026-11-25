'use strict';

// Accounts in the popup: the same list as the in-page switcher (long
// press "You" or Alt A), here so it works in the wide layout too. The
// popup only starts a switch; WhatsApp tabs run it (accounts.js), and
// with none open a tab opens on the switch page.
(() => {
  const PARK = 'https://web.whatsapp.com/robots.txt?tk-switch';
  const box = document.getElementById('accts');
  const label = (a) => (a && (a.profileName || (a.phone ? '+' + a.phone : ''))) || 'New account';
  const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  function ago(t) {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 60) return m < 1 ? 'just now' : m + ' min ago';
    const h = Math.round(m / 60);
    return h < 24 ? h + ' h ago' : Math.round(h / 24) + ' d ago';
  }

  async function start(to, accounts) {
    const { activeAccount } = await chrome.storage.local.get({ activeAccount: '' });
    await chrome.storage.local.set({ accounts, acctSwitch: { from: activeAccount, to, phase: 'save', at: Date.now() } });
    // open WhatsApp tabs move to the switch page on their own
    let tabs = [];
    try { tabs = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' }); } catch (e) { /* no access */ }
    if (!tabs.length) await chrome.tabs.create({ url: PARK });
    else await chrome.tabs.update(tabs[0].id, { active: true });
    window.close();
  }

  function row(a, on, accounts) {
    const el = document.createElement(on ? 'div' : 'button');
    if (!on) el.type = 'button';
    el.className = 'item acct' + (on ? ' on' : '');
    const av = document.createElement('span');
    av.className = 'acct-av';
    if (a.avatar) {
      const img = document.createElement('img');
      img.alt = '';
      img.src = a.avatar;
      img.onerror = () => img.remove();
      av.appendChild(img);
    }
    const lb = document.createElement('span');
    lb.className = 'label';
    lb.textContent = label(a);
    const sm = document.createElement('small');
    const days = a.savedAt ? (Date.now() - a.savedAt) / 86400000 : 0;
    const num = a.profileName && a.phone ? '+' + a.phone + ' · ' : '';
    sm.textContent = on ? num + 'Open now' : a.savedAt ? num + 'Last used ' + ago(a.savedAt) : 'Not signed in';
    if (!on && days >= 10) { sm.classList.add('warn'); sm.textContent += '. Open it soon or WhatsApp may unlink it'; }
    lb.appendChild(sm);
    el.append(av, lb);
    if (on) {
      const ck = document.createElement('span');
      ck.className = 'acct-ck';
      ck.textContent = '✓';
      el.appendChild(ck);
    } else {
      el.addEventListener('click', () => { box.classList.add('busy'); start(a.id, accounts); });
    }
    return el;
  }

  async function paint() {
    const { accounts, activeAccount, acctSwitch } = await chrome.storage.local.get({ accounts: [], activeAccount: '', acctSwitch: null });
    const active = accounts.find((a) => a.id === activeAccount);
    // without a registered open account a switch could not save it first
    if (!active) return;
    box.replaceChildren();
    if (acctSwitch) {
      const n = document.createElement('div');
      n.className = 'item';
      n.innerHTML = '<small class="note inline">A switch is running in a WhatsApp tab.</small>';
      box.appendChild(n);
      return;
    }
    for (const a of accounts) box.appendChild(row(a, a.id === activeAccount, accounts));
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'item acct add';
    add.innerHTML = '<span class="acct-av">+</span><span class="label">Add account<small>Opens a new QR code</small></span>';
    add.addEventListener('click', () => {
      box.classList.add('busy');
      const id = newId();
      start(id, [...accounts, { id, phone: '', dbs: [] }]);
    });
    box.appendChild(add);
  }

  paint();
  chrome.storage.onChanged.addListener((c, area) => {
    if (area === 'local' && (c.accounts || c.activeAccount || c.acctSwitch)) paint();
  });
})();
