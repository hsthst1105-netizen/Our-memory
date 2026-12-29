/* Our Memory — a couple photo studio app
 * Local mode: photos and videos are stored in this device's IndexedDB; settings in localStorage.
 * Shared mode (cloud.js + Firebase): both phones see the same photos, edits and settings live.
 * If media/manifest.json exists, its files are imported once on first launch (local mode).
 */
(() => {
  "use strict";

  // ---------- constants ----------
  const STUDIOS = ["emma", "hong", "together"];
  const PEOPLE = ["emma", "hong"];
  const FRAMES = [
    { id: "polaroid", label: "Polaroid" },
    { id: "heart", label: "Lovely 💗" },
    { id: "film", label: "Film 🎞" },
    { id: "round", label: "Rounded" },
    { id: "none", label: "None" },
  ];
  const FILTERS = [
    { id: "none", label: "Original", css: "none" },
    { id: "warm", label: "Warm", css: "sepia(.22) saturate(1.25) brightness(1.03)" },
    { id: "pink", label: "Rosy", css: "saturate(1.3) hue-rotate(-12deg) brightness(1.06)" },
    { id: "vintage", label: "Vintage", css: "sepia(.5) contrast(.9) brightness(1.06)" },
    { id: "clear", label: "Vivid", css: "contrast(1.15) saturate(1.2)" },
    { id: "cool", label: "Cool", css: "hue-rotate(12deg) saturate(.9) brightness(1.05)" },
    { id: "mono", label: "B&W", css: "grayscale(1) contrast(1.05)" },
  ];
  const STICKERS = ["💗", "💕", "💖", "😘", "🥰", "😍", "✨", "⭐", "🌸", "🌷", "🎀", "🧸", "🍓", "🍰", "☕", "🎈", "👑", "💍", "🐰", "🐻", "🌙", "☁️", "🦋", "💌", "📸", "LOVE", "XOXO"];
  const THEMES = [
    { id: "pink", color: "#ff8fab" },
    { id: "peach", color: "#ffab76" },
    { id: "lavender", color: "#b8a1ff" },
    { id: "mint", color: "#7fd8be" },
    { id: "sky", color: "#8ec5ff" },
    { id: "burgundy", color: "#800020" },
  ];

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];

  // ---------- settings ----------
  const DEFAULT_SETTINGS = {
    studioName: { emma: "Emma's Studio", hong: "Hong's Studio", together: "Together" },
    personName: { emma: "Emma", hong: "Hong" },
    avatar: { emma: null, hong: null },
    avatarRot: { emma: 0, hong: 0 }, // extra turn for the profile circle only
    startDate: "",
    theme: "pink",
  };
  function loadSettings() {
    try {
      const raw = localStorage.getItem("om_settings");
      if (!raw) return structuredClone(DEFAULT_SETTINGS);
      const s = JSON.parse(raw);
      return {
        ...DEFAULT_SETTINGS,
        ...s,
        studioName: { ...DEFAULT_SETTINGS.studioName, ...(s.studioName || {}) },
        personName: { ...DEFAULT_SETTINGS.personName, ...(s.personName || {}) },
        avatar: { ...DEFAULT_SETTINGS.avatar, ...(s.avatar || {}) },
        avatarRot: { ...DEFAULT_SETTINGS.avatarRot, ...(s.avatarRot || {}) },
      };
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }
  function saveSettings() {
    try { localStorage.setItem("om_settings", JSON.stringify(settings)); } catch {}
    if (mode === "cloud") cloud.saveSettings(settings).catch((e) => { console.error(e); toast("Couldn't sync settings 😢"); });
  }
  let settings = loadSettings();

  // ---------- IndexedDB ----------
  let dbp;
  function db() {
    if (!dbp) {
      dbp = new Promise((resolve, reject) => {
        const req = indexedDB.open("our-memory", 1);
        req.onupgradeneeded = () => {
          const d = req.result;
          d.createObjectStore("items", { keyPath: "id" });
          d.createObjectStore("kv");
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    return dbp;
  }
  async function tx(store, mode, fn) {
    const d = await db();
    return new Promise((resolve, reject) => {
      const t = d.transaction(store, mode);
      const r = fn(t.objectStore(store));
      t.oncomplete = () => resolve(r && "result" in r ? r.result : undefined);
      t.onerror = () => reject(t.error);
    });
  }
  const idb = {
    all: () => tx("items", "readonly", (s) => s.getAll()),
    put: (item) => tx("items", "readwrite", (s) => s.put(item)),
    del: (id) => tx("items", "readwrite", (s) => s.delete(id)),
    get: (id) => tx("items", "readonly", (s) => s.get(id)),
    getKV: (k) => tx("kv", "readonly", (s) => s.get(k)),
    setKV: (k, v) => tx("kv", "readwrite", (s) => s.put(v, k)),
  };

  // ---------- state ----------
  let items = [];
  let stories = []; // 24-hour stories, kept apart from the studios
  const DAY = 24 * 3600 * 1000;
  const isStory = (i) => i && i.kind === "story";
  let current = "emma";
  let show = "all";
  let sortBy = "new"; // "new" | "old" | "liked"
  try { const v = localStorage.getItem("om_sort"); if (["new", "old", "liked"].includes(v)) sortBy = v; } catch {}
  let mode = "local"; // "local" | "cloud"
  let cloud = null; // cloud.js module once loaded
  const blobCache = new Map(); // id -> Blob for files this phone already has
  const pending = new Map(); // id -> item still uploading
  const urls = new Map();
  const urlFor = (it) => {
    if (urls.has(it.id)) return urls.get(it.id);
    const b = it.blob || blobCache.get(it.id);
    if (b) { urls.set(it.id, URL.createObjectURL(b)); return urls.get(it.id); }
    return it.url || "";
  };
  // Small preview for the grid, profile circles and while the original loads.
  const thumbFor = (it) => {
    const key = it.id + "#t";
    if (urls.has(key)) return urls.get(key);
    if (it.thumbBlob) { urls.set(key, URL.createObjectURL(it.thumbBlob)); return urls.get(key); }
    return it.thumbUrl || "";
  };
  const rotOf = (it) => ((it.rot || 0) % 360 + 360) % 360;
  // Turn a grid/circle picture by the memory's rotation (90/270 swap the picture's sides).
  function applyRot(el, it) {
    const r = rotOf(it);
    el.style.rotate = r ? r + "deg" : "";
    el.classList.toggle("side", r === 90 || r === 270);
  }
  const sortItems = () => items.sort((a, b) => b.createdAt - a.createdAt);
  // how far a profile circle is turned: the photo's own turn + the circle's extra turn
  const avatarTurn = (s, pick) => ((rotOf(pick) + ((settings.avatarRot && settings.avatarRot[s]) || 0)) % 360 + 360) % 360;

  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
  // A story video is stored as filmed. Its "look" (mirror, filter, drawings, text, stickers)
  // is kept next to it and drawn on top whenever the video is shown.
  const looks = new Map();
  function lookOf(it) {
    if (!it || !it.look) return null;
    if (!looks.has(it.look)) {
      let l = null;
      try { l = { mirror: false, filter: "none", items: [], strokes: [], loops: 1, dur: 0, ...JSON.parse(it.look) }; } catch {}
      looks.set(it.look, l);
    }
    return looks.get(it.look);
  }
  function lookLayer(look) {
    const c = document.createElement("canvas");
    c.className = "look"; c.width = 720; c.height = 1280;
    const draw = () => { const x = c.getContext("2d"); x.clearRect(0, 0, 720, 1280); drawOverlays(x, 720, 1280, look); };
    draw();
    document.fonts.load('700 40px "Quicksand"').then(draw).catch(() => {});
    return c;
  }
  async function lookThumb(blob, look) {
    const bmp = await createImageBitmap(blob), W = 360, H = 640;
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const x = c.getContext("2d");
    try { await document.fonts.load('700 40px "Quicksand"'); } catch {}
    x.save();
    x.filter = filterCss(look.filter);
    if (look.mirror) { x.translate(W, 0); x.scale(-1, 1); }
    drawCover(x, bmp, bmp.width, bmp.height, W, H);
    x.restore();
    bmp.close();
    drawOverlays(x, W, H, look);
    return new Promise((r) => c.toBlob(r, "image/jpeg", 0.85));
  }

  // Make a ~640px JPEG preview from a photo, or from a frame of a video.
  // Videos often start black (fade-in, or the phone hasn't drawn a frame yet), so we try a few
  // moments and keep the first one that isn't dark.
  const THUMB_V = 2;
  const brightness = (c) => {
    const k = document.createElement("canvas"); k.width = 16; k.height = 16;
    const g = k.getContext("2d", { willReadFrequently: true }); g.drawImage(c, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data; let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11;
    return sum / 256;
  };
  // src: a video file, or a web address of one (read straight from the cloud, only the parts needed)
  async function videoFrame(src, max) {
    const v = document.createElement("video");
    const isUrl = typeof src === "string";
    const u = isUrl ? src : URL.createObjectURL(src);
    if (isUrl) v.crossOrigin = "anonymous";
    v.muted = true; v.defaultMuted = true; v.playsInline = true; v.setAttribute("playsinline", ""); v.setAttribute("muted", "");
    v.preload = "auto";
    // some phones only decode frames for a video that is on the page
    v.style.cssText = "position:fixed;left:-9999px;top:0;width:2px;height:2px;opacity:0;pointer-events:none";
    document.body.appendChild(v);
    v.src = u;
    const nextFrame = () => v.requestVideoFrameCallback
      ? withTimeout(new Promise((res) => v.requestVideoFrameCallback(res)), 500).catch(() => {})
      : new Promise((r) => setTimeout(r, 150));
    try {
      await withTimeout(new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error("video can't be read")); if (v.readyState >= 2) res(); }), 20000);
      const w = v.videoWidth, h = v.videoHeight;
      if (!w || !h) return null;
      const k = Math.min(1, max / Math.max(w, h));
      const c = document.createElement("canvas");
      c.width = Math.round(w * k); c.height = Math.round(h * k);
      const g = c.getContext("2d");
      let best = null, bestB = -1;
      const grab = async () => {
        g.drawImage(v, 0, 0, c.width, c.height);
        const b = brightness(c); // throws if the cloud didn't allow reading the picture
        if (b > bestB + 1) { bestB = b; best = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.8)); }
        return b > 28;
      };
      // 1) play it for a moment and catch a bright frame while it plays (the most reliable on iPhone)
      let played = false;
      try { await withTimeout(v.play(), 4000); played = true; } catch {}
      if (played) {
        const until = Date.now() + 3500;
        while (Date.now() < until && !v.ended) { await nextFrame(); if (v.currentTime > 0.15 && await grab()) break; }
        v.pause();
      }
      // 2) jump to a few moments through the video
      if (bestB <= 28) {
        const d = isFinite(v.duration) && v.duration > 0 ? v.duration : 1;
        const times = [...new Set([0.5, 1.5, d * 0.25, d * 0.5, d * 0.75].map((t) => Math.max(0, Math.min(d - 0.05, t))).map((t) => Math.round(t * 100) / 100))];
        for (const t of times) {
          try {
            if (Math.abs(v.currentTime - t) > 0.04) {
              v.currentTime = t;
              await withTimeout(new Promise((res) => (v.onseeked = res)), 8000);
            }
            await nextFrame();
          } catch { continue; }
          if (await grab()) break;
        }
      }
      // a frame that is still pure black means the phone couldn't draw this video: try again another time
      return bestB < 6 ? null : best;
    } finally {
      if (!isUrl) URL.revokeObjectURL(u);
      v.removeAttribute("src"); v.load(); v.remove();
    }
  }
  async function makeThumb(blob, max = 640, isVideo = false, look = null) {
    try {
      if (look) { const t = await videoFrame(blob, 960); return t && (await lookThumb(t, look)); }
      if (isVideo || (blob.type || "").startsWith("video")) return await videoFrame(blob, max);
      const src = await createImageBitmap(blob);
      try {
        const w = src.width, h = src.height;
        if (!w || !h) return null;
        const k = Math.min(1, max / Math.max(w, h));
        const c = document.createElement("canvas");
        c.width = Math.round(w * k);
        c.height = Math.round(h * k);
        c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
        return await new Promise((r) => c.toBlob(r, "image/jpeg", 0.8));
      } finally { src.close(); }
    } catch (e) {
      console.warn("no preview", e);
      return null;
    }
  }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  function newItem(studio, blob, extra = {}) {
    return {
      id: uid(),
      studio,
      type: blob.type.startsWith("video") ? "video" : "image",
      blob,
      createdAt: Date.now(),
      caption: "",
      frame: "polaroid",
      filter: "none",
      stickers: [],
      fav: false,
      ...extra,
    };
  }

  // First launch: import files listed in media/manifest.json
  async function seedOnce() {
    try {
      if (await idb.getKV("seeded")) return;
      const res = await fetch("media/manifest.json", { cache: "no-store" });
      if (!res.ok) { await idb.setKV("seeded", true); return; }
      const manifest = await res.json();
      let t = Date.now();
      for (const studio of STUDIOS) {
        for (const name of manifest[studio] || []) {
          const r = await fetch("media/" + encodeURIComponent(name));
          if (!r.ok) continue;
          const blob = await r.blob();
          await idb.put(newItem(studio, blob, { createdAt: t-- }));
        }
      }
      await idb.setKV("seeded", true);
    } catch (e) {
      console.warn("seed skipped", e);
    }
  }

  // ---------- render ----------
  function applyTheme() {
    document.documentElement.dataset.theme = settings.theme;
    const c = THEMES.find((t) => t.id === settings.theme)?.color || "#ff8fab";
    document.querySelector('meta[name="theme-color"]').setAttribute("content", c);
  }

  function renderHeader() {
    for (const s of STUDIOS) {
      $("#tab-" + s).textContent = settings.studioName[s];
      $("#count-" + s).textContent = items.filter((i) => i.studio === s).length;
    }
    for (const s of PEOPLE) {
      $("#pname-" + s).textContent = settings.personName[s];
      const av = $("#avatar-" + s);
      const pick =
        items.find((i) => i.id === settings.avatar[s]) ||
        items.find((i) => i.studio === s && i.type === "image");
      if (pick && pick.type === "image") {
        av.style.backgroundImage = `url("${thumbFor(pick) || urlFor(pick)}")`;
        av.style.rotate = avatarTurn(s, pick) ? avatarTurn(s, pick) + "deg" : "";
        av.textContent = "";
      } else {
        av.style.backgroundImage = "";
        av.style.rotate = "";
        av.textContent = s === "emma" ? "👩🏻" : "👨🏻";
      }
    }
    renderRings();
    renderTotals();
    $("#studioTitle").textContent = settings.studioName[current];
    $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.studio === current));

    const since = $("#since");
    if (settings.startDate) {
      const start = new Date(settings.startDate + "T00:00:00");
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const days = Math.floor((today - start) / 86400000) + 1;
      $("#dday").textContent = days > 0 ? `D+${days}` : `D${days - 1}`;
      const when = start.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
      since.textContent = `Together since ${when} 💕`;
    } else {
      $("#dday").textContent = "D+?";
      since.innerHTML = '<button id="setStartLink">Set the day it all began 💕</button>';
      $("#setStartLink").onclick = openSettings;
    }
  }

  // Totals for all studios (header) and for the open studio (filter buttons).
  function renderTotals() {
    const all = items.filter((i) => !i.pending);
    const ph = all.filter((i) => i.type === "image").length, vi = all.length - ph;
    $("#totals").innerHTML = `<span>💞 <b>${all.length}</b> memories</span><span>📷 <b>${ph}</b> ${ph === 1 ? "photo" : "photos"}</span><span>🎬 <b>${vi}</b> ${vi === 1 ? "video" : "videos"}</span>`;
    const here = all.filter((i) => i.studio === current);
    const hp = here.filter((i) => i.type === "image").length;
    $("#cnt-all").textContent = here.length;
    $("#cnt-image").textContent = hp;
    $("#cnt-video").textContent = here.length - hp;
  }

  function filterCss(id) { return FILTERS.find((f) => f.id === id)?.css || "none"; }

  // Tiles are kept and reused between renders, so a like or a change from the
  // other phone only touches the tiles that changed (no reload, no flicker).
  const tileCache = new Map(); // id -> { sig, el }
  const tileSig = (it) => JSON.stringify([thumbFor(it) || urlFor(it), it.type, it.filter, it.stickers, it.caption, it.createdAt, !!it.pending, rotOf(it), !!it._pending]);

  const HEART = '<svg viewBox="0 0 24 24" class="hrt"><path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 8 3.4 4.5 7 4.5c2.1 0 3.6 1.2 5 3 1.4-1.8 2.9-3 5-3 3.6 0 5.6 3.5 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z"/></svg>';
  function setLike(el, fav) {
    const like = el.querySelector(".like");
    if (!like) return;
    if (like.classList.contains("on") === !!fav) return;
    like.classList.remove("quiet");
    like.classList.toggle("on", !!fav);
    like.setAttribute("aria-label", fav ? "Unlike" : "Like");
  }

  // Videos without a preview only start loading when they come near the screen.
  const nearObs = "IntersectionObserver" in window ? new IntersectionObserver((es) => {
    for (const e of es) if (e.isIntersecting) { nearObs.unobserve(e.target); e.target.src = e.target.dataset.src; }
  }, { rootMargin: "200px" }) : null;
  function loadWhenNear(v, src) {
    if (!nearObs) { v.src = src; return; }
    v.dataset.src = src;
    nearObs.observe(v);
  }

  function makeTile(it) {
    const tile = document.createElement("button");
    tile.className = "tile" + (it.pending ? " pending" : "");
    tile.dataset.id = it.id;
    tile.addEventListener("animationend", (e) => { if (e.target === tile) tile.classList.add("shown"); });
    tile.innerHTML = `<span class="tape"></span><div class="thumb"></div><span class="tcap"></span>`;
    const thumb = tile.querySelector(".thumb");
    let m;
    const prev = thumbFor(it);
    if (it.type === "video") {
      const b = document.createElement("span"); b.className = "badge"; b.textContent = "▶ Video";
      thumb.appendChild(b);
    }
    if (prev) {
      m = document.createElement("img");
      m.loading = "lazy"; m.decoding = "async"; m.alt = it.caption || "Memory photo";
      m.onload = m.onerror = () => m.classList.add("ld");
      m.src = prev;
    } else if (it.type === "video") {
      m = document.createElement("video");
      m.onloadeddata = m.onerror = () => m.classList.add("ld");
      m.muted = true; m.playsInline = true; m.preload = "metadata";
      loadWhenNear(m, urlFor(it) + "#t=0.5");
      tile.addEventListener("mouseenter", () => m.play().catch(() => {}));
      tile.addEventListener("mouseleave", () => m.pause());
    } else {
      m = document.createElement("img");
      m.loading = "lazy"; m.decoding = "async"; m.alt = it.caption || "Memory photo";
      m.onload = m.onerror = () => m.classList.add("ld");
      m.src = urlFor(it);
    }
    m.style.filter = filterCss(it.filter);
    applyRot(m, it);
    thumb.prepend(m);
    if (it.stickers.length) {
      const layer = document.createElement("div");
      layer.className = "mini-stickers";
      for (const s of it.stickers) {
        const sp = document.createElement("span");
        sp.textContent = s.e;
        Object.assign(sp.style, { left: s.x * 100 + "%", top: s.y * 100 + "%", rotate: (s.r || 0) + "deg", fontSize: `calc(${s.s} * 100cqw)` });
        layer.appendChild(sp);
      }
      thumb.style.containerType = "inline-size";
      thumb.appendChild(layer);
    }
    if (!it.pending) {
      const like = document.createElement("span");
      like.className = "like";
      like.setAttribute("role", "button");
      like.innerHTML = HEART;
      like.setAttribute("aria-label", "Like");
      like.onclick = (e) => { e.stopPropagation(); toggleLike(it.id); };
      thumb.appendChild(like);
      if (it.fav) { like.classList.add("on", "quiet"); like.setAttribute("aria-label", "Unlike"); }
    }
    tile.querySelector(".tcap").textContent = it.caption || fmtDate(it.createdAt);
    if (it._pending && !it.pending) {
      const s = document.createElement("span");
      s.className = "saving";
      s.textContent = "⏳ Saving…";
      thumb.appendChild(s);
    }
    if (it.pending) {
      const bar = document.createElement("span");
      bar.className = "up";
      bar.innerHTML = `<i style="width:${Math.round((it.progress || 0) * 100)}%"></i>`;
      thumb.appendChild(bar);
    }
    tile.onclick = () => {
      const cur = items.find((i) => i.id === it.id);
      if (!cur || cur.pending) toast("Still uploading… ⏫");
      else openViewer(it.id);
    };
    return tile;
  }

  function renderGrid() {
    const grid = $("#grid");
    let list = items.filter((i) => i.studio === current);
    if (show === "image" || show === "video") list = list.filter((i) => i.type === show);
    if (sortBy === "liked") list = list.filter((i) => i.fav);
    list.sort((a, b) => (sortBy === "old" ? a.createdAt - b.createdAt : b.createdAt - a.createdAt));
    $("#empty").hidden = list.length > 0;
    $("#emptyText").innerHTML = sortBy === "liked"
      ? "No liked memories here yet<br />Tap <b>🤍</b> on a photo to like it"
      : "No memories yet<br />Tap <b>＋</b> below to add photos &amp; videos";

    const els = list.map((it) => {
      const sig = tileSig(it);
      let c = tileCache.get(it.id);
      if (!c || c.sig !== sig) {
        c = { sig, el: makeTile(it) };
        tileCache.set(it.id, c);
      }
      setLike(c.el, it.fav);
      return c.el;
    });
    // forget tiles of deleted memories
    const alive = new Set(items.map((i) => i.id));
    for (const id of tileCache.keys()) if (!alive.has(id)) tileCache.delete(id);
    // only touch the DOM order when it actually changed
    const same = grid.children.length === els.length && els.every((el, i) => grid.children[i] === el);
    if (!same) grid.replaceChildren(...els);
  }

  function render() { renderHeader(); renderGrid(); }
  // Live updates can arrive many times in a row: draw once per frame.
  let renderQueued = false;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; render(); });
  }

  // ---------- two clocks (Agadir · Seoul) ----------
  // Agadir uses "UTC": Morocco has been on permanent GMT since 20 Sep 2026, and phones
  // with older time zone data would still show "Africa/Casablanca" an hour ahead.
  function zoned(tz, d) {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" })
        .formatToParts(d).map((p) => [p.type, p.value])
    );
    return { y: +parts.year, mo: +parts.month, d: +parts.day, h: +parts.hour, m: +parts.minute };
  }
  const moodOf = (h) => (h >= 22 || h < 6 ? "🌙" : h < 11 ? "🌅" : h < 18 ? "☀️" : "🌆");
  function renderClocks() {
    const now = new Date();
    const zs = $$("#clocks .clock").map((el) => {
      const tz = el.dataset.tz;
      const z = zoned(tz, now);
      el.querySelector(".c-time").textContent =
        new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(now) + " " + moodOf(z.h);
      el.querySelector(".c-day").textContent =
        new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(now);
      el.classList.toggle("night", z.h >= 22 || z.h < 6);
      return z;
    });
    // hours between the two places (from their wall clocks)
    const asUTC = (z) => Date.UTC(z.y, z.mo - 1, z.d, z.h, z.m);
    const diff = Math.round((asUTC(zs[1]) - asUTC(zs[0])) / 36e5);
    $("#clocks .c-gap").textContent = diff ? `${Math.abs(diff)}h` : "same time";
  }
  renderClocks();
  setInterval(renderClocks, 20000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") renderClocks(); });

  // ---------- likes / sort ----------
  async function toggleLike(id) {
    const it = items.find((i) => i.id === id);
    if (!it) return;
    it.fav = !it.fav;
    const c = tileCache.get(id);
    if (c) setLike(c.el, it.fav);
    if (sortBy === "liked") renderGrid();
    if (it.fav) toast("Liked 💗");
    if (it.fav) act("like", "liked a photo", it);
    try { await persist(it); }
    catch (e) { console.error(e); it.fav = !it.fav; renderGrid(); toast("Couldn't save the like 😢"); }
  }
  $("#sortSel").value = sortBy;
  $("#sortSel").onchange = (e) => {
    sortBy = e.target.value;
    try { localStorage.setItem("om_sort", sortBy); } catch {}
    renderGrid();
  };

  const fmtDate = (t) => {
    const d = new Date(t);
    return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, "0")}.${String(d.getDate()).padStart(2, "0")}`;
  };

  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove("show"), 1800);
  }

  // ---------- add ----------
  const EXT = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", heic: "image/heic", heif: "image/heif",
    mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm", m4v: "video/mp4", "3gp": "video/3gpp" };
  // Gallery/Files pickers sometimes give files without a type, so fall back to the extension.
  function asMedia(f) {
    if (/^(image|video)\//.test(f.type)) return f;
    const mime = EXT[(f.name.split(".").pop() || "").toLowerCase()];
    return mime ? new File([f], f.name, { type: mime, lastModified: f.lastModified }) : null;
  }

  $("#addBtn").onclick = () => {
    $("#galleryTip").hidden = !/android/i.test(navigator.userAgent);
    $("#addSheet").hidden = false;
  };
  $$("#addSheet [data-pick]").forEach((b) =>
    (b.onclick = () => { $("#addSheet").hidden = true; $(b.dataset.pick).click(); })
  );

  async function addFiles(e) {
    const picked = [...e.target.files];
    e.target.value = "";
    const files = picked.map(asMedia).filter(Boolean);
    if (picked.length && !files.length) { toast("Only photos and videos can be added 🙏"); return; }
    await addTo(files, current);
  }

  // Add files to a studio; returns the ids that were saved.
  // ---------- duplicate check ----------
  // A fingerprint of the file's contents (same photo = same fingerprint, whatever its name).
  async function fingerprint(f) {
    const MB = 1024 * 1024;
    let buf, tag = "";
    if (f.size <= 16 * MB) buf = await f.arrayBuffer();
    else { // big videos: size + start + end is enough and much faster
      tag = "p";
      buf = await new Blob([String(f.size), f.slice(0, 4 * MB), f.slice(f.size - 4 * MB)]).arrayBuffer();
    }
    if (!(window.crypto && crypto.subtle)) return null;
    const d = await crypto.subtle.digest("SHA-256", buf);
    return tag + [...new Uint8Array(d)].slice(0, 16).map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  async function splitDuplicates(files) {
    const known = new Map();
    for (const i of [...items, ...pending.values()]) if (i.hash) known.set(i.hash, i);
    const fresh = [], dups = [];
    for (const f of files) {
      let h = null;
      try { h = await fingerprint(f); } catch (e) { console.warn("fingerprint", e); }
      const hit = h && known.get(h);
      if (hit) { dups.push(hit); continue; }
      if (h) known.set(h, { id: null }); // the same file picked twice at once
      fresh.push({ f, hash: h });
    }
    return { fresh, dups };
  }
  function dupText(dups) {
    const where = [...new Set(dups.filter((d) => d.studio).map((d) => settings.studioName[d.studio]))].join(", ");
    return dups.length === 1 ? `already added${where ? " in " + where : ""}` : `${dups.length} already added${where ? " (" + where + ")" : ""}`;
  }

  async function addTo(files, studio) {
    const { fresh, dups } = await splitDuplicates(files);
    const dupIds = dups.map((d) => d.id).filter(Boolean);
    if (!fresh.length) { if (dups.length) toast(`Skipped: ${dupText(dups)} 👍`); return dupIds; }
    if (mode === "cloud") {
      const done = await cloudAdd(fresh, studio);
      if (dups.length) toast(`Shared ${done.length} · skipped ${dupText(dups)} 👍`);
      return [...done, ...dupIds];
    }
    const ids = [];
    for (const { f, hash } of fresh) {
      // use the photo's own date when the phone provides it
      const when = f.lastModified && f.lastModified < Date.now() + 60000 ? f.lastModified : Date.now();
      const it = newItem(studio, f, { createdAt: when + ids.length / 1000, hash });
      const t = await makeThumb(f);
      if (t) { it.thumbBlob = t; it.thumbV = THUMB_V; }
      try { await idb.put(it); items.push(it); ids.push(it.id); }
      catch (err) { console.error(err); toast("Not enough storage space 😢"); break; }
    }
    sortItems();
    render();
    if (ids.length) toast(`Added ${ids.length} to ${settings.studioName[studio]} 💕` + (dups.length ? ` · skipped ${dupText(dups)} 👍` : ""));
    return [...ids, ...dupIds];
  }
  ["#fileInput", "#galleryInput", "#cameraInput"].forEach((id) => ($(id).onchange = addFiles));

  // ---------- tabs / filters ----------
  function switchStudio(s) {
    current = s;
    try { localStorage.setItem("om_current", s); } catch {}
    render();
  }
  $$(".tab").forEach((b) => (b.onclick = () => switchStudio(b.dataset.studio)));
  $("#heartBtn").onclick = () => switchStudio("together");
  $$(".person").forEach((b) =>
    (b.onclick = (e) => {
      const s = b.dataset.studio;
      if (e.target.closest(".add-story")) return addStoryFor(s);
      if (e.target.closest(".avatar-wrap")) return tapCircle(s);
      switchStudio(s);
    })
  );

  // ---------- profile photo ----------
  let avatarFor = "emma";
  function setAvatar(s, id, close) {
    settings.avatar[s] = id;
    settings.avatarRot = { ...(settings.avatarRot || {}), [s]: 0 }; // a new photo starts upright
    saveSettings();
    renderHeader();
    paintProfileChoices();
    if (close) $("#avatarPicker").hidden = true;
    else paintAvatarPicker();
    toast(id ? "Profile photo changed 💗" : "Using the newest photo ✨");
    act("avatar", `changed ${settings.personName[s]}'s profile photo`);
  }
  function openAvatarPicker(s) {
    avatarFor = s;
    $("#avatarTitle").textContent = `${settings.personName[s]}'s profile photo`;
    paintAvatarPicker();
    $("#avatarPicker").hidden = false;
  }
  function paintAvatarPicker() {
    const s = avatarFor;
    paintCircle($("#avPrev"), s);
    $("#avRotate").disabled = !profilePick(s);
    const grid = $("#avatarGrid");
    grid.innerHTML = "";
    const imgs = items.filter((i) => i.type === "image" && !i.pending);
    const list = [...imgs.filter((i) => i.studio === s), ...imgs.filter((i) => i.studio !== s)];
    for (const it of list) {
      const b = document.createElement("button");
      b.className = "av-opt" + (settings.avatar[s] === it.id ? " sel" : "");
      const img = document.createElement("img");
      img.loading = "lazy";
      img.alt = "";
      img.src = thumbFor(it) || urlFor(it);
      if (rotOf(it)) img.style.rotate = rotOf(it) + "deg";
      b.appendChild(img);
      b.onclick = () => setAvatar(s, it.id);
      grid.appendChild(b);
    }
    if (!list.length) grid.innerHTML = '<p class="note">No photos yet. Tap <b>New photo</b> 📷</p>';
  }
  let rotSaveT = 0;
  $("#avRotate").onclick = () => {
    const s = avatarFor;
    if (!profilePick(s)) return;
    settings.avatarRot = { ...(settings.avatarRot || {}) };
    settings.avatarRot[s] = (((settings.avatarRot[s] || 0) + 90) % 360);
    paintCircle($("#avPrev"), s);
    renderHeader();
    paintProfileChoices();
    clearTimeout(rotSaveT);
    rotSaveT = setTimeout(saveSettings, 500); // several quick taps = one save
  };
  $("#avatarAuto").onclick = () => setAvatar(avatarFor, null);
  $("#avatarNew").onclick = () => $("#avatarInput").click();
  $("#avatarInput").onchange = async (e) => {
    const f = asMedia(e.target.files[0] || new File([], "x"));
    e.target.value = "";
    if (!f || f.type.startsWith("video")) { toast("Please choose a photo 🙏"); return; }
    const s = avatarFor;
    $("#avatarPicker").hidden = true;
    const ids = await addTo([f], s);
    if (ids && ids[0]) { setAvatar(s, ids[0]); $("#avatarPicker").hidden = false; }
  };
  $$(".chip").forEach((c) =>
    (c.onclick = () => {
      show = c.dataset.show;
      $$(".chip").forEach((x) => x.classList.toggle("active", x === c));
      renderGrid();
    })
  );

  // ---------- rename ----------
  $("#renameStudio").onclick = () => {
    $("#renameIn").value = settings.studioName[current];
    $("#rename").hidden = false;
    setTimeout(() => $("#renameIn").select(), 50);
  };
  $("#renameSave").onclick = () => {
    const v = $("#renameIn").value.trim();
    if (v) { settings.studioName[current] = v; saveSettings(); render(); toast("Renamed ✨"); }
    $("#rename").hidden = true;
  };
  $("#renameIn").onkeydown = (e) => { if (e.key === "Enter") $("#renameSave").click(); };

  // ---------- settings ----------
  let draftTheme;
  function openSettings() {
    $("#setStudioEmma").value = settings.studioName.emma;
    $("#setStudioHong").value = settings.studioName.hong;
    $("#setStudioTogether").value = settings.studioName.together;
    $("#setNameEmma").value = settings.personName.emma;
    $("#setNameHong").value = settings.personName.hong;
    $("#setStart").value = settings.startDate;
    draftTheme = settings.theme;
    const box = $("#themes");
    box.innerHTML = "";
    for (const t of THEMES) {
      const b = document.createElement("button");
      b.className = "theme-dot" + (t.id === draftTheme ? " active" : "");
      b.style.background = t.color;
      b.setAttribute("aria-label", t.id);
      b.onclick = () => {
        draftTheme = t.id;
        $$(".theme-dot").forEach((x) => x.classList.toggle("active", x === b));
        document.documentElement.dataset.theme = t.id;
      };
      box.appendChild(b);
    }
    paintProfileChoices();
    $("#installField").hidden = !!standalone();
    $("#installNote").hidden = true;
    $("#settings").hidden = false;
  }
  $("#settingsBtn").onclick = openSettings;
  $("#settingsSave").onclick = () => {
    const was = JSON.stringify([settings.studioName, settings.personName, settings.startDate, settings.theme]);
    const v = (id, fb) => $(id).value.trim() || fb;
    settings.studioName.emma = v("#setStudioEmma", settings.studioName.emma);
    settings.studioName.hong = v("#setStudioHong", settings.studioName.hong);
    settings.studioName.together = v("#setStudioTogether", settings.studioName.together);
    settings.personName.emma = v("#setNameEmma", settings.personName.emma);
    settings.personName.hong = v("#setNameHong", settings.personName.hong);
    settings.startDate = $("#setStart").value;
    settings.theme = draftTheme;
    saveSettings(); applyTheme(); render();
    $("#settings").hidden = true;
    toast("Saved 💞");
    if (was !== JSON.stringify([settings.studioName, settings.personName, settings.startDate, settings.theme])) act("settings", "updated our settings ⚙️");
  };

  $$(".modal").forEach((m) =>
    m.addEventListener("click", (e) => {
      if (e.target === m || e.target.closest("[data-close]")) { m.hidden = true; applyTheme(); }
    })
  );

  // ---------- viewer / decorate ----------
  let editing = null; // working copy being edited
  let selSticker = -1;

  function buildOptions() {
    const mk = (box, list, key, labelFn) => {
      box.innerHTML = "";
      for (const o of list) {
        const b = document.createElement("button");
        b.className = "opt";
        b.dataset.id = o.id;
        b.textContent = labelFn(o);
        b.onclick = () => { editing[key] = o.id; paintEditor(); };
        box.appendChild(b);
      }
    };
    mk($("#frameOpts"), FRAMES, "frame", (o) => o.label);
    mk($("#filterOpts"), FILTERS, "filter", (o) => o.label);
    const sb = $("#stickerOpts");
    for (const e of STICKERS) {
      const b = document.createElement("button");
      b.className = "opt";
      b.textContent = e;
      if (e.length > 2) b.style.fontSize = "15px";
      b.onclick = () => {
        editing.stickers.push({ e, x: 0.3 + Math.random() * 0.4, y: 0.3 + Math.random() * 0.4, s: e.length > 2 ? 0.12 : 0.14, r: Math.round(Math.random() * 30 - 15) });
        selSticker = editing.stickers.length - 1;
        paintEditor();
      };
      sb.appendChild(b);
    }
  }

  function openViewer(id) {
    const it = items.find((i) => i.id === id);
    if (!it) return;
    editing = { ...it, stickers: it.stickers.map((s) => ({ ...s })) };
    selSticker = -1;
    const box = $("#mediaBox");
    box.querySelectorAll("img,video,.look,.vc,.vc-big").forEach((n) => n.remove());
    box.classList.remove("vc-hide", "vc-narrow");
    let m;
    if (it.type === "video") {
      m = document.createElement("video");
      // the app draws its own controls (so full screen stays inside the app)
      m.controls = false; m.playsInline = true; m.loop = true; m.autoplay = true;
      m.disablePictureInPicture = true;
    } else {
      m = document.createElement("img");
      m.alt = "";
      m.draggable = false;
    }
    const full = urlFor(it), prev = thumbFor(it);
    const local = !!(it.blob || blobCache.get(it.id));
    if (it.type === "video") {
      if (prev && !it.look) m.poster = prev; // (a look's preview is already decorated)
      m.src = full;
    } else if (prev && !local) {
      m.src = prev; // shows instantly, sharp version follows
      const hi = new Image();
      hi.onload = () => { if (editing && editing.id === it.id && m.isConnected) m.src = full; };
      hi.src = full;
    } else {
      m.src = full;
    }
    box.prepend(m);
    const look = lookOf(it);
    box.classList.toggle("has-look", !!look);
    if (look) m.after(lookLayer(look));
    if (it.type === "video") setupVideoControls(m);
    $("#viewerDate").textContent = fmtDate(it.createdAt);
    $("#captionIn").value = it.caption;
    $("#captionIn").style.height = "";
    $("#downloadBtn").textContent = it.type === "video" ? "⬇ Original" : "⬇ Save";
    $("#avatarBtn").hidden = it.type !== "image";
    $("#moveBtn").textContent = "↔ Move";
    $("#avatarBtn").hidden = it.type !== "image" || !PEOPLE.includes(it.studio);
    // videos can always go full screen; photos only where the browser allows it (not iPhone)
    $("#fsBtn").hidden = false;
    $("#viewer").hidden = false;
    document.body.style.overflow = "hidden";
    paintEditor();
  }

  // ---------- video controls ----------
  const ICON = {
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.2-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="4.2" height="14" rx="1.3"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.3"/></svg>',
    sound: '<svg viewBox="0 0 24 24"><path d="M4 9.5v5h3.5L12 19V5L7.5 9.5H4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    mute: '<svg viewBox="0 0 24 24"><path d="M4 9.5v5h3.5L12 19V5L7.5 9.5H4z"/><path d="M16 9.5l5 5m0-5l-5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
    full: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
    unfull: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>',
  };
  const fmtTime = (s) => {
    if (!isFinite(s)) return "0:00";
    s = Math.max(0, Math.floor(s));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  let vcTimer = 0;
  function setupVideoControls(v) {
    const box = $("#mediaBox");
    const big = document.createElement("button");
    big.className = "vc-big";
    big.setAttribute("aria-label", "Play");
    big.innerHTML = ICON.play;
    const bar = document.createElement("div");
    bar.className = "vc";
    bar.innerHTML = `
      <button class="vc-btn vc-play" aria-label="Play"></button>
      <span class="vc-time"><span class="vc-cur">0:00</span> / <span class="vc-dur">0:00</span></span>
      <input class="vc-seek" type="range" min="0" max="1000" value="0" aria-label="Seek" />
      <button class="vc-btn vc-snd" aria-label="Sound"></button>
      <button class="vc-btn vc-full" aria-label="Full screen"></button>`;
    box.append(big, bar);
    const q = (s) => bar.querySelector(s);
    const seek = q(".vc-seek");
    let dragging = false;

    const show = () => {
      box.classList.remove("vc-hide");
      clearTimeout(vcTimer);
      if (!v.paused) vcTimer = setTimeout(() => { if (!dragging && !v.paused) box.classList.add("vc-hide"); }, 2600);
    };
    const paint = () => {
      const playing = !v.paused;
      q(".vc-play").innerHTML = playing ? ICON.pause : ICON.play;
      q(".vc-play").setAttribute("aria-label", playing ? "Pause" : "Play");
      big.hidden = playing;
      q(".vc-snd").innerHTML = v.muted ? ICON.mute : ICON.sound;
      q(".vc-full").innerHTML = isFull() ? ICON.unfull : ICON.full;
      q(".vc-full").setAttribute("aria-label", isFull() ? "Exit full screen" : "Full screen");
      box.classList.toggle("vc-narrow", box.clientWidth < 250 && !isFull());
    };
    const tick = () => {
      q(".vc-cur").textContent = fmtTime(v.currentTime);
      q(".vc-dur").textContent = fmtTime(v.duration);
      if (!dragging && v.duration) {
        seek.value = Math.round((v.currentTime / v.duration) * 1000);
        seek.style.setProperty("--p", seek.value / 10 + "%");
      }
    };
    const toggle = () => (v.paused ? v.play().catch(() => {}) : v.pause());

    v.addEventListener("play", () => { paint(); show(); });
    v.addEventListener("pause", () => { paint(); show(); });
    v.addEventListener("volumechange", paint);
    v.addEventListener("timeupdate", tick);
    v.addEventListener("loadedmetadata", () => { tick(); paint(); });
    q(".vc-play").onclick = (e) => { e.stopPropagation(); toggle(); };
    big.onclick = (e) => { e.stopPropagation(); v.play().catch(() => {}); };
    q(".vc-snd").onclick = (e) => { e.stopPropagation(); v.muted = !v.muted; show(); };
    q(".vc-full").onclick = (e) => { e.stopPropagation(); isFull() ? exitFull() : enterFull(); paint(); show(); };
    seek.addEventListener("pointerdown", (e) => { e.stopPropagation(); dragging = true; show(); });
    seek.addEventListener("input", () => {
      seek.style.setProperty("--p", seek.value / 10 + "%");
      if (v.duration) { v.currentTime = (seek.value / 1000) * v.duration; q(".vc-cur").textContent = fmtTime(v.currentTime); }
    });
    seek.addEventListener("change", () => { dragging = false; show(); });
    bar.addEventListener("click", (e) => e.stopPropagation());
    // tapping the video: first shows the controls, then plays / pauses
    v.addEventListener("click", (e) => {
      e.stopPropagation();
      if (box.classList.contains("vc-hide")) show();
      else { toggle(); show(); }
    });
    v._vcPaint = paint;
    paint();
    tick();
    show();
  }

  function closeViewer() {
    exitFull();
    clearTimeout(vcTimer);
    $("#viewer").hidden = true;
    document.body.style.overflow = "";
    $("#mediaBox").querySelectorAll("video").forEach((v) => v.pause());
    editing = null;
  }

  function paintEditor() {
    if (!editing) return;
    const stage = $("#stage");
    stage.dataset.frame = editing.frame;
    const m = $("#mediaBox").querySelector("img,video");
    const look = lookOf(editing), layer2 = $("#mediaBox .look");
    m.style.filter = [look && look.filter, editing.filter].filter((f) => f && f !== "none").map(filterCss).join(" ") || "none";
    if (look) m.style.scale = look.mirror ? "-1 1" : "";
    // Size the media explicitly so the frame and sticker positions line up exactly
    const nw = look ? 720 : m.naturalWidth || m.videoWidth, nh = look ? 1280 : m.naturalHeight || m.videoHeight;
    const r = rotOf(editing), side = r === 90 || r === 270;
    const box = $("#mediaBox");
    box.dataset.rot = r;
    if (nw && nh) {
      const maxW = Math.min(window.innerWidth * 0.82, 520);
      const maxH = Math.max(180, window.innerHeight - 470);
      const dw = side ? nh : nw, dh = side ? nw : nh; // size on screen after turning
      const k = Math.min(maxW / dw, maxH / dh);
      box.style.width = Math.round(dw * k) + "px";
      box.style.height = Math.round(dh * k) + "px";
      m.style.width = Math.round(nw * k) + "px";
      m.style.height = Math.round(nh * k) + "px";
      if (layer2) { layer2.style.width = m.style.width; layer2.style.height = m.style.height; }
    }
    m.style.rotate = r ? r + "deg" : "";
    if (layer2) layer2.style.rotate = m.style.rotate;
    $("#captionView").textContent = editing.caption;
    $("#favBtn").classList.toggle("on", !!editing.fav);
    $("#favBtn").setAttribute("aria-label", editing.fav ? "Unlike" : "Like");
    $$("#frameOpts .opt").forEach((b) => b.classList.toggle("active", b.dataset.id === editing.frame));
    $$("#filterOpts .opt").forEach((b) => b.classList.toggle("active", b.dataset.id === editing.filter));

    const layer = $("#stickerLayer");
    layer.innerHTML = "";
    const w = $("#mediaBox").clientWidth || 300;
    editing.stickers.forEach((s, i) => {
      const el = document.createElement("div");
      el.className = "stk" + (i === selSticker ? " sel" : "");
      el.textContent = s.e;
      Object.assign(el.style, {
        left: s.x * 100 + "%", top: s.y * 100 + "%",
        fontSize: s.s * w + "px", rotate: (s.r || 0) + "deg",
        fontWeight: s.e.length > 2 ? "700" : "", color: s.e.length > 2 ? "var(--pink-deep)" : "",
        fontFamily: s.e.length > 2 ? "var(--cute)" : "",
      });
      el.addEventListener("pointerdown", (ev) => startDrag(ev, i));
      layer.appendChild(el);
    });
    const tools = $("#stickerTools");
    tools.hidden = selSticker < 0;
    if (selSticker >= 0) {
      $("#stickerSize").value = Math.round(editing.stickers[selSticker].s * 100);
      $("#stickerRot").value = editing.stickers[selSticker].r || 0;
    }
  }

  function startDrag(ev, i) {
    ev.preventDefault();
    ev.stopPropagation();
    selSticker = i;
    const box = $("#mediaBox").getBoundingClientRect();
    const el = ev.currentTarget;
    el.setPointerCapture(ev.pointerId);
    $$(".stk").forEach((x, j) => x.classList.toggle("sel", j === i));
    $("#stickerTools").hidden = false;
    $("#stickerSize").value = Math.round(editing.stickers[i].s * 100);
    $("#stickerRot").value = editing.stickers[i].r || 0;
    const move = (e) => {
      const s = editing.stickers[i];
      s.x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
      s.y = Math.min(1, Math.max(0, (e.clientY - box.top) / box.height));
      el.style.left = s.x * 100 + "%";
      el.style.top = s.y * 100 + "%";
    };
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
  $("#stage").addEventListener("pointerdown", (e) => {
    if (!e.target.closest(".stk") && selSticker >= 0) { selSticker = -1; paintEditor(); }
  });
  $("#stickerSize").oninput = (e) => { if (selSticker >= 0) { editing.stickers[selSticker].s = e.target.value / 100; paintEditor(); } };
  $("#stickerRot").oninput = (e) => { if (selSticker >= 0) { editing.stickers[selSticker].r = +e.target.value; paintEditor(); } };
  $("#stickerDel").onclick = () => { if (selSticker >= 0) { editing.stickers.splice(selSticker, 1); selSticker = -1; paintEditor(); } };
  const growNote = () => { const t = $("#captionIn"); if (!t.offsetParent) return; t.style.height = "auto"; t.style.height = Math.min(window.innerHeight * 0.3, t.scrollHeight) + "px"; };
  $("#captionIn").oninput = (e) => { editing.caption = e.target.value; growNote(); paintEditor(); };
  window.addEventListener("resize", () => { if (!isFull()) paintEditor(); });
  $("#mediaBox").addEventListener("load", () => paintEditor(), true);
  $("#mediaBox").addEventListener("loadedmetadata", () => paintEditor(), true);

  $$(".ed-tab").forEach((t) =>
    (t.onclick = () => {
      $$(".ed-tab").forEach((x) => x.classList.toggle("active", x === t));
      $$(".pane").forEach((p) => (p.hidden = p.dataset.pane !== t.dataset.pane));
      if (t.dataset.pane === "text") growNote();
    })
  );

  async function persist(it) {
    if (mode === "cloud") await cloud.saveItem(it);
    else await idb.put(it);
  }

  async function commit(patch = {}) {
    Object.assign(editing, patch);
    const idx = items.findIndex((i) => i.id === editing.id);
    if (idx < 0) return;
    items[idx] = { ...editing, stickers: editing.stickers.map((s) => ({ ...s })) };
    try { await persist(items[idx]); }
    catch (e) { console.error(e); toast("Couldn't save the change 😢"); }
  }

  $("#viewer").querySelector("[data-close]").onclick = closeViewer;
  function likeBurst() {
    const b = $("#burst");
    b.classList.remove("go");
    void b.offsetWidth;
    b.classList.add("go");
  }
  $("#rotBtn").onclick = () => {
    if (!editing) return;
    editing.rot = (rotOf(editing) + 90) % 360;
    paintEditor();
  };
  // Full screen made inside the app (no browser full screen, so no "swipe down to exit" message).
  const isFull = () => $("#viewer").classList.contains("full");
  function enterFull() {
    if (!editing) return;
    $("#viewer").classList.add("full");
    $("#fsClose").hidden = false;
    document.querySelector('meta[name="theme-color"]').setAttribute("content", "#000000");
    const v = $("#mediaBox video");
    if (v) { v.play().catch(() => {}); if (v._vcPaint) v._vcPaint(); }
  }
  function exitFull() {
    if (!isFull()) return;
    $("#viewer").classList.remove("full");
    $("#fsClose").hidden = true;
    applyTheme();
    paintEditor();
    const v = $("#mediaBox video");
    if (v && v._vcPaint) v._vcPaint();
  }
  $("#fsBtn").onclick = enterFull;
  $("#fsClose").onclick = exitFull;
  // a tap on a full-screen photo also closes it (video taps belong to its controls)
  $("#mediaBox").addEventListener("click", (e) => {
    if (isFull() && !e.target.closest("video, .vc, .vc-big")) exitFull();
  });
  $("#mediaBox").addEventListener("dblclick", (e) => {
    if (e.target.closest(".stk") || !editing || editing.type === "video") return;
    if (!editing.fav) $("#favBtn").click();
    likeBurst();
  });
  $("#favBtn").onclick = async () => {
    editing.fav = !editing.fav;
    paintEditor();
    if (editing.fav) act("like", "liked a photo", editing);
    await commit();
    render();
    if (editing?.fav) toast("Liked 💗");
  };
  $("#saveBtn").onclick = async () => {
    const before = items.find((i) => i.id === editing.id);
    const look = (i) => JSON.stringify([i.caption || "", i.frame, i.filter, i.stickers, i.rot || 0]);
    const changed = before && look(before) !== look(editing);
    const it = { ...editing };
    await commit();
    closeViewer(); render(); toast("Looking lovely ✨");
    if (changed) act("edit", "decorated a photo", it);
  };
  $("#deleteBtn").onclick = async () => {
    if (!confirm("Delete this memory? This can't be undone 🥲")) return;
    const id = editing.id;
    try {
      if (mode === "cloud") await cloud.deleteItem(editing);
      else await idb.del(id);
    } catch (e) { console.error(e); toast("Couldn't delete 😢"); return; }
    items = items.filter((i) => i.id !== id);
    if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
    for (const s of STUDIOS) if (settings.avatar[s] === id) settings.avatar[s] = null;
    saveSettings();
    closeViewer(); render(); toast("Deleted");
    act("delete", "deleted a memory");
  };
  $("#moveBtn").onclick = () => {
    const box = $("#moveOpts");
    box.innerHTML = "";
    for (const s of STUDIOS.filter((x) => x !== editing.studio)) {
      const b = document.createElement("button");
      b.className = "add-opt";
      b.innerHTML = `<span class="ao-ic">${s === "together" ? "💞" : "📷"}</span><span><b></b></span>`;
      b.querySelector("b").textContent = settings.studioName[s];
      b.onclick = async () => {
        $("#moveSheet").hidden = true;
        await commit({ studio: s });
        closeViewer(); render();
        toast(`Moved to ${settings.studioName[s]}`);
        act("move", `moved a memory to ${settings.studioName[s]}`);
      };
      box.appendChild(b);
    }
    $("#moveSheet").hidden = false;
  };
  $("#avatarBtn").onclick = async () => {
    settings.avatar[editing.studio] = editing.id;
    saveSettings();
    await commit();
    renderHeader();
    toast("Set as profile photo 👤");
  };
  $("#downloadBtn").onclick = async () => {
    try {
      const it = editing;
      const src = await sourceBlob(it);
      if (!src) {
        // Couldn't fetch the file from the cloud directly: open it so it can be saved by long-press.
        window.open(it.url, "_blank");
        toast("Opened the original. Long-press it to save 📥");
        return;
      }
      let blob = src;
      if (it.type === "image") blob = await exportImage(it, src);
      else if (it.look) {
        const url = URL.createObjectURL(src);
        try { blob = await recordVideo({ url, look: lookOf(it), dur: lookOf(it).dur, loops: 1 }, (p) => toast(`Making your video… ${Math.round(Math.min(1, p) * 100)}%`)); }
        finally { URL.revokeObjectURL(url); }
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `our-memory-${fmtDate(it.createdAt)}.${it.type === "image" ? "jpg" : ((blob.type || it.mime || "").split("/")[1] || "mp4")}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) {
      console.error(e);
      toast("Couldn't save 😢");
    }
  };

  // Flatten the decorated photo into a single image
  async function sourceBlob(it) {
    const b = it.blob || blobCache.get(it.id);
    if (b) return b;
    if (mode !== "cloud") return null;
    try { const got = await cloud.fetchBlob(it); blobCache.set(it.id, got); return got; }
    catch (e) { console.warn("direct download blocked", e); return null; }
  }

  async function exportImage(it, src) {
    const srcUrl = URL.createObjectURL(src);
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = srcUrl;
    }).finally(() => setTimeout(() => URL.revokeObjectURL(srcUrl), 1000));
    try { await document.fonts.load('700 40px "Gaegu"'); } catch {}
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const iw = Math.round(img.naturalWidth * scale), ih = Math.round(img.naturalHeight * scale);
    const rot = rotOf(it), side = rot === 90 || rot === 270;
    const W = side ? ih : iw, H = side ? iw : ih; // picture size after turning
    const u = W / 100;
    const cs = getComputedStyle(document.documentElement);
    const pink = cs.getPropertyValue("--pink").trim(), pinkDeep = cs.getPropertyValue("--pink-deep").trim(), pinkSoft = cs.getPropertyValue("--pink-soft").trim();
    const capSize = 6 * u;
    const hasCap = !!it.caption.trim();
    // wrap the note to the picture's width (also keeps the note's own line breaks)
    const capLines = [];
    if (hasCap) {
      const m = document.createElement("canvas").getContext("2d");
      m.font = `700 ${6 * u}px "Gaegu", cursive`;
      for (const para of it.caption.trim().split("\n")) {
        let line = "";
        for (const ch of [...para]) {
          if (line && m.measureText(line + ch).width > W * 0.9) {
            const cut = line.lastIndexOf(" ");
            if (cut > 0 && ch !== " ") { capLines.push(line.slice(0, cut)); line = line.slice(cut + 1) + ch; }
            else { capLines.push(line); line = ch === " " ? "" : ch; }
          } else line += ch;
        }
        capLines.push(line);
      }
    }
    const capExtra = Math.max(0, capLines.length - 1) * 6 * u * 1.25;
    let pad = { t: 0, r: 0, b: 0, l: 0 }, bg = null, capColor = "#4a3b40", radius = 0;
    switch (it.frame) {
      case "polaroid": pad = { t: 4 * u, r: 4 * u, l: 4 * u, b: hasCap ? 14 * u : 10 * u }; bg = "#fff"; break;
      case "heart": pad = { t: 5 * u, r: 5 * u, l: 5 * u, b: hasCap ? 14 * u : 5 * u }; bg = "heart"; capColor = pinkDeep; radius = 6 * u; break;
      case "film": pad = { t: 8 * u, r: 3 * u, l: 3 * u, b: hasCap ? 18 * u : 8 * u }; bg = "#222"; capColor = "#fff"; break;
      case "round": pad = { t: 3 * u, r: 3 * u, l: 3 * u, b: hasCap ? 13 * u : 3 * u }; bg = "#fff8f3"; radius = 8 * u; break;
      default: pad = { t: 0, r: 0, l: 0, b: hasCap ? 11 * u : 0 }; bg = hasCap ? "#fff8f3" : null;
    }
    if (hasCap) pad.b += capExtra;
    const c = document.createElement("canvas");
    c.width = Math.round(W + pad.l + pad.r);
    c.height = Math.round(H + pad.t + pad.b);
    const x = c.getContext("2d");
    if (bg === "heart") {
      x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
      x.save(); x.strokeStyle = pinkSoft; x.lineWidth = 2.5 * u;
      for (let k = -c.height; k < c.width; k += 5 * u) { x.beginPath(); x.moveTo(k, c.height); x.lineTo(k + c.height, 0); x.stroke(); }
      x.restore();
    } else if (bg) { x.fillStyle = bg; x.fillRect(0, 0, c.width, c.height); }
    if (it.frame === "film") {
      x.fillStyle = "#fff";
      for (let k = 2 * u; k < c.width; k += 6 * u) {
        x.fillRect(k, 2.5 * u, 3 * u, 3 * u);
        x.fillRect(k, c.height - 5.5 * u, 3 * u, 3 * u);
      }
    }
    x.save();
    if (radius) { x.beginPath(); x.roundRect(pad.l, pad.t, W, H, radius); x.clip(); }
    x.filter = filterCss(it.filter);
    x.translate(pad.l + W / 2, pad.t + H / 2);
    x.rotate((rot * Math.PI) / 180);
    x.drawImage(img, -iw / 2, -ih / 2, iw, ih);
    x.restore();
    if (it.frame === "heart") { x.lineWidth = 1.2 * u; x.strokeStyle = pink; x.beginPath(); x.roundRect(pad.l, pad.t, W, H, radius); x.stroke(); }
    for (const s of it.stickers) {
      x.save();
      x.translate(pad.l + s.x * W, pad.t + s.y * H);
      x.rotate(((s.r || 0) * Math.PI) / 180);
      const word = s.e.length > 2;
      x.font = `${word ? "700 " : ""}${s.s * W}px ${word ? '"Gaegu", cursive' : '"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif'}`;
      x.fillStyle = pinkDeep;
      x.textAlign = "center"; x.textBaseline = "middle";
      x.shadowColor = "rgba(0,0,0,.25)"; x.shadowBlur = u; x.shadowOffsetY = 0.4 * u;
      x.fillText(s.e, 0, 0);
      x.restore();
    }
    if (hasCap) {
      x.font = `700 ${capSize}px "Gaegu", cursive`;
      x.fillStyle = capColor; x.textAlign = "center"; x.textBaseline = "middle";
      const lh = capSize * 1.25, mid = pad.t + H + (pad.b - (it.frame === "film" ? 8 * u : 0)) / 2;
      capLines.forEach((l, i) => x.fillText(l, c.width / 2, mid + (i - (capLines.length - 1) / 2) * lh));
    }
    return new Promise((res) => c.toBlob(res, "image/jpeg", 0.92));
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (isFull()) { exitFull(); return; }
    if (!$("#viewer").hidden) closeViewer();
    $$(".modal").forEach((m) => (m.hidden = true));
  });

  // ---------- install ----------
  let installEvt = null;
  const standalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone;

  // iPhone/iPad: there is no install button, so walk the person through it in the app itself.
  const APP_URL = "https://hsthst1105-netizen.github.io/Our-memory/";
  function iosInstallHelp(force) {
    const ua = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    if (!ios || standalone()) return false;
    let later = false;
    try { later = sessionStorage.getItem("om_ih_later") === "1"; } catch {}
    if (later && !force) return false;
    // in-app browsers (KakaoTalk, Instagram, Facebook, LINE, NAVER…) can't add to the home screen
    const inApp = /KAKAOTALK|Instagram|FBAN|FBAV|Line\/|NAVER\(inapp|DaumApps|Snapchat|musical_ly|TikTok|WhatsApp/i.test(ua) || !/Safari\//.test(ua);
    const kakao = /KAKAOTALK/i.test(ua);
    $("#ihSafari").hidden = inApp;
    $("#ihInApp").hidden = !inApp;
    $("#ihOpenSafari").hidden = !kakao;
    $("#ihArrow").hidden = inApp;
    $("#iosHelp").hidden = false;
    return true;
  }
  $("#ihLater").onclick = () => {
    $("#iosHelp").hidden = true;
    try { sessionStorage.setItem("om_ih_later", "1"); } catch {}
  };
  $("#ihOpenSafari").onclick = () => { location.href = "kakaotalk://web/openExternal?url=" + encodeURIComponent(APP_URL); };
  $$("#iosHelp [data-copy]").forEach((b) =>
    (b.onclick = async () => {
      try { await navigator.clipboard.writeText(APP_URL); b.textContent = "✅ Copied! Now paste it in Safari"; }
      catch { prompt("Copy this link and open it in Safari:", APP_URL); }
    })
  );
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; });
  window.addEventListener("appinstalled", () => { installEvt = null; toast("Installed 🎉"); });
  $("#installBtn").onclick = async () => {
    const note = $("#installNote");
    if (installEvt) {
      installEvt.prompt();
      await installEvt.userChoice.catch(() => {});
      installEvt = null;
      return;
    }
    if (iosInstallHelp(true)) { $("#settings").hidden = true; return; }
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    note.innerHTML = ios
      ? "In <b>Safari</b>, tap the Share button <b>⬆︎</b>, then <b>Add to Home Screen</b>."
      : "Open the browser menu <b>⋮</b> and choose <b>Install app</b> or <b>Add to Home screen</b>.";
    note.hidden = false;
  };

  // ---------- shared space (Firebase) ----------
  let me = null; // signed-in user
  let space = null; // space document
  let stopWatch = null;
  let cloudReady = false;

  let offline = false; // server not reachable: changes wait on this phone
  function updatePill() {
    const b = $("#cloudBtn");
    if (!cloud) { b.hidden = true; return; }
    b.hidden = false;
    const both = mode === "cloud" && space && (space.members || []).length >= 2;
    const off = mode === "cloud" && offline;
    b.classList.toggle("on", !!both && !off);
    b.classList.toggle("wait", mode === "cloud" && !both && !off);
    b.classList.toggle("off", off);
    $("#cloudLabel").textContent = mode !== "cloud" ? "Share" : off ? "Offline" : both ? "Shared" : "Waiting";
  }
  let offlineT = 0;
  function setOffline(fromCache) {
    clearTimeout(offlineT);
    if (!fromCache) { if (offline) toast("Back online ✓ Everything is saved"); offline = false; updatePill(); return; }
    // give the first connection a few seconds before calling it offline
    offlineT = setTimeout(() => { offline = true; updatePill(); }, 6000);
  }

  const firstData = { items: false, space: false };
  function maybeReady() { if (firstData.items && firstData.space) appReady(); }
  async function enterCloud() {
    if (stopWatch) stopWatch();
    mode = "cloud";
    startSocial();
    items = [...pending.values()];
    space = null;
    render();
    updatePill();
    stopWatch = cloud.watch({
      onItems(all, fromCache) {
        firstData.items = true;
        setOffline(fromCache);
        stories = all.filter(isStory);
        refreshOpenStory();
        warmStories();
        refreshMsgs();
        const list = all.filter((i) => !isStory(i));
        const ids = new Set(list.map((m) => m.id));
        for (const id of ids) pending.delete(id);
        items = [...list, ...[...pending.values()]];
        sortItems();
        if (editing && !ids.has(editing.id)) { closeViewer(); toast("That memory was deleted"); }
        scheduleRender();
        scheduleBackfill();
        cleanupStories();
        maybeReady();
        if (!$("#cloud").hidden) refreshCloud();
      },
      onSpace(data) {
        firstData.space = true;
        if (!data) { maybeReady(); return; }
        space = data;
        if (data.settings) {
          const s = data.settings;
          settings = {
            ...DEFAULT_SETTINGS, ...s,
            studioName: { ...DEFAULT_SETTINGS.studioName, ...(s.studioName || {}) },
            personName: { ...DEFAULT_SETTINGS.personName, ...(s.personName || {}) },
            avatar: { ...DEFAULT_SETTINGS.avatar, ...(s.avatar || {}) },
            avatarRot: { ...DEFAULT_SETTINGS.avatarRot, ...(s.avatarRot || {}) },
          };
          try { localStorage.setItem("om_settings", JSON.stringify(settings)); } catch {}
          if ($("#settings").hidden) applyTheme();
          renderHeader();
        }
        updatePill();
        paintBadges();
        maybeReady();
        if (!$("#chat").hidden) renderChat();
        if (!$("#cloud").hidden) refreshCloud();
      },
      onError(e) {
        console.error(e);
        toast(/permission/.test(e.code || "") ? "No access to this space anymore" : "Lost connection to the shared space");
      },
    });
  }

  async function exitCloud() {
    if (stopWatch) { stopWatch(); stopWatch = null; }
    stopSocial();
    if (mode !== "cloud") { updatePill(); return; }
    mode = "local";
    space = null;
    settings = loadSettings();
    applyTheme();
    try { const all = await idb.all(); items = all.filter((i) => !isStory(i)); stories = all.filter(isStory); sortItems(); } catch { items = []; stories = []; }
    render();
    scheduleBackfill();
    updatePill();
  }

  // Make big photos smaller before uploading (saves data and storage).
  async function shrink(f) {
    if (!/^image\/(jpeg|png|webp)$/.test(f.type) || f.size < 1.5e6) return f;
    try {
      const bmp = await createImageBitmap(f);
      const k = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close();
      const b = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.88));
      return b && b.size < f.size ? new File([b], f.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg", lastModified: f.lastModified }) : f;
    } catch {
      return f;
    }
  }

  function setTileProgress(id, p) {
    const bar = document.querySelector(`.tile[data-id="${id}"] .up i`);
    if (bar) bar.style.width = Math.round(p * 100) + "%";
  }

  // Upload a few items at a time; each shows on both phones as soon as it's done.
  let uploadsRunning = 0;
  async function uploadQueue(list, label) {
    const doneBy = new Map();
    let next = 0, finished = 0;
    const tell = () => clProgress(`${label} ${Math.min(finished + 1, list.length)} / ${list.length}…`);
    for (const e of list) {
      const { item, blob } = e;
      const p = (e.p = { ...item, blob: undefined, thumbBlob: undefined, pending: true, progress: 0, mime: blob.type });
      blobCache.set(item.id, blob);
      pending.set(item.id, p);
      if (!items.some((i) => i.id === item.id)) items.push(p);
    }
    sortItems();
    renderGrid();
    tell();
    toast(`${label} ${list.length} ${list.length === 1 ? "memory" : "memories"}…`);
    const drop = (id) => {
      pending.delete(id);
      items = items.filter((i) => i.id !== id || !i.pending);
      renderGrid();
    };
    const one = async ({ item, blob, p, raw }) => {
      const slow = setTimeout(() => toast("Still saving… check your internet 📶 Keep the app open"), 30000);
      try {
        if (raw) { blob = await shrink(blob); p.mime = blob.type; }
        const t = item.thumbBlob || makeThumb(blob);
        const res = await cloud.upload({ ...p, pending: undefined, progress: undefined }, blob, (f) => { p.progress = f; setTileProgress(item.id, f); }, t);
        doneBy.set(item.id, res);
      } catch (e) {
        console.error(e);
        drop(item.id);
        const code = (e && e.code) || "";
        toast(/unauthorized|permission/.test(code) ? "Upload refused: file over 200 MB or not a photo/video 😢"
          : /retry-limit|network|unavailable/.test(code) ? "Upload failed: no internet connection 📶"
          : "Upload failed 😢 " + (cloud.authMessage(e) || ""));
      } finally { clearTimeout(slow); finished++; tell(); }
    };
    const worker = async () => {
      while (next < list.length) {
        const e = list[next++];
        if (mode !== "cloud") { drop(e.item.id); continue; }
        await one(e);
      }
    };
    uploadsRunning++;
    try { await Promise.all([worker(), worker(), worker()]); } finally { uploadsRunning--; }
    const done = list.map((e) => e.item.id).filter((id) => doneBy.has(id));
    const firstUp = done.length ? doneBy.get(done[0]) : null;
    const ok = done.length;
    clProgress(ok ? `Uploaded ${ok} 💕` : "");
    if (ok) toast(`Shared ${ok} ${ok === 1 ? "memory" : "memories"} 💕`);
    if (ok && firstUp) {
      const vids = list.filter((e) => done.includes(e.item.id) && e.item.type === "video").length;
      const what = ok === 1 ? (vids ? "a video" : "a photo") : vids === ok ? `${ok} videos` : vids ? `${ok} memories` : `${ok} photos`;
      act("add", `added ${what} to ${settings.studioName[firstUp.studio] || "our studio"}`, firstUp);
    }
    return done;
  }

  // Give older memories a preview, one at a time in the background.
  const thumbTried = new Set();
  // videos this phone couldn't make a preview for, so we don't download them again and again
  let thumbFails = {};
  try { thumbFails = JSON.parse(localStorage.getItem("om_thumbFails") || "{}") || {}; } catch {}
  const saveThumbFails = () => { try { localStorage.setItem("om_thumbFails", JSON.stringify(thumbFails)); } catch {} };
  let thumbRunning = false;
  // Wait while the person is uploading, watching or making something: those go first.
  const inUse = () => uploadsRunning > 0 || postingFor || document.hidden ||
    ["#viewer", "#storyViewer", "#storyEditor", "#camera"].some((s) => !$(s).hidden);
  async function whenIdle() { while (inUse()) await new Promise((r) => setTimeout(r, 2000)); }
  async function backfillThumbs() {
    if (thumbRunning) return;
    thumbRunning = true;
    try {
      for (;;) {
        await whenIdle();
        const stale = (i) => i.type === "video" && (i.thumbV || 0) < THUMB_V;
        const it = items.find((i) => !i.pending && !thumbTried.has(i.id) && (thumbFails[i.id] || 0) < 2 && (mode === "cloud" ? !i.thumbUrl || stale(i) : (!i.thumbBlob || stale(i)) && i.blob));
        if (!it) break;
        thumbTried.add(it.id);
        const isVideo = it.type === "video";
        let src = it.blob || blobCache.get(it.id);
        if (!src) { try { const l = await idb.get(it.id); src = l && l.blob; } catch {} }
        let t = null;
        if (src) t = await makeThumb(src, 640, isVideo, lookOf(it));
        else if (mode === "cloud") {
          if (isVideo && it.url) t = await makeThumb(it.url, 640, true, lookOf(it));
          // never download a whole big video just for its preview
          if (!t && (!isVideo || (it.size || Infinity) < 12e6)) { try { src = await cloud.fetchBlob(it); } catch (e) { console.warn("preview: can't read the file", e); src = null; } }
          if (!t && src) t = await makeThumb(src, 640, isVideo, lookOf(it));
        }
        if (!t) { thumbFails[it.id] = (thumbFails[it.id] || 0) + 1; saveThumbFails(); continue; }
        try {
          if (mode === "cloud") {
            const now = items.find((i) => i.id === it.id);
            if (!now || (now.thumbUrl && !stale(now))) continue; // the other phone was faster
            const old = now.thumbPath;
            const meta = await cloud.uploadThumb(it.id, t);
            await cloud.setThumb(it.id, meta);
            if (old && old !== meta.thumbPath) cloud.removeFile(old).catch(() => {});
          } else {
            it.thumbBlob = t; it.thumbV = THUMB_V;
            await idb.put(it);
            renderGrid();
            renderHeader();
          }
        } catch (e) { console.warn("preview not saved", e); }
      }
    } finally {
      thumbRunning = false;
    }
  }
  let backfillTimer = 0;
  const scheduleBackfill = () => {
    clearTimeout(backfillTimer);
    backfillTimer = setTimeout(async () => { await backfillThumbs(); await backfillHashes(); }, 6000);
  };
  const hashTried = new Set();
  let hashRunning = false;
  async function backfillHashes() {
    if (hashRunning) return;
    hashRunning = true;
    try {
      for (;;) {
        const it = items.find((i) => !i.hash && !i.pending && !hashTried.has(i.id));
        if (!it) break;
        hashTried.add(it.id);
        // only the original file gives the right fingerprint (uploads were made smaller)
        let src = mode === "cloud" ? null : it.blob;
        if (!src) { try { const l = await idb.get(it.id); src = l && l.blob; } catch {} }
        if (!src) continue;
        try {
          it.hash = await fingerprint(src);
          if (!it.hash) continue;
          if (mode === "cloud") await cloud.saveItem(it); else await idb.put(it);
        } catch (e) { console.warn("fingerprint not saved", e); }
      }
    } finally { hashRunning = false; }
  }

  async function cloudAdd(entries, studio = current) {
    const big = entries.filter((e) => e.f.size > 200 * 1024 * 1024);
    if (big.length) {
      toast(`${big.length === 1 ? "That video is" : big.length + " files are"} over 200 MB. Try a shorter clip 🙏`);
      entries = entries.filter((e) => e.f.size <= 200 * 1024 * 1024);
      if (!entries.length) return [];
    }
    const list = [];
    let n = 0;
    for (const { f, hash } of entries) {
      const when = f.lastModified && f.lastModified < Date.now() + 60000 ? f.lastModified : Date.now();
      const item = newItem(studio, f, { createdAt: when + n++ / 1000, hash });
      delete item.blob;
      list.push({ item, blob: f, raw: true }); // made smaller just before it uploads
    }
    return uploadQueue(list, "Uploading");
  }

  // ----- the shared space window -----
  const clErr = (msg) => { const e = $("#clErr"); e.hidden = !msg; e.textContent = msg || ""; };
  const clProgress = (msg) => { const p = $("#clProgress"); if (p) { p.hidden = !msg; p.textContent = msg || ""; } };
  const showStep = (s) => $$(".cl-step").forEach((x) => (x.hidden = x.dataset.step !== s));

  async function localOnly() {
    let local = [];
    try { local = (await idb.all()).filter((i) => !isStory(i)); } catch {}
    const have = new Set(items.map((i) => i.id));
    return local.filter((i) => !have.has(i.id));
  }

  async function refreshCloud() {
    $$(".cl-me").forEach((x) => (x.textContent = me ? me.email : ""));
    if (!cloudReady) return showStep("loading");
    if (!me) return showStep("signin");
    if (mode !== "cloud") return showStep("space");
    showStep("ready");
    const code = cloud.currentSpace();
    $("#clCodeView").textContent = cloud.prettyCode(code);
    const n = (space && space.members ? space.members.length : 1);
    $("#clStatus").textContent = n >= 2 ? "💞 You're both connected" : "⏳ Waiting for your partner to join with this code";
    const extra = await localOnly();
    $("#clMigrate").hidden = !extra.length;
    $("#clMigrateNote").textContent = `${extra.length} memories are saved only on this phone. Upload them so you both can see them.`;
  }

  function openCloud() {
    clErr("");
    $("#cloud").hidden = false;
    refreshCloud();
  }
  $("#cloudBtn").onclick = openCloud;

  async function busyRun(btn, fn) {
    clErr("");
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "…";
    try { await fn(); }
    catch (e) { console.error(e); clErr(cloud.authMessage(e)); }
    finally { btn.disabled = false; btn.textContent = label; }
  }
  const creds = () => {
    const email = $("#clEmail").value, pw = $("#clPw").value;
    if (!email || !pw) throw { message: "Enter your email and a password" };
    return [email, pw];
  };
  $("#clSignIn").onclick = (e) => busyRun(e.currentTarget, () => cloud.signIn(...creds()));
  $("#clSignUp").onclick = (e) => busyRun(e.currentTarget, () => cloud.signUp(...creds()));
  $("#clReset").onclick = (e) => busyRun(e.currentTarget, async () => {
    if (!$("#clEmail").value) throw { message: "Type your email first" };
    await cloud.resetPassword($("#clEmail").value);
    clErr("");
    toast("Password reset email sent 📧");
  });
  $("#clCreate").onclick = (e) => busyRun(e.currentTarget, async () => {
    await cloud.createSpace(settings);
    await enterCloud();
    refreshCloud();
    toast("Your space is ready 💞");
  });
  $("#clJoin").onclick = (e) => busyRun(e.currentTarget, async () => {
    await cloud.joinSpace($("#clCode").value);
    await enterCloud();
    refreshCloud();
    toast("Connected 💞");
  });
  $("#clShareCode").onclick = async () => {
    const link = location.origin + location.pathname;
    const text = `Join me on Our Memory 💗\n1. Open ${link}\n2. Tap "Share" at the top and create an account\n3. Enter our code: ${cloud.prettyCode(cloud.currentSpace())}`;
    try {
      if (navigator.share) { await navigator.share({ text }); return; }
    } catch (e) { if (e.name === "AbortError") return; }
    try { await navigator.clipboard.writeText(text); toast("Copied. Paste it to your partner 📋"); }
    catch { prompt("Copy this and send it:", text); }
  };
  $("#clUpload").onclick = (e) => busyRun(e.currentTarget, async () => {
    const extra = await localOnly();
    const list = extra.map(({ blob, ...item }) => ({ item, blob }));
    $("#clMigrate").hidden = true;
    await uploadQueue(list, "Uploading");
    refreshCloud();
  });
  $("#clLeave").onclick = (e) => {
    if (!confirm("Stop using the shared space on this phone? Nothing is deleted, and you can join again with the code.")) return;
    busyRun(e.currentTarget, async () => { await cloud.leaveSpace(); await exitCloud(); refreshCloud(); });
  };
  $$("[data-signout]").forEach((b) => (b.onclick = () => busyRun(b, () => cloud.signOut())));

  async function startCloud() {
    try {
      const mod = await import("./cloud.js");
      if (!mod.enabled) { appReady(); return; }
      cloud = mod;
      updatePill();
      await cloud.init(async ({ user, spaceId }) => {
        me = user;
        cloudReady = true;
        if (user && spaceId) await enterCloud(); // ready after the first photos and settings arrive
        else { await exitCloud(); appReady(); }
        if (!$("#cloud").hidden) refreshCloud();
      });
    } catch (e) {
      console.warn("shared space unavailable", e);
      appReady();
      if (cloud) toast("Couldn't reach the shared space. Showing this phone's photos");
    }
  }

  // ---------- profile photos & "who am I" (Settings) ----------
  function profilePick(s) {
    return items.find((i) => i.id === settings.avatar[s]) || items.find((i) => i.studio === s && i.type === "image");
  }
  function paintCircle(el, s) {
    const pick = profilePick(s);
    if (pick && pick.type === "image") {
      el.style.backgroundImage = `url("${thumbFor(pick) || urlFor(pick)}")`;
      el.style.rotate = avatarTurn(s, pick) ? avatarTurn(s, pick) + "deg" : "";
      el.textContent = "";
    } else {
      el.style.backgroundImage = "";
      el.style.rotate = "";
      el.textContent = s === "emma" ? "👩🏻" : "👨🏻";
    }
  }
  function paintProfileChoices() {
    for (const s of PEOPLE) {
      paintCircle($("#pp-" + s), s);
      $("#pp-name-" + s).textContent = settings.personName[s];
      $("#me-" + s).textContent = settings.personName[s];
      $("#me-" + s).classList.toggle("active", iAm === s);
    }
  }
  $$("[data-pp]").forEach((b) => (b.onclick = () => openAvatarPicker(b.dataset.pp)));

  let iAm = null; // which person uses this phone (not the login)
  try { const v = localStorage.getItem("om_me"); if (PEOPLE.includes(v)) iAm = v; } catch {}
  function setMe(s) {
    iAm = s;
    try { localStorage.setItem("om_me", s); } catch {}
    paintProfileChoices();
    renderRings();
  }
  $$("[data-me]").forEach((b) => (b.onclick = () => setMe(b.dataset.me)));
  let whoNext = null;
  function askWho(then) {
    for (const s of PEOPLE) { paintCircle($("#who-" + s), s); $("#who-name-" + s).textContent = settings.personName[s]; }
    whoNext = then;
    $("#whoSheet").hidden = false;
  }
  $$("[data-who]").forEach((b) =>
    (b.onclick = () => {
      $("#whoSheet").hidden = true;
      setMe(b.dataset.who);
      const f = whoNext; whoNext = null;
      if (f) f(b.dataset.who);
    })
  );

  // ---------- stories ----------
  const liveStories = (s) =>
    stories.filter((x) => x.person === s && Date.now() - x.createdAt < DAY && !x.pending).sort((a, b) => a.createdAt - b.createdAt);
  let seenIds = new Set();
  try { seenIds = new Set(JSON.parse(localStorage.getItem("om_seen") || "[]")); } catch {}
  const myUid = () => (mode === "cloud" && cloud && cloud.currentUser() ? cloud.currentUser().uid : null);
  const seenByMe = (x) => seenIds.has(x.id) || (myUid() && (x.seenBy || []).includes(myUid()));
  function rememberSeen(x) {
    if (seenByMe(x)) return;
    seenIds.add(x.id);
    const alive = new Set(stories.map((y) => y.id));
    try { localStorage.setItem("om_seen", JSON.stringify([...seenIds].filter((id) => alive.has(id)))); } catch {}
    if (mode === "cloud") cloud.markSeen(x.id).catch(() => {});
    if (mode === "cloud" && x.by !== myUid()) act("seen", "viewed your story 👀", { id: x.id, kind: "story" });
  }
  let postingFor = null; // person whose story is uploading
  function renderRings() {
    for (const s of PEOPLE) {
      const ring = $("#ring-" + s);
      if (!ring) continue;
      const live = liveStories(s);
      ring.classList.toggle("story-new", live.length > 0 && live.some((x) => !seenByMe(x)));
      ring.classList.toggle("story-seen", live.length > 0 && live.every(seenByMe));
      ring.classList.toggle("story-up", postingFor === s);
      ring.classList.toggle("mine", !iAm || iAm === s);
    }
  }
  setInterval(() => { renderRings(); cleanupStories(); refreshMsgs(); }, 60000);

  function tapCircle(s) {
    if (liveStories(s).length) return openStories(s);
    if (!iAm || iAm === s) return addStoryFor(s);
    toast(`${settings.personName[s]} has no story right now 🌙`);
  }
  function addStoryFor(s) {
    if (!iAm) return askWho((who) => { if (who === s) addStoryFor(s); else toast(`You can add stories to your own circle 💗`); });
    if (iAm !== s) { toast(`You can add stories to your own circle 💗`); return; }
    openCamera();
  }

  let composeFile = null;
  $("#storyInput").onchange = $("#storyCamPhoto").onchange = (e) => {
    const f = asMedia(e.target.files[0] || new File([], "x"));
    e.target.value = "";
    if (!f) { toast("Please choose a photo or video 🙏"); return; }
    closeCamera();
    composeStory(f);
  };
  function composeStory(f) { openEditor({ file: f }); }

  // ----- camera (tap for photo, hold for video) -----
  const CAM = { stream: null, facing: "user", rec: null, chunks: [], recStart: 0, holdT: 0, tick: 0, MAX: 30000 };
  async function startStream() {
    stopStream();
    // Ask in the camera's own landscape shape; a portrait request makes phones crop a strip
    // out of the sensor, which looks zoomed in. The phone turns the picture upright itself.
    const video = { facingMode: CAM.facing, width: { ideal: 1920 }, height: { ideal: 1080 } };
    try {
      CAM.stream = await navigator.mediaDevices.getUserMedia({ video, audio: true });
    } catch (e) {
      // no microphone permission: photos and silent videos still work
      CAM.stream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    }
    await setZoom1x();
    const v = $("#camView");
    v.srcObject = CAM.stream;
    v.classList.toggle("mirror", CAM.facing === "user");
    await v.play().catch(() => {});
  }
  // Phones that support camera zoom: use 1x (or the widest available if 1x isn't offered).
  async function setZoom1x() {
    const track = CAM.stream && CAM.stream.getVideoTracks()[0];
    if (!track || !track.getCapabilities) return;
    try {
      const caps = track.getCapabilities();
      if (!caps.zoom) return;
      const z = caps.zoom.min <= 1 && caps.zoom.max >= 1 ? 1 : caps.zoom.min;
      await track.applyConstraints({ advanced: [{ zoom: z }] });
    } catch (e) { console.warn("zoom", e); }
  }
  function stopStream() {
    if (CAM.stream) CAM.stream.getTracks().forEach((t) => t.stop());
    CAM.stream = null;
  }
  async function openCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $("#storyCamPhoto").click(); return; }
    $("#camera").hidden = false;
    document.body.style.overflow = "hidden";
    document.querySelector('meta[name="theme-color"]').setAttribute("content", "#000000");
    try {
      await startStream();
    } catch (e) {
      console.warn("camera unavailable", e);
      closeCamera();
      toast(/NotAllowed|Permission/i.test(e.name || "") ? "Allow the camera to take a story 📸" : "Camera isn't available, opening the gallery");
      $("#storyInput").click();
    }
  }
  function closeCamera() {
    if (CAM.rec && CAM.rec.state === "recording") { CAM.discard = true; CAM.rec.stop(); }
    clearTimeout(CAM.holdT);
    clearInterval(CAM.tick);
    stopStream();
    $("#camera").hidden = true;
    $("#camera").classList.remove("recording");
    $("#camRec").hidden = true;
    document.body.style.overflow = "";
    applyTheme();
  }
  function takePhoto() {
    const v = $("#camView");
    if (!v.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    const x = c.getContext("2d");
    // selfies are kept mirrored, the way they looked on the screen while shooting
    if (CAM.facing === "user") { x.translate(c.width, 0); x.scale(-1, 1); }
    x.drawImage(v, 0, 0);
    const fl = $("#camFlash");
    fl.classList.remove("go"); void fl.offsetWidth; fl.classList.add("go");
    c.toBlob((b) => {
      if (!b) return;
      closeCamera();
      composeStory(new File([b], `story-${Date.now()}.jpg`, { type: "image/jpeg", lastModified: Date.now() }));
    }, "image/jpeg", 0.9);
  }
  function recMime() {
    const opts = ["video/mp4;codecs=avc1,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
    return opts.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || "";
  }
  function startRecording() {
    if (!window.MediaRecorder || !CAM.stream) { toast("Video recording isn't supported here 😢"); return; }
    const type = recMime();
    try { CAM.rec = new MediaRecorder(CAM.stream, type ? { mimeType: type, videoBitsPerSecond: 4e6 } : undefined); }
    catch { CAM.rec = new MediaRecorder(CAM.stream); }
    CAM.chunks = [];
    CAM.discard = false;
    CAM.rec.ondataavailable = (e) => { if (e.data && e.data.size) CAM.chunks.push(e.data); };
    CAM.rec.onstop = () => {
      clearInterval(CAM.tick);
      CAM.recMs = Date.now() - CAM.recStart;
      if (CAM.discard) return;
      const mime = (CAM.rec.mimeType || type || "video/webm").split(";")[0];
      const b = new Blob(CAM.chunks, { type: mime });
      closeCamera();
      // selfie videos play mirrored, the way they looked while filming
      if (b.size) openEditor({ file: new File([b], `story-${Date.now()}.${mime.includes("mp4") ? "mp4" : "webm"}`, { type: mime, lastModified: Date.now() }), mirror: CAM.recFacing === "user", own: true, dur: CAM.recMs / 1000 });
    };
    CAM.recFacing = CAM.facing;
    CAM.rec.start(250);
    CAM.recStart = Date.now();
    $("#camera").classList.add("recording");
    $("#camRec").hidden = false;
    CAM.tick = setInterval(() => {
      const ms = Date.now() - CAM.recStart;
      $("#camRecT").textContent = fmtTime(ms / 1000);
      $("#camShutter").style.setProperty("--p", Math.min(100, (ms / CAM.MAX) * 100) + "%");
      if (ms >= CAM.MAX) stopRecording();
    }, 100);
  }
  function stopRecording() {
    if (CAM.rec && CAM.rec.state === "recording") CAM.rec.stop();
    $("#camShutter").style.setProperty("--p", "0%");
  }
  (() => {
    const sh = $("#camShutter");
    let busy = false;
    sh.addEventListener("pointerdown", (e) => e.preventDefault());
    sh.addEventListener("click", async () => {
      if (busy) return;
      if (CAM.rec && CAM.rec.state === "recording") { stopRecording(); return; } // 2nd tap: stop
      busy = true;
      try {
        if (CAM.mode === "video") startRecording(); // 1st tap: start
        else if (CAM.mode === "boom") await captureBoomerang();
        else takePhoto();
      } finally { setTimeout(() => (busy = false), 400); }
    });
    sh.addEventListener("contextmenu", (e) => e.preventDefault());
  })();
  $("#camClose").onclick = closeCamera;
  CAM.mode = "photo";
  const CAM_HINT = { photo: "Tap to take a photo", video: "Tap to start · tap again to stop", boom: "Tap to make a Boomerang ∞" };
  $$("[data-cm]").forEach((b) =>
    (b.onclick = () => {
      if (CAM.rec && CAM.rec.state === "recording") return;
      CAM.mode = b.dataset.cm;
      $$("[data-cm]").forEach((x) => x.classList.toggle("on", x === b));
      $("#camHint").textContent = CAM_HINT[CAM.mode];
      $("#camera").classList.toggle("boom", CAM.mode === "boom");
      $("#camera").classList.toggle("video", CAM.mode === "video");
    })
  );
  // Boomerang: a quick burst of frames that plays forward and back.
  async function captureBoomerang() {
    const v = $("#camView");
    if (!v.videoWidth) return;
    const W = 720, H = 1280, N = 14, frames = [];
    const sw = v.videoWidth, sh = v.videoHeight, k = Math.max(W / sw, H / sh);
    $("#camera").classList.add("recording");
    for (let i = 0; i < N; i++) {
      const c = document.createElement("canvas");
      c.width = W; c.height = H;
      const x = c.getContext("2d");
      if (CAM.facing === "user") { x.translate(W, 0); x.scale(-1, 1); } // selfie: as seen on screen
      x.drawImage(v, (W - sw * k) / 2, (H - sh * k) / 2, sw * k, sh * k);
      frames.push(c);
      $("#camShutter").style.setProperty("--p", ((i + 1) / N) * 100 + "%");
      await new Promise((r) => setTimeout(r, 75));
    }
    $("#camShutter").style.setProperty("--p", "0%");
    closeCamera();
    openEditor({ frames });
  }
  $("#camFlip").onclick = async () => {
    if (CAM.rec && CAM.rec.state === "recording") return;
    CAM.facing = CAM.facing === "user" ? "environment" : "user";
    try { await startStream(); } catch { CAM.facing = CAM.facing === "user" ? "environment" : "user"; await startStream().catch(() => {}); toast("Only one camera here 📷"); }
  };
  $("#camGallery").onclick = () => $("#storyInput").click();
  async function postStory(f, person, look) {
    const blob = await shrink(f);
    const st = newItem("story", blob, { kind: "story", person, createdAt: Date.now() });
    if (look) st.look = JSON.stringify(look);
    postingFor = person;
    renderRings();
    toast("Posting your story… ✨");
    try {
      if (mode === "cloud") {
        delete st.blob;
        blobCache.set(st.id, blob);
        await cloud.upload(st, blob, null, makeThumb(blob, 640, false, lookOf(st)));
      } else {
        await idb.put(st);
        stories.push(st);
      }
      toast("Your story is up for 24 hours 💗");
      act("story", "posted a new story ✨");
    } catch (e) {
      console.error(e);
      toast("Couldn't post the story 😢");
    } finally {
      postingFor = null;
      renderRings();
    }
  }

  // My own stories older than a day are removed for good.
  let cleaningStories = false;
  async function cleanupStories() {
    if (cleaningStories) return;
    cleaningStories = true;
    try { await removeOldStories(); } finally { cleaningStories = false; }
  }
  async function removeOldStories() {
    const old = stories.filter((x) => Date.now() - x.createdAt >= DAY && (mode !== "cloud" || x.by === myUid()));
    for (const x of old) {
      try {
        if (mode === "cloud") await cloud.deleteItem(x.keepFile ? { ...x, path: null, thumbPath: null } : x);
        else { await idb.del(x.id); stories = stories.filter((y) => y.id !== x.id); }
      } catch {}
    }
  }

  // ----- viewer -----
  const SV = { person: null, list: [], idx: 0, elapsed: 0, last: 0, paused: false, ready: false, raf: 0, held: false };
  const PHOTO_MS = 5000;
  const agoText = (t) => {
    const m = Math.max(1, Math.round((Date.now() - t) / 60000));
    if (m < 60) return `${m}m`;
    if (m < 1440) return `${Math.floor(m / 60)}h`;
    const d = Math.floor(m / 1440);
    return `${d} ${d === 1 ? "day" : "days"}`;
  };

  // Load stories before they are opened, so they appear at once.
  const warmed = new Map(); // id -> the loading <img> or <video>
  function warm(x, withVideo) {
    if (!x || warmed.has(x.id) || urls.has(x.id) || blobCache.has(x.id) || !x.url) return;
    if (x.type === "video" && !withVideo) { if (x.thumbUrl) new Image().src = x.thumbUrl; return; }
    const m = document.createElement(x.type === "video" ? "video" : "img");
    if (x.type === "video") { m.preload = "auto"; m.playsInline = true; }
    m.src = x.url;
    warmed.set(x.id, m);
  }
  function warmStories() {
    if (mode !== "cloud") return;
    const live = new Set(stories.map((x) => x.id));
    for (const id of warmed.keys()) if (!live.has(id)) warmed.delete(id);
    for (const s of PEOPLE) liveStories(s).filter((x) => !seenByMe(x)).slice(0, 3).forEach((x) => warm(x));
  }

  function openStories(s) {
    const list = liveStories(s);
    if (!list.length) return;
    SV.person = s;
    SV.list = list;
    const firstNew = list.findIndex((x) => !seenByMe(x));
    SV.idx = firstNew >= 0 ? firstNew : 0;
    $("#storyViewer").hidden = false;
    document.body.style.overflow = "hidden";
    document.querySelector('meta[name="theme-color"]').setAttribute("content", "#000000");
    paintCircle($("#svAv"), s);
    $("#svName").textContent = settings.personName[s];
    showStory();
    cancelAnimationFrame(SV.raf);
    SV.last = performance.now();
    SV.raf = requestAnimationFrame(loop);
  }

  function closeStories() {
    cancelAnimationFrame(SV.raf);
    const v = $("#svMedia video");
    if (v) v.pause();
    $("#svMedia").innerHTML = "";
    $("#storyViewer").hidden = true;
    $("#svInner").style.transform = "";
    document.body.style.overflow = "";
    applyTheme();
    renderRings();
  }

  function showStory() {
    const x = SV.list[SV.idx];
    SV.elapsed = 0;
    SV.ready = false;
    SV.paused = false;
    const bars = $("#svBars");
    bars.innerHTML = SV.list.map((_, i) => `<span class="sv-bar"><i style="width:${i < SV.idx ? 100 : 0}%"></i></span>`).join("");
    $("#svAgo").textContent = agoText(x.createdAt);
    const mine = mode === "cloud" ? x.by === myUid() : iAm === x.person;
    $("#svDel").hidden = !mine;
    paintSeen();

    const box = $("#svMedia");
    box.innerHTML = "";
    const src = urlFor(x);
    let m, shown;
    const look = lookOf(x);
    SV.plays = 0;
    const ready = () => { SV.ready = true; box.classList.remove("wait"); };
    box.classList.add("wait"); // a small spinner shows if it takes a moment
    if (x.type === "video") {
      m = warmed.get(x.id) || document.createElement("video");
      warmed.delete(x.id);
      m.playsInline = true; m.autoplay = true; m.muted = false;
      if (thumbFor(x) && !look) m.poster = thumbFor(x);
      m.onloadeddata = ready;
      if (m.readyState >= 2) ready();
      m.onended = () => {
        if (look && ++SV.plays < look.loops) { m.currentTime = 0; m.play().catch(() => {}); } // boomerang: again
        else nextStory();
      };
      if (look) {
        shown = document.createElement("div");
        shown.className = "sv-look";
        const small = thumbFor(x);
        if (small) { const ph = document.createElement("img"); ph.className = "sv-ph"; ph.alt = ""; ph.src = small; shown.append(ph); }
        m.style.scale = look.mirror ? "-1 1" : "";
        m.style.filter = filterCss(look.filter);
        shown.append(m, lookLayer(look));
      }
      if (m.src !== src) m.src = src;
      m.play().catch(() => { m.muted = true; m.play().catch(() => {}); });
    } else {
      m = document.createElement("img");
      m.alt = "";
      m.draggable = false;
      // the small preview fills the screen until the full picture is here
      const small = thumbFor(x);
      if (small && small !== src) {
        const ph = document.createElement("img");
        ph.className = "sv-ph"; ph.alt = ""; ph.draggable = false; ph.src = small;
        box.appendChild(ph);
      }
      m.onload = m.onerror = ready;
      m.src = src;
    }
    box.appendChild(shown || m);
    warm(SV.list[SV.idx + 1], true);
    rememberSeen(x);
  }

  function loop(now) {
    const dt = now - SV.last;
    SV.last = now;
    if (!$("#storyViewer").hidden) {
      const x = SV.list[SV.idx];
      const v = $("#svMedia video");
      let p = 0;
      if (x && x.type === "video" && v) {
        const look = lookOf(x), n = look ? look.loops : 1;
        const d = isFinite(v.duration) && v.duration > 0 ? v.duration : (look && look.dur) || 0;
        p = d ? (Math.min(SV.plays, n - 1) * d + v.currentTime) / (d * n) : 0;
      }
      else if (SV.ready && !SV.paused) { SV.elapsed += dt; p = SV.elapsed / PHOTO_MS; }
      else p = SV.elapsed / PHOTO_MS;
      const bar = $$("#svBars .sv-bar i")[SV.idx];
      if (bar) bar.style.width = Math.min(100, p * 100) + "%";
      if (x && x.type !== "video" && p >= 1) nextStory();
      SV.raf = requestAnimationFrame(loop);
    }
  }

  // keep the open story in step with the server (e.g. partner just watched it)
  function refreshOpenStory() {
    if ($("#storyViewer").hidden || !SV.list.length) return;
    const byId = new Map(stories.map((x) => [x.id, x]));
    SV.list = SV.list.map((x) => byId.get(x.id) || x);
    paintSeen();
  }
  function paintSeen() {
    const x = SV.list[SV.idx];
    const seen = $("#svSeen");
    const mine = x && (mode === "cloud" ? x.by === myUid() : iAm === x.person);
    $("#svKeep").hidden = !mine;
    paintStoryHeart();
    $("#svReply").hidden = !(x && !mine && mode === "cloud");
    const n = x && x.replies ? x.replies.length : 0;
    $("#svRCount").hidden = !(mine && n);
    $("#svRCount").textContent = `💬 ${n} ${n === 1 ? "reply" : "replies"}`;
    if (!$("#svReplies").hidden) paintReplies();
    if (!(mine && mode === "cloud")) { seen.hidden = true; return; }
    const others = (x.seenBy || []).filter((u) => u !== myUid());
    const other = PEOPLE.find((p) => p !== x.person);
    seen.textContent = others.length ? `👀 Seen by ${settings.personName[other]}` : "Not seen yet";
    seen.classList.toggle("yes", others.length > 0);
    seen.hidden = false;
  }

  // ----- replies / reactions -----
  const QUICK = ["💗", "😍", "😂", "😮", "🥺", "🔥"];
  $("#svQuick").innerHTML = QUICK.map((e) => `<button type="button" data-q="${e}">${e}</button>`).join("");
  function svNotice(msg, bad) {
    const n = $("#svSent");
    n.textContent = msg;
    n.classList.toggle("bad", !!bad);
    n.classList.remove("show"); void n.offsetWidth; n.classList.add("show");
  }
  const likedByMe = (x) => !!(x && (x.replies || []).some((r) => r.from === myUid() && r.text === "💗"));
  function paintStoryHeart() {
    const x = SV.list[SV.idx];
    const on = likedByMe(x);
    $("#svHeart").classList.toggle("on", on);
    $("#svHeart").setAttribute("aria-label", on ? "You liked this story" : "Like this story");
  }
  async function sendReply(text) {
    const x = SV.list[SV.idx];
    text = (text || "").trim().slice(0, 200);
    if (!x || !text || mode !== "cloud") return false;
    const other = settings.personName[x.person] || "";
    try {
      await cloud.addReply(x.id, text);
      cloud.sendMessage({
        text, person: iAm || PEOPLE.find((p) => p !== x.person),
        story: { id: x.id, person: x.person, type: x.type, at: x.createdAt, thumb: x.thumbUrl || (x.type === "image" ? x.url : "") || "" },
      }).catch((e) => console.warn("chat copy failed", e));
      x.replies = [...(x.replies || []), { from: myUid(), text, at: Date.now() }];
      svNotice(text === "💗" ? `💗 Liked ${other}'s story` : `✓ Sent to ${other}`);
      paintStoryHeart();
      return true;
    } catch (e) {
      console.error(e);
      svNotice("Couldn't send. Check your internet 😢", true);
      return false;
    }
  }
  $$("#svQuick [data-q]").forEach((b) => (b.onclick = () => { sendReply(b.dataset.q); $("#svReplyIn").blur(); }));
  $("#svHeart").onclick = () => {
    const h = $("#svHeart");
    if (likedByMe(SV.list[SV.idx])) { svNotice("You already liked this 💗"); return; }
    h.classList.add("on");
    h.classList.remove("pop"); void h.offsetWidth; h.classList.add("pop");
    sendReply("💗");
  };
  async function submitReply() {
    const box = $("#svReplyIn"), v = box.value;
    if (!v.trim()) return;
    $("#svSend").disabled = true;
    const ok = await sendReply(v);
    $("#svSend").disabled = false;
    if (ok) { box.value = ""; growReply(); box.blur(); }
  }
  $("#svSend").onclick = submitReply;
  $("#svReplyIn").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submitReply(); } });
  function growReply() {
    const t = $("#svReplyIn");
    t.style.height = "auto";
    t.style.height = Math.min(110, t.scrollHeight) + "px";
    $("#storyViewer").classList.toggle("has-text", !!t.value.trim());
  }
  $("#svReplyIn").addEventListener("input", growReply);
  // keep the reply box above the phone keyboard
  function keyboardLift() {
    const vv = window.visualViewport;
    if (!vv || $("#storyViewer").hidden) return;
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    $("#storyViewer").style.setProperty("--kb", kb + "px");
  }
  if (window.visualViewport) {
    visualViewport.addEventListener("resize", keyboardLift);
    visualViewport.addEventListener("scroll", keyboardLift);
  }
  $("#svReplyIn").addEventListener("focus", () => { setPaused(true, false); $("#storyViewer").classList.add("typing"); });
  $("#svReplyIn").addEventListener("blur", () => {
    // wait a moment so a tap on the send button or a quick reaction still lands before they hide
    setTimeout(() => {
      if (document.activeElement === $("#svReplyIn")) return;
      $("#storyViewer").classList.remove("typing");
      if ($("#svReplies").hidden) setPaused(false);
    }, 200);
  });
  // tapping send / a reaction must not close the keyboard first
  $$("#svReply button").forEach((b) => b.addEventListener("pointerdown", (e) => { if (document.activeElement === $("#svReplyIn")) e.preventDefault(); }));
  function paintReplies() {
    const x = SV.list[SV.idx];
    const list = (x && x.replies) || [];
    const other = PEOPLE.find((p) => p !== (x && x.person));
    $("#svRepliesList").innerHTML = list.length
      ? list.slice().reverse().map(() => `<div class="sv-r"><span class="sv-r-name"></span><span class="sv-r-text"></span><span class="sv-r-ago"></span></div>`).join("")
      : '<p class="note">No replies yet</p>';
    $$("#svRepliesList .sv-r").forEach((row, i) => {
      const r = list[list.length - 1 - i];
      row.querySelector(".sv-r-name").textContent = settings.personName[other];
      row.querySelector(".sv-r-text").textContent = r.text;
      row.querySelector(".sv-r-ago").textContent = agoText(r.at);
    });
  }
  $("#svRCount").onclick = () => { setPaused(true, false); paintReplies(); $("#svReplies").hidden = false; };
  $("#svRepliesClose").onclick = () => { $("#svReplies").hidden = true; setPaused(false); };

  // A toast when the partner replies to one of my stories.
  const replySeen = new Map();
  function noticeReplies() {
    for (const x of stories) {
      const n = (x.replies || []).length;
      const before = replySeen.get(x.id);
      replySeen.set(x.id, n);
      if (before === undefined || n <= before || x.by !== myUid()) continue;
      const r = x.replies[n - 1];
      if (r.from === myUid()) continue;
      const other = PEOPLE.find((p) => p !== x.person);
      toast(`💬 ${settings.personName[other]}: ${r.text}`);
    }
  }

  // Keep a story forever in the Together studio.
  $("#svKeep").onclick = async (e) => {
    e.stopPropagation();
    const x = SV.list[SV.idx];
    if (!x) return;
    try {
      const copy = newItem("together", new Blob([], { type: x.mime || (x.type === "video" ? "video/mp4" : "image/jpeg") }), { type: x.type, createdAt: x.createdAt });
      delete copy.blob;
      if (x.look) copy.look = x.look;
      if (mode === "cloud") {
        Object.assign(copy, { path: x.path, url: x.url, thumbUrl: x.thumbUrl, thumbPath: x.thumbPath, thumbV: x.thumbV, mime: x.mime, size: x.size, by: x.by });
        await cloud.saveItem(copy);
        await cloud.keepFile(x.id);
      } else {
        copy.blob = x.blob;
        if (x.thumbBlob) copy.thumbBlob = x.thumbBlob;
        await idb.put(copy);
        items.push(copy); sortItems(); render();
      }
      toast(`Saved to ${settings.studioName.together} 📌`);
      act("keep", `saved a story to ${settings.studioName.together} 📌`);
    } catch (err) { console.error(err); toast("Couldn't save 😢"); }
  };

  function nextStory() {
    if (SV.idx < SV.list.length - 1) { SV.idx++; showStory(); return; }
    // then the other person's new stories, like moving to the next circle
    const other = PEOPLE.find((p) => p !== SV.person);
    const next = liveStories(other);
    if (next.length && next.some((x) => !seenByMe(x))) { openStories(other); return; }
    closeStories();
  }
  function prevStory() {
    if (SV.idx > 0) SV.idx--;
    showStory();
  }
  // hideUi: press-and-hold hides the bars; typing or reading replies keeps them visible
  function setPaused(on, hideUi = true) {
    SV.paused = on;
    const v = $("#svMedia video");
    if (v) on ? v.pause() : v.play().catch(() => {});
    $("#storyViewer").classList.toggle("holding", on && hideUi);
  }

  // tap left/right, hold to pause, swipe down to close
  (() => {
    const inner = $("#svInner");
    let x0 = 0, y0 = 0, down = false, holdT = 0;
    inner.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".sv-btn, .sv-foot, .sv-replies")) return;
      down = true; SV.held = false; x0 = e.clientX; y0 = e.clientY;
      holdT = setTimeout(() => { SV.held = true; setPaused(true); }, 220);
    });
    inner.addEventListener("pointermove", (e) => {
      if (!down) return;
      const dy = e.clientY - y0;
      if (dy > 10) { clearTimeout(holdT); if (!SV.paused) setPaused(true); inner.style.transform = `translateY(${dy}px) scale(${1 - Math.min(dy, 400) / 2000})`; }
    });
    const up = (e) => {
      if (!down) return;
      down = false;
      clearTimeout(holdT);
      const dy = e.clientY - y0, dx = e.clientX - x0;
      inner.style.transform = "";
      if (dy > 100) { closeStories(); return; }
      if (SV.held || dy > 10) { setPaused(false); return; }
      if (Math.abs(dx) < 15) (e.clientX < window.innerWidth * 0.33 ? prevStory : nextStory)();
      setPaused(false);
    };
    inner.addEventListener("pointerup", up);
    inner.addEventListener("pointercancel", up);
  })();
  $("#svClose").onclick = (e) => { e.stopPropagation(); closeStories(); };
  $("#svDel").onclick = async (e) => {
    e.stopPropagation();
    const x = SV.list[SV.idx];
    setPaused(true);
    if (!confirm("Delete this story?")) { setPaused(false); return; }
    try {
      if (mode === "cloud") await cloud.deleteItem(x.keepFile ? { ...x, path: null, thumbPath: null } : x);
      else await idb.del(x.id);
    } catch (err) { console.error(err); toast("Couldn't delete 😢"); setPaused(false); return; }
    stories = stories.filter((y) => y.id !== x.id);
    SV.list = SV.list.filter((y) => y.id !== x.id);
    if (!SV.list.length) { closeStories(); toast("Story deleted"); return; }
    SV.idx = Math.min(SV.idx, SV.list.length - 1);
    showStory();
  };
  document.addEventListener("keydown", (e) => {
    if ($("#storyViewer").hidden) return;
    if (e.key === "Escape") closeStories();
    if (e.key === "ArrowRight") nextStory();
    if (e.key === "ArrowLeft") prevStory();
  });

  // ---------- story editor (text, pen, stickers, filters, boomerang) ----------
  const SE = { base: null, kind: "image", items: [], strokes: [], filter: 0, raf: 0, sel: null, textEdit: null, pen: { color: "#ffffff", size: 10 }, txt: { color: "#ffffff", bg: 0, align: "center" } };
  const SE_COLORS = ["#ffffff", "#000000", "#fb6f92", "#ff8fab", "#ffb36b", "#ffd36e", "#7fd8be", "#8ec5ff", "#b8a1ff", "#e5484d"];
  const seStage = () => $("#seStage");

  function openEditor(src) {
    closeEditorMedia();
    SE.items = []; SE.strokes = []; SE.filter = 0; SE.sel = null;
    SE.mirror = !!src.mirror;
    SE.own = !!src.own; SE.dur = src.dur || 0; SE.file = src.file || null;
    const box = $("#seBase");
    box.innerHTML = "";
    if (src.frames) {
      SE.kind = "frames";
      SE.frames = src.frames;
      const c = document.createElement("canvas");
      c.width = src.frames[0].width; c.height = src.frames[0].height;
      box.appendChild(c);
      SE.base = c;
      const seq = boomSeq(src.frames.length);
      const t0 = performance.now();
      const anim = () => {
        if ($("#storyEditor").hidden) return;
        const f = src.frames[seq[Math.floor(((performance.now() - t0) / 1000) * 15) % seq.length]];
        c.getContext("2d").drawImage(f, 0, 0);
        SE.raf = requestAnimationFrame(anim);
      };
      SE.raf = requestAnimationFrame(anim);
    } else {
      const f = src.file;
      SE.kind = f.type.startsWith("video") ? "video" : "image";
      SE.fileUrl = URL.createObjectURL(f);
      SE.file = f;
      const m = document.createElement(SE.kind === "video" ? "video" : "img");
      if (SE.kind === "video") { m.loop = true; m.autoplay = true; m.playsInline = true; m.muted = false; }
      m.src = SE.fileUrl;
      box.appendChild(m);
      if (SE.kind === "video") m.play().catch(() => { m.muted = true; m.play().catch(() => {}); });
      if (SE.mirror) m.style.transform = "scaleX(-1)";
      SE.base = m;
    }
    applySeFilter(false);
    $("#storyEditor").hidden = false;
    document.body.style.overflow = "hidden";
    document.querySelector('meta[name="theme-color"]').setAttribute("content", "#000000");
    requestAnimationFrame(() => { sizeDraw(); renderItems(); });
  }
  const boomSeq = (n) => [...Array(n).keys(), ...[...Array(Math.max(0, n - 2)).keys()].map((i) => n - 2 - i)];
  function closeEditorMedia() {
    cancelAnimationFrame(SE.raf);
    const v = $("#seBase video");
    if (v) v.pause();
    if (SE.fileUrl) { URL.revokeObjectURL(SE.fileUrl); SE.fileUrl = null; }
  }
  function closeEditor() {
    closeEditorMedia();
    $("#storyEditor").hidden = true;
    $$("#storyEditor .se-mode, #storyEditor .se-sheet").forEach((x) => (x.hidden = true));
    document.body.style.overflow = "";
    applyTheme();
  }
  $("#seClose").onclick = () => {
    if ((SE.items.length || SE.strokes.length) && !confirm("Discard this story?")) return;
    closeEditor();
  };

  // ----- filters (swipe left / right) -----
  function applySeFilter(announce) {
    const f = FILTERS[SE.filter];
    if (SE.base) SE.base.style.filter = f.css;
    if (announce) {
      const n = $("#seFilterName");
      n.textContent = f.label;
      n.classList.remove("show"); void n.offsetWidth; n.classList.add("show");
    }
  }

  // ----- drawing -----
  function sizeDraw() {
    const c = $("#seDraw"), r = seStage().getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
    redraw();
  }
  function paintStrokes(ctx, W, H, look = SE) {
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (const s of look.strokes) {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.size * (W / 400);
      ctx.beginPath();
      s.pts.forEach(([x, y], i) => (i ? ctx.lineTo(x * W, y * H) : ctx.moveTo(x * W, y * H)));
      if (s.pts.length === 1) ctx.lineTo(s.pts[0][0] * W + 0.1, s.pts[0][1] * H);
      ctx.stroke();
    }
  }
  function redraw() {
    const c = $("#seDraw"), x = c.getContext("2d");
    x.clearRect(0, 0, c.width, c.height);
    paintStrokes(x, c.width, c.height);
  }
  (() => {
    const c = $("#seDraw");
    let cur = null;
    c.addEventListener("pointerdown", (e) => {
      if ($("#sePenMode").hidden) return;
      c.setPointerCapture(e.pointerId);
      const r = c.getBoundingClientRect();
      cur = { color: SE.pen.color, size: SE.pen.size, pts: [[(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]] };
      SE.strokes.push(cur);
      redraw();
    });
    c.addEventListener("pointermove", (e) => {
      if (!cur) return;
      const r = c.getBoundingClientRect();
      cur.pts.push([(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]);
      redraw();
    });
    const end = () => { cur = null; };
    c.addEventListener("pointerup", end);
    c.addEventListener("pointercancel", end);
  })();
  function colorRow(box, cur, onPick) {
    box.innerHTML = SE_COLORS.map((col) => `<button class="se-color${col === cur ? " on" : ""}" style="background:${col}" data-col="${col}"></button>`).join("");
    $$(`#${box.id} .se-color`).forEach((b) =>
      (b.onclick = () => { $$(`#${box.id} .se-color`).forEach((x) => x.classList.toggle("on", x === b)); onPick(b.dataset.col); })
    );
  }
  $("#sePen").onclick = () => {
    $("#sePenMode").hidden = false;
    $("#storyEditor").classList.add("drawing");
    colorRow($("#sePenColors"), SE.pen.color, (c) => (SE.pen.color = c));
    $("#sePenSize").value = SE.pen.size;
  };
  $("#sePenSize").oninput = (e) => (SE.pen.size = +e.target.value);
  $("#sePenUndo").onclick = () => { SE.strokes.pop(); redraw(); };
  $("#sePenDone").onclick = () => { $("#sePenMode").hidden = true; $("#storyEditor").classList.remove("drawing"); };

  // ----- text -----
  function openText(item) {
    SE.textEdit = item || null;
    if (item) Object.assign(SE.txt, { color: item.color, bg: item.bg, align: item.align });
    const t = $("#seTxt");
    t.textContent = item ? item.text : "";
    paintTextBox();
    colorRow($("#seTxtColors"), SE.txt.color, (c) => { SE.txt.color = c; paintTextBox(); });
    $("#seTextMode").hidden = false;
    setTimeout(() => { t.focus(); const r = document.createRange(); r.selectNodeContents(t); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }, 30);
  }
  function textColors(it) {
    // background on: the chosen color becomes the background, text turns black or white
    if (!it.bg) return { fg: it.color, bg: "transparent" };
    const dark = ["#000000", "#e5484d"].includes(it.color);
    return { fg: it.color === "#ffffff" ? "#000000" : dark ? "#ffffff" : "#ffffff", bg: it.color };
  }
  function paintTextBox() {
    const t = $("#seTxt"), { fg, bg } = textColors(SE.txt);
    t.style.color = fg; t.style.background = bg; t.style.textAlign = SE.txt.align;
    $("#seTxtAlign").textContent = { center: "≡", left: "⇤", right: "⇥" }[SE.txt.align];
    $("#seTxtBg").classList.toggle("on", !!SE.txt.bg);
  }
  $("#seText").onclick = () => openText();
  $("#seTxtBg").onclick = () => { SE.txt.bg = SE.txt.bg ? 0 : 1; paintTextBox(); };
  $("#seTxtAlign").onclick = () => { SE.txt.align = { center: "left", left: "right", right: "center" }[SE.txt.align]; paintTextBox(); };
  $("#seTxtDone").onclick = () => {
    const text = $("#seTxt").innerText.replace(/\n{3,}/g, "\n\n").trim();
    $("#seTextMode").hidden = true;
    const it = SE.textEdit;
    if (it) {
      if (!text) SE.items = SE.items.filter((x) => x !== it);
      else Object.assign(it, { text, color: SE.txt.color, bg: SE.txt.bg, align: SE.txt.align });
    } else if (text) {
      SE.items.push({ id: uid(), kind: "text", text, color: SE.txt.color, bg: SE.txt.bg, align: SE.txt.align, x: 0.5, y: 0.42, s: 1, r: 0 });
    }
    SE.textEdit = null;
    renderItems();
  };

  // ----- stickers -----
  (() => {
    const now = () => new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    const today = () => new Date().toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
    const special = [{ label: "🕐 TIME", make: () => ({ kind: "text", text: now(), color: "#ffffff", bg: 1, align: "center" }) },
                     { label: "📅 DATE", make: () => ({ kind: "text", text: today(), color: "#fb6f92", bg: 1, align: "center" }) },
                     { label: "D-DAY", make: () => ({ kind: "text", text: `💗 ${$("#dday").textContent}`, color: "#ffffff", bg: 1, align: "center" }) }];
    const all = [...STICKERS.filter((e) => e.length <= 2), "🫶", "💞", "😚", "🙈", "🌹", "🍫", "🎂", "🥂", "✈️", "🇰🇷", "🇲🇦", "📍", "🌊", "☀️", "❄️", "🐶", "🐱", "🦄", "🍕", "🎶"];
    const grid = $("#seStkGrid");
    grid.innerHTML = special.map((s, i) => `<button class="se-stk se-stk-w" data-sp="${i}">${s.label}</button>`).join("") +
      all.map((e) => `<button class="se-stk" data-e="${e}">${e}</button>`).join("");
    $$("#seStkGrid [data-sp]").forEach((b) => (b.onclick = () => { addItem(special[+b.dataset.sp].make()); }));
    $$("#seStkGrid [data-e]").forEach((b) => (b.onclick = () => addItem({ kind: "emoji", text: b.dataset.e })));
    function addItem(it) {
      SE.items.push({ id: uid(), x: 0.3 + Math.random() * 0.4, y: 0.3 + Math.random() * 0.3, s: 1, r: Math.round(Math.random() * 16 - 8), ...it });
      $("#seStkSheet").hidden = true;
      renderItems();
    }
  })();
  $("#seStk").onclick = () => { $("#seStkSheet").hidden = !$("#seStkSheet").hidden; };

  // ----- items on the story: drag, pinch to resize/rotate, drag to 🗑 -----
  const baseSize = (it, W) => (it.kind === "emoji" ? W * 0.2 : W * 0.075);
  function renderItems() {
    const box = $("#seItems"), W = seStage().clientWidth;
    box.innerHTML = "";
    for (const it of SE.items) {
      const el = document.createElement("div");
      el.className = "se-item " + it.kind;
      const { fg, bg } = it.kind === "text" ? textColors(it) : { fg: "", bg: "" };
      el.style.cssText = `left:${it.x * 100}%;top:${it.y * 100}%;font-size:${baseSize(it, W)}px;transform:translate(-50%,-50%) rotate(${it.r}deg) scale(${it.s});` +
        (it.kind === "text" ? `color:${fg};background:${bg};text-align:${it.align};` : "");
      el.textContent = it.text;
      el.dataset.id = it.id;
      box.appendChild(el);
      itemGestures(el, it);
    }
  }
  function itemGestures(el, it) {
    const pts = new Map();
    let start = null, moved = false;
    const snap = () => {
      const [a, b] = [...pts.values()];
      return { x: it.x, y: it.y, s: it.s, r: it.r, a: { ...a }, b: b ? { ...b } : null,
        d: b ? Math.hypot(b.x - a.x, b.y - a.y) : 0, ang: b ? Math.atan2(b.y - a.y, b.x - a.x) : 0 };
    };
    el.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      start = snap(); moved = false;
      $("#storyEditor").classList.add("dragging");
    });
    el.addEventListener("pointermove", (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const r = seStage().getBoundingClientRect();
      const [a, b] = [...pts.values()];
      if (b && start.b) {
        const d = Math.hypot(b.x - a.x, b.y - a.y), ang = Math.atan2(b.y - a.y, b.x - a.x);
        it.s = Math.min(6, Math.max(0.3, start.s * (d / (start.d || 1))));
        it.r = start.r + ((ang - start.ang) * 180) / Math.PI;
      } else {
        const dx = a.x - start.a.x, dy = a.y - start.a.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
        it.x = Math.min(1, Math.max(0, start.x + dx / r.width));
        it.y = Math.min(1, Math.max(0, start.y + dy / r.height));
      }
      el.style.left = it.x * 100 + "%"; el.style.top = it.y * 100 + "%";
      el.style.transform = `translate(-50%,-50%) rotate(${it.r}deg) scale(${it.s})`;
      const t = $("#seTrash").getBoundingClientRect();
      $("#seTrash").classList.toggle("hot", a.x > t.left - 20 && a.x < t.right + 20 && a.y > t.top - 30);
    });
    const up = (e) => {
      if (!pts.has(e.pointerId)) return;
      const last = pts.get(e.pointerId);
      pts.delete(e.pointerId);
      if (pts.size) { start = snap(); return; }
      $("#storyEditor").classList.remove("dragging");
      const hot = $("#seTrash").classList.contains("hot");
      $("#seTrash").classList.remove("hot");
      if (hot) { SE.items = SE.items.filter((x) => x !== it); renderItems(); return; }
      if (!moved && it.kind === "text" && Math.abs(last.x - start.a.x) < 6) openText(it);
    };
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  }
  // swipe on the story for filters, tap to write
  (() => {
    let x0 = 0, y0 = 0, on = false;
    const st = seStage();
    st.addEventListener("pointerdown", (e) => { if (!$("#sePenMode").hidden) return; on = true; x0 = e.clientX; y0 = e.clientY; });
    st.addEventListener("pointerup", (e) => {
      if (!on) return;
      on = false;
      const dx = e.clientX - x0, dy = e.clientY - y0;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) {
        SE.filter = (SE.filter + (dx < 0 ? 1 : FILTERS.length - 1)) % FILTERS.length;
        applySeFilter(true);
      } else if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
        if (!$("#seStkSheet").hidden) { $("#seStkSheet").hidden = true; return; }
        openText();
      }
    });
  })();
  window.addEventListener("resize", () => { if (!$("#storyEditor").hidden) { sizeDraw(); renderItems(); } });

  // ----- making the final story -----
  function drawCover(ctx, src, sw, sh, W, H) {
    const k = Math.max(W / sw, H / sh);
    ctx.drawImage(src, (W - sw * k) / 2, (H - sh * k) / 2, sw * k, sh * k);
  }
  function drawOverlays(ctx, W, H, look = SE) {
    paintStrokes(ctx, W, H, look);
    for (const it of look.items) {
      ctx.save();
      ctx.translate(it.x * W, it.y * H);
      ctx.rotate((it.r * Math.PI) / 180);
      ctx.scale(it.s, it.s);
      const fs = baseSize(it, W);
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      if (it.kind === "emoji") {
        ctx.font = `${fs}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
        ctx.fillText(it.text, 0, 0);
      } else {
        const { fg, bg } = textColors(it);
        ctx.font = `700 ${fs}px Quicksand, "Noto Sans KR", sans-serif`;
        const lines = it.text.split("\n"), lh = fs * 1.25;
        const widths = lines.map((l) => ctx.measureText(l).width), w = Math.max(...widths);
        const h = lh * lines.length, padX = fs * 0.45, padY = fs * 0.25;
        if (bg !== "transparent") {
          ctx.fillStyle = bg;
          ctx.beginPath(); ctx.roundRect(-w / 2 - padX, -h / 2 - padY, w + padX * 2, h + padY * 2, fs * 0.4); ctx.fill();
        } else { ctx.shadowColor = "rgba(0,0,0,.35)"; ctx.shadowBlur = fs * 0.15; }
        ctx.fillStyle = fg;
        lines.forEach((l, i) => {
          const y = -h / 2 + lh * (i + 0.5);
          const x = it.align === "left" ? -w / 2 + widths[i] / 2 : it.align === "right" ? w / 2 - widths[i] / 2 : 0;
          ctx.fillText(l, x, y);
        });
      }
      ctx.restore();
    }
  }
  function busy(on, text, p) {
    $("#seBusy").hidden = !on;
    if (text) $("#seBusyText").textContent = text;
    $("#seBusyBar").style.width = Math.round((p || 0) * 100) + "%";
  }
  async function exportStory(loops = 3) {
    try { await document.fonts.load('700 40px "Quicksand"'); } catch {}
    const filt = FILTERS[SE.filter].css;
    const needsVideo = SE.kind !== "image";
    if (!needsVideo) {
      const img = SE.base, W = 1080, H = 1920;
      const c = document.createElement("canvas"); c.width = W; c.height = H;
      const x = c.getContext("2d");
      x.fillStyle = "#000"; x.fillRect(0, 0, W, H);
      x.filter = filt; drawCover(x, img, img.naturalWidth, img.naturalHeight, W, H); x.filter = "none";
      drawOverlays(x, W, H);
      const b = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9));
      return new File([b], `story-${Date.now()}.jpg`, { type: "image/jpeg" });
    }
    const look = { mirror: SE.mirror, filter: FILTERS[SE.filter].id, items: SE.items, strokes: SE.strokes };
    return recordVideo({ url: SE.kind === "video" ? SE.fileUrl : null, frames: SE.kind === "frames" ? SE.frames : null, look, dur: SE.dur, loops },
      (p) => busy(true, "Making your story…", p));
  }
  // Draw every frame onto a canvas and record it together with the sound (takes as long as the video).
  async function recordVideo({ url, frames, look, dur, loops }, onStep) {
    try { await document.fonts.load('700 40px "Quicksand"'); } catch {}
    const W = 720, H = 1280, filt = filterCss(look.filter);
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const x = c.getContext("2d");
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    const dest = ac.createMediaStreamDestination();
    let vid = null;
    const seq = frames ? boomSeq(frames.length) : null;
    if (seq) dur = (seq.length * loops) / 15;
    else {
      vid = document.createElement("video");
      vid.src = url; vid.playsInline = true; vid.muted = false;
      await new Promise((r) => { vid.onloadedmetadata = r; vid.onerror = r; });
      dur = Math.min((isFinite(vid.duration) && vid.duration) || dur || 15, 30);
      try { ac.createMediaElementSource(vid).connect(dest); } catch {}
    }
    const stream = new MediaStream([...c.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
    const type = recMime();
    const rec = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: 4e6 } : undefined);
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise((r) => (rec.onstop = r));
    if (vid) { vid.currentTime = 0; await vid.play().catch(() => { vid.muted = true; return vid.play().catch(() => {}); }); }
    rec.start(250);
    const t0 = performance.now();
    await new Promise((resolve) => {
      const frame = () => {
        const t = (performance.now() - t0) / 1000;
        x.fillStyle = "#000"; x.fillRect(0, 0, W, H);
        x.save();
        x.filter = filt;
        if (vid) {
          if (look.mirror) { x.translate(W, 0); x.scale(-1, 1); }
          drawCover(x, vid, vid.videoWidth || W, vid.videoHeight || H, W, H);
        } else { const f = frames[seq[Math.floor(t * 15) % seq.length]]; drawCover(x, f, f.width, f.height, W, H); }
        x.restore();
        drawOverlays(x, W, H, look);
        onStep(t / dur);
        if (t >= dur) return resolve();
        requestAnimationFrame(frame);
      };
      frame();
    });
    rec.stop();
    await done;
    if (vid) vid.pause();
    ac.close().catch(() => {});
    const mime = (rec.mimeType || type || "video/webm").split(";")[0];
    return new File([new Blob(chunks, { type: mime })], `story-${Date.now()}.${mime.includes("mp4") ? "mp4" : "webm"}`, { type: mime });
  }
  // Can both phones play this file as it is? iPhone's HEVC often can't be played on Android.
  async function playsAnywhere(f) {
    if (!/mp4|quicktime|m4v/.test(f.type)) return false;
    const MB = 1024 * 1024;
    const s = await new Blob([f.slice(0, 2 * MB), f.slice(Math.max(2 * MB, f.size - 4 * MB))]).arrayBuffer();
    const text = new TextDecoder("latin1").decode(s);
    return text.includes("avc1") && !/hvc1|hev1|dvh1|dvhe|av01/.test(text);
  }
  // What to post: the video as filmed plus its look, so there is nothing to wait for.
  async function storyToPost() {
    if (SE.kind === "frames") {
      // boomerang: record it once and let the viewer repeat it
      return { f: await exportStory(1), look: { loops: 3, dur: boomSeq(SE.frames.length).length / 15 } };
    }
    if (SE.kind !== "video") return { f: await exportStory() };
    const v = $("#seBase video"), dur = (v && isFinite(v.duration) && v.duration) || SE.dur;
    let f = SE.file;
    const r3 = (n) => Math.round(n * 1000) / 1000;
    const look = {
      mirror: SE.mirror, filter: FILTERS[SE.filter].id, dur: r3(dur),
      items: SE.items.map(({ id, ...i }) => ({ ...i, x: r3(i.x), y: r3(i.y), s: r3(i.s), r: r3(i.r) })),
      strokes: SE.strokes.map((s) => ({ color: s.color, size: s.size, pts: s.pts.map(([a, b]) => [r3(a), r3(b)]) })),
    };
    const quick = f && dur && dur <= 30.5 && f.size <= 3e6 + 1.6e6 * dur && JSON.stringify(look).length < 1e5 && (SE.own || (await playsAnywhere(f)));
    if (!quick) return { f: await exportStory() };
    if (f.type === "video/quicktime") f = new File([f], f.name.replace(/\.\w+$/, "") + ".mp4", { type: "video/mp4" });
    return { f, look };
  }
  async function finish(after, make = exportStory) {
    const v = $("#seBase video");
    if (v) v.pause();
    busy(true, "Making your story…", 0);
    try {
      const f = await make();
      busy(false);
      await after(f);
    } catch (e) {
      console.error(e);
      busy(false);
      toast("Couldn't make the story 😢");
      if (v) v.play().catch(() => {});
    }
  }
  $("#seShare").onclick = () => finish(async ({ f, look }) => { const who = iAm; closeEditor(); await postStory(f, who, look); }, storyToPost);
  $("#seSave").onclick = () => finish(async (f) => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(f); a.download = f.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast("Saved to your phone ⬇");
    const v = $("#seBase video"); if (v) v.play().catch(() => {});
  });

  // ---------- notifications & chat ----------
  let allMsgs = [], messages = [], reactions = [], activity = [], stopMsgs = null, stopAct = null, socialReady = false;
  const otherPerson = () => (iAm ? PEOPLE.find((p) => p !== iAm) : null);
  const personOf = (x) => x.person || (x.by === myUid() ? iAm : otherPerson()) || "emma";
  const nameOf = (p) => (p ? settings.personName[p] : "Your partner");

  // Tell my partner what I just did (shared space only).
  function act(type, text, it) {
    if (mode !== "cloud" || !cloud) return;
    const a = { type, text, person: iAm || null };
    if (it && it.id) a.ref = it.id;
    if (it && it.kind === "story") a.refKind = "story";
    if (it && (it.thumbUrl || (it.type === "image" && it.url))) a.thumb = it.thumbUrl || it.url;
    cloud.logActivity(a).catch((e) => console.warn("activity not saved", e));
  }

  function startSocial() {
    stopSocial();
    socialReady = false;
    $("#actBtn").classList.remove("off");
    $("#chatBtn").classList.remove("off");
    let firstAct = true, firstMsg = true;
    const known = new Set();
    stopAct = cloud.watchActivity((list) => {
      activity = list;
      // a toast for anything new my partner did while the app is open
      for (const a of list) {
        if (known.has(a.id)) continue;
        known.add(a.id);
        if (!firstAct && a.by !== myUid() && Date.now() - a.at < 120000) toast(`🔔 ${nameOf(personOf(a))} ${a.text}`);
      }
      firstAct = false;
      paintBadges();
      if (!$("#actSheet").hidden) renderActivity();
      pruneActivity();
    }, (e) => socialError(e));
    const seenMsg = new Set();
    stopMsgs = cloud.watchMessages((list) => {
      allMsgs = list;
      splitMsgs();
      for (const m of list) {
        if (seenMsg.has(m.id)) continue;
        seenMsg.add(m.id);
        if (firstMsg || m.by === myUid()) continue;
        if (m.kind === "react") {
          const t = messages.find((x) => x.id === m.target);
          if (t && t.by === myUid()) toast(`${nameOf(personOf(m))} reacted ${m.emoji} to your message`);
        } else if ($("#chat").hidden) toast(`💬 ${nameOf(personOf(m))}: ${m.story ? "replied to your story · " : ""}${m.text}`);
      }
      firstMsg = false;
      paintBadges();
      if (!$("#chat").hidden) { renderChat(); markChatRead(); }
    }, (e) => socialError(e));
  }
  function stopSocial() {
    if (stopAct) stopAct();
    if (stopMsgs) stopMsgs();
    stopAct = stopMsgs = null;
    allMsgs = []; messages = []; reactions = []; activity = [];
    $("#actBtn").classList.add("off");
    $("#chatBtn").classList.add("off");
  }
  let socialWarned = false;
  function socialError(e) {
    console.warn("chat/notifications", e);
    if (/permission/.test((e && e.code) || "") && !socialWarned) {
      socialWarned = true;
      toast("Chat needs the new database rules (see setup) 🙏");
    }
  }
  // my own notifications older than 30 days are cleaned up
  let pruned = false;
  const ACT_KEEP = 3 * DAY;
  const freshAct = (a) => Date.now() - a.at <= ACT_KEEP;
  function pruneActivity() {
    if (pruned) return;
    pruned = true;
    // notifications are kept for 3 days, then removed for good
    for (const a of activity) if (Date.now() - a.at > ACT_KEEP) cloud.deleteActivity(a.id).catch(() => {});
  }

  const actSeenKey = () => "om_act_seen_" + (myUid() || "");
  const actSeenAt = () => { try { return +localStorage.getItem(actSeenKey()) || 0; } catch { return 0; } };
  const readAt = (uid) => (space && space.reads && space.reads[uid]) || 0;
  function paintBadges() {
    const nAct = activity.filter((a) => a.by !== myUid() && a.at > actSeenAt() && freshAct(a)).length;
    const nMsg = messages.filter((m) => m.by !== myUid() && m.at > readAt(myUid())).length;
    const put = (el, n) => { el.hidden = !n; el.textContent = n > 9 ? "9+" : n; };
    put($("#actBadge"), nAct);
    put($("#chatBadge"), nMsg);
  }

  // ----- notification list -----
  function renderActivity() {
    const list = activity.filter((a) => a.by !== myUid() && freshAct(a));
    const box = $("#actList");
    if (!list.length) { box.innerHTML = '<p class="note act-empty">Nothing yet. When your partner adds photos, posts a story or likes something, it shows up here 💌</p>'; return; }
    const seenAt = actSeenAt();
    box.innerHTML = "";
    for (const a of list) {
      const row = document.createElement("button");
      row.className = "act-row" + (a.at > seenAt ? " new" : "");
      row.innerHTML = `<span class="pp-img act-av"></span><span class="act-txt"><b></b> <span></span><small></small></span>`;
      paintCircle(row.querySelector(".act-av"), personOf(a));
      row.querySelector("b").textContent = nameOf(personOf(a));
      row.querySelector(".act-txt > span").textContent = a.text;
      row.querySelector("small").textContent = agoText(a.at) + " ago";
      if (a.thumb) {
        const im = document.createElement("img");
        im.className = "act-thumb"; im.alt = "";
        im.onerror = () => im.remove(); // the photo was deleted since
        im.src = a.thumb;
        row.appendChild(im);
      }
      row.onclick = () => openActivity(a);
      box.appendChild(row);
    }
  }
  function openActivity(a) {
    $("#actSheet").hidden = true;
    if (a.refKind === "story" || a.type === "story") {
      const p = a.type === "seen" ? iAm : personOf(a);
      if (p && liveStories(p).length) openStories(p); else toast("That story has ended 🌙");
      return;
    }
    const it = items.find((i) => i.id === a.ref);
    if (!it) { if (a.ref) toast("That memory isn't here anymore"); return; }
    if (it.studio !== current) switchStudio(it.studio);
    openViewer(it.id);
  }
  const needSpace = () => {
    if (mode === "cloud") return false;
    toast("Connect your shared space first 💞");
    if (cloud) openCloud();
    return true;
  };
  $("#actBtn").onclick = () => {
    if (needSpace()) return;
    renderActivity();
    $("#actSheet").hidden = false;
    try { localStorage.setItem(actSeenKey(), String(Date.now())); } catch {}
    paintBadges();
  };

  // ----- chat -----
  const isEmojiOnly = (t) => /^(\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️|\s){1,8}$/u.test(t) && !/^[\d#*\s]+$/.test(t);
  function dayLabel(t) {
    const d = new Date(t), today = new Date();
    const y = new Date(); y.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return "Today";
    if (d.toDateString() === y.toDateString()) return "Yesterday";
    return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
  }
  const timeLabel = (t) => new Date(t).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  function renderChat() {
    const box = $("#chatList");
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    box.innerHTML = "";
    if (!messages.length) {
      box.innerHTML = `<div class="chat-empty"><span class="pp-img"></span><b></b><p>Say hi 💗<br />Replies to stories show up here too.</p></div>`;
      paintCircle(box.querySelector(".pp-img"), otherPerson() || "emma");
      box.querySelector("b").textContent = nameOf(otherPerson());
      return;
    }
    let lastDay = "", lastBy = null, lastAt = 0;
    const partnerRead = space && space.reads ? Math.max(0, ...Object.entries(space.reads).filter(([u]) => u !== myUid()).map(([, v]) => v)) : 0;
    const myLast = [...messages].reverse().find((m) => m.by === myUid());
    for (const m of messages) {
      const dl = dayLabel(m.at);
      if (dl !== lastDay) { const d = document.createElement("div"); d.className = "chat-day"; d.textContent = dl; box.appendChild(d); lastDay = dl; lastBy = null; }
      const mine = m.by === myUid();
      const row = document.createElement("div");
      row.className = "msg " + (mine ? "me" : "them") + (lastBy === m.by && m.at - lastAt < 120000 ? " cont" : "");
      if (m.story) {
        const card = document.createElement("div");
        card.className = "msg-story";
        const owner = m.story.person;
        card.innerHTML = `<small></small>${m.story.thumb ? '<img alt="" />' : '<span class="msg-story-ph">✨</span>'}`;
        card.querySelector("small").textContent = mine ? `You replied to ${owner === iAm ? "your" : nameOf(owner) + "'s"} story` : `Replied to your story`;
        if (m.story.thumb) card.querySelector("img").src = m.story.thumb;
        card.onclick = () => { if (liveStories(owner).length) { closeChat(); openStories(owner); } else toast("That story has ended 🌙"); };
        row.appendChild(card);
      }
      row.dataset.id = m.id;
      if (m.replyTo) {
        const q = document.createElement("div");
        q.className = "msg-quote";
        q.innerHTML = "<small></small><span></span>";
        const toMe = m.replyTo.by === myUid();
        q.querySelector("small").textContent = mine
          ? (toMe ? "You replied to yourself" : `You replied to ${nameOf(otherPerson())}`)
          : (toMe ? "Replied to you" : `Replied to ${nameOf(otherPerson())}`);
        q.querySelector("span").textContent = m.replyTo.text;
        q.onclick = () => jumpTo(m.replyTo.id);
        row.appendChild(q);
      }
      const b = document.createElement("div");
      b.className = "bubble" + (isEmojiOnly(m.text) ? " big" : "");
      b.textContent = m.text;
      b.title = timeLabel(m.at);
      holdToReply(b, m);
      row.appendChild(b);
      const rs = reactions.filter((r) => r.target === m.id);
      if (rs.length) {
        const pill = document.createElement("button");
        pill.className = "msg-react";
        const uniq = [...new Set(rs.map((r) => r.emoji))];
        pill.textContent = uniq.join("") + (rs.length > 1 ? " " + rs.length : "");
        pill.title = rs.map((r) => `${r.by === myUid() ? "You" : nameOf(personOf(r))} ${r.emoji}`).join(" · ");
        pill.onclick = () => toast(pill.title);
        row.appendChild(pill);
      }
      if (m._pending) { const s = document.createElement("small"); s.className = "msg-st"; s.textContent = "Sending…"; row.appendChild(s); }
      else if (mine && myLast && m.id === myLast.id) {
        const s = document.createElement("small");
        s.className = "msg-st";
        s.textContent = partnerRead >= m.at ? "Seen" : "Sent";
        row.appendChild(s);
      }
      box.appendChild(row);
      lastBy = m.by; lastAt = m.at;
    }
    if (nearBottom || !renderChat._did) box.scrollTop = box.scrollHeight;
    renderChat._did = true;
  }
  let readT = 0;
  function markChatRead() {
    const last = messages.filter((m) => m.by !== myUid()).pop();
    if (!last || readAt(myUid()) >= last.at) return;
    clearTimeout(readT);
    readT = setTimeout(() => cloud.markRead(Date.now()).catch(() => {}), 400);
  }
  function openChat() {
    if (!iAm) { askWho(() => openChat()); return; }
    const p = otherPerson();
    paintCircle($("#chatAv"), p);
    $("#chatName").textContent = nameOf(p);
    $("#chatSub").textContent = "Only the two of you 💞";
    renderChat._did = false;
    $("#chat").hidden = false;
    document.body.style.overflow = "hidden";
    $("#homeBtn").classList.remove("on"); $("#chatBtn").classList.add("on");
    renderChat();
    markChatRead();
  }
  function closeChat() {
    cancelReply();
    closeMsgMenu();
    $("#chat").style.animation = "";
    $("#chat").hidden = true;
    $("#chatBtn").classList.remove("on"); $("#homeBtn").classList.add("on");
    document.body.style.overflow = "";
    $("#chatIn").blur();
  }
  $("#chatBtn").onclick = () => { if (!needSpace()) openChat(); };

  // Swipe between Home and Chat: right-to-left on Home slides the chat in,
  // left-to-right in the chat slides it away. The chat follows the finger.
  (() => {
    const chat = $("#chat");
    let on = false, decided = false, dir = null, sx = 0, sy = 0, dx = 0, t0 = 0;
    const W = () => window.innerWidth;
    const homeFree = () =>
      $("#viewer").hidden && $("#storyViewer").hidden && $("#camera").hidden && $("#storyEditor").hidden &&
      $("#iosHelp").hidden && $$(".modal").every((m) => m.hidden);
    // places where a sideways move means something else
    const skip = (el) => el.closest("input, textarea, select, button.bn, .opts, .vc, .mm, .se-items, [data-noswipe]");
    document.addEventListener("touchstart", (e) => {
      on = false;
      if (e.touches.length !== 1 || skip(e.target)) return;
      if (!chat.hidden) { if (!$("#msgMenu").hidden) return; dir = "close"; }
      else if (homeFree()) dir = "open";
      else return;
      const t = e.touches[0];
      sx = t.clientX; sy = t.clientY; dx = 0; t0 = Date.now();
      on = true; decided = false;
    }, { passive: true });
    document.addEventListener("touchmove", (e) => {
      if (!on) return;
      const t = e.touches[0], ddx = t.clientX - sx, ddy = t.clientY - sy;
      if (!decided) {
        if (Math.abs(ddx) < 12 && Math.abs(ddy) < 12) return;
        // mostly up/down: leave it to scrolling
        if (Math.abs(ddx) < Math.abs(ddy) * 1.3 || (dir === "open" && ddx > 0) || (dir === "close" && ddx < 0)) { on = false; return; }
        decided = true;
        if (dir === "open") {
          if (mode !== "cloud" || !iAm) { on = false; $("#chatBtn").click(); return; } // shows what's missing
          chat.classList.add("drag");
          // no pop-up animation for a swiped-in chat: it would replay when the slide ends (the jolt)
          chat.style.animation = "none";
          chat.style.transform = "translateX(100%)";
          openChat();
        } else chat.classList.add("drag");
      }
      e.preventDefault();
      dx = ddx;
      const x = dir === "open" ? Math.max(0, W() + dx) : Math.max(0, dx);
      chat.style.transform = `translateX(${x}px)`;
    }, { passive: false });
    const end = () => {
      if (!on) return;
      on = false;
      if (!decided) return;
      const v = dx / Math.max(1, Date.now() - t0); // px per ms: a quick flick counts too
      const done = dir === "open" ? dx < -W() * 0.3 || v < -0.5 : dx > W() * 0.3 || v > 0.5;
      chat.classList.remove("drag");
      chat.classList.add("slide");
      const showing = dir === "open" ? done : !done;
      chat.style.transform = showing ? "translateX(0)" : "translateX(100%)";
      setTimeout(() => {
        chat.classList.remove("slide");
        if (!showing) closeChat();
        chat.style.transform = "";
      }, 230);
    };
    document.addEventListener("touchend", end);
    document.addEventListener("touchcancel", end);
  })();
  $("#homeBtn").onclick = () => {
    if (!$("#chat").hidden) closeChat();
    $$(".modal").forEach((m) => (m.hidden = true));
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  $("#chatBack").onclick = closeChat;
  function growChat() {
    const t = $("#chatIn");
    t.style.height = "auto";
    t.style.height = Math.min(120, t.scrollHeight) + "px";
    const has = !!t.value.trim();
    $("#chatSend").hidden = !has;
    $("#chatHeart").hidden = has;
  }
  // ----- reply to a message (long-press) -----
  let replyTo = null;
  function startReply(m) {
    replyTo = { id: m.id, by: m.by, text: (m.text || "").slice(0, 140) };
    $("#chatReplyWho").textContent = m.by === myUid() ? "Replying to yourself" : `Replying to ${nameOf(otherPerson())}`;
    $("#chatReplyText").textContent = replyTo.text;
    $("#chatReplying").hidden = false;
    if (navigator.vibrate) navigator.vibrate(12);
  }
  function cancelReply() {
    replyTo = null;
    $("#chatReplying").hidden = true;
  }
  $("#chatReplyX").onclick = cancelReply;
  // Hold a message: the reply bar appears while holding; the keyboard opens once,
  // when the finger lifts. The lift must not count as a tap on the message, or it
  // would take the focus away again and the keyboard would drop (the "jolt").
  function holdToReply(el, m) {
    let t = 0, x0 = 0, y0 = 0, fired = false, lastTap = 0;
    const go = () => {
      if (fired) return;
      fired = true;
      el.classList.add("held");
      setTimeout(() => el.classList.remove("held"), 250);
      if (navigator.vibrate) navigator.vibrate(12);
      openMsgMenu(m, el);
    };
    const lifted = (e) => {
      clearTimeout(t);
      if (!fired) {
        // a quick second tap on the same message = ❤️
        const now = Date.now();
        if (e && e.type !== "touchcancel" && now - lastTap < 320) { lastTap = 0; react(m, "❤️", true); if (e.cancelable) e.preventDefault(); }
        else lastTap = now;
        return;
      }
      fired = false;
      if (e && e.cancelable) e.preventDefault(); // the lift must not tap the menu under the finger
    };
    el.addEventListener("pointerdown", (e) => {
      fired = false;
      x0 = e.clientX; y0 = e.clientY;
      clearTimeout(t);
      t = setTimeout(go, 450);
    });
    el.addEventListener("pointermove", (e) => { if (Math.abs(e.clientX - x0) + Math.abs(e.clientY - y0) > 10) clearTimeout(t); });
    el.addEventListener("touchend", lifted, { passive: false });
    el.addEventListener("touchcancel", lifted);
    el.addEventListener("pointerup", (e) => { if (e.pointerType === "mouse") lifted(e); else clearTimeout(t); });
    el.addEventListener("pointercancel", () => clearTimeout(t));
    el.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") clearTimeout(t); });
    // phones may show their own long-press menu; use it as the reply gesture instead
    el.addEventListener("contextmenu", (e) => { e.preventDefault(); go(); });
    el.addEventListener("click", (e) => { if (el.classList.contains("held")) e.preventDefault(); });
  }
  // ----- replies to stories end with the story (24 hours) -----
  // when a story reply should disappear; null = can't tell yet (stories not loaded)
  function storyReplyEnd(m) {
    if (!m.story) return Infinity;
    if (m.story.at) return m.story.at + DAY;
    if (!firstData.items) return null;
    const s = stories.find((x) => x.id === m.story.id);
    return s ? s.createdAt + DAY : 0; // story already gone
  }
  const storyReplyGone = (m) => { const end = storyReplyEnd(m); return end !== null && Date.now() >= end; };
  function splitMsgs() {
    const shown = allMsgs.filter((m) => m.kind !== "react" && !storyReplyGone(m));
    const ids = new Set(shown.map((m) => m.id));
    messages = shown;
    reactions = allMsgs.filter((m) => m.kind === "react" && ids.has(m.target));
    cleanupStoryReplies();
  }
  // each phone deletes what it sent: ended story replies and reactions to them
  const cleaned = new Set();
  function cleanupStoryReplies() {
    if (mode !== "cloud" || !cloud) return;
    const live = new Set(allMsgs.filter((m) => m.kind !== "react").map((m) => m.id));
    for (const m of allMsgs) {
      if (m.by !== myUid() || cleaned.has(m.id)) continue;
      const gone = m.kind === "react" ? !live.has(m.target) || storyReplyGone(allMsgs.find((x) => x.id === m.target) || {}) : storyReplyGone(m);
      if (!gone) continue;
      cleaned.add(m.id);
      cloud.deleteMessage(m.id).catch(() => cleaned.delete(m.id));
    }
  }
  function refreshMsgs() {
    if (!allMsgs.length) return;
    const before = messages.length;
    splitMsgs();
    if (messages.length !== before) {
      paintBadges();
      if (!$("#chat").hidden) renderChat();
    }
  }

  // ----- message menu: reactions, reply, copy, unsend -----
  const REACTS = ["❤️", "😂", "😮", "😢", "😍", "👍"];
  let mmFor = null;
  const myReaction = (m) => reactions.find((r) => r.target === m.id && r.by === myUid());
  // one reaction per person per message; the same emoji again removes it
  // (onlyAdd: double-tap ❤️ never removes)
  async function react(m, emoji, onlyAdd) {
    const mine = myReaction(m);
    try {
      if (mine && mine.emoji === emoji) { if (!onlyAdd) await cloud.deleteMessage(mine.id); return; }
      if (mine) await cloud.deleteMessage(mine.id);
      await cloud.sendMessage({ kind: "react", target: m.id, emoji, text: emoji, person: iAm });
    } catch (e) {
      console.error(e);
      toast("Couldn't react. Check your internet 📶");
    }
  }
  function openMsgMenu(m, el) {
    mmFor = m;
    const mine = m.by === myUid();
    const cur = myReaction(m);
    $("#mmReact").innerHTML = REACTS.map((e) => `<button data-r="${e}" class="${cur && cur.emoji === e ? "on" : ""}">${e}</button>`).join("");
    $$("#mmReact [data-r]").forEach((b) => (b.onclick = () => { closeMsgMenu(); react(m, b.dataset.r); }));
    const bub = $("#mmBubble");
    bub.className = "mm-bubble bubble" + (isEmojiOnly(m.text) ? " big" : "") + (mine ? " me" : " them");
    bub.textContent = m.text;
    $("#mmDelete").hidden = !mine;
    const box = $("#mmBox");
    box.classList.toggle("me", mine);
    const menu = $("#msgMenu");
    menu.hidden = false;
    // keep the pressed message where it was, moved just enough for the menu to fit
    const r = el.getBoundingClientRect(), bh = box.offsetHeight, rh = $("#mmReact").offsetHeight + 8;
    const top = Math.min(Math.max(r.top - rh, 12 + (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--sat")) || 0)), window.innerHeight - bh - 16);
    box.style.top = Math.max(12, top) + "px";
  }
  function closeMsgMenu() { $("#msgMenu").hidden = true; mmFor = null; }
  $("#msgMenu").addEventListener("click", (e) => { if (e.target === $("#msgMenu")) closeMsgMenu(); });
  $("#mmReply").onclick = () => {
    const m = mmFor;
    closeMsgMenu();
    if (!m) return;
    startReply(m);
    $("#chatIn").focus({ preventScroll: true });
  };
  $("#mmCopy").onclick = async () => {
    const m = mmFor;
    closeMsgMenu();
    try { await navigator.clipboard.writeText(m.text); toast("Copied 📋"); } catch { toast("Couldn't copy"); }
  };
  $("#mmDelete").onclick = async () => {
    const m = mmFor;
    closeMsgMenu();
    if (!m || m.by !== myUid()) return;
    if (!confirm("Unsend this message? It will be removed for both of you.")) return;
    try {
      await cloud.deleteMessage(m.id);
      for (const r of reactions.filter((x) => x.target === m.id && x.by === myUid())) cloud.deleteMessage(r.id).catch(() => {});
      if (replyTo && replyTo.id === m.id) cancelReply();
      toast("Message unsent");
    } catch (e) { console.error(e); toast("Couldn't unsend 😢"); }
  };

  function jumpTo(id) {
    const row = $(`#chatList .msg[data-id="${id}"]`);
    if (!row) { toast("That message is too old to show here"); return; }
    row.scrollIntoView({ behavior: "smooth", block: "center" });
    row.classList.remove("flash"); void row.offsetWidth; row.classList.add("flash");
  }

  async function sendChat(text) {
    text = (text || "").trim().slice(0, 1000);
    if (!text) return;
    const msg = { text, person: iAm };
    if (replyTo) msg.replyTo = replyTo;
    const was = replyTo;
    cancelReply();
    try {
      await cloud.sendMessage(msg);
    } catch (e) {
      console.error(e);
      if (was) { replyTo = was; $("#chatReplying").hidden = false; }
      toast(/permission/.test(e.code || "") ? "Chat needs the new database rules 🙏" : "Couldn't send. Check your internet 📶");
      return false;
    }
    return true;
  }
  $("#chatIn").addEventListener("input", growChat);
  $("#chatIn").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#chatSend").click(); } });
  $("#chatSend").onclick = () => {
    const t = $("#chatIn"), v = t.value;
    if (!v.trim()) return;
    t.value = ""; growChat();
    sendChat(v).then((ok) => { if (ok === false) { t.value = v; growChat(); } });
  };
  $("#chatHeart").onclick = () => {
    const h = $("#chatHeart");
    h.classList.remove("pop"); void h.offsetWidth; h.classList.add("pop");
    sendChat("💗");
  };
  $$("#chatBar button").forEach((b) => b.addEventListener("pointerdown", (e) => { if (document.activeElement === $("#chatIn")) e.preventDefault(); }));
  function chatKeyboard() {
    const vv = window.visualViewport;
    if (!vv || $("#chat").hidden) return;
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    $("#chat").style.setProperty("--kb", kb + "px");
    const box = $("#chatList");
    requestAnimationFrame(() => { box.scrollTop = box.scrollHeight - box.clientHeight - chatFromBottom; });
  }
  // how far from the bottom the person is reading (kept when the keyboard moves)
  let chatFromBottom = 0;
  $("#chatList").addEventListener("scroll", () => {
    const box = $("#chatList");
    chatFromBottom = Math.max(0, box.scrollHeight - box.clientHeight - box.scrollTop);
  }, { passive: true });
  if (window.visualViewport) { visualViewport.addEventListener("resize", chatKeyboard); visualViewport.addEventListener("scroll", chatKeyboard); }
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#chat").hidden) closeChat(); });

  // ---------- start ----------
  // ---------- entry screen ----------
  let appShown = false;
  async function appReady() {
    if (appShown) return;
    appShown = true;
    // wait (briefly) for the fonts so text doesn't change shape after the screen appears
    try { await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 1200))]); } catch {}
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    // leave the love note up long enough to read it
    const left = 1700 - performance.now();
    if (left > 0) await new Promise((r) => setTimeout(r, left));
    const s = $("#splash");
    if (!s) return;
    s.classList.add("hide");
    setTimeout(() => s.remove(), 400);
  }
  setTimeout(appReady, 6000); // never keep it up longer than this (slow or no internet)

  async function init() {
    applyTheme();
    try { const c = localStorage.getItem("om_current"); if (STUDIOS.includes(c)) current = c; } catch {}
    buildOptions();
    renderHeader();
    try {
      await seedOnce();
      const all = await idb.all();
      items = all.filter((i) => !isStory(i)).sort((a, b) => b.createdAt - a.createdAt);
      stories = all.filter(isStory);
    } catch (e) {
      console.error(e);
      toast("This browser can't store photos 😢");
    }
    render();
    setupUpdates();
    setTimeout(() => iosInstallHelp(false), 1200);
    startCloud();
    scheduleBackfill();
    cleanupStories();
  }

  // ---------- updates ----------
  // Check for a new version whenever the app is opened or brought back,
  // and reload into it automatically when nothing is being edited.
  function setupUpdates() {
    if (!("serviceWorker" in navigator) || !location.protocol.startsWith("http")) return;
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    const busy = () => !$("#viewer").hidden || $$(".modal").some((m) => !m.hidden);
    const reload = () => { if (reloading) return; reloading = true; location.reload(); };
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController) return; // first install, nothing to refresh
      if (!busy()) reload();
      else {
        toast("New version ready ✨ It will load when you close this");
        const t = setInterval(() => { if (!busy()) { clearInterval(t); reload(); } }, 1000);
      }
    });
    navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((reg) => {
      const check = () => reg.update().catch(() => {});
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
      setInterval(check, 30 * 60 * 1000);
    }).catch(() => {});
  }
  init();
})();
