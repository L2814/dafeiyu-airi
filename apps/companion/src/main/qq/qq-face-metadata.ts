import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { realpathSync } from 'node:fs'
import { QQ_FACES } from './qq-faces'

const MAX_LABEL_LENGTH = 60
export const DEFAULT_MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024
export const HARD_MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024
const QQ_MEDIA_HOSTS = new Set([
  'gchat.qpic.cn',
  'c2cpicdw.qpic.cn',
  'multimedia.nt.qq.com.cn',
  'p.qpic.cn',
  'gxh.vip.qq.com',
])

export function normalizeMaxDownloadBytes(value: unknown, fallback = DEFAULT_MAX_DOWNLOAD_BYTES): number {
  const valid = (candidate: unknown): candidate is number => Number.isSafeInteger(candidate) && Number(candidate) > 0 && Number(candidate) <= HARD_MAX_DOWNLOAD_BYTES
  if (valid(value)) return value
  return valid(fallback) ? fallback : DEFAULT_MAX_DOWNLOAD_BYTES
}

export function isValidMaxDownloadBytes(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0 && Number(value) <= HARD_MAX_DOWNLOAD_BYTES
}

export function qqMediaRequestOptions(): RequestInit {
  return { redirect: 'error' }
}

function cancelWithoutWaiting(cancel: () => Promise<void>): void {
  try { void cancel().catch(() => {}) }
  catch { /* the stream may already be locked or closed */ }
}

export async function readBoundedResponse(response: Response, maxBytes: number, timeoutMs = 20000): Promise<Uint8Array | null> {
  if (!isValidMaxDownloadBytes(maxBytes)) {
    if (response.body) cancelWithoutWaiting(() => response.body!.cancel())
    return null
  }
  const contentLength = Number(response.headers.get('content-length'))
  if ((Number.isFinite(contentLength) && contentLength > maxBytes) || !response.body) {
    if (response.body) cancelWithoutWaiting(() => response.body!.cancel())
    return null
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  const deadline = Date.now() + timeoutMs
  let total = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    while (true) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        cancelWithoutWaiting(() => reader.cancel())
        return null
      }
      let timeoutReject: ((reason?: unknown) => void) | undefined
      const timeout = new Promise<never>((_, reject) => { timeoutReject = reject })
      timer = setTimeout(() => timeoutReject?.(new Error('response body deadline exceeded')), remaining)
      const next = await Promise.race([reader.read(), timeout])
      if (timer) clearTimeout(timer)
      timer = undefined
      if (next.done) break
      total += next.value.byteLength
      if (total > maxBytes) {
        cancelWithoutWaiting(() => reader.cancel())
        return null
      }
      chunks.push(next.value)
    }
  }
  catch {
    cancelWithoutWaiting(() => reader.cancel())
    return null
  }
  finally {
    if (timer) clearTimeout(timer)
    reader.releaseLock()
  }
  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

export function boundedBase64(value: string, maxBytes: number): Uint8Array | null {
  const encoded = value.startsWith('base64://') ? value.slice('base64://'.length) : value
  if (!isValidMaxDownloadBytes(maxBytes) || !encoded || encoded.length > Math.ceil(maxBytes / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}(?:==)?|[A-Za-z0-9+/]{3}=?)?$/.test(encoded)) return null
  const bytes = Buffer.from(encoded, 'base64')
  const canonical = bytes.toString('base64')
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes || (encoded !== canonical && encoded !== canonical.replace(/=+$/, ''))) return null
  return bytes
}

export function trustedLocalImagePath(value: string, roots: string[]): string | null {
  if (!isAbsolute(value)) return null
  try {
    const path = realpathSync(value)
    return roots.some((root) => {
      const relativePath = relative(realpathSync(root), path)
      return relativePath === '' || (relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
    }) ? path : null
  }
  catch {
    return null
  }
}

export function imageMediaRefs(data: Record<string, unknown>): string[] {
  return [data.url, data.file, data.path]
    .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()))
    .map(value => value.trim())
}

export function isOpaqueImageFileId(value: string): boolean {
  return Boolean(value) && !/^[a-z][a-z\d+.-]*:/i.test(value.trim()) && !/[\\/]/.test(value) && !/^[a-z]:/i.test(value) && !value.startsWith('.')
}

export type ImageFormat = 'png' | 'jpeg' | 'gif' | 'webp'

export function detectImageFormat(bytes: Uint8Array): ImageFormat | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47 && bytes[4] === 0x0D && bytes[5] === 0x0A && bytes[6] === 0x1A && bytes[7] === 0x0A) return 'png'
  if (bytes.length >= 3 && bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'jpeg'
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'gif'
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    const riffSize = new DataView(bytes.buffer, bytes.byteOffset + 4, 4).getUint32(0, true)
    if (riffSize === bytes.length - 8) return 'webp'
  }
  return null
}

export function requireStickerHint(hint: string): string {
  const value = String(hint ?? '').trim()
  if (!value) throw new Error('必须提供表情 hint')
  return value
}

export function validateQqMediaUrl(value: string): string | null {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null
    if (!QQ_MEDIA_HOSTS.has(url.hostname.toLowerCase())) return null
    return url.toString()
  }
  catch {
    return null
  }
}

export function qqMediaUrlsFromRefs(refs: string[]): string[] {
  return refs.map(validateQqMediaUrl).filter((url): url is string => Boolean(url))
}

/**
 * Deterministic cache key for QQ media URLs.
 * Uses the stable `fileid` query parameter when present so rotating `rkey`
 * signatures still hit the same cached image file on disk.
 */
export function qqMediaCacheKey(rawUrl: string): string | null {
  const normalized = validateQqMediaUrl(/^http:\/\//i.test(rawUrl) ? rawUrl.replace(/^http:\/\//i, 'https://') : rawUrl)
  if (!normalized) return null
  try {
    const parsed = new URL(normalized)
    const fileid = parsed.searchParams.get('fileid')?.trim()
    const seed = fileid ? `fileid:${fileid}` : `${parsed.origin}${parsed.pathname}${parsed.search}`
    const digest = createHash('sha256').update(seed).digest('hex').slice(0, 32)
    return `qq-${digest}`
  }
  catch {
    return null
  }
}

export interface OneBotFaceData {
  id?: unknown
  name?: unknown
  status?: unknown
  summary?: unknown
  desc?: unknown
  title?: unknown
  url?: unknown
  file?: unknown
  path?: unknown
}

export interface CollectibleFaceMedia {
  type: 'image' | 'mface' | 'face'
  data: OneBotFaceData
  refs: string[]
}

export interface StickerCandidate {
  id: string
  md5: string
  url: string
  desc: string
  uses?: number
  at?: number
  localPath?: string
}

function boundedText(value: unknown): string {
  return [...String(value ?? '').replace(/[\u0000-\u001F\u007F\u009F\[\]（）]/g, '').replace(/\s+/g, ' ').trim()]
    .slice(0, MAX_LABEL_LENGTH)
    .join('')
}

function normalizedId(value: unknown): string {
  const id = boundedText(value)
  return /^\d{1,12}$/.test(id) ? id : ''
}

/** Render OneBot face metadata without inferring the visual meaning of unknown faces. */
export function describeFaceMetadata(data: OneBotFaceData = {}): string {
  const id = normalizedId(data.id)
  const name = boundedText(data.name)
  const knownName = id ? QQ_FACES[id] : undefined
  if (knownName) return `[${knownName}]`
  if (name) return `[表情（${name}${id ? `，编号 ${id}` : ''}）]`
  if (id) return `[表情（编号 ${id}，含义未知）]`
  return '[表情（含义未知）]'
}

/** Render mface fields supplied by OneBot. Unknown custom artwork stays explicitly unlabeled. */
export function describeMfaceMetadata(data: OneBotFaceData = {}): string {
  const label = boundedText(data.summary) || boundedText(data.name) || boundedText(data.desc) || boundedText(data.title)
  const id = normalizedId(data.id)
  if (label) return `[表情包:${label}]`
  if (id) return `[表情包（编号 ${id}，含义未知）]`
  return '[表情包（含义未知）]'
}

function safeMediaRef(value: unknown): string | null {
  const ref = String(value ?? '').trim()
  if (ref.startsWith('base64://')) return ref
  if (/^https?:\/\/[^\s]+$/i.test(ref)) return ref
  return null
}

function cjkBigrams(text: string): string[] {
  const grams = new Set<string>()
  for (const chunk of text.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 0; i < chunk.length - 1; i++) grams.add(chunk.slice(i, i + 2))
  }
  return [...grams]
}

const STICKER_HINT_SYNONYMS: Record<string, string[]> = {
  吃瓜: ['围观', '看戏', '偷看'],
  无语: ['不屑', '无奈', '装傻', '沉默', '怎么会这样'],
  开心: ['兴奋', '吐舌', '比耶', '摇尾巴', '可爱'],
  高兴: ['兴奋', '吐舌', '比耶', '摇尾巴'],
  疑惑: ['困惑', '茫然', '懵逼', '问号', '装傻'],
  问号: ['困惑', '茫然', '懵逼', '怎么会这样'],
  撒娇: ['贴贴', '讨抱抱', '求抱抱', '摇尾巴', '害羞', '委屈'],
  贴贴: ['撒娇', '亲昵', '抱抱', '搂'],
  摸鱼: ['开摆', '躺', '装睡', '困倦'],
  开摆: ['摸鱼', '装睡', '困倦'],
  困: ['装睡', '困倦', '睡觉', '打哈欠'],
  累: ['cpu', '挣扎', '困倦', '好累'],
  卡: ['cpu', '怎么会这样', '懵逼'],
  惊讶: ['震惊', '怎么会这样', '慌张', '懵逼'],
  安慰: ['抱抱', '贴贴', '乖'],
  生气: ['不屑', '不满', '制裁', '鼓脸'],
}

function expandStickerSynonyms(query: string, tokens: string[]): string[] {
  const extra = new Set<string>()
  const checkKeys = [query, ...tokens]
  for (const key of checkKeys) {
    for (const [k, vals] of Object.entries(STICKER_HINT_SYNONYMS)) {
      const matched = k.length === 1
        ? key === k
        : (key.includes(k) || (key.length >= 2 && k.includes(key)))
      if (matched) {
        for (const v of vals) extra.add(v)
      }
    }
  }
  return [...extra]
}

const UNSAFE_OR_OFFTOPIC_STICKER_RE = /(?:银帕|银趴|炮友|养胃|做爱|性爱|涩涩|瑟瑟|色情|成人|玉足|痴迷.{0,4}足|触手缠|触手.{0,4}挣扎|被封印.{0,6}右臂|钢笔接受度|玩\s*sm\b|抽烟|香烟|干呕|作呕|找一车面包人|♀♂|亲吻|接吻|流血|死亡|上吊|离世申请)/i

/** Filter out NSFW/inappropriate memes, broken placeholders ("X"), and explicitly blocked IDs. */
export function isStickerCandidateSafe(
  candidate: Pick<StickerCandidate, 'id' | 'md5' | 'desc'>,
  blockedIds?: ReadonlySet<string>,
): boolean {
  const id = String(candidate.id ?? '').trim()
  const md5 = String(candidate.md5 ?? '').trim()
  const tail8 = id.slice(-8)
  if (blockedIds && (blockedIds.has(id) || blockedIds.has(tail8) || (md5 && blockedIds.has(md5)))) {
    return false
  }
  const desc = String(candidate.desc ?? '').trim()
  if (desc.length < 2) return false
  if (/^[a-z0-9?×x\s._-]+$/i.test(desc)) return false
  if (UNSAFE_OR_OFFTOPIC_STICKER_RE.test(desc)) return false
  return true
}

/** Detect technical/troubleshooting contexts where random playful memes look out of place. */
export function isTechnicalTroubleshootingText(text: string): boolean {
  const clean = String(text ?? '').trim()
  if (!clean) return false
  if (/(?:报错|堆栈|崩溃|编译失败|安装失败|NullReference|SyntaxError|TypeError|Traceback|Exception)/i.test(clean)) return true
  const hits = clean.match(/(?:Gesture\s*Manager|权重|绑骨|骨骼|蒙皮|Shader|Poiyomi|liltoon|Unity|Blender|异常|编译|端口|API|网关|Token|境外卡|支付|配置|脚本|参数|bug)/gi) || []
  return hits.length >= 2
}

/** Filter auto-collected incoming images so UI screenshots and photos never pollute the sticker library. */
export function isAutoCollectibleStickerCandidate(input: {
  desc: string
  w?: number
  h?: number
  bytes: number
  isStickerSeg: boolean
}): boolean {
  const desc = String(input.desc ?? '').trim()
  if (!desc || desc.length < 4) return false
  if (!input.isStickerSeg) return false
  if (input.bytes < 1024 || input.bytes > 2.5 * 1024 * 1024) return false
  if (!isStickerCandidateSafe({ id: '', md5: '', desc })) return false
  if (/(?:截图|桌面|界面|代码|报错|终端|浏览器|编辑器|菜单|表格|网页|文档|拍照|实拍|群聊记录|聊天记录|二维码|付款码|发票|订单|电脑屏幕|手机屏幕|Unity|Blender|分镜|早操|街头|BiliPlay)/i.test(desc)) {
    return false
  }
  return true
}

/** Condense verbose vision descriptions into compact <=36-char sticker labels. */
export function normalizeAutoCollectedStickerDesc(rawDesc: string): string {
  let d = String(rawDesc ?? '')
    .replace(/^(?:这是一张|经典的|一个|一只|画面中是|图中是)\s*/g, '')
    .replace(/[，,]?\s*(?:表达|常用来表达|适合在聊天中).*$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!d) d = String(rawDesc ?? '').replace(/\s+/g, ' ').trim()
  return [...d].slice(0, 36).join('')
}

/** Return only explicit URL/base64 media references. Local paths from chat payloads are never trusted. */
export function pickStickerCandidate<T extends StickerCandidate>(list: T[], hint: string, blockedIds?: ReadonlySet<string>): T {
  const query = requireStickerHint(hint).toLowerCase()
  const pool = list.filter(item => (item.url || item.localPath) && isStickerCandidateSafe(item, blockedIds))
  const tokens = query.split(/[\s,，、/|+]+/).filter(token => token.length >= 2)
  const synonyms = expandStickerSynonyms(query, tokens)
  const grams = cjkBigrams(query)

  let bestScore = 0
  const scored: Array<{ item: T, score: number }> = []
  for (const item of pool) {
    const desc = item.desc.toLowerCase()
    let score = 0
    if (query.length >= 2 && (desc.includes(query) || query.includes(desc))) score += 100
    else if (query.length === 1) {
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (new RegExp(`(?:^|[，,、。；;：:\\s（(])${escaped}(?:$|[，,、。；;：:\\s）)])`).test(desc)) score += 20
    }
    for (const token of tokens) {
      if (desc.includes(token)) score += 10
    }
    for (const syn of synonyms) {
      if (desc.includes(syn)) score += 5
    }
    for (const gram of grams) {
      if (desc.includes(gram)) score += 2
    }
    if (score > 0) {
      scored.push({ item, score })
      if (score > bestScore) bestScore = score
    }
  }

  if (bestScore >= 4) {
    // Rotate across equally relevant stickers (least-used / oldest-used first) instead of repeating exact[0].
    const topTier = scored
      .filter(s => s.score >= (bestScore >= 100 ? 100 : bestScore))
      .sort((a, b) => (a.item.uses ?? 0) - (b.item.uses ?? 0) || (a.item.at ?? 0) - (b.item.at ?? 0))
    return topTier[0].item
  }
  throw new Error('没有匹配这个 hint 的已收藏表情')
}

export interface InlineStickerTag {
  hint: string
  stickerId?: string
}

const INLINE_STICKER_RE = /(?:\[\[sticker\s*[:：]\s*([^\]]{1,48})\]\]|\[(?:表情包|贴图)\s*[:：]\s*([^\]]{1,48})\])/gi

/** Extract inline `[[sticker:hintOrId]]` / `[表情包:...]` markers from outbound text cleanly. */
export function extractInlineStickerTags(rawText: string, maxTags = 1): { text: string, tags: InlineStickerTag[] } {
  const tags: InlineStickerTag[] = []
  const cleaned = String(rawText ?? '').replace(INLINE_STICKER_RE, (_m, a, b) => {
    const token = String(a ?? b ?? '').trim()
    if (token && tags.length < maxTags) {
      if (/^[0-9a-f_]{6,40}$/i.test(token)) {
        tags.push({ hint: token, stickerId: token })
      }
      else {
        tags.push({ hint: token })
      }
    }
    return ' '
  })
  const text = cleaned.replace(/[ \t]{2,}/g, ' ').replace(/ *\n */g, '\n').trim()
  return { text, tags }
}

const BROAD_MOOD_FALLBACKS: Array<{ re: RegExp, fallback: string }> = [
  { re: /(?:吃瓜|围观|看戏|八卦|嗑)/i, fallback: '围观 吃瓜 看戏' },
  { re: /(?:摸鱼|开摆|摆烂|躺平|累|困|睡)/i, fallback: '开摆 装睡 困倦' },
  { re: /(?:CPU|卡住|烧|打结|懵|疑惑|问号)/i, fallback: 'CPU 装傻 怎么会这样' },
  { re: /(?:委屈|难过|哭|呜|惨|心疼|流泪)/i, fallback: '委屈 害羞 流泪' },
  { re: /(?:贴贴|抱抱|撒娇|比心|亲昵|喜欢|蹭)/i, fallback: '贴贴 撒娇 比心' },
  { re: /(?:哈哈|好耶|开心|笑死|兴奋|快乐|棒|赞)/i, fallback: '开心 吐舌 卖萌 点赞' },
  { re: /(?:无语|叹气|吐槽|离谱|doge|斜眼)/i, fallback: '不屑 装傻 调侃' },
  { re: /(?:惊|吓|怎么会|离谱|离大谱)/i, fallback: '怎么会这样 慌张' },
  { re: /(?:鱼|鲸鱼|大肥鱼|肥鱼|本鱼)/i, fallback: '鲸鱼 大肥鱼 可爱' },
]

/** Strict-on-miss matcher for inline `[[sticker:...]]`: drops the sticker (returns null) instead of grabbing an unrelated one. */
export function pickStickerCandidateResilient<T extends StickerCandidate>(list: T[], hint: string, blockedIds?: ReadonlySet<string>): T | null {
  const pool = list.filter(item => (item.url || item.localPath) && isStickerCandidateSafe(item, blockedIds))
  if (!pool.length) return null
  const clean = String(hint ?? '').trim()
  if (!clean) return null
  try {
    return pickStickerCandidate(pool, clean, blockedIds)
  }
  catch {
    for (const { re, fallback } of BROAD_MOOD_FALLBACKS) {
      if (re.test(clean)) {
        try {
          return pickStickerCandidate(pool, fallback, blockedIds)
        }
        catch { /* continue */ }
      }
    }
  }
  return null
}

/** Infer an expressive sticker search query from outgoing reply mood / yellow-face cues, or null for dry neutral replies. */
export function inferCompanionStickerHint(replyText: string, incomingText = ''): string | null {
  const reply = String(replyText ?? '').trim()
  if (!reply || /^\s*\[语音\]/.test(reply)) return null

  const rules: Array<{ re: RegExp, hint: string }> = [
    { re: /\[吃瓜\]|吃瓜|围观|看戏|嗑|确实|有瓜/, hint: '围观 吃瓜' },
    { re: /\[摸鱼\]|摸鱼|开摆|摆烂|摆了|躺平|不想动|困了|累了|睡了/, hint: '开摆 装睡 趴' },
    { re: /CPU|cpu|烧了|打结|脑子.*卡|宕机|懵了|问号/, hint: 'CPU 装傻 怎么会这样' },
    { re: /🥺|\[委屈\]|委屈|欺负|好惨|心疼|呜呜|羡慕|哭了/, hint: '委屈 害羞 流泪' },
    { re: /\[比心\]|\[爱心\]|贴贴|抱抱|撒娇|最喜欢|蹭蹭|乖|好呀|晚安/, hint: '贴贴 撒娇 比心' },
    { re: /🐳|🫧|大肥鱼|本鱼|小鲸鱼|肥鱼|尾巴/, hint: '鲸鱼 大肥鱼 可爱' },
    { re: /\[doge\]|\[斜眼笑\]|笑死|离谱|好家伙|先笑为敬|内测|难绷|逆天|想得美|麻了|吐槽|闹脾气|乐死|乐子|笑不活|绷不住|啊这|真行/, hint: '调侃 装傻 恶搞' },
    { re: /\[惊讶\]|怎么会这样|吓死|离大谱|慌了|完了|崩了|？{1,2}$/, hint: '怎么会这样 慌张' },
    { re: /\[赞\]|哈哈哈哈|好耶|太香|绝了|厉害|牛|棒|嘿嘿|不错|稳|懂了|冲|行吧|哎呀|哦吼|嗯哼/, hint: '开心 吐舌 点赞 卖萌' },
    { re: /(?:哼|嘿|捏|嘛|哒|啦|咯|欸|耶)[~～!！。]*$/, hint: '可爱 卖萌 吐舌' },
  ]
  for (const r of rules) {
    if (r.re.test(reply)) return r.hint
  }
  if (/\[(?:图片|动画表情|表情)\]/.test(incomingText) && /[~～!！哈哈唔嗯嘿嘿哼哼]/.test(reply)) {
    return '可爱 卖萌 围观'
  }
  if (/(?:哈哈|[!！~～]$)/.test(reply) && reply.length <= 24) {
    return '开心 吐舌 卖萌 点赞'
  }
  return null
}

export function collectibleMediaFromSegments(message: unknown): CollectibleFaceMedia[] {
  if (!Array.isArray(message)) return []
  return message.flatMap((segment): CollectibleFaceMedia[] => {
    if (!segment || typeof segment !== 'object') return []
    const value = segment as { type?: unknown, data?: OneBotFaceData }
    const type = value.type === 'image' || value.type === 'mface' || value.type === 'face' ? value.type : null
    if (!type) return []
    const data = value.data && typeof value.data === 'object' ? value.data : {}
    const refs = [data.url, data.file, data.path].map(safeMediaRef).filter((ref): ref is string => Boolean(ref))
    return [{ type, data, refs }]
  })
}
