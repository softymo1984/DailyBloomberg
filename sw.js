// 更新するときは必ずこの VERSION を上げてからアップロードする。
// 上げ忘れると、端末に古い画面がキャッシュされたままになる。
const VERSION = 'flashcards-v36';

const ASSETS = [
  "./",
  "./bep.html",
  "./bloomberg.html",
  "./index.html",
  "./juken.html",
  "./phonics.html",
  "./repeat.html",
  "./speak.html",
  "./talk.html",
  "./lock.js?v=v36",
  "./lock.js",
  "./apple-touch-icon.png",
  "./icon-192.png",
  "./icon-512.png",
  "./keys.json",
  "./manifest.json"
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSION)
      .then(c => c.addAll(ASSETS))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())   // 1つでも取得失敗したら諦めて進む
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// ネット優先・失敗したらキャッシュ。こうしておくと更新が反映されやすい。
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request)
      .then(res => {
        const copy = res.clone();
        caches.open(VERSION).then(c => c.put(e.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(e.request).then(r => r || caches.match('./index.html')))
  );
});
