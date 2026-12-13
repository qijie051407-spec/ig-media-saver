// IG Media Saver - background service worker
// Receives download requests from the content script and saves files
// through chrome.downloads (avoids CORS limits of page-context fetch).

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.type !== "igms-download" || !Array.isArray(msg.items)) return;
  for (const item of msg.items) {
    if (!item.url) continue;
    chrome.downloads.download({
      url: item.url,
      filename: item.filename || undefined,
      saveAs: false,
    });
  }
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== "download-current") return;
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (tab && tab.id && /instagram\.com/.test(tab.url || "")) {
      chrome.tabs.sendMessage(tab.id, { type: "igms-download-current" });
    }
  });
});
