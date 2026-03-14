const CACHE = "michelle-apotheke-v63";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./game.js",
  "./audio.js",
  "./systems/asset-system.js",
  "./assets/manifest.json",
  "./manifest.webmanifest",
  "./icon.svg",
  "./people/michelle1.webp",
  "./voices/michelle1.mp3"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  const isDynamicAsset =
    url.pathname.includes("/assets/manifest.json") ||
    url.pathname.includes("/assets/audio/music/") ||
    url.pathname.includes("/people/") ||
    url.pathname.includes("/voices/");

  event.respondWith(
    (isDynamicAsset ? Promise.resolve(null) : caches.match(event.request)).then((cached) => {
      if (cached) return cached;
      return fetch(event.request)
        .then((res) => {
          if (!res || res.status !== 200 || res.type !== "basic") return res;
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copy));
          return res;
        })
        .catch(() => caches.match("./index.html"));
    })
  );
});
