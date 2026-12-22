import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, normalize, resolve } from 'node:path'
import type {
  VrcLibraryConfig,
  VrcLibrarySaveConfigInput,
  VrcLibraryServerMode,
} from '../../../../stage-tamagotchi/src/shared/eventa/vrc-library'
import { airiProfileDir, readJsonFile, writeJsonAtomic } from '../ipc/storage'

export interface StoredVrcLibraryConfig {
  version: 1
  libraryRoots: string[]
  serverMode: VrcLibraryServerMode
  remoteUrl: string
  username: string
  password: string
  embeddedPassword: string
  activeUnityProjectPath: string
}

const DEFAULT_ASSET_CANDIDATES = [
  'E:\\改模用的素材',
]

function resolveDefaultProfileDir(): string {
  try {
    const dir = airiProfileDir()
    if (dir) return dir
  }
  catch {
    // Fallback when running outside Electron runtime
  }
  const appData = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
  return join(appData, '@proj-airi', 'stage-tamagotchi')
}

export function vrcConfigPath(profileDir = resolveDefaultProfileDir()): string {
  return join(profileDir, 'vrc-library-config.json')
}

export function getVrcDataDir(profileDir = resolveDefaultProfileDir()): string {
  return join(profileDir, 'vrc-library-data')
}

export function getVrcDownloadsDir(profileDir = resolveDefaultProfileDir()): string {
  return join(profileDir, 'vrc-library-downloads')
}

export function getVccSettingsPath(): string {
  const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  return join(localAppData, 'VRChatCreatorCompanion', 'settings.json')
}

export function normalizeRoots(roots: string[] | undefined): string[] {
  if (!Array.isArray(roots)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of roots) {
    const trimmed = String(raw || '').trim()
    if (!trimmed) continue
    const clean = normalize(trimmed).replace(/[\\/]+$/, (m, offset) => (offset <= 2 ? m : ''))
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
  }
  return out
}

export function normalizeRemoteUrl(url: string | undefined): string {
  const raw = String(url || '').trim()
  if (!raw) return ''
  try {
    const u = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`)
    return u.toString().replace(/\/+$/, '')
  }
  catch {
    return ''
  }
}

export function resolveVrcLibraryResourcesDir(): string {
  const candidates = [
    process.resourcesPath ? join(process.resourcesPath, 'vrc-library') : '',
    join(__dirname, '../../resources/vrc-library'),
    join(__dirname, '../../../resources/vrc-library'),
    resolve(process.cwd(), 'resources/vrc-library'),
    'E:\\airi\\apps\\companion\\resources\\vrc-library',
  ].filter(Boolean)

  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'bin', 'vrc-library-server.exe'))) {
      return candidate
    }
  }
  return dirname(candidates[candidates.length - 1] || 'E:\\airi\\apps\\companion\\resources\\vrc-library\\bin')
}

export function loadStoredVrcConfig(profileDir = resolveDefaultProfileDir()): StoredVrcLibraryConfig {
  const file = vrcConfigPath(profileDir)
  const existing = readJsonFile<Partial<StoredVrcLibraryConfig> | null>(file, null)
  if (existing && typeof existing === 'object') {
    const normalized: StoredVrcLibraryConfig = {
      version: 1,
      libraryRoots: normalizeRoots(existing.libraryRoots),
      serverMode: existing.serverMode === 'remote' ? 'remote' : 'embedded',
      remoteUrl: normalizeRemoteUrl(existing.remoteUrl),
      username: String(existing.username || 'admin').trim() || 'admin',
      password: String(existing.password || ''),
      embeddedPassword: String(existing.embeddedPassword || '') || randomBytes(12).toString('hex'),
      activeUnityProjectPath: String(existing.activeUnityProjectPath || '').trim(),
    }
    if (!existing.embeddedPassword) {
      writeJsonAtomic(file, normalized)
    }
    return normalized
  }

  const detectedRoots = DEFAULT_ASSET_CANDIDATES.filter(p => existsSync(p))
  const created: StoredVrcLibraryConfig = {
    version: 1,
    libraryRoots: detectedRoots,
    serverMode: 'embedded',
    remoteUrl: '',
    username: 'admin',
    password: '',
    embeddedPassword: randomBytes(12).toString('hex'),
    activeUnityProjectPath: '',
  }
  writeJsonAtomic(file, created)
  return created
}

export function saveStoredVrcConfig(
  input: VrcLibrarySaveConfigInput,
  profileDir = resolveDefaultProfileDir(),
): StoredVrcLibraryConfig {
  const current = loadStoredVrcConfig(profileDir)
  const next: StoredVrcLibraryConfig = {
    version: 1,
    libraryRoots: input.libraryRoots !== undefined ? normalizeRoots(input.libraryRoots) : current.libraryRoots,
    serverMode: input.serverMode === 'remote' ? 'remote' : input.serverMode === 'embedded' ? 'embedded' : current.serverMode,
    remoteUrl: input.remoteUrl !== undefined ? normalizeRemoteUrl(input.remoteUrl) : current.remoteUrl,
    username: input.username !== undefined ? (String(input.username).trim() || 'admin') : current.username,
    password: input.password !== undefined && input.password !== '' ? String(input.password) : current.password,
    embeddedPassword: current.embeddedPassword,
    activeUnityProjectPath: input.activeUnityProjectPath !== undefined
      ? String(input.activeUnityProjectPath).trim()
      : current.activeUnityProjectPath,
  }
  writeJsonAtomic(vrcConfigPath(profileDir), next)
  return next
}

export function toPublicVrcConfig(cfg: StoredVrcLibraryConfig): VrcLibraryConfig {
  return {
    libraryRoots: [...cfg.libraryRoots],
    serverMode: cfg.serverMode,
    remoteUrl: cfg.remoteUrl,
    username: cfg.username,
    hasPassword: Boolean(cfg.password),
    activeUnityProjectPath: cfg.activeUnityProjectPath,
  }
}
