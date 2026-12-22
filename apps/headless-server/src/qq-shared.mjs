/**
 * Single source of truth for QQ history filtering, rotation, media allowlist,
 * and local image cache shared by headless-server (:18810) and oc-brain (:18800).
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

export const QQ_IMAGE_CACHE_DIR = process.env.AIRI_QQ_IMAGE_CACHE_DIR || 'C:\\tmp\\airi-qq-context\\images'
export const QQ_MEDIA_HOSTS = new Set([
  'gchat.qpic.cn',
  'c2cpicdw.qpic.cn',
  'multimedia.nt.qq.com.cn',
  'p.qpic.cn',
  'gxh.vip.qq.com',
])
export const QQ_IMAGE_EXT_MIME = {
  jpg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
}
export const QQ_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const QQ_IMAGE_CACHE_MAX_AGE_MS = Number(process.env.AIRI_QQ_IMAGE_MAX_AGE_DAYS || 14) * 24 * 60 * 60 * 1000
export const QQ_IMAGE_CACHE_MAX_BYTES = Number(process.env.AIRI_QQ_IMAGE_MAX_MB || 300) * 1024 * 1024
export const QQ_IMAGE_CACHE_TARGET_BYTES = Math.round(QQ_IMAGE_CACHE_MAX_BYTES * 0.8)
export const QQ_HISTORY_PER_CONVO_MAX = 250
export const QQ_HISTORY_KEEP_ALL_MAX = 250
export const QQ_HISTORY_ROTATE_MAX_BYTES = Number(process.env.AIRI_QQ_HISTORY_MAX_MB || 25) * 1024 * 1024

export const QQ_WORK_TEXT_MARKERS = [
  '【矿井模型迭代',
  '【定时播报台本生成】',
  '例行工单',
  'AIRI-MINE-SOP',
  '实验队列',
  '训练任务',
  'policy_cycle',
  'train_v11',
  'run_exp',
  'Queue is empty',
  'Still empty',
  'No pending experiments',
]
export const QQ_WORK_SOURCE_HINTS = ['dsh', 'team', 'scheduler', 'engineer', 'bus', 'hy4', 'watchdog', 'cron', 'mine-tick', 'work']
const QQ_WORK_NARRATION_PREFIX = /^\s*(?:I'?ll|I will|Let me|First,|Now,|Next,|The queue|Queue is|Still empty|No pending|Per SOP|Reading the SOP|Re-reading the SOP|读取\s*SOP|先读\s*SOP|重新读\s*SOP)/i

export function isWorkQqRecord(r) {
  if (r?.kind === 'work') return true
  const src = String(r?.source || '').toLowerCase()
  if (src && QQ_WORK_SOURCE_HINTS.some(h => src.includes(h))) return true
  const txt = String(r?.text || '')
  if (/^【[^】]*(?:工单|汇报|巡检|哨兵|总线)[^】]*】/.test(txt)) return true
  if (QQ_WORK_TEXT_MARKERS.some(m => txt.includes(m))) return true
  if (QQ_WORK_NARRATION_PREFIX.test(txt)) return true
  if (/SOP/i.test(txt) && /(?:read|re-read|queue|pending|experiment|round|§|report)/i.test(txt)) return true
  return false
}

export function validateQqMediaUrl(rawUrl) {
  try {
    const candidate = /^http:\/\//i.test(rawUrl) ? rawUrl.replace(/^http:\/\//i, 'https://') : rawUrl
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || (parsed.port && parsed.port !== '443'))
      return null
    if (!QQ_MEDIA_HOSTS.has(parsed.hostname.toLowerCase()))
      return null
    return parsed.toString()
  }
  catch {
    return null
  }
}

export function qqMediaCacheKey(rawUrl) {
  const safe = validateQqMediaUrl(rawUrl)
  if (!safe) return null
  try {
    const parsed = new URL(safe)
    const fileid = parsed.searchParams.get('fileid')?.trim()
    const seed = fileid ? `fileid:${fileid}` : `${parsed.origin}${parsed.pathname}${parsed.search}`
    const digest = createHash('sha256').update(seed).digest('hex').slice(0, 32)
    return `qq-${digest}`
  }
  catch {
    return null
  }
}

export function detectQqImageExt(buf) {
  if (!buf || buf.length < 12) return null
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47) return 'png'
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpg'
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'gif'
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) return 'webp'
  return null
}

export function findCachedQqImage(key, cacheDir = QQ_IMAGE_CACHE_DIR) {
  const root = resolve(cacheDir)
  for (const ext of Object.keys(QQ_IMAGE_EXT_MIME)) {
    const candidate = resolve(root, `${key}.${ext}`)
    if (!candidate.startsWith(`${root}\\`) && !candidate.startsWith(`${root}/`))
      continue
    if (existsSync(candidate))
      return { filePath: candidate, ext }
  }
  return null
}

export async function fetchAndCacheQqImage(safeUrl, key, cacheDir = QQ_IMAGE_CACHE_DIR) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    const upstream = await fetch(safeUrl, { redirect: 'error', signal: controller.signal, headers: { Referer: '' } })
    if (!upstream.ok) return null
    const cl = Number(upstream.headers.get('content-length'))
    if (Number.isFinite(cl) && cl > QQ_IMAGE_MAX_BYTES) return null
    const ab = await upstream.arrayBuffer()
    if (ab.byteLength < 200 || ab.byteLength > QQ_IMAGE_MAX_BYTES) return null
    const buf = Buffer.from(ab)
    const ext = detectQqImageExt(buf)
    if (!ext) return null
    mkdirSync(cacheDir, { recursive: true })
    const target = resolve(cacheDir, `${key}.${ext}`)
    const tmp = `${target}.tmp-${process.pid}-${Date.now()}`
    writeFileSync(tmp, buf)
    try { renameSync(tmp, target) }
    catch { try { unlinkSync(tmp) } catch {} }
    return { buf, ext }
  }
  catch {
    return null
  }
  finally {
    clearTimeout(timer)
  }
}

export function pruneQqImageCache(cacheDir = QQ_IMAGE_CACHE_DIR, logFn = null) {
  try {
    if (!existsSync(cacheDir))
      return { removedAge: 0, removedSize: 0, kept: 0, bytes: 0 }
    const now = Date.now()
    const entries = []
    for (const name of readdirSync(cacheDir)) {
      if (!/\.(?:jpg|jpeg|png|gif|webp)$/i.test(name)) continue
      const fullPath = resolve(cacheDir, name)
      try {
        const st = statSync(fullPath)
        if (!st.isFile()) continue
        entries.push({ fullPath, size: st.size, mtimeMs: st.mtimeMs })
      }
      catch {}
    }
    let removedAge = 0
    let removedSize = 0
    const kept = []
    let totalBytes = 0
    for (const item of entries) {
      if (now - item.mtimeMs > QQ_IMAGE_CACHE_MAX_AGE_MS) {
        try { unlinkSync(item.fullPath); removedAge++ }
        catch { kept.push(item); totalBytes += item.size }
      }
      else {
        kept.push(item)
        totalBytes += item.size
      }
    }
    if (totalBytes > QQ_IMAGE_CACHE_MAX_BYTES) {
      kept.sort((a, b) => a.mtimeMs - b.mtimeMs)
      while (kept.length > 0 && totalBytes > QQ_IMAGE_CACHE_TARGET_BYTES) {
        const oldest = kept.shift()
        try { unlinkSync(oldest.fullPath); totalBytes -= oldest.size; removedSize++ }
        catch {}
      }
    }
    if ((removedAge > 0 || removedSize > 0) && typeof logFn === 'function')
      logFn(`qq-image-cache pruned: age=${removedAge} size=${removedSize} kept=${kept.length} totalMB=${(totalBytes / 1048576).toFixed(1)}`)
    return { removedAge, removedSize, kept: kept.length, bytes: totalBytes }
  }
  catch (err) {
    if (typeof logFn === 'function')
      logFn('qq-image-cache prune failed:', err?.message || String(err))
    return { removedAge: 0, removedSize: 0, kept: 0, bytes: 0 }
  }
}

/**
 * Safely archive a growing JSONL file (e.g. qq-history.jsonl) using timestamped
 * archive names instead of overwriting a single `.1` file.
 */
export function archiveAndRotateJsonl(filePath, maxBytes = QQ_HISTORY_ROTATE_MAX_BYTES) {
  if (!filePath || !existsSync(filePath)) return null
  mkdirSync(dirname(filePath), { recursive: true })
  try {
    const st = statSync(filePath)
    if (st.size < maxBytes) return null
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
    const archivePath = `${filePath}.archive-${stamp}-${process.pid}.jsonl`
    renameSync(filePath, archivePath)
    return archivePath
  }
  catch {
    return null
  }
}
