'use strict';

// Chat theme picker in the popup. A theme is stored in sync as
// chatTheme: { id, bg, bg2, in, out, pattern, radius } (null = WhatsApp's
// own colors); compact.js paints it. Colors are picked from a palette or
// typed as hex: a native color dialog would close the popup on macOS.
(() => {
  const PRESETS = [
    { id: 'midnight', name: 'Midnight', bg: '#0b1026', bg2: '#161c42', in: '#2b3470', out: '#3a4fd8', pattern: 30, radius: 16 },
    { id: 'ocean', name: 'Ocean', bg: '#062b3a', bg2: '#08404f', in: '#1a5b70', out: '#0e8a9c', pattern: 25, radius: 14 },
    { id: 'forest', name: 'Forest', bg: '#0d1f16', bg2: '#163023', in: '#2a4d38', out: '#2e7d4f', pattern: 30, radius: 12 },
    { id: 'sunset', name: 'Sunset', bg: '#2a0f2e', bg2: '#5a2233', in: '#54285a', out: '#e0607e', pattern: 20, radius: 18 },
    { id: 'mono', name: 'Mono', bg: '#121212', bg2: '', in: '#232323', out: '#3a3a3a', pattern: 0, radius: 10 },
    { id: 'rose', name: 'Rose', bg: '#fff0f3', bg2: '#ffd6e2', in: '#ffffff', out: '#ffb3c6', pattern: 25, radius: 16 },
    { id: 'paper', name: 'Paper', bg: '#f4efe6', bg2: '', in: '#ffffff', out: '#dcf3c8', pattern: 35, radius: 8 },
    { id: 'lavender', name: 'Lavender', bg: '#f3efff', bg2: '#e2d6ff', in: '#ffffff', out: '#c8b5ff', pattern: 25, radius: 18 },
    { id: 'sky', name: 'Sky', bg: '#e8f4ff', bg2: '#cfe6ff', in: '#ffffff', out: '#8cc8ff', pattern: 20, radius: 16 }
  ];
  const PALETTE = [
    '#0b1026', '#1b2250', '#062b3a', '#0b5266', '#0d1f16', '#1d3b28', '#2a0f2e', '#7a2d3b', '#121212', '#232323', '#3a3a3a', '#1e2547',
    '#3a4fd8', '#0e8a9c', '#2e7d4f', '#25d366', '#e0607e', '#ff5c8a', '#ff9f2e', '#f5c400', '#a774ff', '#1fc7c1', '#8e8e93', '#144d37',
    '#ffffff', '#fff0f3', '#ffd6e2', '#ffb3c6', '#f4efe6', '#dcf3c8', '#f3efff', '#c8b5ff', '#e8f4ff', '#8cc8ff', '#fff4d6', '#d9fdd3'
  ];
  const TARGETS = { bg: 'Background', bg2: 'Gradient', out: 'Mine', in: 'Theirs' };
  const HEX = /^#[0-9a-f]{6}$/i;
  // what a preset sets; the bubble shape is picked on its own and kept
  // across presets and Reset
  const FIELDS = ['bg', 'bg2', 'in', 'out', 'pattern', 'radius'];
  // same names as compact.js / app.css (body.tk-shape-*)
  const SHAPES = [
    ['classic', 'Classic'], ['rounded', 'Rounded'], ['pill', 'Pill'], ['square', 'Square'], ['leaf', 'Leaf'],
    ['soft', 'Soft'], ['glass', 'Glass'], ['outline', 'Outline'], ['minimal', 'Minimal']
  ];
  // shapes with their own corners: the Corners slider does not apply
  const FIXED_CORNERS = ['classic', 'pill', 'square', 'minimal'];
  const shapeOf = (t) => (t && SHAPES.some(([k]) => k === t.shape) ? t.shape : 'rounded');

  const $ = (id) => document.getElementById(id);
  let theme = null;      // what is stored
  let target = 'bg';     // the color the palette edits
  let saveTimer = 0;

  // same rules as compact.js, for the preview
  const rgb = (h) => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
  const lum = (h) => { const [r, g, b] = rgb(h); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; };
  const ink = (h) => (lum(h) > 0.6 ? '#161a1d' : '#f4f6f7');

  const presetOf = (t) => t && PRESETS.find((p) => p.id === t.id);
  const edited = (t) => { const p = presetOf(t); return !!p && FIELDS.some((k) => String(p[k] ?? '') !== String(t[k] ?? '')); };

  function paintPreview() {
    const box = $('thPreview');
    const t = theme;
    box.classList.toggle('none', !t);
    box.dataset.shape = t ? shapeOf(t) : '';
    if (!t) {
      box.style.removeProperty('background');
      box.querySelectorAll('.th-b').forEach((b) => b.removeAttribute('style'));
      return;
    }
    const bg2 = HEX.test(t.bg2 || '') ? t.bg2 : t.bg;
    box.style.background = `linear-gradient(165deg, ${t.bg}, ${bg2})`;
    const light = (lum(t.bg) + lum(bg2)) / 2 > 0.55;
    const dots = light ? `rgba(0,0,0,${(t.pattern / 100) * 0.22})` : `rgba(255,255,255,${(t.pattern / 100) * 0.16})`;
    box.style.setProperty('--dots', dots);
    box.style.setProperty('--bg-ink', light ? '#161a1d' : '#f4f6f7');
    box.style.setProperty('--r', t.radius + 'px');
    box.querySelectorAll('.th-b').forEach((b) => {
      const c = b.classList.contains('out') ? t.out : t.in;
      b.style.setProperty('--c', c);
      b.style.setProperty('--ink', ink(c));
    });
  }

  function swatch(p) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'th-sw';
    b.title = p ? p.name : 'WhatsApp colors';
    const mini = document.createElement('span');
    mini.className = 'th-mini';
    if (p) {
      mini.style.background = `linear-gradient(165deg, ${p.bg}, ${p.bg2 || p.bg})`;
      mini.innerHTML = `<i style="background:${p.in}"></i><i class="o" style="background:${p.out}"></i>`;
    } else {
      mini.classList.add('wa');
      mini.innerHTML = '<i></i><i class="o"></i>';
    }
    const name = document.createElement('span');
    name.className = 'th-name';
    name.textContent = p ? p.name : 'WhatsApp';
    b.append(mini, name);
    b.addEventListener('click', () => {
      const shape = theme && theme.shape;
      theme = p ? { ...p } : null;
      if (theme) { delete theme.name; if (shape) theme.shape = shape; }
      save(true);
      paint();
    });
    b.dataset.id = p ? p.id : '';
    return b;
  }

  function paintGrid() {
    const cur = theme ? theme.id : '';
    $('thGrid').querySelectorAll('.th-sw').forEach((b) => {
      b.classList.toggle('on', b.dataset.id === cur);
      b.classList.toggle('edited', b.dataset.id === cur && edited(theme));
    });
  }

  function paintEditor() {
    $('thEdit').hidden = !theme;
    if (!theme) return;
    document.querySelectorAll('#thTargets button').forEach((b) => b.classList.toggle('on', b.dataset.t === target));
    const val = theme[target] || '';
    $('thHex').value = val;
    $('thHex').placeholder = target === 'bg2' ? 'none' : '#rrggbb';
    $('thNone').hidden = target !== 'bg2';
    $('thPal').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.c.toLowerCase() === val.toLowerCase()));
    $('thPattern').value = theme.pattern;
    $('thRadius').value = theme.radius;
    $('thRadius').disabled = FIXED_CORNERS.includes(shapeOf(theme));
    $('thShapes').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.s === shapeOf(theme)));
    $('thReset').hidden = !edited(theme);
    $('thNote').textContent = edited(theme) ? 'Custom, based on ' + presetOf(theme).name : presetOf(theme) ? presetOf(theme).name : 'Custom';
  }

  function paint() {
    paintPreview();
    paintGrid();
    paintEditor();
  }

  // sliders fire many events: storage writes are spaced out (sync quota)
  function save(now) {
    clearTimeout(saveTimer);
    const write = () => chrome.storage.sync.set({ chatTheme: theme });
    if (now) write();
    else saveTimer = setTimeout(write, 300);
  }

  function setColor(c) {
    if (!theme) return;
    theme[target] = c;
    save();
    paint();
  }

  function build() {
    const grid = $('thGrid');
    grid.appendChild(swatch(null));
    PRESETS.forEach((p) => grid.appendChild(swatch(p)));

    const tg = $('thTargets');
    for (const [k, label] of Object.entries(TARGETS)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.t = k;
      b.textContent = label;
      b.addEventListener('click', () => { target = k; paintEditor(); });
      tg.appendChild(b);
    }
    const pal = $('thPal');
    for (const c of PALETTE) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.c = c;
      b.title = c;
      b.style.background = c;
      b.addEventListener('click', () => setColor(c));
      pal.appendChild(b);
    }
    $('thNone').addEventListener('click', () => setColor(''));
    const shapes = $('thShapes');
    for (const [k, label] of SHAPES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.s = k;
      b.innerHTML = `<span class="shp" data-shape="${k}"><i></i><i class="o"></i></span><span>${label}</span>`;
      b.addEventListener('click', () => {
        if (!theme) return;
        theme.shape = k;
        save(true);
        paint();
      });
      shapes.appendChild(b);
    }
    $('thHex').addEventListener('input', (e) => {
      let v = e.target.value.trim();
      if (v && v[0] !== '#') v = '#' + v;
      if (HEX.test(v)) setColor(v.toLowerCase());
    });
    $('thPattern').addEventListener('input', (e) => { theme.pattern = Number(e.target.value); save(); paintPreview(); paintGrid(); $('thReset').hidden = !edited(theme); });
    $('thRadius').addEventListener('input', (e) => { theme.radius = Number(e.target.value); save(); paintPreview(); paintGrid(); $('thReset').hidden = !edited(theme); });
    $('thReset').addEventListener('click', () => {
      const p = presetOf(theme);
      if (!p) return;
      const shape = theme.shape;
      theme = { ...p };
      delete theme.name;
      if (shape) theme.shape = shape;
      save(true);
      paint();
    });
  }

  build();
  chrome.storage.sync.get({ chatTheme: null }, (s) => { theme = s.chatTheme; paint(); });
})();
