declare const __MUSBOOK_BUILD_ID__: string

const RELOAD_GUARD_KEY = 'musbook-frontend-version-reload'

function reloadOnceForVersion(serverBuildId: string) {
  try {
    if (window.sessionStorage.getItem(RELOAD_GUARD_KEY) === serverBuildId) return
    window.sessionStorage.setItem(RELOAD_GUARD_KEY, serverBuildId)
  } catch {
    // Private mode or blocked storage must not prevent the one recovery reload.
  }
  window.location.reload()
}

export async function checkFrontendVersion() {
  if (import.meta.env.DEV) return
  try {
    const response = await fetch('/version.json', {
      cache: 'no-store',
      headers: { accept: 'application/json' },
    })
    if (!response.ok) return
    const data = (await response.json()) as { buildId?: unknown }
    const serverBuildId = typeof data.buildId === 'string' ? data.buildId : ''
    if (serverBuildId && serverBuildId !== __MUSBOOK_BUILD_ID__) {
      reloadOnceForVersion(serverBuildId)
    }
  } catch {
    // Offline or transient network errors keep the current bundle running.
  }
}

export function watchFrontendVersion() {
  void checkFrontendVersion()
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void checkFrontendVersion()
  })
  window.addEventListener('focus', () => void checkFrontendVersion())
}
