import crypto from 'node:crypto'

const EMPTY_SHA256 = crypto.createHash('sha256').update('').digest('hex')

function clean(value) {
  return String(value || '').trim()
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function hmac(key, value) {
  return crypto.createHmac('sha256', key).update(value).digest()
}

function encodePathSegment(segment) {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

export function r2ObjectPath(bucket, key) {
  const encodedKey = String(key || '')
    .split('/')
    .map(encodePathSegment)
    .join('/')
  return `/${encodePathSegment(bucket)}/${encodedKey}`
}

function encodedObjectKey(key) {
  return String(key || '').split('/').map(encodePathSegment).join('/')
}

export function createR2Storage(env = process.env, { fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const accountId = clean(env.R2_ACCOUNT_ID)
  const accessKeyId = clean(env.R2_ACCESS_KEY_ID)
  const secretAccessKey = clean(env.R2_SECRET_ACCESS_KEY)
  const bucket = clean(env.R2_BUCKET)
  const jurisdiction = clean(env.R2_JURISDICTION).toLowerCase()
  const configuredEndpoint = clean(env.R2_ENDPOINT).replace(/\/$/, '')
  const enabled = Boolean(accountId && accessKeyId && secretAccessKey && bucket)

  let endpoint = configuredEndpoint
  if (!endpoint && accountId) {
    endpoint = jurisdiction && jurisdiction !== 'none'
      ? `https://${accountId}.${jurisdiction}.r2.cloudflarestorage.com`
      : `https://${accountId}.r2.cloudflarestorage.com`
  }

  function signedRequest(method, key, { body = null, contentType = null } = {}) {
    if (!enabled) throw new Error('Cloudflare R2 nincs beállítva')
    if (typeof fetchImpl !== 'function') throw new Error('Cloudflare R2 kérés nem indítható')
    const url = configuredEndpoint
      ? new URL(`${endpoint}${r2ObjectPath(bucket, key)}`)
      : new URL(`https://${bucket}.${accountId}${jurisdiction && jurisdiction !== 'none' ? `.${jurisdiction}` : ''}.r2.cloudflarestorage.com/${encodedObjectKey(key)}`)
    const payload = body == null ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(body)
    const payloadHash = payload.length ? sha256Hex(payload) : EMPTY_SHA256
    const date = now()
    const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
    const dateStamp = amzDate.slice(0, 8)
    const headers = {
      host: url.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    }
    if (contentType) headers['content-type'] = contentType

    const signedHeaderNames = Object.keys(headers).sort()
    const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headers[name]}\n`).join('')
    const signedHeaders = signedHeaderNames.join(';')
    const canonicalRequest = [
      method,
      url.pathname,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n')
    const credentialScope = `${dateStamp}/auto/s3/aws4_request`
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n')
    const signingKey = hmac(
      hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), 'auto'), 's3'),
      'aws4_request',
    )
    const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex')

    return {
      url: url.toString(),
      init: {
        method,
        headers: {
          ...headers,
          Authorization:
            `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, ` +
            `SignedHeaders=${signedHeaders}, Signature=${signature}`,
        },
        body: method === 'PUT' ? payload : undefined,
      },
    }
  }

  function objectUrl(key) {
    return configuredEndpoint
      ? new URL(`${endpoint}${r2ObjectPath(bucket, key)}`)
      : new URL(`https://${bucket}.${accountId}${jurisdiction && jurisdiction !== 'none' ? `.${jurisdiction}` : ''}.r2.cloudflarestorage.com/${encodedObjectKey(key)}`)
  }

  function presignedUrl(method, key, { expiresInSeconds = 600, contentType = null, cacheControl = null } = {}) {
    if (!enabled) throw new Error('Cloudflare R2 nincs beállítva')
    const url = objectUrl(key)
    const date = now()
    const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '')
    const dateStamp = amzDate.slice(0, 8)
    const credentialScope = `${dateStamp}/auto/s3/aws4_request`
    const headers = { host: url.host }
    if (contentType) headers['content-type'] = contentType
    const signedHeaderNames = Object.keys(headers).sort()
    const signedHeaders = signedHeaderNames.join(';')
    const query = new URLSearchParams({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${accessKeyId}/${credentialScope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(Math.max(60, Math.min(3600, Math.floor(expiresInSeconds) || 600))),
      'X-Amz-SignedHeaders': signedHeaders,
      ...(cacheControl ? { 'response-cache-control': cacheControl } : {}),
    })
    // SigV4 canonical query parameters sort by encoded name in byte /
    // code-point order, not locale order: uppercase "X-Amz-*" therefore
    // comes before lowercase "response-cache-control". localeCompare
    // reverses that pair and R2 rejects the signature.
    const canonicalQuery = [...query.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&')
    const canonicalHeaders = signedHeaderNames.map((name) => `${name}:${headers[name]}\n`).join('')
    const canonicalRequest = [method, url.pathname, canonicalQuery, canonicalHeaders, signedHeaders, 'UNSIGNED-PAYLOAD'].join('\n')
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n')
    const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, dateStamp), 'auto'), 's3'), 'aws4_request')
    const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex')
    url.search = `${canonicalQuery}&X-Amz-Signature=${signature}`
    return url.toString()
  }

  async function request(method, key, options) {
    const { url, init } = signedRequest(method, key, options)
    let response
    try {
      response = await fetchImpl(url, init)
    } catch (error) {
      throw new Error(`Cloudflare R2 ${method} kérés sikertelen: ${error?.message || 'hálózati hiba'}`)
    }
    return response
  }

  return {
    enabled,
    bucket: enabled ? bucket : null,
    endpoint: enabled ? endpoint : null,
    jurisdiction: jurisdiction && jurisdiction !== 'none' ? jurisdiction : null,

    async putObject(key, body, contentType = 'image/webp') {
      const response = await request('PUT', key, { body, contentType })
      if (!response.ok) {
        throw new Error(`Cloudflare R2 feltöltés sikertelen (HTTP ${response.status})`)
      }
      return { key }
    },

    async getObject(key) {
      const response = await request('GET', key)
      if (response.status === 404) return null
      if (!response.ok) {
        throw new Error(`Cloudflare R2 letöltés sikertelen (HTTP ${response.status})`)
      }
      return {
        buffer: Buffer.from(await response.arrayBuffer()),
        contentType: response.headers?.get?.('content-type') || 'image/webp',
      }
    },

    presignGetUrl(key, options) { return presignedUrl('GET', key, options) },
    presignPutUrl(key, options) { return presignedUrl('PUT', key, options) },

    async headObject(key) {
      const response = await request('HEAD', key)
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`Cloudflare R2 ellenőrzés sikertelen (HTTP ${response.status})`)
      return {
        contentType: response.headers?.get?.('content-type') || null,
        contentLength: Number(response.headers?.get?.('content-length') || 0),
      }
    },

    async deleteObject(key) {
      if (!key) return false
      const response = await request('DELETE', key)
      if (response.status === 404) return false
      if (!response.ok) {
        throw new Error(`Cloudflare R2 törlés sikertelen (HTTP ${response.status})`)
      }
      return true
    },
  }
}
