import { useState } from 'react'
import { useTranslation } from 'react-i18next'

export function useDeleteAccount({
  ownAccountEmail,
  onDeleteAccount,
}: {
  ownAccountEmail?: string | null
  onDeleteAccount?: (email: string) => Promise<void>
}) {
  const { t } = useTranslation()
  const [deleteStep, setDeleteStep] = useState<0 | 1 | 2>(0)
  const [deleteEmail, setDeleteEmail] = useState('')
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const deleteEmailMatches =
    deleteEmail.trim().toLowerCase() === (ownAccountEmail || '').trim().toLowerCase() &&
    deleteEmail.trim().length > 0

  const closeDeleteModal = () => {
    if (deleteBusy) return
    setDeleteStep(0)
    setDeleteEmail('')
    setDeleteError(null)
  }

  const handleDeleteAccount = async () => {
    if (!onDeleteAccount || !deleteEmailMatches || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(null)
    try {
      await onDeleteAccount(deleteEmail.trim())
    } catch {
      setDeleteError(t('deleteAccountError'))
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
    closeDeleteModal,
    handleDeleteAccount,
  }
}
