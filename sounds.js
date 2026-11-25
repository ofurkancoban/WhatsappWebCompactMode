// Compact notification sounds.
// Synthesized with Web Audio, so no audio files ship with the extension.
// Presets are rendered offline to a WAV blob and played through an
// <audio> element, like WhatsApp's own alert: a live AudioContext started
// without a recent click stays suspended and stays silent.
// Loaded in two places: the toolbar popup (preview) and the page's main
// world (sound-hook.js swaps WhatsApp's alert for one of these).
(() => {
  'use strict';
  if (globalThis.__tickerSounds) return;

  // One enveloped oscillator note.
  function note(c, out, n) {
    const t0 = c.currentTime + (n.t || 0);
    const d = n.d || 0.3;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = n.type || 'sine';
    o.frequency.setValueAtTime(n.f, t0);
    if (n.f2) o.frequency.exponentialRampToValueAtTime(n.f2, t0 + d);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(n.g || 0.4, t0 + (n.a || 0.006));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    o.connect(g);
    g.connect(out);
    o.start(t0);
    o.stop(t0 + d + 0.05);
  }

  const PRESETS = {
    chime: [{ f: 880, d: 0.55, g: 0.32 }, { f: 1320, t: 0.12, d: 0.65, g: 0.28 }],
    pop: [{ f: 420, f2: 980, d: 0.11, g: 0.6, type: 'triangle' }],
    ding: [{ f: 1568, d: 0.95, g: 0.34 }, { f: 3136, d: 0.45, g: 0.07 }],
    bubble: [{ f: 320, f2: 1250, d: 0.09, g: 0.5 }, { f: 520, f2: 1650, t: 0.1, d: 0.09, g: 0.4 }],
    glass: [{ f: 2093, d: 0.75, g: 0.22 }, { f: 2637, t: 0.06, d: 0.75, g: 0.18 }, { f: 3136, t: 0.12, d: 0.85, g: 0.14 }],
    marimba: [{ f: 784, d: 0.26, g: 0.5, type: 'triangle' }, { f: 1047, t: 0.11, d: 0.32, g: 0.45, type: 'triangle' }],
    radar: [{ f: 1200, d: 0.14, g: 0.3, type: 'square' }, { f: 1200, t: 0.18, d: 0.14, g: 0.22, type: 'square' }]
  };

  const NAMES = {
    chime: 'Chime',
    pop: 'Pop',
    ding: 'Ding',
    bubble: 'Bubble',
    glass: 'Glass',
    marimba: 'Marimba',
    radar: 'Radar'
  };

  const own = new WeakSet();
  const rendered = new Map(); // preset name -> Promise<blob URL>

  // 16 bit mono PCM WAV
  function wavUrl(buf) {
    const data = buf.getChannelData(0);
    const bytes = new ArrayBuffer(44 + data.length * 2);
    const v = new DataView(bytes);
    const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
    str(0, 'RIFF');
    v.setUint32(4, 36 + data.length * 2, true);
    str(8, 'WAVE');
    str(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 1, true);
    v.setUint32(24, buf.sampleRate, true);
    v.setUint32(28, buf.sampleRate * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    str(36, 'data');
    v.setUint32(40, data.length * 2, true);
    for (let i = 0; i < data.length; i++) {
      const x = Math.max(-1, Math.min(1, data[i]));
      v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
    }
    return URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
  }

  function render(name) {
    if (rendered.has(name)) return rendered.get(name);
    const preset = PRESETS[name];
    const rate = 44100;
    const dur = Math.max(...preset.map((n) => (n.t || 0) + (n.d || 0.3))) + 0.12;
    const job = (async () => {
      const oc = new OfflineAudioContext(1, Math.ceil(rate * dur), rate);
      const out = oc.createGain();
      out.gain.value = 1;
      out.connect(oc.destination);
      preset.forEach((n) => note(oc, out, n));
      return wavUrl(await oc.startRendering());
    })();
    rendered.set(name, job);
    job.catch(() => rendered.delete(name));
    return job;
  }

  function playUrl(url, v) {
    const a = new Audio(url);
    own.add(a);
    a.volume = v;
    return a.play().then(() => true, () => false);
  }

  // Resolves true when the sound actually started.
  function play(name, volume = 0.8, customUrl = '') {
    const v = Math.max(0, Math.min(1, Number(volume) || 0));
    if (name === 'custom') return customUrl ? playUrl(customUrl, v) : Promise.resolve(false);
    if (!PRESETS[name]) return Promise.resolve(false);
    return render(name).then((url) => playUrl(url, v), () => false);
  }

  // warm the cache so the first alert is not late
  function prepare(name) {
    if (PRESETS[name]) render(name).catch(() => {});
  }

  globalThis.__tickerSounds = { play, prepare, NAMES, isOwn: (a) => own.has(a) };
})();
