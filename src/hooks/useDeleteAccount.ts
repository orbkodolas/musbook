import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReauthMethod, ReauthPayload } from '../types'

export function useDeleteAccount({
  ownAccountEmail,
  onDeleteAccount,
}: {
  ownAccountEmail?: string | null
  reauthMethod?: ReauthMethod
  onDeleteAccount?: (email: string, reauth: ReauthPayload) => Promise<void>
}) {
  const { t } = useTranslation()
  const [deleteStep, setDeleteStep] = useState<0 | 1 | 2>(0)
  const [deleteEmail, setDeleteEmail] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const deleteEmailMatches =
    deleteEmail.trim().toLowerCase() === (ownAccountEmail || '').trim().toLowerCase() &&
    deleteEmail.trim().length > 0
  const deleteReauthReady = true

  const closeDeleteModal = () => {
    if (deleteBusy) return
    setDeleteStep(0)
    setDeleteEmail('')
    setDeleteError(null)
  }

  const handleDeleteAccount = async (reauthOverride?: ReauthPayload) => {
    if (!onDeleteAccount || !deleteEmailMatches || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await onDeleteAccount(deleteEmail.trim(), reauthOverride ?? {})
    } catch (err) {
      const code = (err as { code?: string } | null)?.code
      setDeleteError(code?.startsWith('reauth') ? t('reauthFailed') : t('deleteAccountError'))
      setDeleteBusy(false)
    }
  }

  return {
    deleteStep,
    setDeleteStep,
    deleteEmail,
    setDeleteEmail,
    deleteBusy,
    deleteError,
    setDeleteError,
    deleteEmailMatches,
    deleteReauthReady,
    closeDeleteModal,
    handleDeleteAccount,
  }
}
