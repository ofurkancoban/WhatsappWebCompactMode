// Opens the welcome guide once, right after the extension is installed.
// On an update, drops the Touch ID key a removed version (2.12) stored.
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') });
  if (details.reason === 'update') {
    chrome.storage.local.remove('lockBio');
    chrome.storage.sync.remove('soundDebug');
  }
});
