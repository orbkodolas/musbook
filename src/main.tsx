import { Component, StrictMode, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './i18n'
import App from './App.tsx'
import { GoogleOAuthProvider } from '@react-oauth/google'


class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <main className="grid min-h-[100dvh] place-items-center bg-[#05070d] px-6 text-center text-white">
        <div>
          <p className="text-xl font-semibold">Musbook.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 rounded-full border border-white/25 bg-white/10 px-5 py-3 text-sm font-semibold"
          >
            Újratöltés
          </button>
        </div>
      </main>
    )
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary><GoogleOAuthProvider clientId={import.meta.env.VITE_GOOGLE_CLIENT_ID||'test-client-id'}><App /></GoogleOAuthProvider></ErrorBoundary>
  </StrictMode>,
)
