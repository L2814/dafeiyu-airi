import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { inflateRawSync } from 'node:zlib'

/** Default official upstream Live2D Cubism Web SDK distribution URL. */
export const DEFAULT_LIVE2D_SDK_URL = 'https://cubism.live2d.com/sdk-web/bin/CubismSdkForWeb-5-r.3.zip'

/**
 * Pure-Node ZIP archive reader supporting stored (0) and deflated (8) entries
 * with path-traversal sanitization so Live2D Core and model archives unpack with
 * zero OS binaries or external native dependencies (safe on Docker & Android Termux).
 */
export function extractZipEntries(zipBuffer, filterFn = null) {
  const results = []
  // Locate End of Central Directory (0x06054b50) to support Data Descriptor (flag bit 3) zips cleanly
  let eocdOffset = -1
  const minOff = Math.max(0, zipBuffer.length - 65558)
  for (let i = zipBuffer.length - 22; i >= minOff; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054B50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive: End of Central Directory signature missing')
  }

  const cdCount = zipBuffer.readUInt16LE(eocdOffset + 10)
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16)
  let ptr = cdOffset
  for (let i = 0; i < cdCount && ptr + 46 <= zipBuffer.length; i++) {
    if (zipBuffer.readUInt32LE(ptr) !== 0x02014B50) break
    const method = zipBuffer.readUInt16LE(ptr + 10)
    const compSize = zipBuffer.readUInt32LE(ptr + 20)
    const nameLen = zipBuffer.readUInt16LE(ptr + 28)
    const extraLen = zipBuffer.readUInt16LE(ptr + 30)
    const commentLen = zipBuffer.readUInt16LE(ptr + 32)
    const localOff = zipBuffer.readUInt32LE(ptr + 42)
    const rawName = zipBuffer.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8').replace(/\\/g, '/')
    ptr += 46 + nameLen + extraLen + commentLen

    if (rawName.endsWith('/')) continue
    const cleanName = normalize(rawName).replace(/\\/g, '/').replace(/^\/+/, '')
    if (!cleanName || cleanName.startsWith('..') || cleanName.includes('/../')) continue
    if (filterFn && !filterFn(cleanName)) continue

    if (zipBuffer.readUInt32LE(localOff) !== 0x04034B50) continue
    const lNameLen = zipBuffer.readUInt16LE(localOff + 26)
    const lExtraLen = zipBuffer.readUInt16LE(localOff + 28)
    const dataStart = localOff + 30 + lNameLen + lExtraLen
    const compSlice = zipBuffer.subarray(dataStart, dataStart + compSize)
    let content
    if (method === 0) content = Buffer.from(compSlice)
    else if (method === 8) content = inflateRawSync(compSlice)
    else continue
    results.push({ name: cleanName, content })
  }
  return results
}

export function getLive2dCoreInstallStatus(cfg) {
  const coreFile = join(cfg.runtimeAssetsDir, 'live2d-core', 'live2dcubismcore.min.js')
  const bundledFile = cfg.webDir
    ? join(cfg.webDir, 'assets', 'js', 'CubismSdkForWeb-5-r.3', 'Core', 'live2dcubismcore.min.js')
    : ''
  const runtimeInstalled = existsSync(coreFile) && statSync(coreFile).size > 0
  const bundledInstalled = Boolean(bundledFile && existsSync(bundledFile))
  return {
    installed: runtimeInstalled || bundledInstalled,
    runtimeInstalled,
    bundledInstalled,
    coreFile: runtimeInstalled ? coreFile : bundledInstalled ? bundledFile : coreFile,
    webUrl: '/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js',
  }
}

export async function installLive2dCore(cfg, opts = {}) {
  const sourceZip = opts.localZipPath ? String(opts.localZipPath).trim() : ''
  const url = String(opts.url || process.env.AIRI_LIVE2D_SDK_URL || DEFAULT_LIVE2D_SDK_URL).trim()
  let buffer
  if (sourceZip) {
    if (!existsSync(sourceZip)) throw new Error(`找不到指定的 Live2D SDK 压缩包：${sourceZip}`)
    buffer = readFileSync(sourceZip)
  }
  else {
    const res = await fetch(url, { signal: AbortSignal.timeout(45_000) })
    if (!res.ok) throw new Error(`下载 Live2D Cubism SDK 失败: HTTP ${res.status} (${url})`)
    buffer = Buffer.from(await res.arrayBuffer())
  }

  const entries = extractZipEntries(buffer, (name) => {
    const lower = name.toLowerCase()
    return lower.endsWith('/core/live2dcubismcore.min.js')
      || lower === 'core/live2dcubismcore.min.js'
      || lower.endsWith('live2dcubismcore.min.js')
      || lower.endsWith('/core/live2dcubismcore.js')
  })

  const minJs = entries.find(e => e.name.toLowerCase().endsWith('live2dcubismcore.min.js')) || entries[0]
  if (!minJs) {
    throw new Error('压缩包内未找到 live2dcubismcore.min.js，请确认压缩包为 Live2D Cubism SDK for Web')
  }

  const outDir = join(cfg.runtimeAssetsDir, 'live2d-core')
  mkdirSync(outDir, { recursive: true })
  const targetPath = join(outDir, 'live2dcubismcore.min.js')
  writeFileSync(targetPath, minJs.content)

  const sha256 = createHash('sha256').update(minJs.content).digest('hex')
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({
    source: sourceZip || url,
    entry: minJs.name,
    bytes: minJs.content.length,
    sha256,
    installedAt: new Date().toISOString(),
  }, null, 2), 'utf8')

  return {
    ok: true,
    installedPath: targetPath,
    bytes: minJs.content.length,
    sha256,
    webUrl: '/assets/js/CubismSdkForWeb-5-r.3/Core/live2dcubismcore.min.js',
    message: `已安装 Live2D Cubism Core (${(minJs.content.length / 1024).toFixed(1)} KB)，刷新前端或触发热加载即可生效。`,
  }
}

export function resolveOpenCodeSdkEntry(cfg) {
  const candidates = [
    process.env.OC_SDK_ENTRY?.trim(),
    join(cfg.runtimeAssetsDir, 'engine', 'node_modules', '@opencode', 'sdk', 'dist', 'index.js'),
    join(dirname(import.meta.dirname), 'node_modules', '@opencode', 'sdk', 'dist', 'index.js'),
    'C:\\tmp\\oc-engine\\2.3.2\\node_modules\\@opencode\\sdk\\dist\\index.js',
  ].filter(Boolean)

  for (const cand of candidates) {
    if (existsSync(cand)) return cand
  }
  return ''
}

export function installOpenCodeEngine(cfg, version = '2.3.2') {
  const engineDir = join(cfg.runtimeAssetsDir, 'engine')
  mkdirSync(engineDir, { recursive: true })
  const pkgPath = join(engineDir, 'package.json')
  writeFileSync(pkgPath, JSON.stringify({
    name: 'airi-headless-oc-engine',
    private: true,
    dependencies: { '@opencode/sdk': version },
  }, null, 2), 'utf8')

  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  execFileSync(npmCmd, ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], {
    cwd: engineDir,
    shell: process.platform === 'win32',
    timeout: 180_000,
    stdio: 'pipe',
  })
  const entry = resolveOpenCodeSdkEntry(cfg)
  if (!entry) throw new Error('npm install 完成但未找到 @opencode/sdk/dist/index.js')
  return { ok: true, entry, version }
}
