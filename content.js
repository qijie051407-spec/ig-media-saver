// IG Media Saver - content script
// Adds a one-click download button to Instagram posts, Reels, carousels,
// profile grids and Stories. Media URLs are resolved through Instagram's
// own web API (same requests the page itself makes), with a DOM fallback.

(() => {
  "use strict";

  const IG_APP_ID = "936619743392459";

  // ---------- helpers ----------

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

  async function fetchMediaItems(mediaId) {
    const res = await fetch(
      `https://www.instagram.com/api/v1/media/${mediaId}/info/`,
      { credentials: "include", headers: { "X-IG-App-ID": IG_APP_ID } }
    );
    if (!res.ok) throw new Error("media info " + res.status);
    const data = await res.json();
    const item = data && data.items && data.items[0];
    if (!item) throw new Error("no media item");

    const username = (item.user && item.user.username) || "instagram";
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

  function domMediaItems(container, baseName) {
    const items = [];
    const seen = new Set();
    const absolutize = (u) => {
      try {
        return new URL(u, location.href).href;
      } catch (e) {
        return u;
      }
    };
    container.querySelectorAll("video").forEach((v) => {
      const src = v.currentSrc || v.src;
      if (src && !src.startsWith("blob:") && !seen.has(src)) {
        seen.add(src);
        items.push({ url: absolutize(src), filename: `${baseName}_${items.length + 1}.mp4` });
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
        if (bestW && bestW < 320) return;
      }
      if (url && !seen.has(url)) {
        seen.add(url);
        items.push({
          url: absolutize(url),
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
      "border-radius:10px;font:14px sans-serif;z-index:2147483647";
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 2500);
  }

  // codeHint: shortcode known from the clicked element (grid links etc.)
  async function downloadPost(container, codeHint) {
    let code = codeHint || shortcodeFromUrl(location.href);
    if (!code && container) {
      const link = container.querySelector('a[href*="/p/"], a[href*="/reel/"]');
      if (link) code = shortcodeFromUrl(link.getAttribute("href"));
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
        console.warn("[IG Media Saver] API failed, DOM fallback", e);
      }
    }
    const items = domMediaItems(container || document.body, "ig_media");
    if (sendDownload(items)) toast(`Downloading ${items.length} file(s)…`);
    else toast("No downloadable media found here.");
  }

  // ---------- button injection ----------

  const DOWNLOAD_SVG =
    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
    'stroke-linejoin="round"><path d="M12 3v12"/><path d="M6 11l6 6 6-6"/>' +
    '<path d="M4 21h16"/></svg>';

  // Button that sits in the post action bar, next to Like/Comment/Share/Save,
  // styled like Instagram's own icon buttons. One click downloads directly.
  function makeBarButton(onClick) {
    const btn = document.createElement("button");
    btn.className = "igms-download-btn igms-bar-btn";
    btn.title = "Download (IG Media Saver)";
    btn.setAttribute("aria-label", "Download");
    btn.innerHTML = DOWNLOAD_SVG;
    btn.style.cssText =
      "background:none;border:none;cursor:pointer;padding:8px;margin:0;" +
      "display:inline-flex;align-items:center;justify-content:center;" +
      "color:inherit;line-height:0";
    btn.addEventListener("mouseenter", () => (btn.style.opacity = "0.6"));
    btn.addEventListener("mouseleave", () => (btn.style.opacity = "1"));
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  // Round overlay button for grid thumbnails, Reels viewer and Stories.
  function makeOverlayButton(onClick) {
    const btn = document.createElement("button");
    btn.className = "igms-download-btn";
    btn.title = "Download (IG Media Saver)";
    btn.innerHTML = DOWNLOAD_SVG.replace('width="24" height="24"', 'width="20" height="20"')
      .replace('stroke="currentColor"', 'stroke="white"');
    btn.style.cssText =
      "position:absolute;top:10px;right:10px;z-index:2147483646;" +
      "width:40px;height:40px;border:none;border-radius:50%;cursor:pointer;" +
      "display:flex;align-items:center;justify-content:center;" +
      "background:rgba(0,0,0,.55);padding:0;margin:0";
    btn.addEventListener("mouseenter", () => (btn.style.background = "rgba(0,0,0,.85)"));
    btn.addEventListener("mouseleave", () => (btn.style.background = "rgba(0,0,0,.55)"));
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  const SAVE_LABELS = ["Save", "收藏", "保存", "Сохранить", "Remove"];
  const ACTION_LABELS = [
    "Like", "Comment", "Share", "Save",
    "赞", "点赞", "评论", "分享", "收藏", "保存",
    "Нравится", "Комментировать", "Поделиться", "Сохранить",
  ];

  function svgLabel(el) {
    const svg = el.querySelector("svg");
    return (svg && (svg.getAttribute("aria-label") || "")) || "";
  }

  // Locate the action bar (Like / Comment / Share ... Save) inside a post.
  function findActionBar(article) {
    const candidates = article.querySelectorAll("section, div");
    let best = null;
    let bestScore = 0;
    candidates.forEach((el) => {
      const buttons = [...el.querySelectorAll(":scope button")].filter(
        (b) => b.querySelector("svg")
      );
      if (buttons.length < 3 || buttons.length > 8) return;
      let score = 0;
      buttons.forEach((b) => {
        if (ACTION_LABELS.some((l) => svgLabel(b).includes(l))) score += 2;
      });
      const r = el.getBoundingClientRect();
      if (r.height > 0 && r.height < 90 && r.width > 200) score += 1;
      if (score > bestScore) {
        bestScore = score;
        best = { bar: el, buttons };
      }
    });
    return bestScore >= 3 ? best : null;
  }

  function wrapperFor(mediaEl) {
    let el = mediaEl.parentElement;
    for (let depth = 0; el && depth < 6; depth++) {
      const r = el.getBoundingClientRect();
      if (r.width >= 150 && r.height >= 150) {
        if (getComputedStyle(el).position === "static") {
          el.style.position = "relative";
        }
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }

  function decorateMedia() {
    // Posts (feed + post page + carousel): button in the action bar.
    document.querySelectorAll("article").forEach((article) => {
      if (article.dataset.igms) return;
      const found = findActionBar(article);
      if (!found) return; // retry on next scan; overlay fallback below
      article.dataset.igms = "1";
      const btn = makeBarButton(() => downloadPost(article, null));
      const saveBtn = found.buttons.find((b) =>
        SAVE_LABELS.some((l) => svgLabel(b).includes(l))
      );
      if (saveBtn && saveBtn.parentElement !== found.bar) {
        // Save sits in its own right-aligned container; put ours before it.
        saveBtn.parentElement.parentElement.insertBefore(
          btn, saveBtn.parentElement
        );
      } else if (saveBtn) {
        found.bar.insertBefore(btn, saveBtn);
      } else {
        found.bar.appendChild(btn);
      }
    });

    // Large media outside articles (Reels viewer etc.): overlay button.
    document.querySelectorAll("img, video").forEach((media) => {
      if (media.dataset.igms) return;
      if (media.closest("article")) return;
      const gridLink = media.closest('a[href*="/p/"], a[href*="/reel/"]');
      if (gridLink) return;
      const r = media.getBoundingClientRect();
      if (r.width < 250 || r.height < 250) return;
      const host = wrapperFor(media);
      if (!host || host.querySelector(":scope > .igms-download-btn")) {
        media.dataset.igms = "1";
        return;
      }
      media.dataset.igms = "1";
      host.appendChild(makeOverlayButton(() => downloadPost(host, null)));
    });

    // Profile / explore grid thumbnails.
    document
      .querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')
      .forEach((link) => {
        if (link.dataset.igms) return;
        const img = link.querySelector("img");
        if (!img) return;
        const r = link.getBoundingClientRect();
        if (r.width < 120 || r.height < 120) return;
        if (link.closest("article")) return;
        link.dataset.igms = "1";
        if (getComputedStyle(link).position === "static") {
          link.style.position = "relative";
        }
        const code = shortcodeFromUrl(link.getAttribute("href"));
        const btn = makeOverlayButton(() => downloadPost(link, code));
        btn.style.width = "34px";
        btn.style.height = "34px";
        link.appendChild(btn);
      });
  }

  function decorateStory() {
    const inStory = location.pathname.startsWith("/stories/");
    document.querySelectorAll(".igms-story-btn").forEach((b) => {
      if (!inStory) b.remove();
    });
    if (!inStory || document.querySelector(".igms-story-btn")) return;
    const btn = makeOverlayButton(() => downloadPost(document.body, null));
    btn.classList.add("igms-story-btn");
    btn.style.position = "fixed";
    btn.style.top = "70px";
    btn.style.right = "24px";
    document.body.appendChild(btn);
  }

  function scan() {
    try {
      decorateMedia();
      decorateStory();
    } catch (e) {
      console.warn("[IG Media Saver] scan error", e);
    }
  }

  let scanTimer = null;
  const observer = new MutationObserver(() => {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, 250);
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }
  scan();
  setInterval(scan, 2000); // SPA navigation safety net

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "igms-download-current") {
      downloadPost(document.querySelector("article"), null);
    }
  });

  console.log("[IG Media Saver] loaded");
})();
