import { Shield } from 'lucide-react'
import { useTranslation } from 'react-i18next'

const TEMPLATES: Record<string, string> = {
  violet: 'linear-gradient(135deg,#7c3aed,#db2777)',
  ocean: 'linear-gradient(135deg,#0369a1,#0891b2)',
  forest: 'linear-gradient(135deg,#166534,#65a30d)',
  sunset: 'linear-gradient(135deg,#c2410c,#eab308)',
  mono: 'linear-gradient(135deg,#111827,#4b5563)',
  rose: 'linear-gradient(135deg,#be123c,#f472b6)',
}

export default function ModeratorBadge({ role, template, small = false }: { role?: string | null; template?: string | null; small?: boolean }) {
  const { t } = useTranslation()
  if (role !== 'moderator' && role !== 'admin') return null
  const label = role === 'admin' ? t('adminBadge') : 'Moderator'
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full font-semibold text-white ${small ? 'px-1.5 py-0.5 text-[9.5px]' : 'px-2 py-0.5 text-[11px]'}`}
      style={{ background: TEMPLATES[template || 'violet'] || TEMPLATES.violet }}
    >
      <Shield size={small ? 9 : 10} />
      {label}
    </span>
  )
}
