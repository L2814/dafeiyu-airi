const QQ_ID = /^\d{1,20}$/
const MAX_AVATAR_BYTES = 256 * 1024
const AVATAR_TIMEOUT_MS = 8_000
const CACHE_LIMIT = 200
const CACHE_TTL_MS = 6 * 60 * 60_000
export const MAX_AVATAR_BATCH_SIZE = 12
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

const cache = new Map<string, { dataUrl: string, expiresAt: number }>()
const inFlight = new Map<string, Promise<string | undefined>>()

export function isValidQqId(value: unknown): value is string {
  return typeof value === 'string' && QQ_ID.test(value)
}

export function qqAvatarUrl(kind: 'group' | 'user', id: string): string | undefined {
  if (!isValidQqId(id))
    return undefined
  const encoded = encodeURIComponent(id)
  return kind === 'group'
    ? `https://p.qlogo.cn/gh/${encoded}/${encoded}/100`
    : `https://q1.qlogo.cn/g?b=qq&nk=${encoded}&s=100`
}

async function readAvatarBytes(response: Response): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') || 0)
  if (declared > MAX_AVATAR_BYTES)
    throw new Error('QQ avatar is too large')
  if (!response.body)
    throw new Error('QQ avatar response has no body')

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done)
        break
      if (!value)
        continue
      total += value.byteLength
      if (total > MAX_AVATAR_BYTES) {
        await reader.cancel().catch(() => undefined)
        throw new Error('QQ avatar is too large')
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export async function fetchQqAvatar(
  kind: 'group' | 'user',
  id: string,
  fetcher: typeof fetch = fetch,
  now = Date.now(),
): Promise<string | undefined> {
  const url = qqAvatarUrl(kind, id)
  if (!url)
    return undefined

  const key = `${kind}:${id}`
  const cached = cache.get(key)
  if (cached && cached.expiresAt > now) {
    cache.delete(key)
    cache.set(key, cached)
    return cached.dataUrl
  }
  if (cached)
    cache.delete(key)

  const pending = inFlight.get(key)
  if (pending)
    return pending

  const request = (async () => {
    const response = await fetcher(url, { signal: AbortSignal.timeout(AVATAR_TIMEOUT_MS), redirect: 'error' })
    if (!response.ok)
      throw new Error(`QQ avatar returned HTTP ${response.status}`)
    const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
    if (!mime || !ALLOWED_MIME.has(mime))
      throw new Error('QQ avatar response is not an image')

    const bytes = await readAvatarBytes(response)
    const dataUrl = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`
    cache.set(key, { dataUrl, expiresAt: now + CACHE_TTL_MS })
    while (cache.size > CACHE_LIMIT)
      cache.delete(cache.keys().next().value as string)
    return dataUrl
  })()
  inFlight.set(key, request)
  try {
    return await request
  }
  finally {
    if (inFlight.get(key) === request)
      inFlight.delete(key)
  }
}
