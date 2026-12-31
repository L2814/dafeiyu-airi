import { computeCharBigramOverlap } from './qq-intelligence'

interface GroupLine {
  text: string
  ts?: number
  messageId?: number
  userId?: number
  triggers?: { atBot?: boolean, quotedSelf?: boolean, atOthers?: string[], poke?: boolean }
}

export interface GroupTurn {
  mode: 'direct' | 'question' | 'banter' | 'chat' | 'proactive'
  target: GroupLine
  started: number
  sensitiveContext?: boolean
  skip?: string
}

function content(text: string) {
  return text
    .replace(/^\[引用[^\n]*\]\s*/u, '')
    .replace(/\[(?:图片|表情|动画表情|视频|语音)\d*\]/gu, '')
    // Short bracketed QQ face/sticker names like [呆傻孩子] (leave [图片内容] / [msg:...] intact).
    .replace(/\[(?!图片\d*内容|msg:)[^[\]\s:：]{1,8}\]/gu, '')
    .trim()
}

function meaningful(text: string) {
  const clean = content(text)
  if (!clean) return false
  if (/^(?:[+＋]1|[6哈草啊嗯哦噢好欸哇笑?？!！。.～~…]+|收到|确实|是的|懂了|谢谢|好吧)$/u.test(clean)) return false
  // Pure short Latin reactions / keyboard-smash exclamations (omgggg, lol, lmao, wtf, xd, www).
  if (/^(?:omg+|lol+|lmao+|rofl+|wtf+|xd+|w{2,}|h{3,}|a{3,}|6{2,})[!！?？~～.]*$/i.test(clean)) return false
  return true
}

const openQuestion = /^(?:群友们?|大家|你们|大伙|兄弟们|各位|有谁|有没有人|有没有大佬|有人|有无|哪位|谁会|谁知道|求助|求推荐|请教)/
const questionWord = /怎么办|怎么弄|怎么解决|为什么|为啥|怎么回事|咋办|[?？]$/
const resolvedUnit = '(?:不用了|不用回了|别回了|算了算了|搞定了|我?解决了|找到了|已经好了|没事了|破案了|我知道了|谢谢大家)'
const resolved = new RegExp(`^(?:哦+|啊+|行吧|好吧|好了[，, ]*)*(?:${resolvedUnit}[，,、 ]*)+(?:$|[了呀啦哈~～!！。 ，,])`, 'u')
const personal = /(?:我俩|咱俩|咱们俩|你俩|私聊|私信|单独聊|加我好友|我发你|你发我|看私聊|看下私信)/
const change = /^(?:话说|换个话题|说点别的|对了[，, ]|不聊这个|另外问下)/
const banter = /(?:结果|竟然|居然|本来|没想到|反而|笑死|离谱|官宣|破防|绷不住|管不住手|要不是|如果没|早知道|谁懂|偏偏)/
const emotional = /(?:家里出事|去世|住院|葬礼|失恋|想死|自杀|抑郁|崩溃了|被辞退|被裁了)/

export function sharedJoke(lines: readonly GroupLine[]) {
  const recent = lines.slice(-6).filter(line => meaningful(line.text))
  const last = recent.at(-1)
  if (!last || !banter.test(content(last.text))) return false
  return recent.some(line => line.userId && line.userId !== last.userId && Math.abs((line.ts ?? 0) - (last.ts ?? 0)) <= 90_000)
}

export function planGroupTurn(lines: readonly GroupLine[], directed: boolean, started: number, proactive = false, recent: readonly GroupLine[] = lines): GroupTurn {
  const last = lines.at(-1) ?? { text: '' }
  if (proactive) return { mode: 'proactive', target: last, started }
  if (directed) {
    const target = lines.findLast(line => line.triggers?.atBot || line.triggers?.quotedSelf || line.triggers?.poke) ?? last
    return { mode: 'direct', target, started }
  }
  const target = lines.slice(-4).findLast(line => meaningful(line.text)) ?? last
  const text = content(target.text)
  const mode = banter.test(text) ? 'banter' : openQuestion.test(text) || questionWord.test(text) ? 'question' : 'chat'
  const turn: GroupTurn = { mode, target, started }
  const lastText = content(last.text)
  const previous = recent.slice(-10).findLast(line => line.userId && line.userId === target.userId
    && line.ts && target.ts && line.ts < target.ts && target.ts - line.ts <= 30_000)
  if (target.triggers?.atOthers?.length || last.triggers?.atOthers?.length || /^@\S+/.test(text)) turn.skip = 'addressed-elsewhere'
  else if (previous?.triggers?.atOthers?.length && !openQuestion.test(text)) turn.skip = 'private-followup'
  else if (!meaningful(text) || resolved.test(lastText) || /^(?:谢谢|懂了|收到)[！!。~～]*$/.test(lastText)) turn.skip = 'closed'
  else if (target.ts && started - target.ts > 90_000) turn.skip = 'old-topic'
  else if (personal.test(text) || emotional.test(text)) turn.skip = 'give-space'
  else if (lines.slice(-6, -1).some(line => text.length >= 5 && !line.triggers?.atOthers?.length && content(line.text) === text && target !== line)) turn.skip = 'repeated-line'
  return turn
}

export function groupTurnHint(turn: GroupTurn) {
  const guidance = {
    direct: '回应叫你的那个人。只喊了名字就友好地应一声，正常叫名字不用反驳。被调侃时可以顺着玩一句，省掉自我介绍和厂商品牌。问具体事情时再展开。',
    question: '只接最后那个具体问题，一句就好，别回头解释前面聊过的技术。已有人解答就停。缺少图片、型号或现场信息时别猜，没增量就沉默。',
    banter: '找前后反差里的一个具体细节，换个角度补半句。不要用“笑死”开头再把笑点翻译一遍。遇到不确定的群内黑话或私梗别硬猜，想不到就沉默。',
    chat: '先分清谁在跟谁说话。只有能补充新信息或接住明确的梗才开口。两个人在对话、单人碎碎念流水账、只有泛泛附和或需要硬转话题时调 qq_stay_silent。',
    proactive: '先看有没有人正在交谈，正在聊就让他们继续。',
  }
  const target = turn.target.messageId ? '，看 [msg:' + turn.target.messageId + '] 附近的对话' : ''
  return '【本轮接话' + target + '】' + guidance[turn.mode]
    + ' 只说会发进群里的话。省掉复述、客服式开场、总结和例行追问。别虚构自己的经历。'
}

export function casualGroupText(text: string, unsolicited: boolean, target = '') {
  let result = text.trim()
    .replace(/(?:我(?:可|就|才)?是|我叫)\s*(?:腾讯)?混元(?:\s*Hy)?\s*的?小鲸鱼/giu, '我是大肥鱼')
    .replace(/(?:我(?:可|就|才)?是|我叫)\s*AIRI\s*(?:[，,、 ]*(?:你的|一个|一名)?\s*(?:AI|智能|虚拟)?\s*(?:小?助手|伴侣|机器人))?/giu, '我是大肥鱼')
    .replace(/^(?:好的[呀呢]?|当然可以|没问题|很高兴为你解答|感谢你的提问)[，,！!。 ]+(?=.{3})/u, '')
    .replace(/(?:^|[，,。！!？?\s]+)(?:如果(?:你)?还?有(?:其他|什么|任何)?(?:问题|疑问|需要)[，, ]*)?(?:欢迎随时(?:来)?问我|随时(?:都可以)?(?:来)?(?:问我|找我)|有(?:什么|啥)(?:可以|需要)?帮(?:到)?你的(?:吗)?|希望(?:这些|以上内容)?(?:能|可以)?(?:对你有帮助|帮到你)|还有什么(?:需要我帮忙的|想问的|可以帮你的吗)(?:吗)?|需要我(?:再)?(?:展开讲讲|详细解释一下)吗)[哦呀呢哟~～。！!？?]*$/u, '')
    .trim()
  if (!unsolicited && /^@?(?:大肥鱼(?:小姐)?|肥鱼)[\s!！?？~～]*$/u.test(target.trim())) {
    result = result.replace(/^((?:在|嗯|来了)[呢哟呀啊~～]*)[，,！! ]+别(?:瞎|乱)(?:喊|叫).*$/u, '$1')
  }
  if (unsolicited && /^(?:确实|哈哈哈*|好家伙|难绷|离谱|太真实了|原来如此|懂了|这也太真实了吧|我也是|赞同|有道理)(?:(?:有点|真的|挺|确实|太)?(?:离谱|真实|好笑|难绷|厉害|牛|赞|对|绝))?[啊了呀呢吧哦嘛~～。！!？?]*$/u.test(result)) return ''
  return result
}

function samePoint(a: string, b: string) {
  const normalize = (s: string) => content(s).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const first = normalize(a)
  const second = normalize(b)
  return first.length >= 2 && (first === second || (first.length >= 6 && computeCharBigramOverlap(first, second) >= 0.78))
}

export function groupSendBlock(turn: GroupTurn, updates: readonly GroupLine[], draft: string, now: number) {
  const fresh = updates.filter(line => meaningful(line.text) || line.triggers?.atOthers?.length)
  if (fresh.some(line => line.userId && line.userId === turn.target.userId && resolved.test(content(line.text)))) return 'withdrawn'
  if (turn.mode === 'direct') return ''
  if (now - turn.started > 45_000) return 'late'
  if (turn.mode === 'proactive' && updates.length) return 'busy'
  if (fresh.some(line => samePoint(line.text, draft))) return 'already-said'
  if (fresh.some(line => change.test(content(line.text)) || line.triggers?.atOthers?.length || personal.test(line.text) || emotional.test(line.text))) return 'topic-moved'
  if (fresh.some(line => line.triggers?.atBot || line.triggers?.quotedSelf)) return 'new-mention'
  if (fresh.some(line => line.userId === turn.target.userId)) return 'speaker-continued'
  if (fresh.length && turn.mode === 'question') return 'possible-answer'
  if (fresh.length >= 2) return 'conversation-moved'
  if (fresh.length && computeCharBigramOverlap(turn.target.text, fresh[0].text) < 0.2) return 'new-context'
  return ''
}

