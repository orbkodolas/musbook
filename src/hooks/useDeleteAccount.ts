import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReauthMethod, ReauthPayload } from '../types'

export function useDeleteAccount({
  ownAccountEmail,
  reauthMethod,
  onDeleteAccount,
}: {
  ownAccountEmail?: string | null
  reauthMethod?: ReauthMethod
  onDeleteAccount?: (email: string, reauth: ReauthPayload) => Promise<void>
}) {
  const { t } = useTranslation()
  const [deleteStep, setDeleteStep] = useState<0 | 1 | 2>(0)
  const [deleteEmail, setDeleteEmail] = useState('')
  const [deletePassword, setDeletePassword] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const deleteEmailMatches =
    deleteEmail.trim().toLowerCase() === (ownAccountEmail || '').trim().toLowerCase() &&
    deleteEmail.trim().length > 0
  // Password accounts (and unknown-method sessions without a Google
  // confirmation) must type the password again before deletion.
  const deleteNeedsPassword = reauthMethod !== 'google' && reauthMethod !== 'none'
  const deleteReauthReady = !deleteNeedsPassword || deletePassword.length > 0

  const closeDeleteModal = () => {
    if (deleteBusy) return
    setDeleteStep(0)
    setDeleteEmail('')
    setDeletePassword('')
    setDeleteError(null)
  }

  const handleDeleteAccount = async (reauthOverride?: ReauthPayload) => {
    if (!onDeleteAccount || !deleteEmailMatches || deleteBusy) return
    const reauth = reauthOverride ?? (deletePassword ? { password: deletePassword } : {})
    if (!reauthOverride && !deleteReauthReady) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await onDeleteAccount(deleteEmail.trim(), reauth)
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
    deletePassword,
    setDeletePassword,
    deleteBusy,
    deleteError,
    setDeleteError,
    deleteEmailMatches,
    deleteReauthReady,
    closeDeleteModal,
    handleDeleteAccount,
  }
}
