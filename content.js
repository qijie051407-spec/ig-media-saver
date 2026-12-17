// IG Media Saver - content script
// Adds a one-click download button to Instagram posts, Reels, carousels,
// profile grids and Stories. Media URLs are resolved through Instagram's
// own web API. Never collect unrelated media from the whole document.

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

  const IG_LINKS = 'a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"], a[href*="/tv/"]';
  const IG_NAV = 'nav, header, [role="navigation"], [role="tablist"], [role="tab"]';

  function igPost(href) {
    if (!href) return null;
    try {
      const url = new URL(href, location.href);
      if (url.origin !== "https://www.instagram.com" || url.protocol !== "https:" ||
          url.username || url.password) return null;
      const match = url.pathname.match(/^\/(?:[\w.]+\/)?(p|reels?|tv)\/([\w-]{1,32})\/?$/);
      return match && { code: match[2], reel: match[1] !== "p" };
    } catch {
      return null;
    }
  }

  function storyIdFromPath() {
    // Only the current route identifies a Story. Ignore query strings and fragments.
    return location.pathname.match(/^\/stories\/[^/]+\/(\d{1,32})\/?$/)?.[1] || null;
  }

  class MediaMismatch extends Error {}

  function extFromUrl(url, fallback) {
    const m = (url || "").match(/\.(mp4|jpg|jpeg|png|webp)(?:\?|$)/i);
    return m ? m[1].toLowerCase().replace("jpeg", "jpg") : fallback;
  }

  function bestCandidate(candidates) {
    if (!candidates || !candidates.length) return null;
    return candidates.slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  }

  async function fetchMediaItems(mediaId, { videoOnly = false, expectedCode } = {}) {
    const res = await fetch(
      `https://www.instagram.com/api/v1/media/${mediaId}/info/`,
      { mode: "same-origin", credentials: "same-origin", redirect: "error",
        headers: { "X-IG-App-ID": IG_APP_ID } }
    );
    if (!res.ok) throw new Error("media info " + res.status);
    const data = await res.json();
    if (!Array.isArray(data?.items) || data.items.length !== 1 || !data.items[0]) {
      throw new MediaMismatch();
    }
    const item = data.items[0];
    const pk = typeof item.pk === "string" || Number.isSafeInteger(item.pk) ? String(item.pk) : null;
    const fullId = typeof item.id === "string" ? /^(\d+)(?:_\d+)?$/.exec(item.id)?.[1] : null;
    const codeId = typeof item.code === "string" ? shortcodeToMediaId(item.code) : null;
    if ((item.code != null && !codeId) || (typeof item.id === "string" && !fullId)) {
      throw new MediaMismatch();
    }
    const identifiers = [pk, fullId, codeId].filter(value => value != null);
    if (!identifiers.length || identifiers.some(value => value !== mediaId) ||
        (expectedCode && item.code && item.code !== expectedCode)) {
      throw new MediaMismatch();
    }

    const username = (item.user && item.user.username) || "instagram";
    const code = item.code || mediaId;
    const mediaList = item.carousel_media || [item];

    const out = [];
    mediaList.forEach((media, i) => {
      const video = bestCandidate(media.video_versions);
      const image = bestCandidate(
        media.image_versions2 && media.image_versions2.candidates
      );
      const picked = video || (!videoOnly && image);
      if (!picked || !picked.url) return;
      const ext = extFromUrl(picked.url, video ? "mp4" : "jpg");
      if (videoOnly && ext !== "mp4") return;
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

  function requestDownload(items) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage({ type: "igms-download", items }, reply => {
          resolve(chrome.runtime.lastError ? null : reply);
        });
      } catch {
        resolve(null);
      }
    });
  }

  function showDownloadResult(reply, count) {
    if (!reply) {
      toast("Download unavailable. Refresh the page and retry.");
    } else if (reply.error === "limit") {
      toast("Maximum 20 files. Open a single post and try again.");
    } else if (reply.error === "source") {
      toast("Download blocked. Unsupported media source.");
    } else if (reply.error === "filename") {
      toast("Download blocked. Invalid media filename.");
    } else if (reply.error || !reply.started) {
      toast("Could not start download.");
    } else if (reply.started !== count) {
      toast(`Started ${reply.started} of ${count} downloads.`);
    } else {
      toast(`Downloading ${reply.started} file(s)…`);
    }
  }

  function sendDownload(items) {
    if (!items.length) return false;
    if (items.length > 20) {
      showDownloadResult({ error: "limit" }, items.length);
      return true;
    }
    // A rejection is final. Do not retry with a broader DOM selection.
    requestDownload(items).then(reply => showDownloadResult(reply, items.length));
    return true;
  }

  function toast(text, duration = 2500) {
    const el = document.createElement("div");
    el.textContent = text;
    el.style.cssText =
      "position:fixed;left:50%;bottom:32px;transform:translateX(-50%);" +
      "background:rgba(0,0,0,.85);color:#fff;padding:10px 18px;" +
      "border-radius:10px;font:14px sans-serif;z-index:2147483647";
    document.body.appendChild(el);
    setTimeout(() => el.remove(), duration);
    return el;
  }

  // Every IG entry point must resolve one target before making a request.
  // Never substitute other page media if the API fails or cannot confirm it.
  function noIgTarget() {
    toast("无法确认要下载的帖子或快拍，请打开对应内容后重试。");
  }

  async function downloadInstagram(target) {
    const mediaId = target?.id || (target?.code && shortcodeToMediaId(target.code));
    if (!mediaId || !/^[1-9]\d*$/.test(mediaId)) return noIgTarget();
    try {
      const items = await fetchMediaItems(mediaId, {
        expectedCode: target.code, videoOnly: !!target.reel,
      });
      if (!sendDownload(items)) toast("该内容没有可下载的媒体，已停止下载。");
    } catch (e) {
      if (e instanceof MediaMismatch) return toast("媒体编号不一致或无法确认，已停止下载。");
      toast("无法读取选中的内容，请打开帖子或快拍后重试。");
    }
  }

  function scopedPost(scope, route = null) {
    if (!scope || scope === document.body || scope === document.documentElement) return null;
    let selected = route;
    for (const link of scope.querySelectorAll(IG_LINKS)) {
      const post = igPost(link.getAttribute("href"));
      if (!post) continue;
      if (selected && post.code !== selected.code) return null;
      selected = post;
    }
    return selected;
  }

  function downloadCurrentInstagram() {
    if (location.pathname.startsWith("/stories/")) return downloadInstagram({ id: storyIdFromPath() });
    const route = igPost(location.href);
    if (route) return downloadInstagram(route);

    // In a feed, never assume that the first article is the active one.
    const visible = [...document.querySelectorAll("article")].filter(article => {
      const r = article.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight &&
        r.right > 0 && r.left < innerWidth && article.querySelector("img, video");
    });
    if (visible.length !== 1) return noIgTarget();
    return downloadInstagram(scopedPost(visible[0]));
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


  // Resolve the card, including a modal link. A modal overrides the page behind it.
  function vkTarget(href) {
    try {
      const page = new URL(href, location.href);
      if (!VK_ORIGINS.has(page.origin) || page.protocol !== "https:" ||
          page.username || page.password) return null;
      let modal = page.searchParams.get("z") || "";
      if (modal.includes("%")) modal = decodeURIComponent(modal);
      const path = modal ? modal.split(/[?#]/)[0].replace(/^\/?/, "/") : page.pathname;
      const direct = path.match(/^\/(clip|video)(-?\d+_\d+)(?:\/|$)/);
      const nested = path.match(/^\/(clip|video)s?\/(?:[^/]+\/)*?(-?\d+_\d+)\/?$/);
      const match = direct || nested;
      if (!match) return null;
      const [, kind, id] = match;
      return { id, kind, href: location.origin + "/" + kind + id };
    } catch {
      return null;
    }
  }

  function currentVkVideoPageUrl() {
    return vkTarget(location.href)?.href;
  }

  // Check both parts: different owners may publish different videos with the same id.
  function vkIdentity(record, id) {
    if (!record) return null;
    const [owner, video] = id.split("_");
    const ids = values => values.filter(v => v != null);
    const owners = ids([record.owner_id, record.ownerId, record.oid]);
    const videos = ids([record.video_id, record.videoId, record.vid, record.id]);
    const scalar = v => typeof v === "string" || Number.isSafeInteger(v);
    if (owners.some(v => !scalar(v) || String(v) !== owner)) return false;
    if (videos.some(v => !scalar(v) || (String(v) !== video && String(v) !== id))) return false;
    const full = [record.video, record.full_id, record.vkid, ...videos]
      .filter(v => typeof v === "string" && /^-?\d+_\d+$/.test(v));
    if (full.length) return full.every(v => v === id);
    if (!videos.length && scalar(record.vkid)) videos.push(record.vkid);
    if (videos.some(v => String(v) !== video)) return false;
    return owners.length && videos.length ? true : null;
  }

  // Follow only known media fields. Never inherit an ID into a recommendations list.
  function vkMedia(record, id) {
    const candidates = [];
    function inspect(item, matched, depth) {
      if (!item || typeof item !== "object" || depth > 4) return;
      const own = vkIdentity(item, id);
      if (own === false) return;
      const verified = own === true || matched;
      if (verified) {
        for (const [key, url] of Object.entries(item)) {
          const quality = /^(?:mp4_|url|cache)(\d{3,4})$/.exec(key);
          if (!quality || typeof url !== "string") continue;
          const src = unescapeUrl(url).replace(/^\/\//, "https://");
          if (src.startsWith("https://")) candidates.push({ src, height: Number(quality[1]) });
        }
      }
      inspect(item.files, verified, depth + 1);
      inspect(item.player, verified, depth + 1);
      if (Array.isArray(item.params)) {
        for (const param of item.params) inspect(param, verified && item.params.length === 1, depth + 1);
      }
    }
    const meta = vkIdentity(record.mvData, id);
    if (meta === false || vkIdentity(record, id) === false) return [];
    inspect(record, false, 0);
    if (meta === true) inspect(record.player, true, 0);
    return candidates;
  }

  // Parse individual JSON records, not the first URL in a page of unrelated clips.
  // Track braces outside JSON strings, including nested files and player.params.
  function vkHtmlMedia(html, id) {
    const [owner, video] = id.split("_");
    if (!html.includes(owner) || !html.includes(video) || !/(?:mp4_|url|cache)\d{3,4}/.test(html)) {
      return [];
    }
    const stack = [];
    const candidates = [];
    const source = html.replace(/&quot;/g, '"');
    for (const token of source.matchAll(/"(?:\\.|[^"\\])*"|[{}]/g)) {
      const value = token[0];
      if (value === "{") {
        stack.push({ start: token.index, media: false });
      } else if (value === "}") {
        const obj = stack.pop();
        if (!obj?.media) continue;
        const json = source.slice(obj.start, token.index + 1);
        if (!json.includes(video) || !json.includes(owner)) continue;
        try {
          for (const found of vkMedia(JSON.parse(json), id)) candidates.push(found);
        } catch { /* JavaScript wrappers are not JSON. */ }
      } else if (/^"(?:mp4_|url|cache)\d{3,4}"$/.test(value)) {
        for (const obj of stack.slice(-4)) obj.media = true;
      }
    }
    return candidates;
  }

  // The list sometimes already has the full record while the detail page
  // contains only a JS shell. Never use a nearby card's video or network URL.
  function vkLoadedMedia(id) {
    const candidates = [];
    for (const script of document.querySelectorAll("script:not([src])")) {
      for (const found of vkHtmlMedia(script.textContent || "", id)) candidates.push(found);
    }
    return candidates;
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


  // Some VK detail pages contain only the app shell. Request that exact
  // video's player metadata in the current site's session in that case.
  async function vkPlayerMedia(id) {
    const res = await fetch(location.origin + "/al_video.php", {
      method: "POST", mode: "same-origin", credentials: "same-origin", redirect: "error",
      headers: { "X-Requested-With": "XMLHttpRequest" },
      body: new URLSearchParams({ act: "show", al: "1", video: id }),
    });
    if (!res.ok) return [];
    const data = JSON.parse((await res.text()).replace(/^\s*<!--/, ""));
    const [code, parts] = data.payload || [];
    if (String(code) !== "0" || !Array.isArray(parts)) return [];
    const options = parts[parts.length - 1];
    return options?.player ? vkMedia(options, id) : [];
  }

  async function vkDetailMedia(target) {
    const res = await fetch(target.href, {
      mode: "same-origin", credentials: "same-origin", redirect: "error",
    });
    return res.ok ? vkHtmlMedia(await res.text(), target.id) : [];
  }

  async function downloadFromLink(href) {
    const target = IS_VK && vkTarget(href);
    if (!target) {
      toast("无法识别这张卡片，请打开短视频后再下载。");
      return;
    }
    const progress = toast("正在查找 " + target.kind + target.id + " …");
    const filename = "vk_" + target.kind + target.id + ".mp4";
    const tried = new Set();
    const blocked = new Set();
    for (const lookup of [
      () => vkDetailMedia(target),
      () => vkLoadedMedia(target.id),
      () => vkPlayerMedia(target.id),
    ]) {
      let candidates;
      try { candidates = await lookup(); } catch { continue; }
      const urls = [];
      for (const { src } of candidates.sort((a, b) => b.height - a.height)) {
        if (tried.has(src)) continue;
        tried.add(src);
        urls.push(src);
        if (urls.length === 32) break;
      }
      if (!urls.length) continue;
      const [url, ...alternatives] = urls;
      const reply = await requestDownload([{ url, alternatives, filename }]);
      // Only a source rejection guarantees that no download has been started.
      if (reply?.error !== "source") {
        progress.remove?.();
        showDownloadResult(reply, 1);
        return;
      }
      for (const src of urls) {
        try { blocked.add(new URL(src).hostname); } catch { /* malformed URL */ }
      }
    }
    progress.remove?.();
    if (blocked.size) {
      // Never show signed query parameters, full media paths or credentials.
      toast("VK 下载被拦截，未通过校验的域名为 " + [...blocked].slice(0, 3).join("、"), 10000);
    } else {
      toast("无法确认 " + target.kind + target.id + " 的 MP4 地址，已停止下载。");
    }
  }

  function decorateGridGeneric() {
    const selector = IS_FB
      ? 'a[href*="/reel/"], a[href*="/watch"], a[href*="/videos/"]'
      : 'a[href*="/clip"], a[href*="/video"], a[href*="z=clip"], a[href*="z=video"]';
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
      // VK recycles the same anchor for a different card when scrolling.
      const btn = makeOverlayButton(() => downloadFromLink(link.href));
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
    // A card can belong to a different video than the open page.
    let node = video;
    for (let depth = 0; depth < 6 && node; depth++) {
      const ids = new Map();
      const anchor = node.closest?.("a[href]");
      const card = anchor && vkTarget(anchor.href);
      if (card) ids.set(card.id, card.kind);
      if (node.querySelectorAll?.("video").length > 1) return null;
      const links = node.querySelectorAll
        ? node.querySelectorAll('a[href*="video"], a[href*="clip"]')
        : [];
      links.forEach((a) => {
        const target = vkTarget(a.href);
        if (target) ids.set(target.id, target.kind);
      });
      const dataId =
        node.dataset &&
        (node.dataset.videoId || node.dataset.video || node.dataset.id);
      const data = dataId?.match(/^(clip|video)?(-?\d+_\d+)$/);
      if (data && !ids.has(data[2])) {
        ids.set(data[2], data[1] || "video");
      }
      if (ids.size === 1) {
        const [[id, kind]] = [...ids.entries()];
        return `${location.origin}/${kind}${id}`;
      }
      if (ids.size > 1) return null;
      node = node.parentElement;
    }
    return document.querySelectorAll("video").length === 1 ? currentVkVideoPageUrl() : null;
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

  // The profile tab strip has a "Saved" icon too. It is not a post toolbar.
  function isProfileTabs(el) {
    return !!(el.closest(IG_NAV) || el.querySelector(
      '[role="tab"], a[href$="/saved/"], a[href$="/tagged/"], a[href$="/reels/"]'
    ));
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
      if (el.dataset.igmsBar || el.querySelector(".igms-bar-btn")) return;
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
      if (score >= 5 && !isProfileTabs(el)) bars.push({ bar: el, buttons, score, area: r.width * r.height });
    });
    // Keep only the smallest container per bar (drop ancestors of other bars).
    return bars.filter(
      (b) => !bars.some((o) => o !== b && b.bar.contains(o.bar))
    );
  }

  function downloadFromBar(bar) {
    if (!bar.isConnected || location.pathname.startsWith("/stories/")) return noIgTarget();
    const route = igPost(location.href);
    const article = bar.closest("article");
    if (article) return downloadInstagram(scopedPost(article, route));
    // Only consider a local media container, never a page or feed root.
    let scope = bar.parentElement;
    for (let depth = 0; scope && depth < 8; depth++, scope = scope.parentElement) {
      if (scope.matches('body, html, main, [role="main"], [role="feed"]')) break;
      if (scope.querySelector("img, video")) return downloadInstagram(scopedPost(scope, route));
    }
    return noIgTarget();
  }


  // Primary route: anchor on the Save/收藏 icon itself, wherever it is.
  function decorateBySaveAnchor() {
    document.querySelectorAll("svg").forEach((svg) => {
      const label = svgLabel(svg);
      if (!SAVE_LABELS.some((l) => label.includes(l))) return;
      const control =
        svg.closest('button, [role="button"], a') || svg.parentElement;
      if (!control || control.dataset.igmsAnchor || control.closest(IG_NAV)) return;
      // The bar is the widest short ancestor of the Save control.
      let bar = control.parentElement;
      for (let depth = 0; bar && depth < 6; depth++) {
        const r = bar.getBoundingClientRect();
        if (r.width > 200 && r.height >= 24 && r.height <= 90) break;
        bar = bar.parentElement;
      }
      if (!bar || isProfileTabs(bar)) return;
      // Outside an article insist on an actual post action next to Save.
      if (!bar.closest("article") && ![...bar.querySelectorAll("svg")].some(icon =>
        /^(Like|Unlike|Comment|Share|Send|赞|点赞|取消赞|评论|分享|转发|Нравится|Комментировать|Поделиться)$/i.test(svgLabel(icon))
      )) return;
      if (bar.querySelector(".igms-bar-btn")) {
        control.dataset.igmsAnchor = "1";
        return;
      }
      control.dataset.igmsAnchor = "1";
      const btn = makeBarButton(() => downloadFromBar(bar));
      if (control.parentElement !== bar) {
        control.parentElement.parentElement.insertBefore(
          btn, control.parentElement
        );
      } else {
        bar.insertBefore(btn, control);
      }
    });
  }

  const gridButtons = new Map();

  // A static link need not be the button's containing block. Measure both
  // rectangles instead of changing the layout of Instagram's own overlays.
  function alignGridButtons() {
    const updates = [];
    for (const [host, { btn }] of gridButtons) {
      const tile = host.getBoundingClientRect();
      const box = btn.getBoundingClientRect();
      if (!tile.width || !tile.height || !box.width || !box.height) continue;
      const dx = tile.left + tile.width / 2 - box.left - box.width / 2;
      const dy = tile.top + tile.height * 0.75 - box.top - box.height / 2;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      // Convert viewport deltas back to CSS pixels under scaled ancestors.
      updates.push([btn, parseFloat(btn.style.left) + dx * 44 / box.width,
        parseFloat(btn.style.top) + dy * 44 / box.height]);
    }
    for (const [btn, x, y] of updates) {
      btn.style.setProperty("left", x + "px", "important");
      btn.style.setProperty("top", y + "px", "important");
    }
  }

  const gridResize = IS_IG && typeof ResizeObserver !== "undefined"
    ? new ResizeObserver(alignGridButtons) : null;
  if (IS_IG) globalThis.addEventListener?.("resize", alignGridButtons);
  const COVER = 'img, video, [style*="background-image"], [style*="background: url"]';

  function onReelsGrid() {
    return /^\/[\w.]+\/reels\/?$/.test(location.pathname);
  }

  // Some Reels covers are CSS backgrounds with no anchor. Only use identifiers
  // from that card. Never fall back to the first reel elsewhere on the page.
  function reelCoverId(card, cover) {
    const ids = new Set();
    for (const el of [card, cover]) {
      const raw = el?.dataset.mediaId;
      if (raw != null) ids.add(raw.match(/^(\d{1,32})(?:_\d+)?$/)?.[1]);
      const code = el?.dataset.shortcode;
      if (code != null) ids.add(shortcodeToMediaId(code));
    }
    const cached = cover && coverCacheId(cover);
    if (cached) ids.add(cached);
    return ids.size === 1 ? [...ids][0] : null;
  }

  function coverCacheId(cover) {
    const src = cover.currentSrc || cover.src || cover.poster ||
      getComputedStyle(cover).backgroundImage.match(/url\(["']?([^"')]+)/)?.[1];
    if (!src) return null;
    try {
      const url = new URL(src, location.href);
      if (url.protocol !== "https:" || url.port || url.username || url.password) return null;
      if (!url.hostname.endsWith(".cdninstagram.com") && !url.hostname.endsWith(".fbcdn.net")) return null;
      const key = url.searchParams.get("ig_cache_key")?.split(".")[0];
      if (!key || key.length > 64) return null;
      const id = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
      return /^\d{1,32}$/.test(id) ? id : null;
    } catch { return null; }
  }

  function downloadGridCard(card) {
    if (!card.isConnected) return noIgTarget();
    const post = igPost(card.getAttribute("href"));
    if (post) return downloadInstagram({ ...post, reel: post.reel || onReelsGrid() });
    if (!onReelsGrid() || card.hasAttribute("href")) return noIgTarget();
    const cover = card.matches(COVER) ? card : card.querySelector(COVER);
    return downloadInstagram({ id: reelCoverId(card, cover), reel: true });
  }

  function decorateInstagramGrid() {
    const reels = onReelsGrid();
    const cards = new Map();
    const centers = new Set();
    function largeEnough(el) {
      const r = el.getBoundingClientRect();
      return r.width >= 90 && r.height >= 90;
    }
    function addCard(card, cover) {
      if (card.closest(IG_NAV) || card.closest('[role="dialog"]')) return;
      // An anchor may use display:contents or simply overlay its sibling cover.
      let host = card;
      if (!largeEnough(host)) {
        host = cover?.parentElement;
        if (!host || !largeEnough(host)) host = card.parentElement;
        if (!host || !largeEnough(host) || host.querySelectorAll(IG_LINKS).length > 1) return;
      }
      // Transparent links sometimes overlay a separate thumbnail. The link
      // gets first choice, and a second cover at the same center adds nothing.
      const box = host.getBoundingClientRect();
      const center = Math.round(box.left + box.width / 2) + "," + Math.round(box.top + box.height / 2);
      if (centers.has(center)) return;
      centers.add(center);
      cards.set(host, card);
    }
    document.querySelectorAll(IG_LINKS).forEach(link => {
      const post = igPost(link.getAttribute("href"));
      if (!post) return;
      const cover = link.querySelector(COVER);
      if (cover || reels) addCard(link, cover);
    });
    if (reels) {
      document.querySelectorAll(':is(main, [role="main"]) :is(' + COVER + ', [data-media-id])').forEach(cover => {
        if (!largeEnough(cover) || cover.closest('a[href], header, nav, [role="dialog"]')) return;
        const card = cover.closest('[role="link"], [role="button"], [data-media-id], [data-shortcode]') ||
          (cover.matches("img, video") ? cover.parentElement : cover);
        if (!card || card.querySelector(IG_LINKS) || card.querySelectorAll("img").length > 1) return;
        const r = cover.getBoundingClientRect();
        if (r.height < r.width * 1.1) return;
        addCard(card, cover);
      });
    }
    // Reconcile on tab changes and virtualized grid updates. Keep the button
    // while the same node is reused, and read its current link at click time.
    for (const [host, entry] of gridButtons) {
      if (cards.get(host) !== entry.card || entry.btn.parentElement !== host) {
        gridResize?.unobserve(host);
        entry.btn.remove();
        gridButtons.delete(host);
      }
    }
    for (const [host, card] of cards) {
      if (gridButtons.has(host)) continue;
      const btn = makeOverlayButton(() => downloadGridCard(card));
      btn.classList.add("igms-grid-btn");
      btn.setAttribute("aria-label", "下载这条内容");
      btn.style.cssText += "position:absolute!important;inset:0 auto auto 0!important;" +
        "width:44px!important;height:44px!important;box-sizing:border-box!important;" +
        "transform:none!important;transition:none!important;";
      host.appendChild(btn);
      gridButtons.set(host, { btn, card });
      gridResize?.observe(host);
    }
    alignGridButtons();
  }

  function decorateMedia() {
    decorateBySaveAnchor();
    // Action-bar download button next to Save, wherever the bar is.
    findActionBars().forEach(({ bar, buttons }) => {
      bar.dataset.igmsBar = "1";
      const btn = makeBarButton(() => downloadFromBar(bar));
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

    decorateInstagramGrid();
    decorateFloating();
  }

  // The keyboard shortcut and the floating button share the same selection rules.
  function decorateFloating() {
    if (document.querySelector(".igms-floating-btn")) return;
    const btn = makeOverlayButton(IS_IG ? downloadCurrentInstagram : downloadGeneric);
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
    const btn = makeOverlayButton(() => downloadInstagram({ id: storyIdFromPath() }));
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
      downloadCurrentInstagram();
    }
  });

  console.log("[IG Media Saver] loaded");
})();
