const CACHE_NAME = 'studyloop-v6.4.2';
const IMAGE_CACHE_NAME = 'studyloop-images-v1';
const APP_ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
  './css/tokens.css',
  './css/base.css',
  './css/home.css',
  './css/deck.css',
  './css/study.css',
  './css/stats.css',
  './css/cloud.css',
  './css/social.css',
  './css/focus.css',
  './css/responsive.css',
  './css/v5-hub.css',
  './css/v6-discord.css',
  './js/main.js',
  './js/icons.js',
  './js/store.js',
  './js/image-db.js',
  './js/media-utils.js',
  './js/math-renderer.js',
  './js/study-engine.js',
  './js/swipe.js',
  './js/speech.js',
  './js/backup.js',
  './js/share-service.js',
  './js/firebase-sync.js',
  './js/cloudinary-service.js',
  './js/ai-photo.js',
  './js/social-service.js',
  './js/focus-audio.js',
  './js/youtube-bgm-service.js',
  './js/views/modal.js',
  './js/views/home-view.js',
  './js/views/deck-view.js',
  './js/views/study-view.js',
  './js/views/stats-view.js',
  './js/views/share-view.js',
  './js/views/sync-view.js',
  './js/views/ai-photo-view.js',
  './js/views/social-view.js',
  './js/views/focus-view.js',
  './js/v5-gif-service.js',
  './js/v5-files-service.js',
  './js/v5-push-service.js',
  './js/v5-hub.js',
  './js/v6-discord-service.js',
  './js/v6-discord.js',
  './js/v6-sheet-filter.js'
];

const CDN_CACHE_PREFIXES = [
  'https://cdn.jsdelivr.net/npm/katex@',
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(
        APP_ASSETS.map((u) => cache.add(new Request(u, { cache: 'no-cache' })))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_NAME && k !== IMAGE_CACHE_NAME).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  const isSameOrigin = url.origin === self.location.origin;
  const isCdnAsset = CDN_CACHE_PREFIXES.some((p) => req.url.startsWith(p));
  const isCloudinaryImage = url.origin === 'https://res.cloudinary.com';

  if (isCloudinaryImage) {
    event.respondWith(
      caches.open(IMAGE_CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          });
        })
      )
    );
    return;
  }

  if (!isSameOrigin && !isCdnAsset) return;

  if (isCdnAsset) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(req, copy));
          }
          return res;
        }).catch(() => cached);
      })
    );
    return;
  }

  // Revalidate with network (no-cache) so GitHub Pages updates apply immediately on iPad/Safari PWA
  event.respondWith(
    fetch(req.url, { cache: 'no-cache' })
      .then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(req)
          .then((cached) => cached || caches.match(req, { ignoreSearch: true }))
          .then((cached) => cached || caches.match('./index.html'))
      )
  );
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (_) {
    try {
      payload = { body: event.data ? event.data.text() : '' };
    } catch (__) {
      payload = {};
    }
  }
  const n = payload.notification || {};
  const d = payload.data || {};
  const title = n.title || d.title || payload.title || 'StudyLoop';
  const body = n.body || d.body || payload.body || '新しいチャットメッセージが届きました';
  const chatId = d.chatId || payload.chatId || '';

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: './icons/icon-192.png',
      badge: './icons/icon-192.png',
      tag: chatId ? `studyloop-chat-${chatId}` : 'studyloop-chat',
      renotify: true,
      data: { chatId }
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const chatId = event.notification?.data?.chatId || '';
  const targetUrl = chatId ? `./?openChat=${encodeURIComponent(chatId)}` : './';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {
      for (const client of clientsList) {
        if ('focus' in client) {
          client.focus();
          client.postMessage({ type: 'OPEN_CHAT', chatId });
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
