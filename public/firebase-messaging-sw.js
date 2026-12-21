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

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', () => {})
