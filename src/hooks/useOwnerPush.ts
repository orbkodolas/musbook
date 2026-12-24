import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  deleteBrowserPushToken,
  getCurrentBrowserPushToken,
  registerBrowserPushToken,
} from '../utils/firebase-push'

export interface OwnerPushStatus {
  configured: boolean
  enabled: boolean
}

export function useOwnerPush({ isOwnMuse, ownerToken }: { isOwnMuse: boolean; ownerToken: string }) {
  const { t } = useTranslation()
  const [pushStatus, setPushStatus] = useState<OwnerPushStatus | null>(null)
  const [pushToken, setPushToken] = useState<string | null>(null)
  const [pushBusy, setPushBusy] = useState(false)
  const [pushError, setPushError] = useState<string | null>(null)
  useEffect(() => {
    if (!isOwnMuse || !ownerToken) return
    let active = true
    void (async () => {
      try {
        const token = await getCurrentBrowserPushToken().catch(() => null)
        if (active) setPushToken(token)
        const query = token ? `?token=${encodeURIComponent(token)}` : ''
        const response = await fetch(`/api/owner/push-subscription${query}`, {
          headers: { 'x-owner-token': ownerToken },
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`)
        if (active) {
          setPushStatus({ configured: Boolean(data.configured), enabled: Boolean(data.enabled) })
        }
      } catch {
        if (active) setPushError(t('pushStatusLoadError'))
      }
    })()
    return () => {
      active = false
    }
  }, [isOwnMuse, ownerToken, t])

  const handleTogglePush = async () => {
    if (!pushStatus || pushBusy || (!pushStatus.enabled && !pushStatus.configured)) return
    setPushBusy(true)
    setPushError(null)
    try {
      if (pushStatus.enabled) {
        const token = pushToken || (await getCurrentBrowserPushToken())
        if (!token) throw new Error(t('pushCurrentBrowserTokenMissing'))
        const response = await fetch('/api/owner/push-subscription', {
          method: 'DELETE',
          headers: {
            'Content-Type': 'application/json',
            'x-owner-token': ownerToken,
          },
          body: JSON.stringify({ token }),
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`)
        await deleteBrowserPushToken().catch(() => {})
        setPushToken(null)
        setPushStatus({ ...pushStatus, enabled: false })
      } else {
        const token = await registerBrowserPushToken()
        const response = await fetch('/api/owner/push-subscription', {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'x-owner-token': ownerToken,
          },
          body: JSON.stringify({ token }),
        })
        const data = await response.json()
        if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`)
        setPushToken(token)
        setPushStatus({ ...pushStatus, enabled: true })
      }
    } catch (error) {
      setPushError(error instanceof Error ? error.message : t('pushUpdateError'))
    } finally {
      setPushBusy(false)
    }
  }

  return { pushStatus, pushBusy, pushError, handleTogglePush }
}
