import { useEffect, useState } from 'react'

export default function PostImage({
  src,
  alt = '',
  ownerSessionActive,
  className = 'mt-3 h-auto w-full max-w-full rounded-3xl border border-white/10 object-cover',
  onLoad,
}: {
  src: string
  alt?: string
  ownerSessionActive: boolean
  className?: string
  onLoad?: () => void
}) {
  const [objectUrl, setObjectUrl] = useState('')

  useEffect(() => {
    let active = true
    let url = ''
    fetch(src, undefined)
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (!active || !blob) return
        url = URL.createObjectURL(blob)
        setObjectUrl(url)
      })
      .catch(() => {})
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [src, ownerSessionActive])

  if (!objectUrl) return null
  return <img src={objectUrl} alt={alt} loading="lazy" onLoad={onLoad} className={className} />
}
