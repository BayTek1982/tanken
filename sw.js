// Hintergrunddienst: speichert die App, damit sie ohne Netz startet. Preise, Ortssuche und Karte kommen immer aus dem Netz.
const CACHE = "tanken-v4";
const FILES = ["/", "/app.js", "/kompass-start.js", "/kompass-farben.js", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png",
  "/fonts/inter.woff2", "/fonts/jetbrains.woff2", "/leaflet/leaflet.js", "/leaflet/leaflet.css"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== CACHE).map(x => caches.delete(x)))));
  self.clients.claim();
});
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const c = r.clone(); caches.open(CACHE).then(x => x.put(e.request, c)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || (e.request.mode === "navigate" ? caches.match("/") : Response.error()))));
});
