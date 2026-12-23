const etagCache = new Map<string, { etag: string; data: unknown }>()

export function clearEtagCache() {
  etagCache.clear()
}

export async function fetchJsonWithEtag<T>(
  cacheKey: string,
  url: string,
  headers: Record<string, string> = {},
): Promise<T> {
  const cached = etagCache.get(cacheKey)
  const response = await fetch(url, {
    headers: cached ? { ...headers, 'If-None-Match': cached.etag } : headers,
  })
  if (response.status === 304 && cached) return cached.data as T
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    const message = data && typeof data === 'object' && 'error' in data ? String(data.error) : `HTTP ${response.status}`
    throw new Error(message)
  }
  const etag = response.headers.get('ETag')
  if (etag) etagCache.set(cacheKey, { etag, data })
  return data as T
}
