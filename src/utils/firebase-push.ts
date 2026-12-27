import { getApps, initializeApp } from 'firebase/app'
import {
  deleteToken,
  getMessaging,
  getToken,
  isSupported,
  onMessage,
  type MessagePayload,
  type Messaging,
} from 'firebase/messaging'

const firebaseConfig = {
  apiKey: 'AIzaSyAbfFG7fzzxK20rwvQ7lWxvBL70YTIhhEw',
  authDomain: 'musbook-498a6.firebaseapp.com',
  projectId: 'musbook-498a6',
  storageBucket: 'musbook-498a6.firebasestorage.app',
  messagingSenderId: '448577297688',
  appId: '1:448577297688:web:4df2f1265b8a28c9d5d26d',
  measurementId: 'G-SXGY0GP22P',
}

const vapidKey = 'BBUodobdMYJkTVCHQvEh_uHo3LTrKYyIZ00eFdu50DUxx2qiqYZ3vy4GwUz579V4kG_i3K_Ef4R0m1YImmGLKq4'

function getFirebaseApp() {
  const existing = getApps().find((app) => app.name === '[DEFAULT]')
  return existing || initializeApp(firebaseConfig)
}

async function getMessagingIfSupported(): Promise<Messaging | null> {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    !('serviceWorker' in navigator) ||
    !(await isSupported())
  ) {
    return null
  }
  return getMessaging(getFirebaseApp())
}

async function getServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.register('/firebase-messaging-sw.js', { updateViaCache: 'none' })
}

export async function getCurrentBrowserPushToken(): Promise<string | null> {
  if (typeof window === 'undefined' || !('Notification' in window) || Notification.permission !== 'granted') {
    return null
  }
  const messaging = await getMessagingIfSupported()
  if (!messaging) return null
  const serviceWorkerRegistration = await getServiceWorkerRegistration()
  return getToken(messaging, { vapidKey, serviceWorkerRegistration })
}

export async function registerBrowserPushToken(): Promise<string> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    throw new Error('Ez a böngésző nem támogatja a push értesítéseket.')
  }
  let permission = Notification.permission
  if (permission === 'default') permission = await Notification.requestPermission()
  if (permission !== 'granted') {
    throw new Error(
      'Az értesítések le vannak tiltva erre az oldalra. Ha korábban elutasítottad, a böngésző nem kérdezi meg újra. Engedélyezd kézzel: a címsor melletti ikon, Engedélyek, Értesítések, Engedélyezés. Utána kapcsold be újra itt.',
    )
  }

  const messaging = await getMessagingIfSupported()
  if (!messaging) throw new Error('Ez a böngésző nem támogatja a Firebase push értesítéseket.')
  const serviceWorkerRegistration = await getServiceWorkerRegistration()
  const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration })
  if (!token) throw new Error('A böngészős push-regisztráció nem sikerült.')
  return token
}

export async function deleteBrowserPushToken(): Promise<void> {
  const messaging = await getMessagingIfSupported()
  if (!messaging) return
  await deleteToken(messaging)
}

export async function listenForForegroundPush(
  callback: (payload: MessagePayload) => void,
): Promise<() => void> {
  const messaging = await getMessagingIfSupported()
  return messaging ? onMessage(messaging, callback) : () => {}
}
