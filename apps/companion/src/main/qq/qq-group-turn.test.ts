import { describe, expect, it } from 'vitest'
import { casualGroupText, groupSendBlock, groupTurnHint, planGroupTurn, sharedJoke } from './qq-group-turn'

const now = 2_000_000
const question = { userId: 7, text: '大家建模都用什么？', ts: now - 2000, messageId: 101 }
const another = { userId: 8, text: '试个低模先', ts: now + 3000 }
const turn = planGroupTurn([question], false, now)

describe('group openings', () => {
  it('keeps a specific target for the model even after a short reaction', () => {
    const topic = planGroupTurn([question, { text: '哈哈哈' }], false, now)
    expect(topic.mode).toBe('question')
    expect(groupTurnHint(topic)).toContain('[msg:101]')
  })
  it('leaves a private exchange, a settled issue and a repeated question alone', () => {
    expect(planGroupTurn([{ text: '我私聊你了' }], false, now).skip).toBe('give-space')
    expect(planGroupTurn([question, { text: '谢谢' }], false, now).skip).toBe('closed')
    expect(planGroupTurn([question, { ...question, userId: 42 }], false, now).skip).toBe('repeated-line')
    expect(planGroupTurn([{ ...question, ts: now - 160_000 }], false, now).skip).toBe('old-topic')
    expect(planGroupTurn([{ ...question, triggers: { atOthers: ['群友'] } }], false, now).skip).toBe('addressed-elsewhere')
  })
  it('does not infer a shared joke from one person or stale context', () => {
    const joke = { userId: 8, text: '本来想省点钱，结果买了一箱', ts: now }
    expect(sharedJoke([question, joke])).toBe(true)
    expect(sharedJoke([another, joke])).toBe(false)
    expect(sharedJoke([{ ...question, ts: 5 }, joke])).toBe(false)
  })
  it('gives a follow-up to the same recipient space until the speaker invites everyone', () => {
    const first = { ...question, ts: now - 5000, triggers: { atOthers: ['群友'] } }
    const next = { ...question, text: '为什么不给模型加猫耳朵' }
    expect(planGroupTurn([next], false, now, false, [first, next]).skip).toBe('private-followup')
    expect(planGroupTurn([first, question], false, now).skip).toBeUndefined()
    expect(planGroupTurn([first, next], true, now).skip).toBeUndefined()
  })
})
describe('group draft review', () => {
  it('removes support boilerplate and keeps the actual answer', () => {
    expect(casualGroupText('当然可以！材质球先拖回去。希望能帮到你！', true)).toBe('材质球先拖回去')
    expect(casualGroupText('确实', true)).toBe('')
    expect(casualGroupText('确实', false)).toBe('确实')
    expect(casualGroupText('用 4.2，别升级到 5.0', true)).toBe('用 4.2，别升级到 5.0')
  })
  it('keeps her name in banter and preserves factual model discussions', () => {
    expect(casualGroupText('想得美，我是腾讯混元 Hy 的小鲸鱼', false)).toBe('想得美，我是大肥鱼')
    expect(casualGroupText('我是AIRI，你的AI助手，有什么可以帮你的吗？', false)).toBe('我是大肥鱼')
    expect(casualGroupText('这次用的是混元 Hy', false)).toBe('这次用的是混元 Hy')
    expect(casualGroupText('确实有点离谱', true)).toBe('')
  })
  it('treats sticker-only tags and pure exclamations as closed reactions', () => {
    expect(planGroupTurn([{ text: '[图片][呆傻孩子]' }], false, now).skip).toBe('closed')
    expect(planGroupTurn([{ text: 'omgggg' }], false, now).skip).toBe('closed')
  })
  it('cancels concatenated self-withdrawal phrases after TTS wait', () => {
    const direct = planGroupTurn([{ ...question, triggers: { atBot: true } }], true, now)
    expect(groupSendBlock(direct, [{ userId: 7, text: '算了算了不用回了', ts: now + 3000 }], '好呀我看下', now + 5000)).toBe('withdrawn')
    expect(groupSendBlock(turn, [{ userId: 7, text: '不用了搞定了', ts: now + 3000 }], '用 Blender', now + 5000)).toBe('withdrawn')
  })
  it('responds to a simple mention without scolding the speaker', () => {
    expect(casualGroupText('在，别瞎叫', false, '大肥鱼')).toBe('在')
    expect(casualGroupText('在，别乱动那个文件', false, '文件还在吗')).toBe('在，别乱动那个文件')
  })
})
describe('last check before group delivery', () => {
  it('stops a duplicate, a resolved question, a change of topic or a new answer', () => {
    expect(groupSendBlock(turn, [another], '试个低模先！', now)).toBe('already-said')
    expect(groupSendBlock(turn, [{ userId: 7, text: '搞定了' }], '', now)).toBe('withdrawn')
    expect(groupSendBlock(turn, [{ text: '话说今晚有空吗' }], '', now)).toBe('topic-moved')
    expect(groupSendBlock(turn, [another], '我一般先画草图', now)).toBe('possible-answer')
    expect(groupSendBlock(turn, [], '试试低模', now + 46_000)).toBe('late')
    expect(groupSendBlock(turn, [{ text: '[图片]' }, { text: '哈哈' }], '试试低模', now)).toBe('')
  })
  it('keeps directed answers through unrelated chatter and respects explicit withdrawal', () => {
    const direct = planGroupTurn([{ ...question, triggers: { atBot: true } }], true, now)
    expect(groupSendBlock(direct, [another], '我用 Blender', now + 90_000)).toBe('')
    expect(groupSendBlock(direct, [{ text: '不用回了', userId: 7 }], '', now)).toBe('withdrawn')
    expect(groupSendBlock(direct, [{ text: '不用回了', userId: 8 }], '', now)).toBe('')
  })
  it('stops an idle greeting once humans start talking', () => {
    expect(groupSendBlock(planGroupTurn([], false, now, true), [another], '', now)).toBe('busy')
  })
})

