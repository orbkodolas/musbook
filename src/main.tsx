import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './i18n'
import App from './App.tsx'
import { GoogleOAuthProvider } from '@react-oauth/google'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { watchFrontendVersion } from './utils/frontendVersion'

watchFrontendVersion()

if ('serviceWorker' in navigator) {
  const hadController = Boolean(navigator.serviceWorker.controller)
  let reloadingForServiceWorker = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloadingForServiceWorker) return
    reloadingForServiceWorker = true
    window.location.reload()
  })
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/firebase-messaging-sw.js', { updateViaCache: 'none' })
      .then((registration) => registration.update())
      .catch(() => {})
  })
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 10 * 60_000,
      retry: 1,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
  },
})

const splashStartedAt = performance.now()
const hideMusbookSplash = () => {
  const splash = document.getElementById('musbook-splash')
  if (!splash) return
  const wait = Math.max(0, 650 - (performance.now() - splashStartedAt))
  window.setTimeout(() => {
    splash.classList.add('musbook-splash-hide')
    window.setTimeout(() => splash.remove(), 400)
  }, wait)
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <GoogleOAuthProvider clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID || 'test-client-id'}>
      <QueryClientProvider client={queryClient}><App /></QueryClientProvider>
    </GoogleOAuthProvider>
  </StrictMode>,
)

requestAnimationFrame(() => requestAnimationFrame(hideMusbookSplash))
