import type { Live2DContext } from '@proj-airi/stage-ui-live2d'

export interface Live2DPerformanceCue {
  kind: 'affection' | 'explain' | 'wave' | 'surprise' | 'awkward' | 'angry' | 'think' | 'happy'
  motions: string[]
  expressions: string[]
  restoreMotion?: string
  holdSeconds: number
}

const CUE_PRESETS: Record<Live2DPerformanceCue['kind'], Omit<Live2DPerformanceCue, 'kind'>> = {
  affection: {
    motions: ['emo-happy.motion3.json'],
    expressions: ['爱心眼', '脸红', '＞＜'],
    holdSeconds: 5.0,
  },
  explain: {
    motions: ['motion-3.motion3.json', 'emo-think.motion3.json'],
    expressions: ['黑框眼镜', '竖食指开'],
    restoreMotion: 'motion-4.motion3.json',
    holdSeconds: 6.0,
  },
  wave: {
    motions: ['motion-6.motion3.json', 'emo-happy.motion3.json'],
    expressions: ['＞＜', '脸红'],
    restoreMotion: 'motion.motion3.json',
    holdSeconds: 4.5,
  },
  surprise: {
    motions: ['emo-surprise.motion3.json', 'emo-curious.motion3.json'],
    expressions: ['圈圈眼', '＞＜'],
    holdSeconds: 4.2,
  },
  awkward: {
    motions: ['emo-awkward.motion3.json', 'emo-sad.motion3.json'],
    expressions: ['流冷汗', '流泪', '屑屑眼'],
    holdSeconds: 4.8,
  },
  angry: {
    motions: ['emo-angry.motion3.json', 'emo-awkward.motion3.json'],
    expressions: ['屑屑眼', '＞＜'],
    holdSeconds: 4.2,
  },
  think: {
    motions: ['emo-think.motion3.json', 'emo-question.motion3.json', 'emo-curious.motion3.json'],
    expressions: ['前倾', '屑屑眼'],
    holdSeconds: 4.5,
  },
  happy: {
    motions: ['emo-happy.motion3.json'],
    expressions: ['＞＜', '兔牙', '脸红'],
    holdSeconds: 4.5,
  },
}

const TONE_OR_ACT_MAP: Record<string, Live2DPerformanceCue['kind']> = {
  happy: 'happy',
  surprised: 'surprise',
  surprise: 'surprise',
  sad: 'awkward',
  awkward: 'awkward',
  angry: 'angry',
  think: 'think',
  thinking: 'think',
  question: 'think',
  curious: 'think',
  relaxed: 'affection',
  love: 'affection',
  笑: 'happy',
  开心: 'happy',
  赞: 'happy',
  夸: 'affection',
  感谢: 'affection',
  谢: 'affection',
  得意: 'happy',
  惊讶: 'surprise',
  安慰: 'affection',
  难过: 'awkward',
  急: 'surprise',
  认真: 'explain',
  正经: 'explain',
  问候: 'wave',
}

/** Map `[认真]` / `<|ACT|>` tags or reply prose/emojis to 大肥鱼 Live2D motions and expressions. */
export function classifyReplyPerformance(rawText: string): Live2DPerformanceCue | null {
  const text = String(rawText ?? '').trim()
  if (!text)
    return null

  const actMatch = text.match(/<\|ACT\s+(\{[\s\S]*?\})\|>/)
  if (actMatch) {
    try {
      const parsed = JSON.parse(actMatch[1])
      const rawEmotion = typeof parsed?.emotion === 'string'
        ? parsed.emotion
        : typeof parsed?.emotion?.name === 'string'
          ? parsed.emotion.name
          : ''
      const mapped = TONE_OR_ACT_MAP[rawEmotion.toLowerCase().trim()]
      if (mapped)
        return { kind: mapped, ...CUE_PRESETS[mapped] }
    }
    catch {}
  }

  const toneMatch = /^\s*[[【]\s*(小声|困|笑|累|急|安慰|问候|开心|赞|夸|感谢|惊讶|得意|谢|难过|认真|正经)\s*[\]】]/.exec(text)
  if (toneMatch) {
    const mapped = TONE_OR_ACT_MAP[toneMatch[1]]
    if (mapped)
      return { kind: mapped, ...CUE_PRESETS[mapped] }
  }

  if (/(?:❤|💕|🥰|😘|爱你|喜欢你|最喜欢|贴贴|抱抱|摸摸头|亲亲)/.test(text))
    return { kind: 'affection', ...CUE_PRESETS.affection }
  if (/(?:拜拜|再见|晚安|早安|回见|先去睡|先走啦|下次见|👋)/.test(text))
    return { kind: 'wave', ...CUE_PRESETS.wave }
  if (/(?:对不起|抱歉|呜[…~，,. ]|搞砸|背锅|失败|卡住|做不到|没法|🥺|😭|😿)/.test(text))
    return { kind: 'awkward', ...CUE_PRESETS.awkward }
  if (/(?:\?!|？！|居然|竟然|卧槽|离谱|吓死|震惊|哇塞|诶[？?!！]|😱)/.test(text))
    return { kind: 'surprise', ...CUE_PRESETS.surprise }
  if (/(?:哼[！!~]|气死|讨厌|别闹|烦死|打你|😠|😤)/.test(text))
    return { kind: 'angry', ...CUE_PRESETS.angry }
  if (/(?:原理|机制|排查|原因|步骤|区别|所以|因为|配置|端口|代码|日志|bug|进程|先这样|建议|总结|1[.)、]|2[.)、])/i.test(text) && text.length >= 24)
    return { kind: 'explain', ...CUE_PRESETS.explain }
  if (/[？?]$/.test(text) || /(?:怎么回事|为什么|是不是|我想想|先查|先看|待我)/.test(text))
    return { kind: 'think', ...CUE_PRESETS.think }
  if (/(?:哈哈|嘻嘻|好耶|搞定|成功|太棒|哼哼|✨|🐳|🎉|😊|😆|~)/.test(text))
    return { kind: 'happy', ...CUE_PRESETS.happy }

  return null
}

/** Compute syllable-responsive mouth opening (`0..1`) from time-domain RMS and 250–3400Hz speech-band energy. */
export function computeNormalizedSpeechMouth(opts: {
  timeDomain: Uint8Array
  freqData: Uint8Array
  sampleRate: number
  prevMouth: number
  dtSec: number
  fallbackElapsedSec: number
}): number {
  const { timeDomain, freqData, sampleRate, prevMouth, dtSec, fallbackElapsedSec } = opts
  let sq = 0
  for (let i = 0; i < timeDomain.length; i++) {
    const norm = (timeDomain[i] - 128) / 128
    sq += norm * norm
  }
  const rms = timeDomain.length > 0 ? Math.sqrt(sq / timeDomain.length) : 0
  const rmsNorm = Math.min(1, Math.max(0, (rms - 0.008) * 5.2))

  let bandNorm = 0
  if (freqData.length > 0 && sampleRate > 0) {
    const nyquist = sampleRate / 2
    const minBin = Math.max(1, Math.floor((250 / nyquist) * freqData.length))
    const maxBin = Math.min(freqData.length - 1, Math.ceil((3400 / nyquist) * freqData.length))
    if (maxBin >= minBin) {
      let bandSum = 0
      for (let i = minBin; i <= maxBin; i++)
        bandSum += freqData[i] / 255
      const meanBand = bandSum / (maxBin - minBin + 1)
      bandNorm = Math.min(1, Math.max(0, (meanBand - 0.035) * 2.1))
    }
  }

  const combined = rmsNorm * 0.45 + bandNorm * 0.55
  const compressed = combined > 0.015 ? Math.pow(Math.min(1, combined), 0.78) : 0
  const fallback = Math.max(0, Math.min(0.8, 0.35 + 0.32 * Math.sin(fallbackElapsedSec * 14) + 0.14 * Math.sin(fallbackElapsedSec * 23)))
  const target = Math.min(1, compressed > 0.015 ? compressed : fallback)

  const safeDt = Math.min(0.1, Math.max(0.001, dtSec))
  const tau = target > prevMouth ? 0.028 : 0.085
  const alpha = 1 - Math.exp(-safeDt / tau)
  return Number((prevMouth + (target - prevMouth) * alpha).toFixed(3))
}

/** Coordinates expression fade-in, speech gesture hold, and return-to-idle for OpenCode Studio's Live2D stage. */
export function createLive2DPerformanceController(
  live2d: Live2DContext,
  options?: { shouldHoldExternalPose?: () => boolean },
) {
  let pendingRestoreMotion: string | undefined
  let releaseTimer: number | undefined
  let isCurrentlySpeaking = false

  const clearTimer = () => {
    if (releaseTimer !== undefined && typeof window !== 'undefined') {
      window.clearTimeout(releaseTimer)
      releaseTimer = undefined
    }
  }

  const playFirstAvailableMotion = async (candidates: string[]) => {
    for (const fileName of candidates) {
      if (live2d.motions.resolve(fileName)) {
        await live2d.motions.execute(fileName)
        return fileName
      }
    }
    return undefined
  }

  const applyFirstAvailableExpression = async (candidates: string[], durationSeconds?: number) => {
    const enabledNames = new Set(live2d.expressions.enabled.value.map(item => item.name))
    for (const name of candidates) {
      if (enabledNames.has(name)) {
        await live2d.expressions.execute({ name, duration: durationSeconds })
        return name
      }
    }
    return undefined
  }

  const settleToIdle = async () => {
    clearTimer()
    if (options?.shouldHoldExternalPose?.())
      return
    const restore = pendingRestoreMotion
    pendingRestoreMotion = undefined
    await live2d.expressions.resetExecution()
    if (restore && live2d.motions.resolve(restore)) {
      await live2d.motions.execute(restore)
      return
    }
    if (live2d.motions.resolve('IDLE.motion3.json'))
      await live2d.motions.execute('IDLE.motion3.json')
  }

  async function performReply(text: string, speakingNow: boolean) {
    isCurrentlySpeaking = speakingNow
    if (options?.shouldHoldExternalPose?.())
      return null
    const cue = classifyReplyPerformance(text)
    if (!cue)
      return null

    clearTimer()

    const holdCapSeconds = speakingNow ? Math.max(cue.holdSeconds, 18) : cue.holdSeconds
    await playFirstAvailableMotion(cue.motions)
    await applyFirstAvailableExpression(cue.expressions, holdCapSeconds)
    pendingRestoreMotion = cue.restoreMotion

    if (typeof window !== 'undefined') {
      releaseTimer = window.setTimeout(() => {
        if (!isCurrentlySpeaking)
          void settleToIdle()
      }, cue.holdSeconds * 1000)
    }

    return cue
  }

  function onSpeakingChange(nowSpeaking: boolean) {
    const wasSpeaking = isCurrentlySpeaking
    isCurrentlySpeaking = nowSpeaking
    if (wasSpeaking && !nowSpeaking)
      void settleToIdle()
  }

  function dispose() {
    clearTimer()
    pendingRestoreMotion = undefined
    isCurrentlySpeaking = false
  }

  return {
    performReply,
    onSpeakingChange,
    settleToIdle,
    dispose,
  }
}
