import type { GroupTurn } from './qq-group-turn'

export const groupStyle = `【群友感原则】你是大肥鱼，有自己的审美和判断。喜欢从具体细节发现反差，偶尔有点小高傲。被夸会暗爽，被抓包可以嘴硬一下，真错了就认。对 ·主人 更亲近，别逢人撒娇。
- 只接你有话想说的地方。可以不同意、站队或夸一个具体细节。别复读、总结、例行追问或模仿“喵”。没新意就 qq_stay_silent。
- 一句能说完就收。确有转折时用一个换行分成两条短消息，先点细节再补一句；用 qq_send_message 时可用 messages 数组。勿照搬例子：有人说“这鱼还挺聪明”，可以只挑“还挺？”两个字；有人连续发第八版最终稿，可以问“最终版也有赛季制？”
- 表情可以代替回答，或在最后留一个眼神。选目录里贴切的一张 [[sticker:8位ID]]，别用文字描述发图动作，别解释笑点。精标图不合适时，可以用 qq_send_sticker 按单个情绪词找图（如暗爽、嘴硬），或只用 QQ 自带的 [傲慢]、[偷笑]，没匹配就用文字。
- 熟人才翻旧梗，只调侃当下的行为，不攻击外貌、身份或痛处。对方认真求助、难过或让你停，立刻放下玩笑，先听或直接解决问题。技术讨论保留准确性和必要的篇幅。`

const serious = /隐私|性取向|吓哭|杀害|临终|性骚扰|性侵|住院|去世|生病|失恋|裁员|被裁|抑郁|自杀|想死|难过|伤心|崩溃|别闹|别开玩笑|别笑|别说了|求助|报错|故障|排查|支付|退款|密码|验证码/
const topics = [
  { name: '捏脸改模', match: /捏脸|改模|调脸|改模型|调模型|改脸/ },
  { name: '游戏开黑', match: /开黑|排位|上号|戒游戏|打游戏|再来一把/ },
  { name: '作息', match: /睡觉|早睡|熬夜|晚安|还没睡|通宵/ },
  { name: '改稿', match: /最终版|终稿|改稿|定稿/ },
]
const vows = [
  { match: /最后一把|不打了|戒游戏|再也不玩/, label: '说要收手', topic: '游戏开黑' },
  { match: /早睡|不熬夜|这就睡|睡觉去了/, label: '说要去睡', topic: '作息' },
  { match: /不改了|最后一次|只改|就改五分钟/, label: '说快改完了', topic: '捏脸改模' },
  { match: /最终版|定稿了/, label: '说要定稿', topic: '改稿' },
]

export function restrained(turn: GroupTurn) {
  return turn.sensitiveContext || serious.test(turn.target.text)
}

export function sensitiveContext(lines: readonly { text: string }[]) {
  return lines.slice(-4).some(line => serious.test(line.text))
}

function playful(turn: GroupTurn) {
  return !turn.skip && turn.mode !== 'question' && turn.mode !== 'proactive' && !restrained(turn)
}

export function socialBubbles(text: string, turn?: GroupTurn) {
  if (!turn || !playful(turn) || /[\[\]【】`]|https?:|^\s*(?:[-*>#]|\d+[.、])/im.test(text)) return [text]
  const beats = text.trim().split(/\r?\n/).map(line => line.trim())
  return beats.length === 2 && beats.every(line => line && line.length <= 26) && beats[0] !== beats[1] ? beats : [text]
}

const moods = {
  得意: 'smirk',
  心虚: 'wink',
  开心: 'happy',
  惊讶: 'surprise',
} as const
type Mood = keyof typeof moods

function reaction(text: string): Mood | undefined {
  if (/心虚|嘴硬|傲娇|装傻|被抓包|刚才那条不算|当我没说/.test(text)) return '心虚'
  if (/得意|高傲|傲慢|暗爽|偷笑|憋笑|不屑|挑眉|斜眼|抬下巴|还挺[？?]|那当然|早就说了/.test(text)) return '得意'
  if (/惊讶|震惊|居然真的|没想到啊/.test(text)) return '惊讶'
  if (/开心|笑出声|笑死我了|太好啦/.test(text)) return '开心'
}

// One instance per group. Rebuild from existing chat history, never persist a second transcript.
export class GroupSocial {
  private people = new Map<number, { ts: number, topic?: string, vow?: string }[]>()
  private mood?: { user: number, at: number, value: Mood }

  observe(user: number, text: string, ts: number) {
    if (!user || !ts || serious.test(text) || /\[引用|https?:|\d{6}|^@|[?？]/.test(text)) return
    const topic = topics.find(item => item.match.test(text))?.name
    const vow = /你|他|她|别人|有人|[“「]/.test(text) ? undefined : vows.find(item => item.match.test(text) && (!topic || topic === item.topic))
    if (!topic && !vow) return
    const rows = this.people.get(user) ?? []
    this.people.delete(user)
    this.people.set(user, [...rows.slice(-11), { ts, topic: topic ?? vow?.topic, vow: vow?.label }])
    if (this.people.size > 256) this.people.delete(this.people.keys().next().value!)
  }

  hint(turn: GroupTurn) {
    const { userId, text } = turn.target
    if (!playful(turn)) return restrained(turn) ? '认真回应，收起玩笑和表情包。' : ''
    if (!userId) return ''
    const now = turn.started
    const before = turn.target.ts ?? now
    const rows = (this.people.get(userId) ?? []).filter(row => row.ts < before && now - row.ts < 7 * 86400000)
    const topic = topics.find(item => item.match.test(text))?.name
    const related = rows.filter(row => row.topic === topic)
    const vow = related.findLast(row => row.vow && before - row.ts > 60000 && before - row.ts < 86400000)
    const notes: string[] = []
    if (related.length >= 3) notes.push('这位群友之前也聊过' + topic + '，能接上再聊，不要自行假设亲密关系。')
    if (vow) notes.push('同一群友之前可能' + vow.vow + '，只在上下文能核实时轻轻接梗，别编原话或断言反悔。')
    if (this.mood?.user === userId && now >= this.mood.at && now - this.mood.at < 180000)
      notes.push('你刚才有点' + this.mood.value + '，话题延续才保留一点余味，别重复上一句。')
    return notes.join(' ')
  }

  delivered(turn: GroupTurn, output: string, now: number) {
    const user = turn.target.userId
    const value = playful(turn) && user && !serious.test(output) ? output.split('\n').map(reaction).find(Boolean) : undefined
    this.mood = value && user ? { user, at: now, value } : undefined
    return value && moods[value]
  }
}
