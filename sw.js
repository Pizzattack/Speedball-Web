'use strict';
/* Service worker : met l'application en cache pour un usage hors-ligne.
   >>> Pour publier une mise à jour : change CACHE_VERSION (ex. 'v2'), puis commit. <<< */
var CACHE_VERSION = 'v2';
var CACHE = 'speedball-pwa-' + CACHE_VERSION;
var FILES = ['./', 'index.html', 'main.js', 'amiga.js', 'm68k.js', 'adfload.js', 'pixi.min.js', 'manifest.webmanifest',
             'favicon.png', 'favicon.ico', 'favicon-16.png', 'favicon-32.png', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];

self.addEventListener('install', function (e) {
  // pas de skipWaiting : une nouvelle version s'applique au prochain lancement, sans interrompre une partie en cours
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(FILES); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE && k.indexOf('speedball-pwa-') === 0; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;               // la jaquette (Wikimedia) est gérée par l'application (IndexedDB)
  e.respondWith(caches.match(req, { ignoreSearch: true }).then(function (hit) {
    return hit || fetch(req).catch(function () { return req.mode === 'navigate' ? caches.match('index.html') : Response.error(); });
  }));
});
