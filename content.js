// IG Media Saver - content script
// Adds a one-click download button to Instagram posts, Reels and Stories.
// Media URLs are resolved through Instagram's own web API (same requests
// the page itself makes), with a DOM fallback for images.

(() => {
  "use strict";

  const IG_APP_ID = "936619743392459";
  const BTN_CLASS = "igms-download-btn";

  // ---------- helpers ----------

  // Instagram shortcode -> numeric media id (base64 alphabet, BigInt math)
  function shortcodeToMediaId(shortcode) {
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let id = 0n;
    for (const ch of shortcode) {
      const idx = alphabet.indexOf(ch);
      if (idx < 0) return null;
      id = id * 64n + BigInt(idx);
    }
    return id.toString();
  }

  function shortcodeFromUrl(url) {
    const m = (url || "").match(/\/(?:p|reel|reels|tv)\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  }

  function storyIdFromUrl(url) {
    const m = (url || "").match(/\/stories\/[^/]+\/(\d+)/);
    return m ? m[1] : null;
  }

  function extFromUrl(url, fallback) {
    const m = (url || "").match(/\.(mp4|jpg|jpeg|png|webp)(?:\?|$)/i);
    return m ? m[1].toLowerCase().replace("jpeg", "jpg") : fallback;
  }

  function bestCandidate(candidates) {
    if (!candidates || !candidates.length) return null;
    return candidates.slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  }

  // Ask Instagram's web API for the media info of one post/story.
  async function fetchMediaItems(mediaId) {
    const res = await fetch(
      `https://www.instagram.com/api/v1/media/${mediaId}/info/`,
      {
        credentials: "include",
        headers: { "X-IG-App-ID": IG_APP_ID },
      }
    );
    if (!res.ok) throw new Error("media info " + res.status);
    const data = await res.json();
    const item = data && data.items && data.items[0];
    if (!item) throw new Error("no media item");

    const username =
      (item.user && item.user.username) || "instagram";
    const code = item.code || mediaId;
    const mediaList = item.carousel_media || [item];

    const out = [];
    mediaList.forEach((media, i) => {
      const video = bestCandidate(media.video_versions);
      const image = bestCandidate(
        media.image_versions2 && media.image_versions2.candidates
      );
      const picked = video || image;
      if (!picked || !picked.url) return;
      const ext = extFromUrl(picked.url, video ? "mp4" : "jpg");
      out.push({
        url: picked.url,
        filename: `ig_${username}_${code}_${i + 1}.${ext}`,
      });
    });
    return out;
  }

  // DOM fallback: largest image / direct video src inside a container.
  function domMediaItems(container, baseName) {
    const items = [];
    const seen = new Set();
    container.querySelectorAll("video").forEach((v) => {
      const src = v.currentSrc || v.src;
      if (src && !src.startsWith("blob:") && !seen.has(src)) {
        seen.add(src);
        items.push({ url: src, filename: `${baseName}_${items.length + 1}.mp4` });
      }
    });
    container.querySelectorAll("img").forEach((img) => {
      let url = img.currentSrc || img.src;
      if (img.srcset) {
        let bestW = 0;
        img.srcset.split(",").forEach((part) => {
          const [u, w] = part.trim().split(/\s+/);
          const width = parseInt(w) || 0;
          if (u && width > bestW) {
            bestW = width;
            url = u;
          }
        });
        if (bestW && bestW < 320) return; // profile pics / thumbnails
      }
      if (url && !seen.has(url)) {
        seen.add(url);
        items.push({
          url,
          filename: `${baseName}_${items.length + 1}.${extFromUrl(url, "jpg")}`,
        });
      }
    });
    return items;
  }

  function sendDownload(items) {
    if (!items.length) return false;
    chrome.runtime.sendMessage({ type: "igms-download", items });
    return true;
  }

  function toast(text) {
    const el = document.createElement("div");
    el.textContent = text;
    el.style.cssText =
      "position:fixed;left:50%;bottom:32px;transform:translateX(-50%);" +
      "background:rgba(0,0,0,.85);color:#fff;padding:10px 18px;" +
      "border-radius:10px;font:14px sans-serif;z-index:99999";
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2200);
  }

  async function downloadPost(container) {
    // Find the post shortcode: inside the article, or the page URL.
    let code = shortcodeFromUrl(location.href);
    if (container) {
      const link = container.querySelector(
        'a[href*="/p/"], a[href*="/reel/"]'
      );
      if (link) code = shortcodeFromUrl(link.getAttribute("href")) || code;
    }
    const storyId = storyIdFromUrl(location.href);
    const mediaId = storyId || (code && shortcodeToMediaId(code));

    if (mediaId) {
      try {
        const items = await fetchMediaItems(mediaId);
        if (sendDownload(items)) {
          toast(`Downloading ${items.length} file(s)…`);
          return;
        }
      } catch (e) {
        // fall through to DOM extraction
      }
    }
    const items = domMediaItems(container || document.body, "ig_media");
    if (sendDownload(items)) toast(`Downloading ${items.length} file(s)…`);
    else toast("No downloadable media found on this post.");
  }

  // ---------- button injection ----------

  function makeButton(onClick) {
    const btn = document.createElement("button");
    btn.className = BTN_CLASS;
    btn.title = "Download media (IG Media Saver)";
    btn.innerHTML =
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" ' +
      'stroke="white" stroke-width="2.4" stroke-linecap="round" ' +
      'stroke-linejoin="round"><path d="M12 3v12"/><path d="M6 11l6 6 6-6"/>' +
      '<path d="M4 21h16"/></svg>';
    btn.style.cssText =
      "position:absolute;top:12px;right:12px;z-index:50;width:40px;height:40px;" +
      "border:none;border-radius:50%;cursor:pointer;display:flex;" +
      "align-items:center;justify-content:center;" +
      "background:rgba(0,0,0,.55);backdrop-filter:blur(4px)";
    btn.addEventListener("mouseenter", () => (btn.style.background = "rgba(0,0,0,.8)"));
    btn.addEventListener("mouseleave", () => (btn.style.background = "rgba(0,0,0,.55)"));
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  function mediaContainer(article) {
    // Prefer the element wrapping the main image/video.
    const media = article.querySelector("video, img[srcset]");
    let el = media;
    while (el && el !== article) {
      const r = el.getBoundingClientRect();
      if (r.width > 200 && r.height > 200) {
        if (getComputedStyle(el).position === "static") {
          el.style.position = "relative";
        }
        return el;
      }
      el = el.parentElement;
    }
    if (getComputedStyle(article).position === "static") {
      article.style.position = "relative";
    }
    return article;
  }

  function decorateArticles() {
    document.querySelectorAll("article").forEach((article) => {
      if (article.dataset.igms) return;
      if (!article.querySelector("video, img[srcset]")) return;
      article.dataset.igms = "1";
      const host = mediaContainer(article);
      host.appendChild(makeButton(() => downloadPost(article)));
    });
  }

  function decorateStory() {
    if (!location.pathname.startsWith("/stories/")) return;
    if (document.querySelector(".igms-story-btn")) return;
    const btn = makeButton(() => downloadPost(document.body));
    btn.classList.add("igms-story-btn");
    btn.style.position = "fixed";
    btn.style.top = "70px";
    btn.style.right = "24px";
    btn.style.zIndex = "9999";
    document.body.appendChild(btn);
  }

  function cleanupStoryButton() {
    if (location.pathname.startsWith("/stories/")) return;
    document.querySelectorAll(".igms-story-btn").forEach((b) => b.remove());
  }

  function scan() {
    decorateArticles();
    decorateStory();
    cleanupStoryButton();
  }

  let scanTimer = null;
  const observer = new MutationObserver(() => {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, 300);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  scan();

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "igms-download-current") {
      const article =
        document.querySelector("article") || document.body;
      downloadPost(article === document.body ? null : article);
    }
  });
})();
