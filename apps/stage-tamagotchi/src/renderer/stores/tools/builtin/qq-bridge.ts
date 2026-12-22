import type { Tool } from '@xsai/shared-chat'

import { defineInvoke } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/electron/renderer'
import { errorMessageFrom } from '@moeru/std'
import { rawTool } from '@xsai/tool'

import { widgetsAdd, widgetsOpenWindow } from '../../../../shared/eventa'
import { qqBridgeGetConversations, qqBridgeGetRecent, qqBridgeSendMessage, qqBridgeSendVoice, qqBridgeSocial } from '../../../../shared/eventa/qq-bridge'

/** Longest line worth speaking into a chat window; anything longer belongs in text. */
const MAX_SPOKEN_CHARS = 200
/** A one-shot synthesis that takes longer than this is not going to be a natural reply. */
const SPEECH_TIMEOUT_MS = 30_000

/** Container the bridge's ffprobe should expect, guessed from the blob's own type. */
export function voiceFormatOf(mimeType: string): 'mp3' | 'wav' | 'ogg' | 'm4a' | 'opus' | undefined {
  const type = mimeType.toLowerCase()
  if (type.includes('mpeg') || type.includes('mp3'))
    return 'mp3'
  if (type.includes('wav'))
    return 'wav'
  if (type.includes('ogg'))
    return 'ogg'
  if (type.includes('mp4') || type.includes('m4a') || type.includes('aac'))
    return 'm4a'
  if (type.includes('opus'))
    return 'opus'
  return undefined
}

/**
 * What the bytes actually are. Providers are careless with MIME types: several hand back a Blob
 *  whose type is empty, or "audio/wav" around bytes that are mp3. The bridge runs ffprobe on the file
 *  it receives and refuses anything it cannot identify, so guessing here only moves the failure.
 */
export function sniffAudioFormat(bytes: Uint8Array): 'mp3' | 'wav' | 'ogg' | 'm4a' | 'opus' | undefined {
  const head = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length))
  if (bytes.length >= 12 && head(0, 4) === 'RIFF' && head(8, 4) === 'WAVE')
    return 'wav'
  if (bytes.length >= 4 && head(0, 4) === 'OggS') {
    // OggOpus carries "OpusHead" in the first page; the bridge's ffprobe reads either way.
    return head(28, 8) === 'OpusHead' ? 'opus' : 'ogg'
  }
  if (bytes.length >= 3 && head(0, 3) === 'ID3')
    return 'mp3'
  if (bytes.length >= 2 && bytes[0] === 0xFF && (bytes[1] & 0xE0) === 0xE0)
    return 'mp3'
  if (bytes.length >= 12 && head(4, 4) === 'ftyp')
    return 'm4a'
  if (bytes.length >= 4 && head(0, 4) === 'fLaC')
    return undefined
  return undefined
}

/** Base64 of a blob, chunked so a long clip does not blow the argument limit of `String.fromCharCode`. */
export async function base64Of(blob: Blob): Promise<string> {
  return base64OfBytes(new Uint8Array(await blob.arrayBuffer()))
}

export function base64OfBytes(bytes: Uint8Array): string {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
  return btoa(binary)
}

const QQ_KEY_SCHEMA = { type: 'string', pattern: '^(group|private):[0-9]{1,20}$', description: '会话 key：group:群号 或 private:QQ号。' } as const

/** QQ tools: two read-only readers plus one send that always asks the human first. */
export async function qqBridgeTools(): Promise<Tool[]> {
  let invokers: ReturnType<typeof createInvokers> | undefined
  function createInvokers() {
    const { context } = createContext(window.electron.ipcRenderer)
    return {
      getConversations: defineInvoke(context, qqBridgeGetConversations),
      getRecent: defineInvoke(context, qqBridgeGetRecent),
      sendMessage: defineInvoke(context, qqBridgeSendMessage),
      sendVoice: defineInvoke(context, qqBridgeSendVoice),
      social: defineInvoke(context, qqBridgeSocial),
      addWidget: defineInvoke(context, widgetsAdd),
      openWidgetWindow: defineInvoke(context, widgetsOpenWindow),
    }
  }
  function client() {
    invokers ??= createInvokers()
    return invokers
  }
  /**
   * Build a tool backed by the generic social channel. `key` is always required;
   * everything else in the schema is forwarded to main as `params`. Main owns the
   * auth and the approval dialog, so these stay thin and token-free.
   */
  function socialTool(opts: { name: string, description: string, action: string, properties?: Record<string, unknown>, required?: string[] }): Tool {
    return rawTool({
      name: opts.name,
      description: opts.description,
      parameters: {
        type: 'object',
        properties: { key: QQ_KEY_SCHEMA, ...(opts.properties ?? {}) },
        required: ['key', ...(opts.required ?? [])],
        additionalProperties: false,
      },
      execute: async (input) => {
        const { key, ...params } = input as { key: string } & Record<string, unknown>
        return JSON.stringify(await client().social({ action: opts.action, key, params }))
      },
    })
  }
  return [
    rawTool({
      name: 'qq_list_conversations',
      description: 'Read the locally configured QQ bridge conversation list and last-message previews. Read-only; no QQ messages are sent or acknowledged.',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      execute: async () => JSON.stringify(await client().getConversations()),
    }),
    rawTool({
      name: 'qq_get_recent_messages',
      description: 'Read up to 50 recent QQ messages from one explicit group:<id> or private:<id> conversation. Read-only; does not mark messages read or send anything.',
      parameters: {
        type: 'object',
        properties: {
          key: { type: 'string', pattern: '^(group|private):[0-9]{1,20}$', description: 'Conversation key, e.g. group:123456 or private:123456.' },
          limit: { anyOf: [{ type: 'integer', minimum: 1, maximum: 50 }, { type: 'null' }], description: 'Maximum messages to return. Defaults to 20.' },
        },
        required: ['key', 'limit'],
        additionalProperties: false,
      },
      execute: async (input) => {
        const { key, limit } = input as { key: string, limit: number | null }
        return JSON.stringify(await client().getRecent({ key, limit: limit ?? undefined }))
      },
    }),
    rawTool({
      name: 'qq_send_message',
      description: 'Send ONE QQ text message to a group:<id> or private:<id> conversation. The user must approve each message in a confirmation dialog; if they cancel, nothing is sent. The send is refused while the human is answering that same conversation themselves, which is deliberate: do not route around it unless the user explicitly asks you to speak for them (then pass force). Keep it under 500 characters, write it as yourself (not as a report), and never send without being asked to.',
      parameters: {
        type: 'object',
        properties: {
          key: { type: 'string', pattern: '^(group|private):[0-9]{1,20}$', description: 'Target conversation, e.g. group:123456 or private:123456.' },
          text: { type: 'string', minLength: 1, maxLength: 500, description: 'The exact message body to send.' },
          replyToMessageId: { anyOf: [{ type: 'string', pattern: '^-?[1-9][0-9]*$' }, { type: 'null' }], description: 'Optional message id to quote.' },
          force: { anyOf: [{ type: 'boolean' }, { type: 'null' }], description: 'Only set when the user explicitly asked you to send into a conversation they are handling themselves. The confirmation dialog still appears.' },
        },
        required: ['key', 'text', 'replyToMessageId', 'force'],
        additionalProperties: false,
      },
      execute: async (input) => {
        const { key, text, replyToMessageId, force } = input as { key: string, text: string, replyToMessageId: string | null, force: boolean | null }
        return JSON.stringify(await client().sendMessage({ key, text, replyToMessageId: replyToMessageId ?? undefined, force: force ?? undefined }))
      },
    }),
    rawTool({
      name: 'qq_speak',
      description: 'Say ONE short line in a QQ conversation with her own voice instead of text. The line is synthesised locally with the configured speech provider, written into the bridge voice library and sent as a QQ voice message; a confirmation dialog appears first, exactly like qq_send_message. Use it for short reactions and greetings (a sentence or two), not for long explanations — those go through qq_send_message.',
      parameters: {
        type: 'object',
        properties: {
          key: { type: 'string', pattern: '^(group|private):[0-9]{1,20}$', description: 'Target conversation, e.g. group:123456 or private:123456.' },
          text: { type: 'string', minLength: 1, maxLength: 200, description: 'What to say, in her voice. Keep it short enough to sound natural when spoken.' },
          label: { anyOf: [{ type: 'string', maxLength: 100 }, { type: 'null' }], description: 'Optional note for the bridge log, e.g. the gist of the line.' },
        },
        required: ['key', 'text', 'label'],
        additionalProperties: false,
      },
      execute: async (input) => {
        const { key, text, label } = input as { key: string, text: string, label: string | null }
        const line = text.trim()
        if (!line)
          return JSON.stringify({ ok: false, error: '没有要说的话' })
        if (line.length > MAX_SPOKEN_CHARS)
          return JSON.stringify({ ok: false, error: `太长，最多 ${MAX_SPOKEN_CHARS} 字` })

        const { useSpeechStore } = await import('@proj-airi/stage-ui/stores/modules/speech')
        const speech = useSpeechStore()
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), SPEECH_TIMEOUT_MS)
        let blob: Blob | null = null
        try {
          blob = await speech.synthesizeLine(line, controller.signal)
        }
        catch (error) {
          return JSON.stringify({ ok: false, error: `合成失败：${errorMessageFrom(error)}` })
        }
        finally {
          clearTimeout(timer)
        }
        if (!blob)
          return JSON.stringify({ ok: false, error: '现在没有可用的语音服务，换文字发吧' })

        const bytes = new Uint8Array(await blob.arrayBuffer())
        const format = voiceFormatOf(blob.type) ?? sniffAudioFormat(bytes)
        if (!format) {
          const head = [...bytes.slice(0, 4)].map(byte => byte.toString(16).padStart(2, '0')).join(' ')
          return JSON.stringify({ ok: false, error: `语音格式不认识：${blob.type || '无类型'}，${bytes.length} 字节，头部 ${head}` })
        }

        const result = await client().sendVoice({ key, audio: base64OfBytes(bytes), format, label: label ?? line.slice(0, 40) })
        console.info('[qq/speak]', key, `format=${format} bytes=${bytes.length} type=${blob.type || 'none'}`, result.ok ? 'sent' : result.error)
        return JSON.stringify(result)
      },
    }),
    rawTool({
      name: 'qq_open_panel',
      description: 'Open the read-only QQ conversation panel as a desktop widget so the user can read conversations and recent messages themselves. No messages are sent and nothing is marked read.',
      parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
      execute: async () => {
        const invokers = client()
        const id = await invokers.addWidget({
          id: 'qq-panel',
          componentName: 'qq',
          componentProps: {},
          size: 'm',
          windowSize: { width: 980, height: 720, minWidth: 640, minHeight: 480 },
        })
        await invokers.openWidgetWindow({ id })
        return `Opened the read-only QQ panel${id ? ` (${id})` : ''}.`
      },
    }),

    // ── 记忆与召回 ───────────────────────────────────────────────────────
    socialTool({
      name: 'qq_recall_history',
      description: '跨会话检索 QQ 永久消息库（不受最近 100 条与 7 天归档限制）。回忆很久以前谁说过什么时用：传 key 只看该会话，q 是关键词（2 字以上，中文双字词走模糊匹配）。只读。',
      action: 'recall_history',
      properties: {
        q: { type: 'string', minLength: 2, description: '检索关键词（2 字以上）。' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 12 },
      },
      required: ['q'],
    }),
    socialTool({
      name: 'qq_recall',
      description: '在该会话 7 天滚动归档里按关键词检索历史消息（2 字滑窗打分 + 时间倒序）。回忆群友最近说过的话/聊过的话题时用。只读。',
      action: 'recall',
      properties: {
        query: { type: 'string', minLength: 2, description: '检索关键词或短语。' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 12 },
      },
      required: ['query'],
    }),
    socialTool({
      name: 'qq_memory',
      description: '查看该会话的记忆：activeTopic 当前话题 / pendingThought 想说的话 / memberImpression 群友印象。不传 category 看全部。只读。',
      action: 'memory_list',
      properties: { category: { type: 'string', enum: ['activeTopic', 'pendingThought', 'memberImpression'], description: '可选，只看某一类。' } },
    }),
    socialTool({
      name: 'qq_remember',
      description: '记一条会话记忆。memberImpression 必须带 target（群友昵称）且 content 要有依据（谁在什么场景说的），只用消息里出现过的昵称；activeTopic 可带 participants；pendingThought 可带 motivation。写操作。',
      action: 'memory_append',
      properties: {
        category: { type: 'string', enum: ['activeTopic', 'pendingThought', 'memberImpression'], description: '记忆类别。' },
        content: { type: 'string', minLength: 1, maxLength: 500, description: '记忆内容（印象标签/话题/想说的话）。' },
        target: { type: 'string', description: 'memberImpression 时的群友名字/昵称。' },
        participants: { type: 'array', items: { type: 'string' }, description: 'activeTopic 的参与者列表。' },
        motivation: { type: 'string', description: 'pendingThought 的动机，如 curiosity/sociability。' },
      },
      required: ['category', 'content'],
    }),
    socialTool({
      name: 'qq_forget',
      description: '删一条会话记忆。memberImpression 用 target 指定群友；其它类别用 content 原文。写操作。',
      action: 'memory_remove',
      properties: {
        category: { type: 'string', enum: ['activeTopic', 'pendingThought', 'memberImpression'] },
        content: { type: 'string', description: '要删除的原文（memberImpression 不用）。' },
        target: { type: 'string', description: 'memberImpression 时要删除的群友名字/昵称。' },
      },
      required: ['category'],
    }),
    socialTool({
      name: 'qq_memory_events',
      description: '查看「共享事件」记忆：一起经历过的事（群里发生的事、约定的梗、共同话题）。只读。',
      action: 'memory_events',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
    }),
    socialTool({
      name: 'qq_share_event',
      description: '记一条共享事件（一句话，最多 200 字）。scope=global 所有会话可见（默认）；scope=group:群号 只在该群可见。用来记住「我们之前一起聊过什么」。写操作。',
      action: 'memory_event_add',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 200, description: '事件内容（一句话）。' },
        scope: { type: 'string', description: 'global 或 group:群号；默认 global。' },
      },
      required: ['text'],
    }),

    // ── 梗与群友 ─────────────────────────────────────────────────────────
    socialTool({
      name: 'qq_slang',
      description: '查该会话已确认的黑话/梗/网络表达（只读）。遇到听不懂的词先查这里再回话；查到就自然接梗，查不到就说不知道，别编解释。不传 q 看全部已确认词条。',
      action: 'slang',
      properties: { q: { type: 'string', description: '可选搜索词，按词条/含义/用法/示例过滤。' } },
    }),
    socialTool({
      name: 'qq_active_members',
      description: '查看该群最近活跃成员列表（只读），帮助判断话题参与者。',
      action: 'active_members',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 20, default: 10 } },
    }),
    socialTool({
      name: 'qq_affinity',
      description: '查看你对群友的好感度（0–100，按人跨群统一）。只读。被问好感度时如实读，不要编分数。',
      action: 'affinity',
    }),
    socialTool({
      name: 'qq_shift_affinity',
      description: '微调你对某人的好感度。delta 只能 ±1..±3 整数，reason 必填（≤40 字，会写进依据）。桥接硬限速：每人 10 分钟最多 1 次、每天 |Σdelta|≤10、被问好感度的当轮一律拒绝、本轮这个人没说话也拒绝。被拒时不要改口乱说分数，按拒绝原因回应。写操作。',
      action: 'shift_affinity',
      properties: {
        userId: { type: 'string', description: '要调整好感度的群友 QQ 号。' },
        delta: { type: 'integer', minimum: -3, maximum: 3, description: '调整幅度：-3..3 的非零整数。' },
        reason: { type: 'string', minLength: 1, maxLength: 40, description: '为什么调（≤40 字，如「一起斗图很开心」）。' },
      },
      required: ['userId', 'delta', 'reason'],
    }),

    // ── 表情包 ───────────────────────────────────────────────────────────
    socialTool({
      name: 'qq_stickers',
      description: '查看 QQ 账号已收藏的表情包列表（emoji_id、备注 desc、本地笔记 localNote、标签 tags、使用次数）。只读。无备注的表情可先看 qq_sticker_note 的理解或请用户看图。',
      action: 'sticker_list',
    }),
    socialTool({
      name: 'qq_send_sticker',
      description: '在该会话发一个收藏表情包（stickerId 来自 qq_stickers）。一条消息只能一张表情，不能附带文字；想说的话先 qq_send_message 单独发。需用户批准。别刷屏。',
      action: 'send_sticker',
      properties: {
        stickerId: { type: 'string', description: '表情标识：emoji_id / md5 / 图片 URL。' },
        replyToMessageId: { type: 'string', description: '可选，要引用/回复的消息 id。' },
        atUserId: { type: 'string', description: '可选，要 @ 的群成员 QQ 号。' },
      },
      required: ['stickerId'],
    }),
    socialTool({
      name: 'qq_collect_sticker',
      description: '收藏当前会话里别人发的一张表情/图片到你的 QQ 收藏，并可写简短备注（≤20 字）。messageId 来自最近消息。只在真觉得有意思/好用时才偷图，别频繁收藏。写操作。',
      action: 'collect_sticker',
      properties: {
        messageId: { type: 'string', description: '要收藏的那条消息的 messageId 或 seq。' },
        remark: { type: 'string', maxLength: 20, description: '简短备注，如「好图偷了，兄弟」。' },
      },
      required: ['messageId'],
    }),
    socialTool({
      name: 'qq_sticker_note',
      description: '给一个收藏表情记录你自己的理解/备注/标签/用法（本地记忆，不改 QQ 官方备注），供以后选表情参考。写操作。',
      action: 'sticker_note',
      properties: {
        stickerId: { type: 'string', description: '表情标识。' },
        note: { type: 'string', maxLength: 200, description: '你理解的含义/适合场景。' },
        tags: { type: 'array', items: { type: 'string' }, description: '标签，如 ["嘲讽","笑哭"]。' },
        usage: { type: 'string', maxLength: 200, description: '用法说明。' },
      },
      required: ['stickerId'],
    }),

    // ── 互动与形象 ───────────────────────────────────────────────────────
    socialTool({
      name: 'qq_poke',
      description: '发 QQ 拍一拍。群聊必须传 targetUserId；私聊可省（拍当前对象）。需用户批准。别频繁，真人不会一直戳。',
      action: 'send_poke',
      properties: { targetUserId: { type: 'string', description: '要拍的群友 QQ 号（群聊必填）。' } },
    }),
    socialTool({
      name: 'qq_set_persona',
      description: '给私聊设自定义人设（覆盖默认角色卡，仅 private）。对方要求「扮演XX/设定XX」时整理成人设文本保存；reset=true 清除回默认。只在对方明确要求时设置。写操作。',
      action: 'set_persona',
      properties: {
        persona: { type: 'string', description: '人设文本（身份/性格/说话方式/示例）；reset=true 时省略。' },
        reset: { type: 'boolean', description: 'true=清除当前自定义人设，回默认角色卡。' },
      },
    }),
    socialTool({
      name: 'qq_send_image',
      description: '在该会话发一张图片（imageRef 传 http(s) URL 或 base64:// 数据）。一条消息只能一张图，不能附带文字。需用户批准。',
      action: 'send_image',
      properties: {
        imageRef: { type: 'string', description: '图片地址：http(s) URL 或 base64:// 开头的数据。' },
        replyToMessageId: { type: 'string', description: '可选，要引用/回复的消息 id。' },
        atUserId: { type: 'string', description: '可选，要 @ 的群成员 QQ 号。' },
      },
      required: ['imageRef'],
    }),
    socialTool({
      name: 'qq_draw',
      description: '按提示词生成图片并发到该会话。**调用前必须先问用户选哪档，不要直接生成**：两档都带「AI生成」标注（法规要求）；free 免费档不限次，high 高质量档画质更好但每天 30 次。用户没明确选之前不要调用；用户说「随便/都行」用 free。需用户批准。生成+发送较慢，失败如实告知。',
      action: 'draw',
      properties: {
        prompt: { type: 'string', minLength: 1, maxLength: 500, description: '出图提示词（描述画面，最多 500 字）。' },
        tier: { type: 'string', enum: ['free', 'high'], description: '档位（必填）：free 免费不限次 / high 高质量每天 30 次。必须是问过用户后按答复填的。' },
        replyToMessageId: { type: 'string', description: '可选，要引用/回复的消息 id。' },
        atUserId: { type: 'string', description: '可选，要 @ 的群成员 QQ 号。' },
      },
      required: ['prompt', 'tier'],
    }),
  ]
}
