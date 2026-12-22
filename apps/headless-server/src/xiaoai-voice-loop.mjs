import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { loadMemories, syncPersonaAgentsMd } from './memory-store.mjs'
import { applyRegexPipeline, compilePromptPack, ensurePersonaPack } from './prompt-orchestration.mjs'

const VOICE_CONFIG_FILENAME = 'xiaoai-voice.json'
const DEFAULT_KEYWORDS = ['大肥鱼', '肥鱼', '帮我问', '问一下', '问问']
const CONTINUOUS_TTL_MS = 3 * 60_000
const MAX_HISTORY_TURNS = 16
const MAX_RECENT_LOGS = 12

const ENTER_CONTINUOUS_RE = /^(?:(?:小爱同学[，,。\s]*)?(?:请)?(?:打开大肥鱼模式|开启大肥鱼模式|进入大肥鱼模式|打开连续对话|开启连续对话|进入连续对话|和大肥鱼连续对话|大肥鱼连续对话|和大肥鱼聊天|进入对话模式))[。！!？?]*$/
const EXIT_CONTINUOUS_RE = /^(?:(?:小爱同学[，,。\s]*)?(?:大肥鱼退下|退出对话|结束对话|退出连续对话|关闭连续对话|关闭大肥鱼|大肥鱼闭嘴|退出大肥鱼模式|关闭大肥鱼模式))[。！!？?]*$/

export function normalizeAsrAliases(text) {
  return String(text || '')
    .trim()
    .replace(/大[肥飞非绯废][鱼余宇雨语]/g, '大肥鱼')
}

export function sanitizeSpokenReply(raw) {
  let s = String(raw || '').trim()
  if (!s) return ''
  s = s
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^#+\s+/gm, '')
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
  return s
}

export function matchVoiceTrigger(rawQuery, config = {}, { inContinuousMode = false } = {}) {
  const clean = normalizeAsrAliases(rawQuery)
  if (!clean) return { action: 'ignore', reason: 'empty' }

  if (EXIT_CONTINUOUS_RE.test(clean)) {
    return { action: 'exit_continuous', query: clean }
  }
  if (ENTER_CONTINUOUS_RE.test(clean)) {
    return { action: 'enter_continuous', query: clean }
  }

  const mode = config.mode === 'all' ? 'all' : 'prefix'
  if (inContinuousMode || mode === 'all') {
    return {
      action: 'reply',
      prompt: clean,
      matchedBy: inContinuousMode ? 'continuous' : 'all',
    }
  }

  const keywords = Array.isArray(config.keywords) && config.keywords.length > 0
    ? config.keywords.map(k => String(k || '').trim()).filter(Boolean)
    : DEFAULT_KEYWORDS
  const lower = clean.toLowerCase()
  const hit = keywords.find(k => lower.includes(k.toLowerCase()))
  if (!hit) {
    return { action: 'ignore', reason: 'no-keyword-match' }
  }

  let prompt = clean
    .replace(/^(?:小爱同学[，,。\s]*)?(?:请?帮我问(?:一下)?|问一下|问问)[，,：:\s]*/i, '')
    .trim()
  if (!prompt || keywords.some(k => prompt.toLowerCase() === k.toLowerCase())) {
    prompt = '主人在叫你，用简短亲切的口语回应一声。'
  }
  return { action: 'reply', prompt, matchedBy: `keyword:${hit}` }
}

export function createXiaoaiVoiceLoop(cfg, { xiaoaiController, engine, onEvent } = {}) {
  const configPath = join(cfg.dataDir, VOICE_CONFIG_FILENAME)
  const lastTimestampByDid = new Map()
  const continuousUntilByDid = new Map()
  const busyDids = new Set()
  const voiceHistory = []
  const recentTurns = []

  let pollTimer = null
  let running = false
  let startedAtMs = Date.now()
  let lastPollAt = ''
  let lastError = ''

  function loadConfig() {
    const defaults = {
      enabled: true,
      mode: 'prefix',
      keywords: [...DEFAULT_KEYWORDS],
      devices: [],
      pollIntervalMs: 1000,
      interruptXiaoai: true,
      voice: 'tribbie',
      channel: 'qq',
    }
    try {
      if (!existsSync(configPath)) return defaults
      const parsed = JSON.parse(readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')) || {}
      return {
        enabled: parsed.enabled !== undefined ? Boolean(parsed.enabled) : defaults.enabled,
        mode: parsed.mode === 'all' ? 'all' : 'prefix',
        keywords: Array.isArray(parsed.keywords) && parsed.keywords.length > 0
          ? parsed.keywords.map(k => String(k || '').trim()).filter(Boolean)
          : defaults.keywords,
        devices: Array.isArray(parsed.devices)
          ? parsed.devices.map(d => String(d || '').trim()).filter(Boolean)
          : defaults.devices,
        pollIntervalMs: Math.max(500, Math.min(10_000, Number(parsed.pollIntervalMs || 1000) || 1000)),
        interruptXiaoai: parsed.interruptXiaoai !== undefined ? Boolean(parsed.interruptXiaoai) : true,
        voice: String(parsed.voice || 'tribbie').trim() || 'tribbie',
        channel: String(parsed.channel || 'qq').trim() || 'qq',
      }
    }
    catch {
      return defaults
    }
  }

  function saveConfig(patch = {}) {
    const cur = loadConfig()
    const next = {
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
      mode: patch.mode !== undefined ? (patch.mode === 'all' ? 'all' : 'prefix') : cur.mode,
      keywords: Array.isArray(patch.keywords)
        ? patch.keywords.map(k => String(k || '').trim()).filter(Boolean)
        : cur.keywords,
      devices: Array.isArray(patch.devices)
        ? patch.devices.map(d => String(d || '').trim()).filter(Boolean)
        : cur.devices,
      pollIntervalMs: patch.pollIntervalMs !== undefined
        ? Math.max(500, Math.min(10_000, Number(patch.pollIntervalMs) || cur.pollIntervalMs))
        : cur.pollIntervalMs,
      interruptXiaoai: patch.interruptXiaoai !== undefined ? Boolean(patch.interruptXiaoai) : cur.interruptXiaoai,
      voice: patch.voice !== undefined ? (String(patch.voice || 'tribbie').trim() || 'tribbie') : cur.voice,
      channel: patch.channel !== undefined ? (String(patch.channel || 'qq').trim() || 'qq') : cur.channel,
    }
    if (!next.keywords.length) next.keywords = [...DEFAULT_KEYWORDS]
    mkdirSync(dirname(configPath), { recursive: true })
    writeFileSync(configPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    return next
  }

  function pushRecentTurn(item) {
    recentTurns.push({ at: new Date().toISOString(), ...item })
    if (recentTurns.length > MAX_RECENT_LOGS) {
      recentTurns.splice(0, recentTurns.length - MAX_RECENT_LOGS)
    }
  }

  function isSpeakerSelected(speaker, config) {
    if (!speaker || !speaker.deviceID) return false
    if (speaker.presence && speaker.presence !== 'online') return false
    if (!config.devices.length) return true
    const candidates = [speaker.deviceID, speaker.miotDID, speaker.name, speaker.hardware]
      .map(v => String(v || '').trim().toLowerCase())
      .filter(Boolean)
    return config.devices.some(d => {
      const q = d.toLowerCase()
      return candidates.some(c => c === q || c.includes(q))
    })
  }

  async function generateReply(prompt, speakerName) {
    syncPersonaAgentsMd(cfg)
    const pack = ensurePersonaPack(cfg)
    const memHits = loadMemories(cfg, prompt, 5).items.map(m => `- ${m.description}: ${m.body}`).join('\n')
    const recentMsgs = [
      ...voiceHistory.slice(-10),
      { role: 'user', content: prompt },
    ]
    const compiled = compilePromptPack(pack, {
      channel: 'studio',
      userName: '主人',
      userInput: prompt,
      recentMessages: recentMsgs,
      memoriesText: memHits,
      capabilityBlock: `你正在通过家里的「${speakerName || '小爱音箱'}」与主人实时语音对话。请直接用简短自然的中文口语回复（1~3 句话以内），绝不要输出 SILENT、Markdown、emoji、代码、工具名或括号动作描写。`,
    })
    const messagesForModel = [
      ...(recentMsgs.length <= 2 ? compiled.exampleMessages : []),
      ...recentMsgs,
    ]
    const rawReply = await engine.completeQqReply(compiled.systemPrompt, messagesForModel, { maxTokens: 1024 })
    const afterRegex = applyRegexPipeline(rawReply, pack.regexRules, {
      placement: 'output',
      channel: 'studio',
      userName: '主人',
      charName: compiled.charName,
    }).text
    return sanitizeSpokenReply(afterRegex)
  }

  async function handleVoiceTurn(speaker, rec, trigger, config) {
    const t0 = Date.now()
    busyDids.add(speaker.deviceID)
    try {
      if (config.interruptXiaoai) {
        await xiaoaiController.stopPlayback(speaker.deviceID).catch(() => {})
      }

      if (trigger.action === 'enter_continuous') {
        continuousUntilByDid.set(speaker.deviceID, Date.now() + CONTINUOUS_TTL_MS)
        const reply = '好呀，进入大肥鱼模式啦！我说完会自动滴一声亮灯唤醒音箱，你直接接话就行；要是灯灭了再喊一声小爱同学就能继续聊哦。'
        await xiaoaiController.speakCustom({
          text: reply,
          device: speaker.deviceID,
          voice: config.voice,
          channel: config.channel,
          autoWakeup: true,
        })
        pushRecentTurn({ speaker: speaker.name, query: rec.query, reply, action: 'enter_continuous', latencyMs: Date.now() - t0 })
        onEvent?.({ type: 'xiaoai_voice', speaker: speaker.name, query: rec.query, reply, action: 'enter_continuous' })
        return { ok: true, action: 'enter_continuous', reply }
      }

      if (trigger.action === 'exit_continuous') {
        continuousUntilByDid.delete(speaker.deviceID)
        const reply = '好，那我先安静待着，需要的时候再叫我哦。'
        await xiaoaiController.speakCustom({ text: reply, device: speaker.deviceID, voice: config.voice, channel: config.channel })
        pushRecentTurn({ speaker: speaker.name, query: rec.query, reply, action: 'exit_continuous', latencyMs: Date.now() - t0 })
        onEvent?.({ type: 'xiaoai_voice', speaker: speaker.name, query: rec.query, reply, action: 'exit_continuous' })
        return { ok: true, action: 'exit_continuous', reply }
      }

      const reply = await generateReply(trigger.prompt, speaker.name)
      if (!reply) {
        return { ok: false, error: '模型返回为空' }
      }
      if (reply === 'SILENT' || reply === '沉默') {
        return { ok: true, skipped: 'silent' }
      }

      voiceHistory.push({ role: 'user', content: trigger.prompt })
      voiceHistory.push({ role: 'assistant', content: reply })
      if (voiceHistory.length > MAX_HISTORY_TURNS * 2) {
        voiceHistory.splice(0, voiceHistory.length - MAX_HISTORY_TURNS * 2)
      }

      const inContinuousNow = continuousUntilByDid.has(speaker.deviceID)
      if (inContinuousNow) {
        continuousUntilByDid.set(speaker.deviceID, Date.now() + CONTINUOUS_TTL_MS)
      }

      await xiaoaiController.speakCustom({
        text: reply,
        device: speaker.deviceID,
        voice: config.voice,
        channel: config.channel,
        autoWakeup: inContinuousNow || config.mode === 'all',
      })

      const entry = {
        speaker: speaker.name,
        hardware: speaker.hardware,
        query: rec.query,
        prompt: trigger.prompt,
        reply,
        matchedBy: trigger.matchedBy,
        latencyMs: Date.now() - t0,
      }
      pushRecentTurn(entry)
      onEvent?.({ type: 'xiaoai_voice', ...entry })
      return { ok: true, ...entry }
    }
    catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
      return { ok: false, error: lastError }
    }
    finally {
      busyDids.delete(speaker.deviceID)
    }
  }

  async function pollOnce() {
    const config = loadConfig()
    if (!config.enabled) return { ok: true, skipped: 'disabled' }
    if (!xiaoaiController?.getStatus?.().authorized) return { ok: true, skipped: 'unauthorized' }

    lastPollAt = new Date().toISOString()
    const speakers = await xiaoaiController.listSpeakers({ refresh: false }).catch(() => [])
    const targets = speakers.filter(s => isSpeakerSelected(s, config))
    const handled = []

    for (const speaker of targets) {
      if (!lastTimestampByDid.has(speaker.deviceID)) {
        lastTimestampByDid.set(speaker.deviceID, startedAtMs)
      }
      if (busyDids.has(speaker.deviceID)) continue

      let records = []
      try {
        records = await xiaoaiController.fetchConversation(speaker, { limit: 2 })
      }
      catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
        continue
      }

      const prevTs = lastTimestampByDid.get(speaker.deviceID) || startedAtMs
      const freshRecords = records
        .filter(r => r.time > prevTs)
        .sort((a, b) => a.time - b.time)

      if (!freshRecords.length) continue
      lastTimestampByDid.set(speaker.deviceID, freshRecords[freshRecords.length - 1].time)

      const contUntil = continuousUntilByDid.get(speaker.deviceID) || 0
      const inContinuousMode = contUntil > Date.now()
      if (!inContinuousMode && contUntil > 0) continuousUntilByDid.delete(speaker.deviceID)

      let matchedRecord = null
      let matchedTrigger = null
      for (let i = freshRecords.length - 1; i >= 0; i--) {
        const cand = freshRecords[i]
        const trig = matchVoiceTrigger(cand.query, config, { inContinuousMode })
        if (trig.action !== 'ignore') {
          matchedRecord = cand
          matchedTrigger = trig
          break
        }
      }
      if (!matchedRecord || !matchedTrigger) continue

      const outcome = await handleVoiceTurn(speaker, matchedRecord, matchedTrigger, config)
      handled.push(outcome)
    }

    lastError = ''
    return { ok: true, speakersChecked: targets.length, handled }
  }

  async function triggerSyntheticTurn({ query, device } = {}) {
    const cleanQuery = String(query || '').trim()
    if (!cleanQuery) throw new Error('query 不能为空')
    const config = loadConfig()
    const speakers = await xiaoaiController.listSpeakers({ refresh: false })
    const target = speakers.find(s => isSpeakerSelected(s, { ...config, devices: device ? [device] : config.devices }))
      || speakers[0]
    if (!target) throw new Error('当前账号下没有可用小爱音箱')
    const rec = { time: Date.now(), query: cleanQuery, requestId: 'manual' }
    const contUntil = continuousUntilByDid.get(target.deviceID) || 0
    const trigger = matchVoiceTrigger(cleanQuery, { ...config, mode: 'all' }, { inContinuousMode: contUntil > Date.now() })
    return await handleVoiceTurn(target, rec, trigger, config)
  }

  function scheduleNextPoll() {
    if (!running) return
    const config = loadConfig()
    if (!config.enabled) return
    pollTimer = setTimeout(async () => {
      try {
        await pollOnce()
      }
      catch (err) {
        lastError = err instanceof Error ? err.message : String(err)
      }
      finally {
        scheduleNextPoll()
      }
    }, config.pollIntervalMs)
    pollTimer.unref?.()
  }

  function start() {
    if (running) return getStatus()
    running = true
    startedAtMs = Date.now()
    if (loadConfig().enabled) {
      scheduleNextPoll()
    }
    return getStatus()
  }

  function stop() {
    running = false
    if (pollTimer) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
  }

  function configure(patch = {}) {
    const next = saveConfig(patch)
    if (pollTimer) {
      clearTimeout(pollTimer)
      pollTimer = null
    }
    if (running && next.enabled) {
      scheduleNextPoll()
    }
    return getStatus()
  }

  function getStatus() {
    const config = loadConfig()
    const now = Date.now()
    const continuousDevices = []
    for (const [did, until] of continuousUntilByDid.entries()) {
      if (until > now) continuousDevices.push(did)
    }
    return {
      ...config,
      running,
      activePolling: Boolean(running && config.enabled && xiaoaiController?.getStatus?.().authorized),
      lastPollAt: lastPollAt || null,
      lastError: lastError || null,
      continuousDevices,
      historyCount: voiceHistory.length,
      recentTurns: recentTurns.slice(-8),
    }
  }

  return {
    start,
    stop,
    configure,
    pollOnce,
    triggerSyntheticTurn,
    getStatus,
  }
}
