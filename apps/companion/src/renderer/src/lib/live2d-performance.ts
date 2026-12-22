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

const ACT_EMOTION_MAP: Record<string, Live2DPerformanceCue['kind']> = {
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
}

/** Map LLM `<|ACT|>` tags or reply prose/emojis to 大肥鱼 Live2D motions and expressions. */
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
      const mapped = ACT_EMOTION_MAP[rawEmotion.toLowerCase().trim()]
      if (mapped)
        return { kind: mapped, ...CUE_PRESETS[mapped] }
    }
    catch {}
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

/** Coordinates expression fade-in, speech gesture hold, and return-to-idle for Companion's Live2D stage. */
export function createLive2DPerformanceController(live2d: Live2DContext) {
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
    const cue = classifyReplyPerformance(text)
    if (!cue)
      return null

    clearTimer()
    isCurrentlySpeaking = speakingNow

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
