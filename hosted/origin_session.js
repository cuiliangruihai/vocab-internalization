// No offline cache or application data: only add proof of this exact web origin.
'use strict';
self.addEventListener('install', e => e.waitUntil(self.skipWaiting()));
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
let opening;
function browserKey() {
  return opening ??= new Promise((resolve, reject) => {
    const r = indexedDB.open('vocab-site-session-v1', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('device');
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
      const db = r.result, tx = db.transaction('device', 'readwrite'), s = tx.objectStore('device');
      let value; const get = s.get('key');
      get.onsuccess = () => {
        value = get.result;
        if (!value) {
          const bytes = crypto.getRandomValues(new Uint8Array(32));
          value = Array.from(bytes, x => x.toString(16).padStart(2, '0')).join('');
          s.put(value, 'key');
        }
      };
      tx.oncomplete = () => { db.close(); resolve(value); };
      tx.onabort = tx.onerror = () => { db.close(); reject(tx.error); };
    };
  }).catch(err => { opening = undefined; throw err; });
}
self.addEventListener('fetch', event => {
  const r = event.request, url = new URL(r.url);
  if (url.origin !== self.location.origin || !(url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/account' || url.pathname.startsWith('/account/') || url.pathname.startsWith('/api/'))) return;
  event.respondWith((async () => {
    const headers = new Headers(r.headers);
    headers.set('X-Vocab-Browser-Key', await browserKey());
    // Manual redirect: the browser handles same-site 303 as a fresh navigation;
    // the device credential is never automatically followed to a foreign URL.
    return fetch(new Request(r, {headers, mode:'same-origin', credentials:'same-origin', redirect:'manual', cache:'no-store'}));
  })());
});
