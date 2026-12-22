import { describe, expect, it } from 'vitest'
import { classifyBargeInPartial, isBackchannelUtterance } from './voice-backchannel'

describe('voice-backchannel classifier', () => {
  it('recognizes polite Chinese and English backchannels while rejecting stops and questions', () => {
    expect(isBackchannelUtterance('嗯嗯')).toBe(true)
    expect(isBackchannelUtterance('哦哦，原来如此')).toBe(false) // > 6 chars without punctuation -> wait '哦哦原来如此' is 6 chars
    expect(isBackchannelUtterance('原来如此')).toBe(true)
    expect(isBackchannelUtterance('哈哈哈！')).toBe(true)
    expect(isBackchannelUtterance('对对对')).toBe(true)

    expect(isBackchannelUtterance('停')).toBe(false)
    expect(isBackchannelUtterance('等等')).toBe(false)
    expect(isBackchannelUtterance('不对')).toBe(false)
    expect(isBackchannelUtterance('真的吗？')).toBe(false)
    expect(isBackchannelUtterance('帮我看一下屏幕')).toBe(false)
  })

  it('decides real-time partial interruption vs undecided/backchannel cleanly', () => {
    expect(classifyBargeInPartial('', 300)).toBe('undecided')
    expect(classifyBargeInPartial('', 1200)).toBe('undecided')
    expect(classifyBargeInPartial('停', 200)).toBe('interrupt')
    expect(classifyBargeInPartial('嗯', 300)).toBe('backchannel')
    expect(classifyBargeInPartial('换个', 350)).toBe('interrupt')
    expect(classifyBargeInPartial('我', 300)).toBe('undecided')
    expect(classifyBargeInPartial('我', 1150)).toBe('interrupt')
  })
})
