importScripts('https://www.gstatic.com/firebasejs/13.5.1/firebase-app-compat.js')
importScripts('https://www.gstatic.com/firebasejs/13.5.1/firebase-messaging-compat.js')

firebase.initializeApp({
  apiKey: 'AIzaSyAbfFG7fzzxK20rwvQ7lWxvBL70YTIhhEw',
  authDomain: 'musbook-498a6.firebaseapp.com',
  projectId: 'musbook-498a6',
  storageBucket: 'musbook-498a6.firebasestorage.app',
  messagingSenderId: '448577297688',
  appId: '1:448577297688:web:4df2f1265b8a28c9d5d26d',
  measurementId: 'G-SXGY0GP22P',
})

firebase.messaging()

// Cache-busting revision 2026-12-27: old bundles must not survive deploys.
self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting())
})
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys()
      await Promise.all(cacheNames.map((cacheName) => caches.delete(cacheName)))
      await self.clients.claim()
    })(),
  )
})
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') void self.skipWaiting()
})
self.addEventListener('fetch', () => {})
