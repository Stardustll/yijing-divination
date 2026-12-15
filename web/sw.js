/**
 * @fileoverview 易道卷宗 PWA 与离线静态资源 Service Worker（跳过所有 /api/* 动态接口）。
 */

const CACHE_PREFIX = `yijing-folio:${self.registration.scope}:static:`;
const CACHE_NAME = CACHE_PREFIX + 'v21';
const STATIC_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './backup-crypto.js',
  './strategy-editor.js',
  './strategy-view.js',
  './admin-view.js',
  './hexagram-svg.js',
  './local-store.js',
  './client-server.mjs',
  './sync-batches.mjs',
  './offline-engine.js',
  './icon.svg',
  './manifest.webmanifest',
  './data/trigrams.json',
  './data/hexagrams.json',
  './data/ganzhi-rules.json',
  './data/yongshen-categories.json'
];

const cacheable = new Set([...STATIC_ASSETS, './app-config.json'].map(path => new URL(path, self.registration.scope).href));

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
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const scopeUrl = new URL(self.registration.scope);
  const key = req.mode === 'navigate' && url.pathname === scopeUrl.pathname
    ? self.registration.scope
    : `${url.origin}${url.pathname}`;
  if (!cacheable.has(key)) return;

  event.respondWith(
    fetch(req)
      .then(async (res) => {
        if (res.ok && res.type === 'basic') {
          const clone = res.clone();
          const cache = await caches.open(CACHE_NAME);
          await cache.put(key, clone).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.open(CACHE_NAME).then(cache => cache.match(key)))
  );
});
