// Offline tests. No network, user account, installed extension or real downloads.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = file => fs.readFileSync(path.join(__dirname, "..", file));
const manifest = JSON.parse(read("manifest.json"));
const ig = "https://www.instagram.com";
const vk = "https://vkvideo.ru";
const sender = { id: "local", frameId: 0, tab: { id: 2 }, origin: ig, url: ig + "/p/AB/" };
const photo = { url: "https://scontent.cdninstagram.com/photo.jpg?size=1&x=2", filename: "ig_a.b_AB_1.jpg" };
const clip = { url: "https://vkvd123.okcdn.ru/?video=1", filename: "vk_2026-01-02-03-04-05.mp4" };
const from = origin => ({ ...sender, origin, url: origin + "/" });

function worker() {
  const saved = [], sent = [];
  let listen, command;
  const chrome = {
    runtime: { id: sender.id, onMessage: { addListener: fn => { listen = fn; } } },
    downloads: { download: async options => saved.push(options) },
    tabs: {
      query: (_, callback) => callback([{ id: 2 }]),
      sendMessage: (id, msg, options, done) => { sent.push([id, msg.type, options.frameId]); done(); },
    },
    commands: { onCommand: { addListener: fn => { command = fn; } } },
  };
  vm.runInNewContext(read("background.js").toString(), { URL, chrome });
  const request = (items, source = sender) =>
    new Promise(resolve => listen({ type: "igms-download", items }, source, resolve));
  return { request, saved, sent, command, chrome };
}

test("MV3 only injects packaged scripts into the four expected sites", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ["downloads"]);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.externally_connectable, undefined);
  assert.equal(manifest.background.service_worker, "background.js");
  assert.equal(manifest.content_scripts.length, 1);
  const [script] = manifest.content_scripts;
  assert.deepEqual(script.matches, [ig, "https://vk.com", "https://vk.ru", vk].map(url => url + "/*"));
  assert.deepEqual(script.js, ["content.js"]);
  for (const [size, file] of Object.entries(manifest.icons)) {
    const png = read(file);
    assert.equal(png.readUInt32BE(16), Number(size));
    assert.equal(png.readUInt32BE(20), Number(size));
  }
});

test("messages require our top-level content script and a matching HTTPS origin", async () => {
  const { request, saved } = worker();
  for (const change of [{ id: "other" }, { tab: undefined }, { frameId: 1 },
    { origin: vk }, { url: undefined }, from("https://example.invalid"), from("http://www.instagram.com")]) {
    assert.equal((await request([photo], { ...sender, ...change })).error, "invalid");
  }
  assert.equal(saved.length, 0);
});

test("platform-specific HTTPS media sources preserve signed queries", async () => {
  const { request, saved } = worker();
  const video = { url: "https://video.xx.fbcdn.net/movie.mp4", filename: "ig_media_1.mp4" };
  assert.equal((await request([photo, video])).started, 2);
  assert.equal(saved[0].url, photo.url);
  for (const origin of [vk, "https://vk.ru", "https://vk.com"]) {
    assert.equal((await request([clip], from(origin))).started, 1);
    assert.equal((await request([{ ...clip, url: "https://cs1.vkuservideo.net/v.mp4" }], from(origin))).started, 1);
  }
  assert.equal(saved.length, 8);
});

test("invalid sources reject the entire batch before starting downloads", async () => {
  const { request, saved } = worker();
  for (const url of [null, 5, "invalid", "http://s.cdninstagram.com/v", "https://example.invalid",
    "https://s.fbcdn.net.invalid/", "https://otherfbcdn.net/", "https://s.fbcdn.net:8443/",
    "https://name@s.fbcdn.net/v", clip.url]) {
    assert.equal((await request([photo, { ...photo, url }])).error, "source");
  }
  assert.equal((await request([photo], from(vk))).error, "source");
  assert.equal((await request([{ ...clip, url: "https://other.okcdn.ru/" }], from(vk))).error, "source");
  assert.equal(saved.length, 0);
});

test("media URLs have an explicit HTTPS authority and valid host labels", async () => {
  const { request, saved } = worker();
  for (const url of ["https://a..fbcdn.net/x", "https://-a.fbcdn.net/x",
    "https://a.fbcdn.net/\nx", "https:///a.fbcdn.net/x", "https://a.fbcdn.net\\foo"]) {
    assert.equal((await request([photo, { ...photo, url }])).error, "source");
  }
  assert.equal(saved.length, 0);
});

test("only flat platform media names are allowed", async () => {
  const { request, saved } = worker();
  for (const filename of [undefined, 1, "ig_sub/dir_1.jpg", "ig_sub\\dir_1.jpg", "ig_a..b_1.jpg",
    "ig_media_1.txt", "ig_media_1.mp4\n", "ig_" + "a".repeat(181) + "_1.jpg", clip.filename]) {
    assert.equal((await request([photo, { ...photo, filename }])).error, "filename");
  }
  assert.equal(saved.length, 0);
});

test("malformed and oversized batches fail closed, 20 files are accepted", async () => {
  const { request, saved } = worker();
  for (const items of [[], null, {}, [null], [photo, {}]]) assert.ok((await request(items)).error);
  const items = Array.from({ length: 20 }, (_, i) => ({ ...photo, filename: "ig_media_" + (i+1) + ".jpg" }));
  assert.equal((await request([...items, photo])).error, "limit");
  assert.equal(saved.length, 0);
  assert.equal((await request(items)).started, 20);
  assert.equal(saved.length, 20);
});

test("start errors are counted without returning raw errors", async () => {
  const { request, chrome } = worker();
  chrome.downloads.download = async item => {
    if (item.filename === photo.filename) throw new Error("private diagnostic");
    return 42;
  };
  const reply = await request([photo, { ...photo, filename: "ig_media_2.jpg" }]);
  assert.deepEqual({ ...reply }, { started: 1 });
});

test("shortcut needs only a tab ID and targets the top frame", () => {
  const { command, sent } = worker();
  command("other");
  command("download-current");
  assert.deepEqual(sent, [[2, "igms-download-current", 0]]);
});

function page(href, media = [photo], gridHref, response) {
  const location = new URL(href);
  const elements = [], requests = [], { request, saved } = worker();
  const element = () => ({
    style: {}, dataset: {}, classList: { add() {} },
    addEventListener(type, fn) { this[type] = fn; },
    appendChild(child) { elements.push(child); },
    querySelector: () => null, querySelectorAll: () => [],
  });
  const grid = { ...element(), href: gridHref, querySelector: () => ({}),
    getBoundingClientRect: () => ({ width: 200, height: 200 }) };
  const document = {
    createElement: element, body: element(), querySelector: () => null,
    querySelectorAll: s => gridHref && s.startsWith('a[href*="/clip"]') ? [grid] : [],
  };
  let listen;
  const runtime = {
    id: sender.id, onMessage: { addListener: fn => { listen = fn; } },
    sendMessage: (msg, reply) => request(msg.items, from(location.origin)).then(reply),
  };
  const fetch = async (url, options) => {
    requests.push({ url, options });
    const carousel_media = media.map(({ url }) => ({ image_versions2: { candidates: [{ url }] } }));
    const identity = location.pathname.startsWith("/stories/") ? { pk: "123" } : { code: "AB" };
    return { ok: response !== null, json: async () => response ?? { items: [{ ...identity, carousel_media }] },
      text: async () => JSON.stringify({ owner_id: -1, id: 2, files: { mp4_720: clip.url } }) };
  };
  vm.runInNewContext(read("content.js").toString(), {
    document, location, chrome: { runtime }, fetch, URL, URLSearchParams, innerWidth: 1024, innerHeight: 800,
    MutationObserver: class { observe() {} }, setTimeout() {}, setInterval() {}, getComputedStyle: () => ({}),
  });
  const click = isTrusted => elements.findLast(el => el.click).click({ isTrusted, preventDefault() {}, stopPropagation() {} });
  const shortcut = source => listen({ type: "igms-download-current" }, source);
  return { click, shortcut, requests, saved, elements, document };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

test("Instagram Story button rejects simulated clicks and uses same-origin API", async () => {
  const p = page(ig + "/stories/sample/123/");
  p.click(false);
  assert.equal(p.requests.length, 0);
  p.click(true);
  await settle();
  assert.equal(p.requests[0].options.mode, "same-origin");
  assert.equal(p.requests[0].options.redirect, "error");
  assert.equal(p.saved.length, 1);
});

test("shortcut only acts on Instagram from the extension worker", async () => {
  const p = page(sender.url);
  p.shortcut(sender);
  p.shortcut({ id: "other" });
  assert.equal(p.requests.length, 0);
  p.shortcut({ id: sender.id });
  await settle();
  assert.equal(p.saved.length, 1);
  const v = page(vk);
  v.shortcut({ id: sender.id });
  assert.equal(v.requests.length, 0);
});

test("a Story path inside a query or fragment cannot override the selected post", async () => {
  for (const suffix of ["?ref=/stories/sample/123/", "#/stories/sample/456/"]) {
    const p = page(sender.url + suffix);
    p.shortcut({ id: sender.id });
    await settle();
    assert.equal(p.requests[0].url, ig + "/api/v1/media/1/info/");
    assert.equal(p.saved.length, 1);
  }
});

test("a different returned shortcode stops the download including DOM fallback", async () => {
  const p = page(ig + "/p/AC/");
  p.document.body.querySelectorAll = tag => tag === "img" ? [{ src: photo.url }] : [];
  p.shortcut({ id: sender.id });
  await settle();
  assert.equal(p.requests.length, 1);
  assert.equal(p.saved.length, 0);
  assert.match(p.elements.at(-1).textContent, /编号不一致/);
});

test("blocked Instagram batches show a warning and never retry", async () => {
  for (const [media, expected] of [[Array(21).fill(photo), /Maximum 20/], [[photo, clip], /Unsupported/]]) {
    const p = page(sender.url, media);
    p.shortcut({ id: sender.id });
    await settle();
    assert.equal(p.saved.length, 0);
    assert.match(p.elements.at(-1).textContent, expected);
  }
});

test("Instagram shortcut and floating button never download the whole page", async () => {
  for (const count of [2, 21]) {
    const p = page(ig + "/");
    const images = Array.from({ length: count }, (_, n) => ({ src: photo.url + "&index=" + n }));
    p.document.body.querySelectorAll = tag => tag === "img" ? images : [];
    p.shortcut({ id: sender.id });
    p.click(true);
    await settle();
    assert.equal(p.requests.length, 0);
    assert.equal(p.saved.length, 0);
    assert.match(p.elements.at(-1).textContent, /无法确认/);
  }
});

test("feed requires a single visible post with one distinct link target", async () => {
  const article = (...links) => ({
    getBoundingClientRect: () => ({ width: 320, height: 300, left: 0, right: 320, top: 0, bottom: 300 }),
    querySelector: () => ({}), querySelectorAll: () => links.map(href => ({ getAttribute: () => href })),
  });
  const a = article("/p/AB/", "/p/AB/?ref=share");
  for (const articles of [[a, article("/p/AC/")], [article("/p/AB/", "/p/AC/")], [article()], [a]]) {
    const p = page(ig + "/");
    p.document.querySelectorAll = tag => tag === "article" ? articles : [];
    p.click(true);
    await settle();
    const allowed = articles.length === 1 && articles[0] === a;
    assert.equal(p.requests.length, Number(allowed));
    assert.equal(p.saved.length, Number(allowed));
  }
});

test("missing Story ID or failed metadata never falls back to page images", async () => {
  for (const path of ["/stories/sample/", "/stories/sample/123/", "/p/AB/"]) {
    const p = page(ig + path, [], undefined, null);
    p.document.body.querySelectorAll = () => [{ src: photo.url }];
    p.click(true);
    await settle();
    assert.equal(p.requests.length, Number(path !== "/stories/sample/"));
    assert.equal(p.saved.length, 0);
    assert.match(p.elements.at(-1).textContent, /无法/);
  }
});

test("unidentified, conflicting or multiple API results cannot authorize downloads", async () => {
  const media = { image_versions2: { candidates: [{ url: photo.url }] } };
  for (const items of [[], [media], [{ ...media, pk: "1", id: "2_30" }],
      [{ ...media, pk: "1", code: "AC" }], [{ ...media, pk: "1" }, { ...media, pk: "2" }]]) {
    const p = page(sender.url, [], undefined, { items });
    p.shortcut({ id: sender.id });
    await settle();
    assert.equal(p.saved.length, 0);
    assert.match(p.elements.at(-1).textContent, /无法确认/);
  }
});

test("one identified carousel can still save all 20 files", async () => {
  const p = page(sender.url, Array(20).fill(photo));
  p.click(true);
  await settle();
  assert.equal(p.requests.length, 1);
  assert.equal(p.saved.length, 20);
});

test("VK grid only requests supported video pages without redirects", async () => {
  for (const href of ["https://example.invalid/video1_2", vk + "/other/video1_2", vk + "/clip-1_2"]) {
    const p = page(vk, [], href);
    p.click(true);
    await settle();
    const allowed = href === vk + "/clip-1_2";
    assert.equal(p.requests.length, Number(allowed));
    assert.equal(p.saved.length, Number(allowed));
    if (allowed) assert.equal(p.requests[0].options.redirect, "error");
  }
});
