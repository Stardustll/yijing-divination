/**
 * @fileoverview 易道卷宗 v2.0 PWA Service Worker。
 * 仅缓存同源静态应用壳与构建产物（/assets/*、/index.html、/icon.svg、/manifest.webmanifest），
 * 绝对跳过所有 /api/* 动态接口、认证接口、流式 SSE 及非 GET 请求。
 */

const CACHE_PREFIX = 'yijing-v2-static:';
const CACHE_NAME = CACHE_PREFIX + '__APP_VERSION__';
const APP_SHELL_ASSETS = ['./', './index.html', './icon.svg', './manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

/**
 * 判定请求是否允许静态缓存：严格禁止一切 `/api/` 动态与鉴权接口。
 *
 * @param {Request} request 浏览器拦截的 Fetch 请求
 * @param {URL} url 解析后的 URL 对象
 * @returns {boolean} 是否为允许缓存的同源静态资源
 */
function isCacheableStaticRequest(request, url) {
  if (request.method !== 'GET') return false;
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/') || url.pathname === '/api') return false;
  if (request.headers.get('authorization')) return false;
  if (request.mode === 'navigate') return true;
  return (
    url.pathname.startsWith('/assets/') ||
    url.pathname.endsWith('/index.html') ||
    url.pathname.endsWith('/icon.svg') ||
    url.pathname.endsWith('/manifest.webmanifest')
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // 绝不拦截或缓存任何 /api/* 动态、认证或 SSE 请求
  if (!isCacheableStaticRequest(req, url)) return;

  const isHashedAsset = url.pathname.startsWith('/assets/');
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      if (isHashedAsset) {
        const cached = await cache.match(req);
        if (cached) return cached;
      }
      try {
        const res = await fetch(req);
        const contentType = res.headers.get('content-type') || '';
        const isHtmlFallbackForAsset = req.mode !== 'navigate' && contentType.includes('text/html');
        if (res.ok && res.type === 'basic' && !isHtmlFallbackForAsset) {
          await cache.put(req, res.clone()).catch(() => {});
        }
        return res;
      } catch {
        const matched = await cache.match(req);
        if (matched) return matched;
        if (req.mode === 'navigate') {
          return (await cache.match('./index.html')) ?? new Response('Offline', { status: 503, statusText: 'Offline' });
        }
        return new Response('Offline', { status: 503, statusText: 'Offline' });
      }
    })()
  );
});
