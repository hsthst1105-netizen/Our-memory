// Cache the app shell so it opens instantly and offline (photos live in IndexedDB).
// Saved copies are shown right away; the newest files are fetched in the
// background. A new VERSION here installs fresh files and the app reloads into them.
const VERSION = "2026.12.29-51";
const CACHE = "our-memory-" + VERSION;
const SDK_CACHE = "our-memory-sdk"; // kept between versions: these files never change
const SHELL = ["./", "index.html", "styles.css", "app.js", "cloud.js", "firebase-config.js", "icon.svg", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png"];

self.addEventListener("install", (e) =>
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  )
);
self.addEventListener("activate", (e) =>
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k !== SDK_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  )
);
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // Firebase SDK files are versioned and never change: keep them for offline use.
  if (url.host === "www.gstatic.com" && url.pathname.startsWith("/firebasejs/")) {
    e.respondWith(
      caches.match(e.request).then((hit) => hit || fetch(e.request).then((r) => {
        if (r.ok) { const copy = r.clone(); caches.open(SDK_CACHE).then((c) => c.put(e.request, copy)); }
        return r;
      }))
    );
    return;
  }
  if (url.origin !== location.origin || url.pathname.includes("/media/")) return;
  const fresh = new Request(e.request.url, { cache: "no-cache", credentials: "same-origin" });
  const update = fetch(fresh).then((r) => {
    if (r.ok) {
      const copy = r.clone();
      caches.open(CACHE).then((c) => c.put(e.request.url, copy));
    }
    return r;
  });
  e.respondWith(
    caches.match(e.request.url, { ignoreSearch: true }).then((hit) => {
      if (hit) { e.waitUntil(update.catch(() => {})); return hit; }
      return update.catch(() => caches.match("index.html"));
    })
  );
});
