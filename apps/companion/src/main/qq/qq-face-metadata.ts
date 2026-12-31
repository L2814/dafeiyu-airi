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

const STOP_CJK_BIGRAMS = new Set([
  '一脸', '有点', '有些', '其实', '表面', '一点', '一下', '一个', '一只',
  '不是', '没有', '怎么', '什么', '真的', '完全', '超级', '非常', '觉得',
  '已经', '就是', '还是', '但是', '然后', '这个', '那个', '自己', '别人',
  '好像', '仿佛', '似乎', '这里', '那里', '这样', '那样', '因为',
  '所以', '虽然', '不过', '如果', '只是', '居然', '竟然', '简直', '真是',
])

const NEGATION_PREFIX_RE = /^[不没别非]/
const NEGATION_CHAR_RE = /[不没别非]/

function cjkBigrams(text: string): string[] {
  const grams = new Set<string>()
  for (const chunk of text.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 0; i < chunk.length - 1; i++) {
      const gram = chunk.slice(i, i + 2)
      if (STOP_CJK_BIGRAMS.has(gram)) continue
      if (i > 0 && NEGATION_CHAR_RE.test(chunk[i - 1]) && !NEGATION_PREFIX_RE.test(gram)) continue
      grams.add(gram)
    }
  }
  return [...grams]
}

/** Match a term in Chinese text while rejecting negated occurrences like "不开心" for "开心". */
function containsTermRespectingNegation(text: string, term: string): boolean {
  if (!term) return false
  if (NEGATION_PREFIX_RE.test(term)) return text.includes(term)
  let from = 0
  while (from <= text.length - term.length) {
    const idx = text.indexOf(term, from)
    if (idx < 0) return false
    if (idx === 0 || !NEGATION_CHAR_RE.test(text[idx - 1])) return true
    from = idx + 1
  }
  return false
}

interface MoodSynonymGroup {
  core: string[]
  cue?: string[]
  conflicts?: RegExp
}

const STICKER_HINT_SYNONYMS: Record<string, MoodSynonymGroup> = {
  吃瓜: { core: ['围观', '看戏', '偷看'] },
  无语: { core: ['无奈', '沉默', '汗颜', '不屑', '怎么会这样'], cue: ['装傻'] },
  开心: {
    core: ['兴奋', '吐舌', '比耶', '摇尾巴', '可爱'],
    conflicts: /(?:委屈|大哭|流泪|哭泣|难过|悲伤|愤怒|发怒|崩溃|鄙视|嫌弃|不屑|不开心|不高兴|心虚)/,
  },
  高兴: {
    core: ['兴奋', '吐舌', '比耶', '摇尾巴'],
    conflicts: /(?:委屈|大哭|流泪|哭泣|难过|悲伤|愤怒|发怒|崩溃|鄙视|嫌弃|不屑|不开心|不高兴|心虚)/,
  },
  不开心: {
    core: ['难过', '委屈', '闷闷不乐', '失落'],
    cue: ['鼓脸', '撇嘴'],
    conflicts: /(?:(?<![不没别非])(?:开心|高兴|快乐)|兴奋|比耶|大笑|得意洋洋|嚣张|暗爽|窃喜|傲慢|高冷)/,
  },
  不高兴: {
    core: ['不开心', '难过', '委屈', '闷闷不乐', '失落'],
    cue: ['鼓脸', '撇嘴'],
    conflicts: /(?:(?<![不没别非])(?:开心|高兴|快乐)|兴奋|比耶|大笑|得意洋洋|嚣张|暗爽|窃喜|傲慢|高冷)/,
  },
  疑惑: { core: ['困惑', '茫然', '懵逼', '问号'], cue: ['装傻'] },
  问号: { core: ['困惑', '茫然', '懵逼', '怎么会这样'] },
  撒娇: { core: ['贴贴', '讨抱抱', '求抱抱', '摇尾巴', '害羞', '委屈'] },
  贴贴: { core: ['撒娇', '亲昵', '抱抱', '搂'] },
  摸鱼: { core: ['开摆', '装睡', '困倦'], cue: ['躺'] },
  开摆: { core: ['摸鱼', '装睡', '困倦'] },
  困: { core: ['装睡', '困倦', '睡觉', '打哈欠'] },
  累: { core: ['cpu', '挣扎', '困倦', '好累'] },
  卡: { core: ['cpu', '怎么会这样', '懵逼'] },
  惊讶: { core: ['震惊', '怎么会这样', '慌张', '懵逼'] },
  安慰: { core: ['抱抱', '贴贴', '摸头'], cue: ['乖'] },
  生气: { core: ['愤怒', '发怒', '不满', '气鼓鼓', '制裁', '不屑'], cue: ['鼓脸'] },

  // Fine-grained group-chat micro-emotions (distinct core/cue tiers + conflict guards to prevent cross-mood mis-selection)
  得意: {
    core: ['得意洋洋', '洋洋得意', '神气', '嘚瑟', '嚣张', '沾沾自喜', '我最美'],
    cue: ['叉腰', '骄傲', '坏笑', '哼哼'],
    conflicts: /(?:委屈|大哭|流泪|哭泣|难过|崩溃|心虚|移开视线|躲闪|慌张|困倦|装睡|不开心|不高兴)/,
  },
  嘚瑟: {
    core: ['得意', '得意洋洋', '神气', '嚣张', '沾沾自喜'],
    cue: ['叉腰', '骄傲', '坏笑'],
    conflicts: /(?:委屈|大哭|流泪|哭泣|难过|崩溃|心虚|移开视线|躲闪|慌张|困倦|装睡|不开心|不高兴)/,
  },
  神气: {
    core: ['得意', '得意洋洋', '嘚瑟', '嚣张', '骄傲'],
    cue: ['叉腰', '仰头'],
    conflicts: /(?:委屈|大哭|流泪|哭泣|难过|崩溃|心虚|移开视线|躲闪|慌张|困倦|装睡|不开心|不高兴)/,
  },
  高傲: {
    core: ['傲慢', '高冷', '趾高气扬', '不可一世', '俯视', '居高临下', '冷哼', '轻哼', '女王范'],
    cue: ['仰头', '抱胸', '骄傲'],
    conflicts: /(?:委屈|讨抱抱|求抱抱|撒娇|卖萌|大哭|流泪|哭泣|慌张|心虚|移开视线|躲闪|尴尬|求饶|憨笑|吐舌|窃喜|偷笑)/,
  },
  傲慢: {
    core: ['高傲', '高冷', '趾高气扬', '不可一世', '俯视', '居高临下', '冷哼'],
    cue: ['仰头', '抱胸', '骄傲'],
    conflicts: /(?:委屈|讨抱抱|求抱抱|撒娇|卖萌|大哭|流泪|哭泣|慌张|心虚|移开视线|躲闪|尴尬|求饶|憨笑|吐舌|窃喜|偷笑)/,
  },
  高冷: {
    core: ['高傲', '傲慢', '俯视', '冷哼'],
    cue: ['仰头', '抱胸'],
    conflicts: /(?:委屈|讨抱抱|求抱抱|撒娇|卖萌|大哭|流泪|慌张|心虚|移开视线|尴尬|憨笑|吐舌|大笑)/,
  },
  不屑: {
    core: ['鄙视', '嫌弃', '白眼', '翻白眼', '斜眼', '轻蔑', '蔑视', '嗤笑', '冷笑', '懒得理'],
    cue: ['抱胸'],
    conflicts: /(?:(?<![不没别非])(?:开心|高兴|快乐)|兴奋|比耶|卖萌|撒娇|贴贴|抱抱|比心|讨抱抱|求抱抱|委屈|大哭|流泪|害羞|暗爽|窃喜|偷笑|憨笑)/,
  },
  鄙视: {
    core: ['不屑', '嫌弃', '白眼', '翻白眼', '斜眼', '轻蔑', '蔑视', '冷笑', '嗤笑'],
    cue: ['抱胸'],
    conflicts: /(?:(?<![不没别非])(?:开心|高兴|快乐)|兴奋|比耶|卖萌|撒娇|贴贴|抱抱|比心|委屈|大哭|害羞|暗爽|窃喜|憨笑)/,
  },
  嫌弃: {
    core: ['不屑', '鄙视', '白眼', '翻白眼', '斜眼', '轻蔑', '懒得理'],
    cue: ['抱胸', '撇嘴'],
    conflicts: /(?:(?<![不没别非])(?:开心|高兴|快乐)|兴奋|比耶|卖萌|撒娇|贴贴|抱抱|比心|委屈|大哭|害羞|暗爽|窃喜)/,
  },
  暗爽: {
    core: ['偷笑', '窃喜', '憋笑', '暗喜', '偷乐', '偷着乐', '捂嘴笑', '抿嘴笑', '暗自得意'],
    cue: ['坏笑', '捂嘴', '嘿嘿'],
    conflicts: /(?:委屈|大哭|流泪|哭泣|难过|发怒|愤怒|崩溃|慌张|震惊|鄙视|嫌弃|翻白眼|不屑|高冷|傲慢|心虚|冷汗)/,
  },
  偷笑: {
    core: ['暗爽', '窃喜', '憋笑', '暗喜', '偷乐', '捂嘴笑', '抿嘴笑'],
    cue: ['坏笑', '捂嘴'],
    conflicts: /(?:委屈|大哭|流泪|哭泣|难过|发怒|愤怒|崩溃|慌张|震惊|鄙视|嫌弃|翻白眼|高冷|傲慢|心虚)/,
  },
  憋笑: {
    core: ['暗爽', '偷笑', '窃喜', '暗喜', '捂嘴笑', '抿嘴笑'],
    cue: ['捂嘴', '坏笑'],
    conflicts: /(?:委屈|大哭|流泪|哭泣|难过|发怒|愤怒|崩溃|慌张|震惊|鄙视|嫌弃|翻白眼|高冷|傲慢|心虚)/,
  },
  窃喜: {
    core: ['暗爽', '偷笑', '憋笑', '暗喜', '偷乐', '偷着乐', '暗自得意'],
    cue: ['坏笑', '捂嘴'],
    conflicts: /(?:委屈|大哭|流泪|哭泣|难过|发怒|愤怒|崩溃|慌张|震惊|鄙视|嫌弃|翻白眼|高冷|傲慢|心虚)/,
  },
  嘴硬: {
    core: ['傲娇', '犟嘴', '口是心非', '别扭', '倔强', '才不是', '死鸭子嘴硬', '不服'],
    cue: ['鼓脸', '扭头', '撇嘴', '抱胸', '哼哼'],
    conflicts: /(?:大哭|泪奔|流泪|哭泣|(?<![不没别非])(?:开心|高兴|快乐)|兴奋|比耶|欢呼|大笑|鄙视|嫌弃|翻白眼|困倦|装睡|憨笑)/,
  },
  傲娇: {
    core: ['嘴硬', '别扭', '口是心非', '倔强', '才不是', '犟嘴'],
    cue: ['鼓脸', '扭头', '撇嘴', '脸红', '抱胸', '哼哼'],
    conflicts: /(?:大哭|泪奔|流泪|哭泣|兴奋|比耶|欢呼|大笑|鄙视|嫌弃|翻白眼|困倦|装睡|憨笑)/,
  },
  犟嘴: {
    core: ['嘴硬', '傲娇', '别扭', '口是心非', '倔强', '不服', '才不是'],
    cue: ['鼓脸', '扭头', '撇嘴'],
    conflicts: /(?:大哭|泪奔|流泪|(?<![不没别非])(?:开心|高兴|快乐)|兴奋|比耶|大笑|鄙视|嫌弃|困倦|装睡)/,
  },
  心虚: {
    core: ['移开视线', '眼神躲闪', '眼神飘忽', '吹口哨', '冷汗', '擦汗', '躲闪', '不敢看', '假装没事', '做贼心虚'],
    cue: ['流汗', '尴尬', '装傻', '溜了'],
    conflicts: /(?:傲慢|高傲|高冷|趾高气扬|俯视|嚣张|得意洋洋|叉腰|(?<![不没别非])(?:开心|高兴|快乐)|兴奋|比耶|欢呼|大笑|发怒|愤怒|制裁|鄙视|嫌弃)/,
  },
  移开视线: {
    core: ['心虚', '眼神躲闪', '眼神飘忽', '吹口哨', '不敢看', '躲闪', '冷汗'],
    cue: ['尴尬', '装傻', '流汗'],
    conflicts: /(?:傲慢|高傲|高冷|趾高气扬|嚣张|得意洋洋|叉腰|(?<![不没别非])(?:开心|高兴)|兴奋|比耶|大笑|发怒|愤怒|鄙视)/,
  },
  吹口哨: {
    core: ['心虚', '移开视线', '眼神躲闪', '假装没事', '冷汗', '不敢看'],
    cue: ['装傻', '尴尬'],
    conflicts: /(?:傲慢|高傲|高冷|趾高气扬|嚣张|得意洋洋|大哭|流泪|委屈|发怒|愤怒|鄙视)/,
  },
  眼神躲闪: {
    core: ['心虚', '移开视线', '眼神飘忽', '不敢看', '躲闪', '冷汗', '吹口哨'],
    cue: ['尴尬', '装傻', '流汗'],
    conflicts: /(?:傲慢|高傲|高冷|趾高气扬|嚣张|得意洋洋|叉腰|(?<![不没别非])(?:开心|高兴)|兴奋|比耶|大笑|发怒|愤怒|鄙视)/,
  },
}

interface ExpandedStickerSemantics {
  coreSynonyms: string[]
  cueSynonyms: string[]
  conflictPatterns: RegExp[]
}

function expandStickerSemantics(query: string, tokens: string[]): ExpandedStickerSemantics {
  const core = new Set<string>()
  const cue = new Set<string>()
  const conflicts = new Set<RegExp>()
  const checkKeys = [query, ...tokens]
  for (const key of checkKeys) {
    for (const [k, group] of Object.entries(STICKER_HINT_SYNONYMS)) {
      const matched = k.length === 1
        ? key === k
        : (containsTermRespectingNegation(key, k) || (key.length >= 2 && containsTermRespectingNegation(k, key)))
      if (matched) {
        for (const v of group.core) core.add(v)
        for (const v of group.cue ?? []) cue.add(v)
        if (group.conflicts) conflicts.add(group.conflicts)
      }
    }
  }
  for (const c of core) cue.delete(c)
  return {
    coreSynonyms: [...core],
    cueSynonyms: [...cue],
    conflictPatterns: [...conflicts],
  }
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
  const { coreSynonyms, cueSynonyms, conflictPatterns } = expandStickerSemantics(query, tokens)
  const grams = cjkBigrams(query)

  let bestScore = 0
  const scored: Array<{ item: T, score: number }> = []
  for (const item of pool) {
    const desc = item.desc.toLowerCase()
    let score = 0
    const directHit = query.length >= 2 && (containsTermRespectingNegation(desc, query) || containsTermRespectingNegation(query, desc))
    if (directHit) {
      score += 100
    }
    else if (query.length === 1) {
      const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      if (new RegExp(`(?:^|[，,、。；;：:\\s（(])${escaped}(?:$|[，,、。；;：:\\s）)])`).test(desc)) score += 20
    }
    let tokenHits = 0
    for (const token of tokens) {
      if (containsTermRespectingNegation(desc, token)) {
        score += 10
        tokenHits += 1
      }
    }
    for (const syn of coreSynonyms) {
      if (containsTermRespectingNegation(desc, syn)) score += 6
    }
    for (const syn of cueSynonyms) {
      // A pose like folded arms alone cannot distinguish pride from resignation.
      if (containsTermRespectingNegation(desc, syn)) score += conflictPatterns.length ? 2 : 4
    }
    for (const gram of grams) {
      if (containsTermRespectingNegation(desc, gram)) score += 2
    }
    // Penalize incompatible opposite-mood candidates unless the query literally requested that candidate.
    if (score > 0 && !directHit && tokenHits === 0 && conflictPatterns.length > 0) {
      let conflictCount = 0
      for (const re of conflictPatterns) {
        const m = desc.match(re)
        if (m && !query.includes(m[0])) conflictCount += 1
      }
      if (conflictCount > 0) score -= conflictCount * 8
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
  { re: /(?:心虚|移开视线|眼神躲闪|眼神飘忽|吹口哨|不敢看|假装没事|被拆穿|做贼心虚)/i, fallback: '心虚 移开视线 吹口哨 冷汗' },
  { re: /(?:嘴硬|傲娇|犟嘴|口是心非|死鸭子嘴硬|才不是|别扭|倔强|不服气)/i, fallback: '嘴硬 傲娇 别扭 犟嘴' },
  { re: /(?:暗爽|窃喜|憋笑|偷笑|暗喜|偷着乐|偷乐|捂嘴笑|抿嘴笑|暗自得意)/i, fallback: '暗爽 偷笑 窃喜 憋笑' },
  { re: /(?:高傲|傲慢|高冷|趾高气扬|不可一世|俯视|居高临下|女王范|冷哼)/i, fallback: '高傲 傲慢 高冷 冷哼' },
  { re: /(?:不屑|鄙视|嫌弃|翻?白眼|轻蔑|蔑视|嗤笑|冷笑|懒得理)/i, fallback: '不屑 鄙视 嫌弃 白眼 斜眼' },
  { re: /(?:得意|嘚瑟|神气|嚣张|沾沾自喜|洋洋得意|叉腰|我最美|骄傲)/i, fallback: '得意 神气 叉腰 骄傲' },
  { re: /(?:不开心|不高兴|闷闷不乐|失落)/i, fallback: '不开心 委屈 鼓脸 撇嘴' },
  { re: /(?:吃瓜|围观|看戏|八卦|嗑)/i, fallback: '围观 吃瓜 看戏' },
  { re: /(?:摸鱼|开摆|摆烂|躺平|累|困|睡)/i, fallback: '开摆 装睡 困倦' },
  { re: /(?:CPU|卡住|烧|打结|懵|疑惑|问号)/i, fallback: 'CPU 装傻 怎么会这样' },
  { re: /(?:委屈|难过|哭|呜|惨|心疼|流泪)/i, fallback: '委屈 害羞 流泪' },
  { re: /(?:贴贴|抱抱|撒娇|比心|亲昵|喜欢|蹭)/i, fallback: '贴贴 撒娇 比心' },
  { re: /(?:哈哈|好耶|(?<![不没别非])(?:开心|高兴|快乐)|笑死|兴奋|棒|赞)/i, fallback: '开心 吐舌 卖萌 点赞' },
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
  if (!reply || /^\s*\[语音\]/.test(reply) || isTechnicalTroubleshootingText(reply)) return null

  const rules: Array<{ re: RegExp, hint: string }> = [
    { re: /\[吃瓜\]|吃瓜|围观|看戏|嗑|确实|有瓜/, hint: '围观 吃瓜' },
    { re: /\[摸鱼\]|摸鱼|开摆|摆烂|摆了|躺平|不想动|困了|累了|睡了/, hint: '开摆 装睡 趴' },
    { re: /CPU|cpu|烧了|打结|脑子.*卡|宕机|懵了|问号/, hint: 'CPU 装傻 怎么会这样' },
    { re: /🥺|\[委屈\]|委屈|欺负|好惨|心疼|呜呜|羡慕|哭了/, hint: '委屈 害羞 流泪' },
    { re: /\[冷汗\]|\[擦汗\]|\[尴尬\]|心虚|移开视线|吹口哨|眼神躲闪|眼神飘忽|不敢看|假装没事|不是我干的|没偷看|别看我/, hint: '心虚 移开视线 吹口哨 冷汗' },
    { re: /\[左哼哼\]|\[右哼哼\]|\[撇嘴\]|嘴硬|傲娇|才不是|才没有|谁稀罕|我才不|死鸭子嘴硬|口是心非|就不承认|哪有(?:啊|啦|嘛|这回事|[！!~～])/, hint: '嘴硬 傲娇 鼓脸 扭头' },
    { re: /\[偷笑\]|暗爽|窃喜|憋笑|偷笑|偷着乐|暗喜|捂嘴笑|憋不住笑|心里乐/, hint: '暗爽 偷笑 窃喜 憋笑' },
    { re: /\[白眼\]|\[鄙视\]|不屑|鄙视|嫌弃|翻白眼|懒得理|嗤笑|就这[？?！!。~～]*$|(?:^|[，,。！!？?\s])切[，,。！!~～]/, hint: '不屑 鄙视 嫌弃 白眼' },
    { re: /\[傲慢\]|高傲|傲慢|高冷|趾高气扬|居高临下|不可一世|本小姐|冷哼/, hint: '高傲 傲慢 高冷 仰头' },
    { re: /\[得意\]|\[我最美\]|得意|嘚瑟|神气|嚣张|叉腰|早猜到了|服不服|厉害吧|夸我|我最美|沾沾自喜/, hint: '得意 神气 叉腰 骄傲' },
    { re: /\[不开心\]|不开心|不高兴|闷闷不乐/, hint: '不开心 委屈 鼓脸' },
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
