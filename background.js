// Keep the privileged checks here even when content.js preflights a batch.
"use strict";

const SITES = new Map([
  ["https://www.instagram.com", "ig"],
  ["https://vk.com", "vk"],
  ["https://vk.ru", "vk"],
  ["https://vkvideo.ru", "vk"],
]);

function senderSite(sender) {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0 ||
      !Number.isInteger(sender.tab?.id) || sender.tab.id < 0) return null;
  try {
    const page = new URL(sender.url);
    if (page.protocol !== "https:" || page.origin !== sender.origin) return null;
    return SITES.get(page.origin);
  } catch {
    return null;
  }
}

function mediaUrl(value, site) {
  // Reject ambiguous input before URL() silently normalizes it.
  if (typeof value !== "string" || !/^https:\/\/[^/\\]/i.test(value) ||
      /[\u0000-\u001f\u007f\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
    const host = url.hostname;
    if (host.length > 253 || host.split(".").some(label =>
      !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) return null;
    const allowed = site === "ig"
      ? host.endsWith(".cdninstagram.com") || host.endsWith(".fbcdn.net")
      : host.endsWith(".vkuservideo.net") || host.endsWith(".vkuser.net") ||
        /^vkvd\d+(?:-\d+)?\.(?:okcdn\.ru|mycdn\.me)$/.test(host);
    return allowed ? url.href : null;
  } catch {
    return null;
  }
}

function validFilename(name, site) {
  if (typeof name !== "string" || name.length > 180 || name.includes("..")) return false;
  return site === "ig"
    ? /^ig_[A-Za-z0-9_.-]+_\d+\.(?:jpg|jpeg|png|webp|mp4)$/.test(name)
    : /^vk_(?:\d{4}(?:-\d{2}){5}|(?:clip|video)-?\d+_\d+)\.mp4$/.test(name);
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg?.type !== "igms-download") return;
  const site = senderSite(sender);
  if (!site || !Array.isArray(msg.items) || !msg.items.length) {
    respond({ error: "invalid" });
    return;
  }
  if (msg.items.length > 20) {
    respond({ error: "limit" });
    return;
  }
  const downloads = [];
  for (const item of msg.items) {
    // Alternate qualities are for one VK video, not additional downloads.
    // Apply the same policy to every candidate before selecting the first match.
    let url = mediaUrl(item?.url, site);
    if (!url && site === "vk" && Array.isArray(item?.alternatives)) {
      for (const candidate of item.alternatives.slice(0, 31)) {
        url = mediaUrl(candidate, site);
        if (url) break;
      }
    }
    if (!url || !validFilename(item.filename, site)) {
      respond({ error: url ? "filename" : "source" });
      return;
    }
    downloads.push({ url, filename: item.filename, saveAs: false });
  }
  // Validate the entire batch before starting any I/O. Report starts, not completion.
  Promise.allSettled(downloads.map(async options => chrome.downloads.download(options)))
    .then(results => respond({ started: results.filter(r => r.status === "fulfilled").length }));
  return true;
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== "download-current") return;
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (Number.isInteger(tab?.id) && tab.id >= 0) {
      // Only our Instagram receiver acts on this command. No tab URL access needed.
      chrome.tabs.sendMessage(tab.id, { type: "igms-download-current" }, { frameId: 0 },
        () => { void chrome.runtime.lastError; }); // Other sites have no receiver.
    }
  });
});
