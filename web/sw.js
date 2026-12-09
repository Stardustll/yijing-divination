/**
 * @fileoverview 易道卷宗 PWA 与离线静态资源 Service Worker（跳过所有 /api/* 动态接口）。
 */

const CACHE_NAME = 'yijing-folio-static-v5';
const STATIC_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './hexagram-svg.js',
  './local-store.js',
  './offline-engine.js',
  './icon.svg',
  './manifest.webmanifest',
  './data/trigrams.json',
  './data/hexagrams.json',
  './data/ganzhi-rules.json',
  './data/yongshen-categories.json'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req).then((res) => {
        if (res.ok && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return res;
      });
      return cached || networkFetch;
    })
  );
});
