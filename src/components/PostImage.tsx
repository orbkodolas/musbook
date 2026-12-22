import { useEffect, useState } from 'react'

export default function PostImage({
  src,
  ownerToken,
  className = 'mt-3 h-auto w-full max-w-full rounded-3xl border border-white/10 object-cover',
  onLoad,
}: {
  src: string
  ownerToken: string
  className?: string
  onLoad?: () => void
}) {
  const [objectUrl, setObjectUrl] = useState('')

  useEffect(() => {
    let active = true
    let url = ''
    fetch(src, ownerToken ? { headers: { 'x-owner-token': ownerToken } } : undefined)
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
  }, [src, ownerToken])

  if (!objectUrl) return null
  return <img src={objectUrl} alt="" loading="lazy" onLoad={onLoad} className={className} />
}
