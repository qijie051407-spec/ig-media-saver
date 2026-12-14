// IG Media Saver - content script
// Adds a one-click download button to Instagram posts, Reels, carousels,
// profile grids and Stories. Media URLs are resolved through Instagram's
// own web API (same requests the page itself makes), with a DOM fallback.

(() => {
  "use strict";

  // Public client identifier, not a session credential.
  const IG_APP_ID = "936619743392459";
  const IS_IG = location.origin === "https://www.instagram.com";
  const VK_ORIGINS = new Set(["https://vk.com", "https://vk.ru", "https://vkvideo.ru"]);
  const IS_VK = VK_ORIGINS.has(location.origin);
  if (!IS_IG && !IS_VK) return;

  // ---------- helpers ----------

  function shortcodeToMediaId(shortcode) {
    // Avoid unbounded BigInt work on a page-supplied link.
    if (shortcode.length > 32) return null;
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
      { mode: "same-origin", credentials: "same-origin", redirect: "error",
        headers: { "X-IG-App-ID": IG_APP_ID } }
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


  function absolutize(u) {
    try {
      return new URL(u, location.href).href;
    } catch (e) {
      return u;
    }
  }

  function bestSrcsetUrl(img) {
    if (!img.srcset) return null;
    let best = null;
    let bestW = 0;
    img.srcset.split(",").forEach((part) => {
      const [u, w] = part.trim().split(/\s+/);
      const width = parseInt(w) || 0;
      if (u && width > bestW) {
        bestW = width;
        best = u;
      }
    });
    return best;
  }

  function domMediaItems(container, baseName) {
    const items = [];
    const seen = new Set();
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
    const limitMessage = "Maximum 20 files. Open a single post and try again.";
    if (items.length > 20) {
      toast(limitMessage);
      return true;
    }
    // A rejection is final. Do not retry with a broader DOM selection.
    try {
      chrome.runtime.sendMessage({ type: "igms-download", items }, (reply) => {
        if (chrome.runtime.lastError || !reply) {
          toast("Download unavailable. Refresh the page and retry.");
        } else if (reply.error === "limit") {
          toast(limitMessage);
        } else if (reply.error === "source") {
          toast("Download blocked. Unsupported media source.");
        } else if (reply.error === "filename") {
          toast("Download blocked. Invalid media filename.");
        } else if (reply.error || !reply.started) {
          toast("Could not start download.");
        } else if (reply.started !== items.length) {
          toast(`Started ${reply.started} of ${items.length} downloads.`);
        } else {
          toast(`Downloading ${reply.started} file(s)…`);
        }
      });
    } catch {
      toast("Download unavailable. Refresh the page and retry.");
    }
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
        if (sendDownload(items)) return;
      } catch (e) {
        console.warn("[IG Media Saver] API failed, DOM fallback");
      }
    }
    const items = domMediaItems(container || document.body, "ig_media");
    if (!sendDownload(items)) toast("No downloadable media found here.");
  }


  // ---------- Facebook / VK ----------
  const IS_FB = location.origin === "https://www.facebook.com";

  function unescapeUrl(u) {
    return u.replace(/\\\//g, "/").replace(/\\u0026/g, "&").replace(/&amp;/g, "&");
  }

  // Search page HTML for direct media URLs embedded by FB/VK players.
  function embeddedMediaUrls(htmlArg) {
    const html = htmlArg || document.documentElement.innerHTML;
    const found = [];
    const patterns = [
      // Facebook
      /"browser_native_hd_url":"([^"]+)"/g,
      /"browser_native_sd_url":"([^"]+)"/g,
      /"playable_url_quality_hd":"([^"]+)"/g,
      /"playable_url":"([^"]+)"/g,
      // VK
      /"mp4_1080":"([^"]+)"/g,
      /"mp4_720":"([^"]+)"/g,
      /"mp4_480":"([^"]+)"/g,
      /"mp4_360":"([^"]+)"/g,
      /"mp4_240":"([^"]+)"/g,
      /"url1080":"([^"]+)"/g,
      /"url720":"([^"]+)"/g,
      /"url480":"([^"]+)"/g,
      /"url360":"([^"]+)"/g,
      /"url240":"([^"]+)"/g,
    ];
    for (const re of patterns) {
      let m;
      while ((m = re.exec(html)) !== null) {
        const url = unescapeUrl(m[1]);
        if (url.startsWith("http")) found.push(url);
      }
      if (found.length) break; // best quality tier present wins
    }
    return [...new Set(found)];
  }


  function resourceMp4Urls() {
    try {
      return performance
        .getEntriesByType("resource")
        .map((e) => e.name)
        .filter((u) => u.includes(".mp4"))
        .reverse();
    } catch (e) {
      return [];
    }
  }

  function htmlMp4Urls() {
    const html = document.documentElement.innerHTML;
    const urls = [];
    const re = /https?:\\?\/\\?\/[^"'\\\s]+\.mp4[^"'\\\s]*/g;
    let m;
    while ((m = re.exec(html)) !== null) urls.push(unescapeUrl(m[0]));
    return [...new Set(urls)];
  }

  function largestVisibleMedia() {
    let best = null;
    let bestArea = 0;
    document.querySelectorAll("img, video").forEach((m) => {
      const r = m.getBoundingClientRect();
      if (r.width < 200 || r.height < 200) return;
      const visW = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
      const visH = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
      const area = Math.max(0, visW) * Math.max(0, visH);
      if (area > bestArea) {
        bestArea = area;
        best = m;
      }
    });
    return best;
  }


  // The clip being watched: id may be in the path (/clip123_456) or
  // hidden in the z parameter of the modal player URL
  // (/clips/search?...&z=clip/.../123_456). Returns its own page URL.
  function currentVkVideoPageUrl() {
    const path = location.pathname.match(/(video|clip)(-?\d+_\d+)/);
    if (path) return `${location.origin}/${path[1]}${path[2]}`;
    // Modal player: z=clip/<token>/<owner>_<id>?tracker=...
    // The id is a whole path segment; tokens contain digits too,
    // so only accept a segment that is exactly digits_digits.
    const z = new URLSearchParams(location.search).get("z") || "";
    let decoded = z;
    try { decoded = decodeURIComponent(z); } catch (e) {}
    const seg = decoded.split(/[/?]/).find((s) => /^-?\d+_\d+$/.test(s));
    if (seg) {
      const kind = decoded.startsWith("video") ? "video" : "clip";
      return `${location.origin}/${kind}${seg}`;
    }
    return null;
  }

  async function downloadGeneric() {
    const site = IS_FB ? "fb" : IS_VK ? "vk" : "media";
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    // VK modal/feed pages embed many videos; the first mp4 in the page
    // is usually a different video. Only download the exact clip whose
    // id is in the URL, fetched from its own page.
    if (IS_VK) {
      const own = currentVkVideoPageUrl();
      if (own) { downloadFromLink(own); return; }
      const v = largestVisibleMedia();
      const pageUrl = v && v.tagName === "VIDEO" ? findVideoPageUrl(v) : null;
      if (pageUrl) { downloadFromLink(pageUrl); return; }
      toast("Open this video first, then use the round button.");
      return;
    }
    // 1) Direct video URLs: player data, loaded resources, any mp4 in page.
    let urls = [
      ...embeddedMediaUrls(),
      ...resourceMp4Urls().filter((u) => !u.includes("bytestart")),
      ...htmlMp4Urls(),
    ];
    if (!urls.length) {
      // SPA pages may not embed the file URL; refetch the page HTML.
      try {
        const res = await fetch(location.href, {
          mode: "same-origin", credentials: "same-origin", redirect: "error",
        });
        urls = embeddedMediaUrls(await res.text());
      } catch (e) {
        console.warn("[Media Saver] page refetch failed");
      }
    }
    if (urls.length) {
      const items = urls.slice(0, 1).map((url) => ({
        url,
        filename: `${site}_${stamp}.mp4`,
      }));
      sendDownload(items);
      return;
    }
    // 2) A video is on screen but no direct file found: say so instead of
    //    silently downloading its poster image.
    if (document.querySelector("video")) {
      toast("Video file not found yet. Let it play a few seconds, then retry.");
      return;
    }
    // 3) Visible image with a real http source.
    const media = largestVisibleMedia();
    if (media) {
      const src =
        media.tagName === "VIDEO"
          ? media.currentSrc || media.src
          : bestSrcsetUrl(media) || media.src;
      if (src && src.startsWith("http")) {
        const ext = media.tagName === "VIDEO" ? "mp4" : "jpg";
        if (sendDownload([{ url: absolutize(src), filename: `${site}_${stamp}.${ext}` }])) return;
      }
    }
    toast("No downloadable media found here. Open the video/photo first.");
  }


  // Profile grids on FB/VK: centered button on each video thumbnail.
  // Click fetches the video page and extracts its direct mp4.
  async function downloadFromLink(href) {
    const site = IS_FB ? "fb" : IS_VK ? "vk" : "media";
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    toast("Finding video file…");
    try {
      const page = new URL(href);
      if (!IS_VK || !VK_ORIGINS.has(page.origin) || page.username || page.password ||
          !/^\/(?:video|clip)-?\d+_\d+\/?$/.test(page.pathname)) {
        toast("Open the video on a supported VK page first.");
        return;
      }
      const res = await fetch(page.href, { credentials: "include", redirect: "error" });
      if (!res.ok) throw new Error("Video page unavailable");
      const html = await res.text();
      const urls = embeddedMediaUrls(html);
      if (urls.length && sendDownload([{ url: urls[0], filename: `${site}_${stamp}.mp4` }])) return;
    } catch (e) {
      console.warn("[Media Saver] link fetch failed");
    }
    toast("Could not get the video file. Open it and use the round button.");
  }

  function decorateGridGeneric() {
    const selector = IS_FB
      ? 'a[href*="/reel/"], a[href*="/watch"], a[href*="/videos/"]'
      : 'a[href*="/clip"], a[href*="/video"]';
    document.querySelectorAll(selector).forEach((link) => {
      if (link.dataset.igms) return;
      const img = link.querySelector("img");
      if (!img) return;
      const r = link.getBoundingClientRect();
      if (r.width < 100 || r.height < 100) return;
      link.dataset.igms = "1";
      if (getComputedStyle(link).position === "static") {
        link.style.position = "relative";
      }
      const href = link.href;
      const btn = makeOverlayButton(() => downloadFromLink(href));
      btn.style.width = "44px";
      btn.style.height = "44px";
      btn.style.top = "50%";
      btn.style.right = "auto";
      btn.style.left = "50%";
      btn.style.transform = "translate(-50%, -50%)";
      link.appendChild(btn);
    });
  }



  // Find the video's own page URL from nearby DOM. Only trust a level
  // that contains exactly one distinct video id; a feed-level container
  // holds many videos and picking the first would download the wrong one.
  function findVideoPageUrl(video) {
    // On a clip/video page, the URL itself is the video being watched;
    // the page also links recommended videos, never pick from those.
    const own = currentVkVideoPageUrl();
    if (own) return own;
    let node = video;
    for (let depth = 0; depth < 6 && node; depth++) {
      const ids = new Map();
      const links = node.querySelectorAll
        ? node.querySelectorAll('a[href*="video"], a[href*="clip"]')
        : [];
      links.forEach((a) => {
        const m = a.href.match(/(video|clip)(-?\d+_\d+)/);
        if (m) ids.set(m[2], m[1]);
      });
      const dataId =
        node.dataset &&
        (node.dataset.videoId || node.dataset.video || node.dataset.id);
      if (dataId && /-?\d+_\d+/.test(dataId)) {
        ids.set(dataId.match(/-?\d+_\d+/)[0], "video");
      }
      if (ids.size === 1) {
        const [[id, kind]] = [...ids.entries()];
        return `${location.origin}/${kind}${id}`;
      }
      if (ids.size > 1) return null;
      node = node.parentElement;
    }
    return null;
  }

  // Per-video button on FB/VK feeds: sits on the video itself, so it is
  // always clear which video will download.
  function decorateVideoOverlays() {
    document.querySelectorAll("video").forEach((video) => {
      if (video.dataset.igms) return;
      const r = video.getBoundingClientRect();
      if (r.width < 160 || r.height < 160) return;
      const parent = video.parentElement;
      if (!parent) return;
      video.dataset.igms = "1";
      if (getComputedStyle(parent).position === "static") {
        parent.style.position = "relative";
      }
      const btn = makeOverlayButton(() => {
        const pageUrl = findVideoPageUrl(video);
        if (pageUrl) {
          downloadFromLink(pageUrl);
        } else {
          toast("Open this video first, then use the round button.");
        }
      });
      // Sit on the video frame itself, top-right corner, colorful.
      btn.style.width = "48px";
      btn.style.height = "48px";
      btn.style.setProperty(
        "background",
        "linear-gradient(135deg,#833ab4,#fd1d1d,#fcb045)",
        "important"
      );
      btn.style.boxShadow = "0 3px 12px rgba(0,0,0,.55)";
      btn.style.right = "auto";
      btn.style.left =
        video.offsetLeft + video.offsetWidth - 58 + "px";
      btn.style.top = video.offsetTop + 10 + "px";
      parent.appendChild(btn);
    });
  }

  // ---------- button injection ----------

  const DOWNLOAD_SVG =
    '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="2" stroke-linecap="round" ' +
    'stroke-linejoin="round"><path d="M12 2v10"/><path d="M7 8l5 5 5-5"/>' +
    '<path d="M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"/>' +
    '<path d="M3 19h18"/></svg>';

  // Button that sits in the post action bar, next to Like/Comment/Share/Save,
  // styled like Instagram's own icon buttons. One click downloads directly.
  function bindDownloadButton(btn, onClick) {
    btn.type = "button";
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.isTrusted) onClick();
    });
  }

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
    bindDownloadButton(btn, onClick);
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
    bindDownloadButton(btn, onClick);
    return btn;
  }

  const SAVE_LABELS = ["Save", "收藏", "保存", "Сохранить", "Remove"];
  const ACTION_LABELS = [
    "Like", "Comment", "Share", "Save",
    "赞", "点赞", "评论", "分享", "收藏", "保存", "转发", "Repost",
    "Нравится", "Комментировать", "Поделиться", "Сохранить",
  ];

  function svgLabel(el) {
    const svg = el.tagName === "svg" ? el : el.querySelector("svg");
    if (!svg) return "";
    const title = svg.querySelector("title");
    return (
      svg.getAttribute("aria-label") ||
      (title && title.textContent) ||
      el.getAttribute("aria-label") ||
      ""
    );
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

  // Find every action bar on the page (feed posts may not be <article>).
  function findActionBars() {
    const bars = [];
    document.querySelectorAll("section, div").forEach((el) => {
      if (el.dataset.igmsBar) return;
      const buttons = [...el.querySelectorAll(":scope button")].filter(
        (b) => b.querySelector("svg") && !b.classList.contains("igms-bar-btn")
      );
      if (buttons.length < 3 || buttons.length > 8) return;
      let score = 0;
      buttons.forEach((b) => {
        if (ACTION_LABELS.some((l) => svgLabel(b).includes(l))) score += 2;
      });
      const r = el.getBoundingClientRect();
      if (r.height < 24 || r.height > 90 || r.width < 200) return;
      score += 1;
      if (score >= 5) bars.push({ bar: el, buttons, score, area: r.width * r.height });
    });
    // Keep only the smallest container per bar (drop ancestors of other bars).
    return bars.filter(
      (b) => !bars.some((o) => o !== b && b.bar.contains(o.bar))
    );
  }

  // The post container around an action bar: nearest ancestor holding media.
  function postContainerFor(bar) {
    let el = bar.parentElement;
    for (let depth = 0; el && depth < 8; depth++) {
      if (el.querySelector("img, video")) return el;
      el = el.parentElement;
    }
    return bar.parentElement || document.body;
  }


  // Primary route: anchor on the Save/收藏 icon itself, wherever it is.
  function decorateBySaveAnchor() {
    document.querySelectorAll("svg").forEach((svg) => {
      const label = svgLabel(svg);
      if (!SAVE_LABELS.some((l) => label.includes(l))) return;
      const control =
        svg.closest('button, [role="button"], a') || svg.parentElement;
      if (!control || control.dataset.igmsAnchor) return;
      // The bar is the widest short ancestor of the Save control.
      let bar = control.parentElement;
      for (let depth = 0; bar && depth < 6; depth++) {
        const r = bar.getBoundingClientRect();
        if (r.width > 200 && r.height >= 24 && r.height <= 90) break;
        bar = bar.parentElement;
      }
      if (!bar) return;
      if (bar.querySelector(".igms-bar-btn")) {
        control.dataset.igmsAnchor = "1";
        return;
      }
      control.dataset.igmsAnchor = "1";
      const container = postContainerFor(bar);
      const btn = makeBarButton(() => downloadPost(container, null));
      if (control.parentElement !== bar) {
        control.parentElement.parentElement.insertBefore(
          btn, control.parentElement
        );
      } else {
        bar.insertBefore(btn, control);
      }
    });
  }

  function decorateMedia() {
    decorateBySaveAnchor();
    // Action-bar download button next to Save, wherever the bar is.
    findActionBars().forEach(({ bar, buttons }) => {
      bar.dataset.igmsBar = "1";
      const container = postContainerFor(bar);
      const btn = makeBarButton(() => downloadPost(container, null));
      const saveBtn = buttons.find((b) =>
        SAVE_LABELS.some((l) => svgLabel(b).includes(l))
      );
      if (saveBtn && saveBtn.parentElement !== bar) {
        saveBtn.parentElement.parentElement.insertBefore(
          btn, saveBtn.parentElement
        );
      } else if (saveBtn) {
        bar.insertBefore(btn, saveBtn);
      } else {
        bar.appendChild(btn);
      }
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
        link.dataset.igms = "1";
        if (getComputedStyle(link).position === "static") {
          link.style.position = "relative";
        }
        const code = shortcodeFromUrl(link.getAttribute("href"));
        const btn = makeOverlayButton(() => downloadPost(link, code));
        btn.style.width = "44px";
        btn.style.height = "44px";
        btn.style.top = "50%";
        btn.style.right = "auto";
        btn.style.left = "50%";
        btn.style.transform = "translate(-50%, -50%)";
        link.appendChild(btn);
      });

    decorateFloating();
  }

  // Guaranteed fallback: a fixed download button at bottom-right that
  // downloads the post currently most visible on screen.
  function decorateFloating() {
    if (document.querySelector(".igms-floating-btn")) return;
    const btn = makeOverlayButton(() => {
      if (!IS_IG) {
        downloadGeneric();
        return;
      }
      let best = null;
      let bestArea = 0;
      document.querySelectorAll("img, video").forEach((m) => {
        const r = m.getBoundingClientRect();
        if (r.width < 250 || r.height < 250) return;
        const visW = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
        const visH = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
        const area = Math.max(0, visW) * Math.max(0, visH);
        if (area > bestArea) {
          bestArea = area;
          best = m;
        }
      });
      if (!best) {
        toast("No media on screen.");
        return;
      }
      let container = best;
      for (let depth = 0; container && depth < 8; depth++) {
        if (container.querySelector && container.querySelector('a[href*="/p/"], a[href*="/reel/"]')) break;
        container = container.parentElement;
      }
      downloadPost(container || best.parentElement || document.body, null);
    });
    btn.classList.add("igms-floating-btn");
    btn.title = "Download current post (IG Media Saver)";
    btn.style.cssText +=
      "position:fixed;top:auto;right:36px;bottom:120px;width:60px;height:60px;" +
      "background:linear-gradient(135deg,#833ab4,#fd1d1d,#fcb045);" +
      "box-shadow:0 3px 12px rgba(0,0,0,.55)";
    document.body.appendChild(btn);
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
      if (IS_IG) {
        decorateMedia();
        decorateStory();
      } else {
        decorateFloating();
        decorateGridGeneric();
        decorateVideoOverlays();
      }
    } catch (e) {
      console.warn("[IG Media Saver] scan error");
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

  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (IS_IG && sender.id === chrome.runtime.id && !sender.tab &&
        msg?.type === "igms-download-current") {
      downloadPost(document.querySelector("article"), null);
    }
  });

  console.log("[IG Media Saver] loaded");
})();
