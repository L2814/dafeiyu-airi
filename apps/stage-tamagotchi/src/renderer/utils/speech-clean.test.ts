import { describe, expect, it } from 'vitest'

import { cleanTextForSpeech } from './speech-clean'

describe('cleanTextForSpeech', () => {
  it('preserves bold phrases and link labels while stripping stage directions and kaomoji', () => {
    expect(cleanTextForSpeech('因为我就是**专属你的**小鲸鱼呀！（*/ω＼*）').plain).toBe('因为我就是专属你的小鲸鱼呀！')
    expect(cleanTextForSpeech('看[这个链接](https://example.com/a)然后（小声嘀咕）点头').plain).toBe('看这个链接然后点头')
    expect(cleanTextForSpeech('尾巴翘上天咯 ノ ✨🐳 QwQ >_<').plain).toBe('尾巴翘上天咯')
  })

  it('keeps leading tone marker in forBrain and normalizes code/paths cleanly', () => {
    const res = cleanTextForSpeech('[开心] 我把 `opencode` 和 C:\\Users\\PC\\Desktop\\MaaPetit.exe 接好了')
    expect(res.plain).toBe('我把 opencode 和 MaaPetit 接好了')
    expect(res.forBrain).toBe('[开心] 我把 opencode 和 MaaPetit 接好了')

    expect(cleanTextForSpeech('代码：\n```ts\nconst x = 1\n```\n结束。').plain).toBe('代码：内容在屏幕上，结束。')
    expect(cleanTextForSpeech('🐳✨ ノ ありがとう').plain).toBe('')
  })
})
