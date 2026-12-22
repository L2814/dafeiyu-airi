import { describe, expect, it } from 'vitest'

import { hourOf, parseFarmState, roomPatchForFarm, weatherKind } from './state'

/** A plausible `get_state` dump, one fact per line, as the mod renders it. */
const SAMPLE = `时间：6:10 PM  第 3 天（春）
天气：晴，明天：雨
位置：农场
金钱：1,240g
体力：268/270  生命：100/100
作物：14 处需要浇水
附近：石头(12,8) 可用镐子`

describe('parseFarmState', () => {
  it('reads the labelled lines', () => {
    const state = parseFarmState(SAMPLE)
    expect(state.clock).toBe('6:10 PM')
    expect(state.weather).toContain('晴')
    expect(state.where).toBe('农场')
    expect(state.money).toBe('1,240g')
    expect(state.energy).toBe('268/270')
  })

  it('keeps the day in whatever shape the game printed it', () => {
    // The season rides along; the day alone would be ambiguous once she lives here long.
    expect(parseFarmState(SAMPLE).day).toContain('第 3 天')
    expect(parseFarmState('Day 12  Spring\nTime: 9:00 AM').day).toContain('Day 12')
  })

  it('falls back to a bare clock when no line is labelled', () => {
    expect(parseFarmState('Mine 20\n11:20 PM\nlots of rocks').clock).toBe('11:20 PM')
  })

  it('returns empty fields rather than guessing', () => {
    const state = parseFarmState('This save is empty.')
    expect(state.where).toBeUndefined()
    expect(state.money).toBeUndefined()
    expect(state.clock).toBe(undefined)
    expect(state.headline).toBe('This save is empty.')
  })

  it('does not mistake a price for the wallet', () => {
    const state = parseFarmState('时间：9:00 AM\n商店：土豆种子 50g')
    expect(state.money).toBeUndefined()
  })

  it('survives an empty string', () => {
    expect(parseFarmState('')).toEqual({})
  })
})

describe('weatherKind', () => {
  it("takes the first word, so tomorrow's forecast is not today's sky", () => {
    expect(weatherKind('晴，明天：雨')).toBe('clear')
    expect(weatherKind('雨，明天：晴')).toBe('rain')
  })

  it('reads both languages', () => {
    expect(weatherKind('雪')).toBe('snow')
    expect(weatherKind('Rainy')).toBe('rain')
    expect(weatherKind('sunny')).toBe('clear')
  })

  it('says nothing for a sky the room cannot paint', () => {
    expect(weatherKind('Windy')).toBeUndefined()
    expect(weatherKind(undefined)).toBeUndefined()
  })
})

describe('hourOf', () => {
  it('converts the game clock to 24h', () => {
    expect(hourOf('6:10 PM')).toBe(18)
    expect(hourOf('11:20 PM')).toBe(23)
    expect(hourOf('12:05 AM')).toBe(0)
    expect(hourOf('12:30 PM')).toBe(12)
    expect(hourOf('7:40')).toBe(7)
  })

  it('refuses to guess', () => {
    expect(hourOf(undefined)).toBeUndefined()
    expect(hourOf('dusk')).toBeUndefined()
  })
})

describe('roomPatchForFarm', () => {
  it('marks her as out of the room, with where and when', () => {
    const patch = roomPatchForFarm(parseFarmState(SAMPLE)) as {
      pose: string
      game: { where?: string, clock?: string, action?: string }
    }
    expect(patch.pose).toBe('out')
    expect(patch.game.where).toBe('农场')
    expect(patch.game.clock).toBe('6:10 PM')
    expect(patch.game.action).toContain('第 3 天')
    expect(patch.game.action).toContain('晴')
  })

  it('hands the room the sky and hour the game reported while she is out', () => {
    const patch = roomPatchForFarm(parseFarmState(SAMPLE)) as {
      weather?: string
      game: { hour?: number }
    }
    expect(patch.weather).toBe('clear')
    expect(patch.game.hour).toBe(18)
  })

  it('leaves the sky alone when the game only says windy', () => {
    const patch = roomPatchForFarm({ weather: 'Windy', clock: '9:00 AM' }) as { weather?: string }
    expect(patch.weather).toBeUndefined()
  })

  it('says nothing when there is nothing to say', () => {
    expect(roomPatchForFarm({})).toBeUndefined()
  })

  it('still reports playing when only the clock survived', () => {
    const patch = roomPatchForFarm({ clock: '11:20 PM' }) as { pose: string, game: { clock?: string } }
    expect(patch.pose).toBe('out')
    expect(patch.game.clock).toBe('11:20 PM')
  })
})
