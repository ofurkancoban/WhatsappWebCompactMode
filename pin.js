// Screen lock PIN helpers, shared by the popup and the welcome page.
// The PIN is stored in chrome.storage.local only, as SHA-256(salt + PIN),
// plus its length so the lock screen can check it as soon as it is typed.
async function sha256(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
}

function randomSalt() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (x) => x.toString(16).padStart(2, '0')).join('');
}

// Saves a new PIN; resolves to an error text, or '' when saved.
async function savePin(pin) {
  if (!/^\d{4,12}$/.test(pin)) return 'Use 4 to 12 digits';
  const salt = randomSalt();
  const hash = await sha256(salt + pin);
  await new Promise((r) => chrome.storage.local.set({ lockHash: hash, lockSalt: salt, lockLen: pin.length }, r));
  return '';
}
