import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app, net } from 'electron'
import type {
  ModelChannelAssignments,
  ModelProviderEntry,
  ModelProviderHubSnapshot,
  ModelProviderProtocol,
  ModelProviderUpsertInput,
  ProviderProbeInput,
  ProviderProbeResult,
  QqBotConfigSaveInput,
  QqBotConfigSnapshot,
} from '../../../../stage-tamagotchi/src/shared/eventa'
import { getQqBridgeStatus, reloadQqBridge } from '../qq'
import { brainPost, getActiveBrainUrl } from './brain'
import { airiProfileDir, readJsonFile, resolveQqOnebotConfigPath, writeJsonAtomic } from './storage'
import { errorMessage, type IpcApi } from './types'

export interface StoredModelProvider {
  id: string
  slug: string
  name: string
  protocol: ModelProviderProtocol
  baseUrl: string
  apiKey: string
  models: string[]
  enabled: boolean
  builtIn?: boolean
  lastLatencyMs?: number | null
  lastStatus?: 'ok' | 'error' | 'unknown'
  lastError?: string
  updatedAt?: string
}

export interface StoredModelProvidersFile {
  version: 1
  providers: StoredModelProvider[]
  assignments: ModelChannelAssignments
}

const DEFAULT_ASSIGNMENTS: ModelChannelAssignments = {
  workspacePrimary: 'deepseek/hy4flash-free',
  workspaceFallback: 'deepseek/hy4flash',
  studioPrimary: 'deepseek/hy4flash-free',
  studioFallback: 'deepseek/hy4flash',
  qqJudge: 'deepseek-v4.1-flash',
  qqDraft: 'hy4flash',
  qqReview: '',
}

const DEFAULT_QQ_SNAPSHOT_BASE = {
  enable: true,
  quietAll: false,
  httpUrl: 'http://127.0.0.1:3000',
  wsUrl: 'ws://127.0.0.1:3001',
  selfId: 100000002,
  ownerId: 100000001,
  whitelistGroups: [] as number[],
  observeGroups: [] as number[],
  privateAllowList: [] as number[],
  names: ['大肥鱼', '肥鱼', 'AIRI', 'airi'],
  keywords: ['大肥鱼', '小鱼', '在吗'],
  bystanderTopics: ['星露谷', '直播', '大肥鱼', '肥鱼', 'AIRI', '模型', '画画', '代码', 'bug'],
  groupProbability: 0.03,
  replyToOwnerInGroup: true,
  reactionOnMention: true,
  reactionEmoji: 178,
  desktopVoiceSync: false,
  allowWrite: true,
  rateLimitPerMinute: 8,
  batchWindowMs: 4000,
  minReplyIntervalMs: 15000,
  maxAutoReplies: 4,
  maxTokens: 2048,
  modelTimeoutMs: 20000,
  thinking: false,
  tracks: {
    judge: 'deepseek-v4.1-flash',
    draft: 'hy4flash',
    deep: '',
    review: '',
  },
  observe: {
    enabled: true,
    minGapMs: 240000,
    minLines: 5,
    perHourCap: 8,
  },
  proactive: {
    enabled: false,
    minIdleMs: 300000,
    minGapMs: 600000,
    maxGapMs: 1200000,
    perDayCap: 4,
  },
  voicePolicy: {
    enabled: true,
    privateChance: 0.35,
    groupChance: 0.05,
    minGapMs: 180000,
    maxChars: 80,
  },
}

function canUseProfileDir(): boolean {
  try {
    const dir = app.getPath('appData')
    return typeof dir === 'string' && dir.trim().length > 0
  }
  catch {
    return false
  }
}

export function modelProvidersFilePath(): string {
  return join(airiProfileDir(), 'model-providers.json')
}

export function maskSecret(raw: string | undefined): string {
  const s = String(raw || '').trim()
  if (!s)
    return ''
  if (s.length <= 6)
    return '••••'
  return `${s.slice(0, Math.min(4, s.length - 4))}••••${s.slice(-4)}`
}

export function normalizeBaseUrl(raw: string): string {
  return String(raw || '').trim().replace(/\/+$/, '')
}

export function slugifyProviderSlug(name: string, existingSlugs: ReadonlySet<string>): string {
  const ascii = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  const base = ascii || 'custom-provider'
  if (!existingSlugs.has(base))
    return base
  let i = 2
  while (existingSlugs.has(`${base}-${i}`))
    i += 1
  return `${base}-${i}`
}

export function normalizeModelsList(models: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of models) {
    const clean = String(raw || '').trim()
    if (!clean || seen.has(clean))
      continue
    seen.add(clean)
    out.push(clean)
  }
  return out
}

/** Extract OpenCode provider entries from `opencode.json` (`provider` object map) cleanly. */
export function extractProvidersFromOpenCodeConfig(rawConfig: any): StoredModelProvider[] {
  const providerMap = rawConfig?.provider
  if (!providerMap || typeof providerMap !== 'object')
    return []
  const list: StoredModelProvider[] = []
  for (const [slug, def] of Object.entries<any>(providerMap)) {
    if (!def || typeof def !== 'object')
      continue
    const baseUrl = normalizeBaseUrl(def?.options?.baseURL || def?.options?.baseUrl || '')
    const apiKey = String(def?.options?.apiKey || '').trim()
    const modelsObj = def?.models && typeof def.models === 'object' ? Object.keys(def.models) : []
    const protocol: ModelProviderProtocol = slug === 'o2a'
      ? 'o2a'
      : String(def?.npm || '').includes('anthropic') || baseUrl.includes('anthropic')
        ? 'anthropic'
        : baseUrl.includes('11434')
          ? 'ollama'
          : baseUrl.includes('bigmodel')
            ? 'vision'
            : 'openai'
    if (!baseUrl && modelsObj.length === 0)
      continue
    list.push({
      id: `opencode-${slug}`,
      slug,
      name: String(def?.name || slug),
      protocol,
      baseUrl: baseUrl || (slug === 'o2a' ? 'http://127.0.0.1:7864/v1' : 'http://127.0.0.1:7863/v1'),
      apiKey,
      models: normalizeModelsList(modelsObj),
      enabled: true,
      builtIn: slug === 'o2a' || slug === 'deepseek',
      lastStatus: 'unknown',
      lastLatencyMs: null,
    })
  }
  return list
}

function seedDefaultProviders(): StoredModelProvidersFile {
  const seeds: StoredModelProvider[] = [
    {
      id: 'builtin-o2a',
      slug: 'o2a',
      name: '本地免费网关 (o2a)',
      protocol: 'o2a',
      baseUrl: normalizeBaseUrl(process.env.OC_BRAIN_FREE_BASE || 'http://127.0.0.1:7864/v1'),
      apiKey: process.env.OC_BRAIN_FREE_KEY || 'oc2api-local-key',
      models: ['deepseek-v4.1-flash-free'],
      enabled: true,
      builtIn: true,
      lastStatus: 'unknown',
      lastLatencyMs: null,
    },
    {
      id: 'builtin-deepseek',
      slug: 'deepseek',
      name: 'DeepSeek / WorkBuddy 源',
      protocol: 'openai',
      baseUrl: normalizeBaseUrl(process.env.DEEPSEEK_API_BASE || 'http://127.0.0.1:7863/v1'),
      apiKey: process.env.DEEPSEEK_API_KEY || '',
      models: ['hy4flash-free', 'hy4flash', 'deepseek-v4.1-flash', 'deepseek-v4-flash', 'deepseek-chat', 'deepseek-reasoner'],
      enabled: true,
      builtIn: true,
      lastStatus: 'unknown',
      lastLatencyMs: null,
    },
  ]

  // Enrich cleanly from headless config or QQ vision config when available.
  try {
    const qqCfg = readJsonFile<any>(resolveQqOnebotConfigPath(), {})
    const qqTracks = qqCfg?.tracks || {}
    const assignments: ModelChannelAssignments = {
      ...DEFAULT_ASSIGNMENTS,
      qqJudge: String(qqTracks.judge || DEFAULT_ASSIGNMENTS.qqJudge),
      qqDraft: String(qqTracks.draft || DEFAULT_ASSIGNMENTS.qqDraft),
      qqReview: String(qqTracks.review || ''),
    }
    if (qqCfg?.vision?.baseUrl) {
      seeds.push({
        id: 'builtin-zhipu-vision',
        slug: 'zhipu-vision',
        name: '智谱视觉源 (QQ 看图)',
        protocol: 'vision',
        baseUrl: normalizeBaseUrl(qqCfg.vision.baseUrl),
        apiKey: String(qqCfg.vision.apiKey || '').trim(),
        models: normalizeModelsList([qqCfg.vision.model || 'glm-5.3-flash', qqCfg.vision.fallbackModel || 'glm-4v-flash']),
        enabled: qqCfg.vision.enabled !== false,
        builtIn: false,
        lastStatus: 'unknown',
        lastLatencyMs: null,
      })
    }
    return { version: 1, providers: seeds, assignments }
  }
  catch {
    return { version: 1, providers: seeds, assignments: { ...DEFAULT_ASSIGNMENTS } }
  }
}

export function loadModelProvidersStore(): StoredModelProvidersFile {
  if (!canUseProfileDir())
    return seedDefaultProviders()
  const file = modelProvidersFilePath()
  if (!existsSync(file)) {
    const seeded = seedDefaultProviders()
    writeJsonAtomic(file, seeded)
    return seeded
  }
  const raw = readJsonFile<Partial<StoredModelProvidersFile>>(file, {})
  const providers = Array.isArray(raw.providers) && raw.providers.length > 0
    ? raw.providers.map(p => ({
        id: String(p.id || p.slug || `p-${Date.now()}`),
        slug: String(p.slug || 'custom'),
        name: String(p.name || p.slug || '未命名模型源'),
        protocol: (p.protocol || 'openai') as ModelProviderProtocol,
        baseUrl: normalizeBaseUrl(String(p.baseUrl || '')),
        apiKey: String(p.apiKey || ''),
        models: normalizeModelsList(Array.isArray(p.models) ? p.models : []),
        enabled: p.enabled !== false,
        builtIn: Boolean(p.builtIn),
        lastLatencyMs: typeof p.lastLatencyMs === 'number' ? p.lastLatencyMs : null,
        lastStatus: (p.lastStatus === 'ok' || p.lastStatus === 'error' ? p.lastStatus : 'unknown') as 'ok' | 'error' | 'unknown',
        lastError: typeof p.lastError === 'string' ? p.lastError : undefined,
        updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : undefined,
      }))
    : seedDefaultProviders().providers
  const assignments: ModelChannelAssignments = {
    ...DEFAULT_ASSIGNMENTS,
    ...(raw.assignments && typeof raw.assignments === 'object' ? raw.assignments : {}),
  }
  return { version: 1, providers, assignments }
}

export function saveModelProvidersStore(next: StoredModelProvidersFile): void {
  if (!canUseProfileDir())
    return
  writeJsonAtomic(modelProvidersFilePath(), next)
}

export function toProviderHubSnapshot(store: StoredModelProvidersFile): ModelProviderHubSnapshot {
  return {
    ok: true,
    providers: store.providers.map<ModelProviderEntry>(p => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      protocol: p.protocol,
      baseUrl: p.baseUrl,
      hasApiKey: Boolean(p.apiKey),
      keyMasked: maskSecret(p.apiKey),
      models: [...p.models],
      enabled: p.enabled,
      builtIn: p.builtIn,
      lastLatencyMs: p.lastLatencyMs ?? null,
      lastStatus: p.lastStatus ?? 'unknown',
      lastError: p.lastError,
      updatedAt: p.updatedAt,
    })),
    assignments: { ...store.assignments },
    activeBrainUrl: getActiveBrainUrl(),
  }
}

async function doHttpFetch(url: string, init: RequestInit): Promise<Response> {
  const fn = (net && typeof net.fetch === 'function') ? net.fetch.bind(net) : fetch
  return await fn(url, init)
}

export async function probeProviderEndpoint(
  input: ProviderProbeInput & { storedApiKey?: string },
  fetchImpl: typeof doHttpFetch = doHttpFetch,
): Promise<ProviderProbeResult> {
  const baseUrl = normalizeBaseUrl(input.baseUrl)
  if (!baseUrl)
    return { ok: false, latencyMs: 0, models: [], error: '请先填写 API 地址 (Base URL)' }
  const apiKey = String(input.apiKey ?? input.storedApiKey ?? '').trim()
  const started = Date.now()
  try {
    let targetUrl = `${baseUrl}/models`
    const headers: Record<string, string> = {}
    if (input.protocol === 'anthropic') {
      headers['anthropic-version'] = '2023-06-01'
      if (apiKey)
        headers['x-api-key'] = apiKey
    }
    else if (input.protocol === 'gemini') {
      targetUrl = apiKey ? `${baseUrl}/models?key=${encodeURIComponent(apiKey)}` : `${baseUrl}/models`
    }
    else if (input.protocol === 'ollama') {
      targetUrl = baseUrl.endsWith('/v1') ? `${baseUrl.slice(0, -3)}/api/tags` : `${baseUrl}/api/tags`
    }
    else if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`
    }

    let res = await fetchImpl(targetUrl, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(6500),
    })
    if (!res.ok && input.protocol === 'ollama') {
      res = await fetchImpl(`${baseUrl}/models`, {
        method: 'GET',
        headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
        signal: AbortSignal.timeout(6500),
      })
    }
    const latencyMs = Date.now() - started
    const bodyText = await res.text()
    let data: any = null
    try {
      data = bodyText ? JSON.parse(bodyText) : null
    }
    catch {}

    if (!res.ok) {
      const detail = data?.error?.message || data?.message || bodyText.slice(0, 160)
      return {
        ok: false,
        latencyMs,
        models: [],
        error: `HTTP ${res.status}${detail ? ` · ${String(detail)}` : ''}`,
      }
    }

    const models: string[] = []
    if (Array.isArray(data?.data)) {
      for (const item of data.data) {
        const id = String(item?.id || item?.name || '').trim()
        if (id)
          models.push(id)
      }
    }
    else if (Array.isArray(data?.models)) {
      for (const item of data.models) {
        const rawName = String(item?.id || item?.name || '').trim()
        const id = rawName.startsWith('models/') ? rawName.slice('models/'.length) : rawName
        if (id)
          models.push(id)
      }
    }
    return {
      ok: true,
      latencyMs,
      models: normalizeModelsList(models),
    }
  }
  catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      models: [],
      error: errorMessage(err),
    }
  }
}

export function discoverOpenCodeConfigPaths(): string[] {
  const candidates = [
    'C:\\tmp\\oc-brain\\ws\\opencode.json',
    join(homedir(), '.config', 'opencode', 'opencode.json'),
    join(airiProfileDir(), 'headless-data', 'opencode', 'opencode.json'),
    join(airiProfileDir(), 'opencode.json'),
  ]
  return candidates.filter((p, idx, arr) => arr.indexOf(p) === idx && existsSync(p))
}

/**
 * Build the QQ `tracks` block for a channel-assignment sync.
 * Only judge/draft/review are owned by assignments; every other track key
 * (notably `deep`) must survive untouched, otherwise saving providers would
 * silently drop the deep-chat model.
 */
export function mergeQqTrackAssignments(
  prevTracks: Record<string, unknown> | null | undefined,
  assignments: Pick<ModelChannelAssignments, 'qqJudge' | 'qqDraft' | 'qqReview'>,
): Record<string, string> {
  const prev = (prevTracks && typeof prevTracks === 'object' ? prevTracks : {}) as Record<string, unknown>
  return {
    ...prev,
    judge: String(assignments.qqJudge || prev.judge || 'deepseek-v4.1-flash'),
    draft: String(assignments.qqDraft || prev.draft || 'hy4flash'),
    review: String(assignments.qqReview ?? prev.review ?? ''),
  } as Record<string, string>
}

async function syncProvidersAndAssignmentsToRuntimes(store: StoredModelProvidersFile): Promise<void> {
  const activeUrl = getActiveBrainUrl()
  const targetRef = store.assignments.studioPrimary || store.assignments.workspacePrimary
  const [slugOrModel, maybeModel] = targetRef.includes('/')
    ? [targetRef.split('/')[0], targetRef.split('/').slice(1).join('/')]
    : ['', targetRef]
  const matchedProvider = store.providers.find(p => p.enabled && p.slug === slugOrModel)
    || store.providers.find(p => p.enabled)

  // Sync headless/lite & oc-brain runtime config cleanly (best effort).
  if (matchedProvider) {
    const modelChain = normalizeModelsList([
      maybeModel || matchedProvider.models[0] || '',
      store.assignments.studioFallback,
      store.assignments.workspaceFallback,
      ...matchedProvider.models,
    ]).join(',')
    await fetch(`${activeUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        llmBaseUrl: matchedProvider.baseUrl,
        ...(matchedProvider.apiKey ? { llmApiKey: matchedProvider.apiKey } : {}),
        ...(modelChain ? { modelChain } : {}),
      }),
      signal: AbortSignal.timeout(4000),
    }).catch(() => {})
  }

  if (targetRef) {
    await brainPost('/model', { model: targetRef }, 3500).catch(() => {})
  }

  // Sync QQ 3-track model assignment if config exists or can be persisted.
  try {
    const qqPath = resolveQqOnebotConfigPath()
    if (existsSync(qqPath)) {
      const qqCfg = readJsonFile<any>(qqPath, {})
      const nextTracks = mergeQqTrackAssignments(qqCfg?.tracks, store.assignments)
      const prevTracks = qqCfg?.tracks || {}
      if (
        prevTracks.judge !== nextTracks.judge
        || prevTracks.draft !== nextTracks.draft
        || prevTracks.deep !== nextTracks.deep
        || (prevTracks.review ?? '') !== nextTracks.review
      ) {
        writeJsonAtomic(qqPath, { ...qqCfg, tracks: nextTracks })
        reloadQqBridge()
      }
    }
  }
  catch {}
}

export function buildQqBotConfigSnapshot(): QqBotConfigSnapshot {
  const cfgPath = resolveQqOnebotConfigPath()
  const raw = readJsonFile<any>(cfgPath, {})
  const status = getQqBridgeStatus()
  const toNumArr = (v: any, fallback: number[]) =>
    Array.isArray(v) ? v.map(x => Number(x)).filter(n => Number.isFinite(n) && n > 0) : fallback
  const toStrArr = (v: any, fallback: string[]) =>
    Array.isArray(v) ? v.map(x => String(x || '').trim()).filter(Boolean) : fallback

  return {
    ok: true,
    enable: raw.enable !== undefined ? Boolean(raw.enable) : DEFAULT_QQ_SNAPSHOT_BASE.enable,
    quietAll: raw.quietAll === true,
    httpUrl: String(raw.httpUrl ?? DEFAULT_QQ_SNAPSHOT_BASE.httpUrl),
    wsUrl: String(raw.wsUrl ?? DEFAULT_QQ_SNAPSHOT_BASE.wsUrl),
    hasToken: Boolean(String(raw.token || '').trim()),
    tokenMasked: maskSecret(raw.token),
    selfId: Number(raw.selfId) || DEFAULT_QQ_SNAPSHOT_BASE.selfId,
    ownerId: Number(raw.ownerId) || DEFAULT_QQ_SNAPSHOT_BASE.ownerId,
    whitelistGroups: toNumArr(raw.whitelistGroups, DEFAULT_QQ_SNAPSHOT_BASE.whitelistGroups),
    observeGroups: toNumArr(raw.observeGroups, DEFAULT_QQ_SNAPSHOT_BASE.observeGroups),
    privateAllowList: toNumArr(raw.privateAllowList, DEFAULT_QQ_SNAPSHOT_BASE.privateAllowList),
    names: toStrArr(raw.names, DEFAULT_QQ_SNAPSHOT_BASE.names),
    keywords: toStrArr(raw.keywords, DEFAULT_QQ_SNAPSHOT_BASE.keywords),
    bystanderTopics: toStrArr(raw.bystanderTopics, DEFAULT_QQ_SNAPSHOT_BASE.bystanderTopics),
    groupProbability: Number.isFinite(Number(raw.groupProbability)) ? Number(raw.groupProbability) : DEFAULT_QQ_SNAPSHOT_BASE.groupProbability,
    replyToOwnerInGroup: raw.replyToOwnerInGroup !== false,
    reactionOnMention: raw.reactionOnMention !== false,
    reactionEmoji: Number(raw.reactionEmoji) || DEFAULT_QQ_SNAPSHOT_BASE.reactionEmoji,
    desktopVoiceSync: Boolean(raw.desktopVoiceSync),
    allowWrite: raw.allowWrite !== false,
    rateLimitPerMinute: Number(raw.rateLimitPerMinute) || DEFAULT_QQ_SNAPSHOT_BASE.rateLimitPerMinute,
    batchWindowMs: Number(raw.batchWindowMs) || DEFAULT_QQ_SNAPSHOT_BASE.batchWindowMs,
    minReplyIntervalMs: Number(raw.minReplyIntervalMs) || DEFAULT_QQ_SNAPSHOT_BASE.minReplyIntervalMs,
    maxAutoReplies: Number(raw.maxAutoReplies) || DEFAULT_QQ_SNAPSHOT_BASE.maxAutoReplies,
    maxTokens: Number(raw.maxTokens) || DEFAULT_QQ_SNAPSHOT_BASE.maxTokens,
    modelTimeoutMs: Number(raw.modelTimeoutMs) || DEFAULT_QQ_SNAPSHOT_BASE.modelTimeoutMs,
    thinking: Boolean(raw.thinking),
    tracks: {
      judge: String(raw.tracks?.judge ?? DEFAULT_QQ_SNAPSHOT_BASE.tracks.judge),
      draft: String(raw.tracks?.draft ?? DEFAULT_QQ_SNAPSHOT_BASE.tracks.draft),
      deep: String(raw.tracks?.deep ?? DEFAULT_QQ_SNAPSHOT_BASE.tracks.deep),
      review: String(raw.tracks?.review ?? DEFAULT_QQ_SNAPSHOT_BASE.tracks.review),
    },
    observe: {
      enabled: raw.observe?.enabled !== false,
      minGapMs: Number(raw.observe?.minGapMs) || DEFAULT_QQ_SNAPSHOT_BASE.observe.minGapMs,
      minLines: Number(raw.observe?.minLines) || DEFAULT_QQ_SNAPSHOT_BASE.observe.minLines,
      perHourCap: Number(raw.observe?.perHourCap) || DEFAULT_QQ_SNAPSHOT_BASE.observe.perHourCap,
    },
    proactive: {
      enabled: raw.proactive?.enabled === true,
      minIdleMs: Number(raw.proactive?.minIdleMs) || DEFAULT_QQ_SNAPSHOT_BASE.proactive.minIdleMs,
      minGapMs: Number(raw.proactive?.minGapMs) || DEFAULT_QQ_SNAPSHOT_BASE.proactive.minGapMs,
      maxGapMs: Number(raw.proactive?.maxGapMs) || DEFAULT_QQ_SNAPSHOT_BASE.proactive.maxGapMs,
      perDayCap: Number(raw.proactive?.perDayCap) || DEFAULT_QQ_SNAPSHOT_BASE.proactive.perDayCap,
    },
    voicePolicy: {
      enabled: raw.voicePolicy?.enabled !== false,
      privateChance: Number.isFinite(Number(raw.voicePolicy?.privateChance))
        ? Number(raw.voicePolicy.privateChance)
        : DEFAULT_QQ_SNAPSHOT_BASE.voicePolicy.privateChance,
      groupChance: Number.isFinite(Number(raw.voicePolicy?.groupChance))
        ? Number(raw.voicePolicy.groupChance)
        : DEFAULT_QQ_SNAPSHOT_BASE.voicePolicy.groupChance,
      minGapMs: Number(raw.voicePolicy?.minGapMs) || DEFAULT_QQ_SNAPSHOT_BASE.voicePolicy.minGapMs,
      maxChars: Number(raw.voicePolicy?.maxChars) || DEFAULT_QQ_SNAPSHOT_BASE.voicePolicy.maxChars,
    },
    runtimeStatus: {
      running: status.running,
      wsConnected: status.wsConnected,
      lastEventTs: status.lastEventTs,
    },
  }
}

export function applyQqBotConfigPatch(prevRaw: any, patch: QqBotConfigSaveInput): Record<string, any> {
  return {
    ...prevRaw,
    ...(patch.enable !== undefined ? { enable: Boolean(patch.enable) } : {}),
    ...(patch.quietAll !== undefined ? { quietAll: Boolean(patch.quietAll) } : {}),
    ...(patch.httpUrl !== undefined ? { httpUrl: String(patch.httpUrl).trim().replace(/\/+$/, '') } : {}),
    ...(patch.wsUrl !== undefined ? { wsUrl: String(patch.wsUrl).trim().replace(/\/+$/, '') } : {}),
    ...(patch.token !== undefined && patch.token.trim() !== '' ? { token: patch.token.trim() } : {}),
    ...(patch.selfId !== undefined && Number(patch.selfId) > 0 ? { selfId: Math.round(Number(patch.selfId)) } : {}),
    ...(patch.ownerId !== undefined && Number(patch.ownerId) > 0 ? { ownerId: Math.round(Number(patch.ownerId)) } : {}),
    ...(Array.isArray(patch.whitelistGroups) ? { whitelistGroups: patch.whitelistGroups.map(n => Math.round(Number(n))).filter(n => n > 0) } : {}),
    ...(Array.isArray(patch.observeGroups) ? { observeGroups: patch.observeGroups.map(n => Math.round(Number(n))).filter(n => n > 0) } : {}),
    ...(Array.isArray(patch.privateAllowList) ? { privateAllowList: patch.privateAllowList.map(n => Math.round(Number(n))).filter(n => n > 0) } : {}),
    ...(Array.isArray(patch.names) ? { names: patch.names.map(s => String(s).trim()).filter(Boolean) } : {}),
    ...(Array.isArray(patch.keywords) ? { keywords: patch.keywords.map(s => String(s).trim()).filter(Boolean) } : {}),
    ...(Array.isArray(patch.bystanderTopics) ? { bystanderTopics: patch.bystanderTopics.map(s => String(s).trim()).filter(Boolean) } : {}),
    ...(patch.groupProbability !== undefined ? { groupProbability: Math.max(0, Math.min(1, Number(patch.groupProbability) || 0)) } : {}),
    ...(patch.replyToOwnerInGroup !== undefined ? { replyToOwnerInGroup: Boolean(patch.replyToOwnerInGroup) } : {}),
    ...(patch.reactionOnMention !== undefined ? { reactionOnMention: Boolean(patch.reactionOnMention) } : {}),
    ...(patch.reactionEmoji !== undefined ? { reactionEmoji: Math.round(Number(patch.reactionEmoji) || 178) } : {}),
    ...(patch.desktopVoiceSync !== undefined ? { desktopVoiceSync: Boolean(patch.desktopVoiceSync) } : {}),
    ...(patch.allowWrite !== undefined ? { allowWrite: Boolean(patch.allowWrite) } : {}),
    ...(patch.rateLimitPerMinute !== undefined ? { rateLimitPerMinute: Math.max(1, Math.min(60, Math.round(Number(patch.rateLimitPerMinute) || 8))) } : {}),
    ...(patch.batchWindowMs !== undefined ? { batchWindowMs: Math.max(500, Math.round(Number(patch.batchWindowMs) || 4000)) } : {}),
    ...(patch.minReplyIntervalMs !== undefined ? { minReplyIntervalMs: Math.max(0, Math.round(Number(patch.minReplyIntervalMs) || 15000)) } : {}),
    ...(patch.maxAutoReplies !== undefined ? { maxAutoReplies: Math.max(1, Math.min(20, Math.round(Number(patch.maxAutoReplies) || 4))) } : {}),
    ...(patch.maxTokens !== undefined ? { maxTokens: Math.max(128, Math.min(16384, Math.round(Number(patch.maxTokens) || 2048))) } : {}),
    ...(patch.modelTimeoutMs !== undefined ? { modelTimeoutMs: Math.max(3000, Math.min(120000, Math.round(Number(patch.modelTimeoutMs) || 20000))) } : {}),
    ...(patch.thinking !== undefined ? { thinking: Boolean(patch.thinking) } : {}),
    ...(patch.tracks ? { tracks: { ...(prevRaw.tracks || {}), ...patch.tracks } } : {}),
    ...(patch.observe ? { observe: { ...(prevRaw.observe || {}), ...patch.observe } } : {}),
    ...(patch.proactive ? { proactive: { ...(prevRaw.proactive || {}), ...patch.proactive } } : {}),
    ...(patch.voicePolicy ? { voicePolicy: { ...(prevRaw.voicePolicy || {}), ...patch.voicePolicy } } : {}),
  }
}

export function registerSettingsHub(api: IpcApi): void {
  api.on('eventa:invoke:electron:settings:get-providers', () => {
    const store = loadModelProvidersStore()
    return toProviderHubSnapshot(store)
  })

  api.on('eventa:invoke:electron:settings:probe-provider', async (payload: ProviderProbeInput) => {
    const store = loadModelProvidersStore()
    const existing = payload?.id ? store.providers.find(p => p.id === payload.id) : undefined
    const res = await probeProviderEndpoint({
      ...payload,
      storedApiKey: existing?.apiKey,
    })
    if (existing) {
      existing.lastStatus = res.ok ? 'ok' : 'error'
      existing.lastLatencyMs = res.latencyMs
      existing.lastError = res.error
      if (res.ok && res.models.length > 0 && existing.models.length === 0)
        existing.models = res.models
      saveModelProvidersStore(store)
    }
    return res
  })

  api.on('eventa:invoke:electron:settings:save-provider', async (payload: ModelProviderUpsertInput) => {
    const store = loadModelProvidersStore()
    const nowIso = new Date().toISOString()
    const existingIdx = payload.id ? store.providers.findIndex(p => p.id === payload.id) : -1
    const existingSlugs = new Set(store.providers.filter((_, i) => i !== existingIdx).map(p => p.slug))

    let savedSlug: string
    let savedModels: string[]
    if (existingIdx >= 0) {
      const cur = store.providers[existingIdx]
      savedSlug = payload.slug?.trim() || cur.slug
      savedModels = normalizeModelsList(payload.models?.length ? payload.models : cur.models)
      store.providers[existingIdx] = {
        ...cur,
        name: payload.name.trim() || cur.name,
        slug: savedSlug,
        protocol: payload.protocol || cur.protocol,
        baseUrl: normalizeBaseUrl(payload.baseUrl || cur.baseUrl),
        apiKey: payload.apiKey !== undefined && payload.apiKey !== '' ? payload.apiKey.trim() : cur.apiKey,
        models: savedModels,
        enabled: payload.enabled ?? cur.enabled,
        lastLatencyMs: payload.lastLatencyMs !== undefined ? payload.lastLatencyMs : cur.lastLatencyMs,
        lastStatus: payload.lastStatus ?? cur.lastStatus,
        updatedAt: nowIso,
      }
    }
    else {
      savedSlug = payload.slug?.trim() || slugifyProviderSlug(payload.name, existingSlugs)
      savedModels = normalizeModelsList(payload.models || [])
      store.providers.push({
        id: `provider-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        slug: savedSlug,
        name: payload.name.trim() || savedSlug,
        protocol: payload.protocol || 'openai',
        baseUrl: normalizeBaseUrl(payload.baseUrl),
        apiKey: String(payload.apiKey || '').trim(),
        models: savedModels,
        enabled: payload.enabled ?? true,
        lastLatencyMs: payload.lastLatencyMs ?? null,
        lastStatus: payload.lastStatus ?? 'unknown',
        updatedAt: nowIso,
      })
    }

    const firstModel = savedModels[0]
    if (firstModel && Array.isArray(payload.assignTo)) {
      const ref = `${savedSlug}/${firstModel}`
      if (payload.assignTo.includes('workspacePrimary'))
        store.assignments.workspacePrimary = ref
      if (payload.assignTo.includes('studioPrimary'))
        store.assignments.studioPrimary = ref
      if (payload.assignTo.includes('studioFallback'))
        store.assignments.studioFallback = ref
      if (payload.assignTo.includes('qqJudge'))
        store.assignments.qqJudge = firstModel
      if (payload.assignTo.includes('qqDraft'))
        store.assignments.qqDraft = firstModel
    }

    saveModelProvidersStore(store)
    await syncProvidersAndAssignmentsToRuntimes(store)
    return toProviderHubSnapshot(store)
  })

  api.on('eventa:invoke:electron:settings:delete-provider', async (payload: { id: string }) => {
    const store = loadModelProvidersStore()
    store.providers = store.providers.filter(p => p.id !== payload?.id || p.builtIn)
    saveModelProvidersStore(store)
    await syncProvidersAndAssignmentsToRuntimes(store)
    return toProviderHubSnapshot(store)
  })

  api.on('eventa:invoke:electron:settings:save-assignments', async (payload: Partial<ModelChannelAssignments>) => {
    const store = loadModelProvidersStore()
    store.assignments = {
      ...store.assignments,
      ...(payload || {}),
    }
    saveModelProvidersStore(store)
    await syncProvidersAndAssignmentsToRuntimes(store)
    return toProviderHubSnapshot(store)
  })

  api.on('eventa:invoke:electron:settings:import-opencode', () => {
    const store = loadModelProvidersStore()
    const paths = discoverOpenCodeConfigPaths()
    for (const file of paths) {
      const raw = readJsonFile<any>(file, null)
      if (!raw)
        continue
      const imported = extractProvidersFromOpenCodeConfig(raw)
      for (const candidate of imported) {
        const match = store.providers.find(p => p.slug === candidate.slug || (candidate.baseUrl && p.baseUrl === candidate.baseUrl))
        if (match) {
          match.models = normalizeModelsList([...match.models, ...candidate.models])
          if (!match.apiKey && candidate.apiKey)
            match.apiKey = candidate.apiKey
        }
        else {
          store.providers.push(candidate)
        }
      }
    }
    saveModelProvidersStore(store)
    return toProviderHubSnapshot(store)
  })

  api.on('eventa:invoke:electron:qq:get-config', () => {
    try {
      return buildQqBotConfigSnapshot()
    }
    catch (err) {
      return {
        ok: false,
        error: errorMessage(err),
        hasToken: false,
        tokenMasked: '',
        ...DEFAULT_QQ_SNAPSHOT_BASE,
      }
    }
  })

  api.on('eventa:invoke:electron:qq:save-config', async (payload: QqBotConfigSaveInput) => {
    try {
      const cfgPath = resolveQqOnebotConfigPath()
      const prev = readJsonFile<any>(cfgPath, {})
      const merged = applyQqBotConfigPatch(prev, payload || {})
      writeJsonAtomic(cfgPath, merged)
      reloadQqBridge()
      if (payload?.quietAll !== undefined)
        await brainPost('/qq/quiet', { enabled: Boolean(payload.quietAll) }, 2500).catch(() => {})
      if (
        payload?.httpUrl !== undefined
        || payload?.wsUrl !== undefined
        || payload?.token !== undefined
        || payload?.ownerId !== undefined
        || payload?.selfId !== undefined
      ) {
        const activeUrl = getActiveBrainUrl()
        await fetch(`${activeUrl}/api/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            onebotHttpUrl: merged.httpUrl,
            onebotWsUrl: merged.wsUrl,
            ...(payload.token ? { onebotToken: payload.token } : {}),
            qqOwnerId: merged.ownerId,
            qqSelfId: merged.selfId,
          }),
          signal: AbortSignal.timeout(4000),
        }).catch(() => {})
      }
      return buildQqBotConfigSnapshot()
    }
    catch (err) {
      return {
        ...buildQqBotConfigSnapshot(),
        ok: false,
        error: errorMessage(err),
      }
    }
  })
}
