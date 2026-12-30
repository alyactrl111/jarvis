// Jarvis offline helper (v1.026). Keeps a copy of the app's own files on this
// phone so it opens with no signal. Live data (Spotify, Apex, weather, news) is
// never stored here; those requests go straight to the internet as before.
const CACHE = "jarvis-shell-v2";
const SHELL = ["./", "index.html", "style.css", "start.js", "app.js", "config.js", "meta.js", "shop.js", "subs.js", "ainews.js", "gtanews.js", "manifest.json", "icon-180.png", "icon-512.png", "vendor/leaflet/leaflet.js", "vendor/leaflet/leaflet.css", "fonts/fonts.css",
  "fonts/anton-400-latin.woff2", "fonts/caveat-latin.woff2", "fonts/ibm-plex-mono-400-latin.woff2", "fonts/ibm-plex-mono-500-latin.woff2", "fonts/inter-latin.woff2", "fonts/rajdhani-500-latin.woff2", "fonts/rajdhani-600-latin.woff2", "fonts/rajdhani-700-latin.woff2", "fonts/reenie-beanie-400-latin.woff2", "fonts/share-tech-mono-400-latin.woff2", "fonts/special-elite-400-latin.woff2"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE && k.startsWith("jarvis-")).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // APIs and pictures: untouched
  if (url.pathname.endsWith(".woff2")) {
    // fonts never change: use the saved copy, fetch once
    e.respondWith(caches.open(CACHE).then((c) => c.match(req).then((hit) => hit || fetch(req).then((r) => { if (r.ok) c.put(req, r.clone()); return r; }))));
    return;
  }
  if (url.pathname.endsWith("version.json")) return; // update check always asks the internet
  // app files: try the internet first (so updates arrive), fall back to the saved copy
  const key = req.mode === "navigate" ? new Request("./") : new Request(url.origin + url.pathname);
  e.respondWith(
    fetch(req).then((r) => {
      if (r.ok && r.type === "basic") { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); }
      return r;
    }).catch(() => caches.match(key).then((hit) => hit || caches.match("./")))
  );
});
