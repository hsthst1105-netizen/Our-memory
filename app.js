/* Our Memory — 커플 사진관 앱
 * 사진·영상은 이 기기의 IndexedDB에 저장되고, 설정은 localStorage에 저장돼요.
 * media/manifest.json 이 있으면 처음 실행할 때 그 안의 사진을 한 번 가져와요.
 */
(() => {
  "use strict";

  // ---------- 상수 ----------
  const STUDIOS = ["emma", "hong"];
  const FRAMES = [
    { id: "polaroid", label: "폴라로이드" },
    { id: "heart", label: "러블리 💗" },
    { id: "film", label: "필름 🎞" },
    { id: "round", label: "둥글게" },
    { id: "none", label: "없음" },
  ];
  const FILTERS = [
    { id: "none", label: "원본", css: "none" },
    { id: "warm", label: "따뜻하게", css: "sepia(.22) saturate(1.25) brightness(1.03)" },
    { id: "pink", label: "핑크빛", css: "saturate(1.3) hue-rotate(-12deg) brightness(1.06)" },
    { id: "vintage", label: "빈티지", css: "sepia(.5) contrast(.9) brightness(1.06)" },
    { id: "clear", label: "선명하게", css: "contrast(1.15) saturate(1.2)" },
    { id: "cool", label: "쿨톤", css: "hue-rotate(12deg) saturate(.9) brightness(1.05)" },
    { id: "mono", label: "흑백", css: "grayscale(1) contrast(1.05)" },
  ];
  const STICKERS = ["💗", "💕", "💖", "😘", "🥰", "😍", "✨", "⭐", "🌸", "🌷", "🎀", "🧸", "🍓", "🍰", "☕", "🎈", "👑", "💍", "🐰", "🐻", "🌙", "☁️", "🦋", "💌", "📸", "LOVE", "XOXO"];
  const THEMES = [
    { id: "pink", color: "#ff8fab" },
    { id: "peach", color: "#ffab76" },
    { id: "lavender", color: "#b8a1ff" },
    { id: "mint", color: "#7fd8be" },
    { id: "sky", color: "#8ec5ff" },
  ];

  const $ = (s) => document.querySelector(s);
  const $$ = (s) => [...document.querySelectorAll(s)];

  // ---------- 설정 ----------
  const DEFAULT_SETTINGS = {
    studioName: { emma: "Emma 사진관", hong: "Hong 사진관" },
    personName: { emma: "Emma", hong: "Hong" },
    avatar: { emma: null, hong: null },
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
      };
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }
  function saveSettings() {
    try { localStorage.setItem("om_settings", JSON.stringify(settings)); } catch {}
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
    getKV: (k) => tx("kv", "readonly", (s) => s.get(k)),
    setKV: (k, v) => tx("kv", "readwrite", (s) => s.put(v, k)),
  };

  // ---------- 상태 ----------
  let items = [];
  let current = "emma";
  let show = "all";
  const urls = new Map();
  const urlFor = (it) => {
    if (!urls.has(it.id)) urls.set(it.id, URL.createObjectURL(it.blob));
    return urls.get(it.id);
  };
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

  // 처음 실행: media/manifest.json 의 사진 가져오기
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

  // ---------- 렌더 ----------
  function applyTheme() {
    document.documentElement.dataset.theme = settings.theme;
    const c = THEMES.find((t) => t.id === settings.theme)?.color || "#ff8fab";
    document.querySelector('meta[name="theme-color"]').setAttribute("content", c);
  }

  function renderHeader() {
    for (const s of STUDIOS) {
      $("#pname-" + s).textContent = settings.personName[s];
      $("#tab-" + s).textContent = settings.studioName[s];
      $("#count-" + s).textContent = items.filter((i) => i.studio === s).length;
      const av = $("#avatar-" + s);
      const pick =
        items.find((i) => i.id === settings.avatar[s]) ||
        items.find((i) => i.studio === s && i.type === "image");
      if (pick && pick.type === "image") {
        av.style.backgroundImage = `url("${urlFor(pick)}")`;
        av.textContent = "";
      } else {
        av.style.backgroundImage = "";
        av.textContent = s === "emma" ? "👩🏻" : "👨🏻";
      }
    }
    $("#studioTitle").textContent = settings.studioName[current];
    $$(".tab").forEach((t) => t.classList.toggle("active", t.dataset.studio === current));

    const since = $("#since");
    if (settings.startDate) {
      const start = new Date(settings.startDate + "T00:00:00");
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const days = Math.floor((today - start) / 86400000) + 1;
      $("#dday").textContent = days > 0 ? `D+${days}` : `D${days - 1}`;
      const [y, m, d] = settings.startDate.split("-");
      since.textContent = `${+y}년 ${+m}월 ${+d}일부터 함께 💕`;
    } else {
      $("#dday").textContent = "D+?";
      since.innerHTML = '<button id="setStartLink">우리의 시작일을 설정해줘 💕</button>';
      $("#setStartLink").onclick = openSettings;
    }
  }

  function filterCss(id) { return FILTERS.find((f) => f.id === id)?.css || "none"; }

  function renderGrid() {
    const grid = $("#grid");
    grid.innerHTML = "";
    let list = items.filter((i) => i.studio === current);
    if (show === "image" || show === "video") list = list.filter((i) => i.type === show);
    if (show === "fav") list = list.filter((i) => i.fav);
    $("#empty").hidden = list.length > 0;

    for (const it of list) {
      const tile = document.createElement("button");
      tile.className = "tile";
      tile.innerHTML = `<span class="tape"></span><div class="thumb"></div><span class="tcap"></span>`;
      const thumb = tile.querySelector(".thumb");
      let m;
      if (it.type === "video") {
        m = document.createElement("video");
        m.src = urlFor(it) + "#t=0.5";
        m.muted = true; m.playsInline = true; m.preload = "metadata";
        tile.addEventListener("mouseenter", () => m.play().catch(() => {}));
        tile.addEventListener("mouseleave", () => m.pause());
        const b = document.createElement("span"); b.className = "badge"; b.textContent = "▶ 영상";
        thumb.appendChild(b);
      } else {
        m = document.createElement("img");
        m.loading = "lazy"; m.alt = it.caption || "추억 사진";
        m.src = urlFor(it);
      }
      m.style.filter = filterCss(it.filter);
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
      if (it.fav) { const f = document.createElement("span"); f.className = "fav-dot"; f.textContent = "💗"; thumb.appendChild(f); }
      tile.querySelector(".tcap").textContent = it.caption || fmtDate(it.createdAt);
      tile.onclick = () => openViewer(it.id);
      grid.appendChild(tile);
    }
  }

  function render() { renderHeader(); renderGrid(); }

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

  // ---------- 추가 ----------
  $("#addBtn").onclick = () => $("#fileInput").click();
  $("#fileInput").onchange = async (e) => {
    const files = [...e.target.files].filter((f) => /^(image|video)\//.test(f.type));
    e.target.value = "";
    if (!files.length) return;
    let t = Date.now();
    for (const f of files) {
      const it = newItem(current, f, { createdAt: t++ });
      try { await idb.put(it); items.unshift(it); }
      catch (err) { console.error(err); toast("저장 공간이 부족해요 😢"); break; }
    }
    items.sort((a, b) => b.createdAt - a.createdAt);
    render();
    toast(`${settings.studioName[current]}에 ${files.length}개 추가했어요 💕`);
  };

  // ---------- 탭 / 필터 ----------
  function switchStudio(s) {
    current = s;
    try { localStorage.setItem("om_current", s); } catch {}
    render();
  }
  $$(".tab, .person").forEach((b) => (b.onclick = () => switchStudio(b.dataset.studio)));
  $$(".chip").forEach((c) =>
    (c.onclick = () => {
      show = c.dataset.show;
      $$(".chip").forEach((x) => x.classList.toggle("active", x === c));
      renderGrid();
    })
  );

  // ---------- 이름 바꾸기 ----------
  $("#renameStudio").onclick = () => {
    $("#renameIn").value = settings.studioName[current];
    $("#rename").hidden = false;
    setTimeout(() => $("#renameIn").select(), 50);
  };
  $("#renameSave").onclick = () => {
    const v = $("#renameIn").value.trim();
    if (v) { settings.studioName[current] = v; saveSettings(); render(); toast("이름을 바꿨어요 ✨"); }
    $("#rename").hidden = true;
  };
  $("#renameIn").onkeydown = (e) => { if (e.key === "Enter") $("#renameSave").click(); };

  // ---------- 설정 ----------
  let draftTheme;
  function openSettings() {
    $("#setStudioEmma").value = settings.studioName.emma;
    $("#setStudioHong").value = settings.studioName.hong;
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
    $("#settings").hidden = false;
  }
  $("#settingsBtn").onclick = openSettings;
  $("#settingsSave").onclick = () => {
    const v = (id, fb) => $(id).value.trim() || fb;
    settings.studioName.emma = v("#setStudioEmma", settings.studioName.emma);
    settings.studioName.hong = v("#setStudioHong", settings.studioName.hong);
    settings.personName.emma = v("#setNameEmma", settings.personName.emma);
    settings.personName.hong = v("#setNameHong", settings.personName.hong);
    settings.startDate = $("#setStart").value;
    settings.theme = draftTheme;
    saveSettings(); applyTheme(); render();
    $("#settings").hidden = true;
    toast("저장했어요 💞");
  };

  $$(".modal").forEach((m) =>
    m.addEventListener("click", (e) => {
      if (e.target === m || e.target.closest("[data-close]")) { m.hidden = true; applyTheme(); }
    })
  );

  // ---------- 뷰어 / 꾸미기 ----------
  let editing = null; // 편집 중인 사본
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
    box.querySelectorAll("img,video").forEach((n) => n.remove());
    let m;
    if (it.type === "video") {
      m = document.createElement("video");
      m.controls = true; m.playsInline = true; m.loop = true; m.autoplay = true;
    } else {
      m = document.createElement("img");
      m.alt = "";
      m.draggable = false;
    }
    m.src = urlFor(it);
    box.prepend(m);
    $("#viewerDate").textContent = fmtDate(it.createdAt);
    $("#captionIn").value = it.caption;
    $("#downloadBtn").textContent = it.type === "video" ? "⬇ 원본" : "⬇ 저장";
    $("#avatarBtn").hidden = it.type !== "image";
    const other = STUDIOS.find((s) => s !== it.studio);
    $("#moveBtn").textContent = `↔ ${settings.studioName[other]}로`;
    $("#viewer").hidden = false;
    document.body.style.overflow = "hidden";
    paintEditor();
  }

  function closeViewer() {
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
    m.style.filter = filterCss(editing.filter);
    // 사진 크기를 화면에 맞게 직접 계산 (프레임과 스티커 위치가 정확히 맞도록)
    const nw = m.naturalWidth || m.videoWidth, nh = m.naturalHeight || m.videoHeight;
    if (nw && nh) {
      const maxW = Math.min(window.innerWidth * 0.82, 520);
      const maxH = Math.max(180, window.innerHeight - 470);
      const k = Math.min(maxW / nw, maxH / nh);
      m.style.width = Math.round(nw * k) + "px";
      m.style.height = Math.round(nh * k) + "px";
    }
    $("#captionView").textContent = editing.caption;
    $("#favBtn").textContent = editing.fav ? "💗" : "🤍";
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
  $("#captionIn").oninput = (e) => { editing.caption = e.target.value; paintEditor(); };
  window.addEventListener("resize", () => paintEditor());
  $("#mediaBox").addEventListener("load", () => paintEditor(), true);
  $("#mediaBox").addEventListener("loadedmetadata", () => paintEditor(), true);

  $$(".ed-tab").forEach((t) =>
    (t.onclick = () => {
      $$(".ed-tab").forEach((x) => x.classList.toggle("active", x === t));
      $$(".pane").forEach((p) => (p.hidden = p.dataset.pane !== t.dataset.pane));
    })
  );

  async function commit(patch = {}) {
    Object.assign(editing, patch);
    const idx = items.findIndex((i) => i.id === editing.id);
    if (idx < 0) return;
    items[idx] = { ...editing, stickers: editing.stickers.map((s) => ({ ...s })) };
    await idb.put(items[idx]);
  }

  $("#viewer").querySelector("[data-close]").onclick = closeViewer;
  $("#favBtn").onclick = async () => {
    editing.fav = !editing.fav;
    paintEditor();
    await commit();
    render();
    if (editing?.fav) toast("좋아요 💗");
  };
  $("#saveBtn").onclick = async () => { await commit(); closeViewer(); render(); toast("예쁘게 꾸몄어요 ✨"); };
  $("#deleteBtn").onclick = async () => {
    if (!confirm("이 추억을 지울까요? 되돌릴 수 없어요 🥲")) return;
    const id = editing.id;
    await idb.del(id);
    items = items.filter((i) => i.id !== id);
    if (urls.has(id)) { URL.revokeObjectURL(urls.get(id)); urls.delete(id); }
    for (const s of STUDIOS) if (settings.avatar[s] === id) settings.avatar[s] = null;
    saveSettings();
    closeViewer(); render(); toast("지웠어요");
  };
  $("#moveBtn").onclick = async () => {
    const other = STUDIOS.find((s) => s !== editing.studio);
    await commit({ studio: other });
    closeViewer(); render();
    toast(`${settings.studioName[other]}로 옮겼어요`);
  };
  $("#avatarBtn").onclick = async () => {
    settings.avatar[editing.studio] = editing.id;
    saveSettings();
    await commit();
    renderHeader();
    toast("프로필 사진으로 설정했어요 👤");
  };
  $("#downloadBtn").onclick = async () => {
    try {
      const blob = editing.type === "image" ? await exportImage(editing) : editing.blob;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `our-memory-${fmtDate(editing.createdAt)}.${editing.type === "image" ? "jpg" : (editing.blob.type.split("/")[1] || "mp4")}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    } catch (e) {
      console.error(e);
      toast("저장하지 못했어요 😢");
    }
  };

  // 꾸민 사진을 한 장의 이미지로 만들기
  async function exportImage(it) {
    const img = await new Promise((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = rej;
      i.src = urlFor(it);
    });
    try { await document.fonts.load('700 40px "Gaegu"'); } catch {}
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const W = Math.round(img.naturalWidth * scale), H = Math.round(img.naturalHeight * scale);
    const u = W / 100;
    const cs = getComputedStyle(document.documentElement);
    const pink = cs.getPropertyValue("--pink").trim(), pinkDeep = cs.getPropertyValue("--pink-deep").trim(), pinkSoft = cs.getPropertyValue("--pink-soft").trim();
    const capSize = 6 * u;
    const hasCap = !!it.caption.trim();
    let pad = { t: 0, r: 0, b: 0, l: 0 }, bg = null, capColor = "#4a3b40", radius = 0;
    switch (it.frame) {
      case "polaroid": pad = { t: 4 * u, r: 4 * u, l: 4 * u, b: hasCap ? 14 * u : 10 * u }; bg = "#fff"; break;
      case "heart": pad = { t: 5 * u, r: 5 * u, l: 5 * u, b: hasCap ? 14 * u : 5 * u }; bg = "heart"; capColor = pinkDeep; radius = 6 * u; break;
      case "film": pad = { t: 8 * u, r: 3 * u, l: 3 * u, b: hasCap ? 18 * u : 8 * u }; bg = "#222"; capColor = "#fff"; break;
      case "round": pad = { t: 3 * u, r: 3 * u, l: 3 * u, b: hasCap ? 13 * u : 3 * u }; bg = "#fff8f3"; radius = 8 * u; break;
      default: pad = { t: 0, r: 0, l: 0, b: hasCap ? 11 * u : 0 }; bg = hasCap ? "#fff8f3" : null;
    }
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
    x.drawImage(img, pad.l, pad.t, W, H);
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
      x.fillText(it.caption, c.width / 2, pad.t + H + (pad.b - (it.frame === "film" ? 8 * u : 0)) / 2 + (it.frame === "film" ? 0 : 0));
    }
    return new Promise((res) => c.toBlob(res, "image/jpeg", 0.92));
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!$("#viewer").hidden) closeViewer();
    $$(".modal").forEach((m) => (m.hidden = true));
  });

  // ---------- 시작 ----------
  async function init() {
    applyTheme();
    try { const c = localStorage.getItem("om_current"); if (STUDIOS.includes(c)) current = c; } catch {}
    buildOptions();
    renderHeader();
    try {
      await seedOnce();
      items = (await idb.all()).sort((a, b) => b.createdAt - a.createdAt);
    } catch (e) {
      console.error(e);
      toast("이 브라우저에선 저장이 안 돼요 😢");
    }
    render();
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("sw.js").catch(() => {});
    }
  }
  init();
})();
