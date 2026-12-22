import { describe, expect, it } from 'vitest'
import { noticeSentence, pokeSentence } from './poke-line'

describe('poke sentence', () => {
  it('names the sender when they poked her', () => {
    expect(pokeSentence({ text: '[拍一拍] 小明 拍了拍 她', sender: '小明', isSelf: false, poke: { atSelf: true } }))
      .toBe('小明 拍了拍她')
  })

  it('says she did the poking when she poked someone', () => {
    expect(pokeSentence({ text: '[拍一拍] 她 拍了拍 1612935900', sender: '伊喵', isSelf: true, poke: { targetId: '1612935900' } }))
      .toBe('她 拍了拍 1612935900')
  })

  it('falls back to the bridge wording when the target is unknown', () => {
    expect(pokeSentence({ text: '[拍一拍] 小明 拍了拍 某人', sender: '小明', isSelf: false }))
      .toBe('小明 拍了拍 某人')
  })

  it('strips the bracket prefix from system notices', () => {
    expect(noticeSentence({ text: '[系统消息] 阿青 加入了群聊' })).toBe('阿青 加入了群聊')
  })
})
