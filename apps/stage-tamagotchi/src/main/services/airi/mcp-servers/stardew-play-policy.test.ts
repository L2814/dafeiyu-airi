import { describe, expect, it } from 'vitest'

// The worker is a packaged .mjs resource. Its adjacent declaration keeps this test type-safe.
// eslint-disable-next-line no-restricted-syntax
import { canRetryAfterDisconnect, hasLayoutPermit, isLayoutMutation, uniqueModelCandidates, worldReadyAction } from '../../../../../resources/stardew-play/policy.mjs'

describe('stardew play safety policy', () => {
  it('removes duplicate model candidates while preserving configured order', () => {
    expect(uniqueModelCandidates('model-a', ['model-a', 'model-b', ' model-b ', ''])).toEqual(['model-a', 'model-b'])
  })

  it('requires a complete, approved layout permit', () => {
    expect(hasLayoutPermit({ approved: true, planId: 'farm-plan', revision: 2 })).toBe(true)
    expect(hasLayoutPermit({ approved: true, planId: ' ', revision: 2 })).toBe(false)
    expect(hasLayoutPermit({ approved: true, planId: 'farm-plan', revision: -1 })).toBe(false)
    expect(hasLayoutPermit({ approved: false, planId: 'farm-plan', revision: 2 })).toBe(false)
  })

  it('classifies composite and construction tools behind the layout gate', () => {
    expect(isLayoutMutation('farm_work')).toBe(true)
    expect(isLayoutMutation('build')).toBe(true)
    expect(isLayoutMutation('queue_add')).toBe(true)
    expect(isLayoutMutation('place_item')).toBe(true)
    expect(isLayoutMutation('clear_zone')).toBe(true)
    expect(isLayoutMutation('clear_area')).toBe(true)
    expect(isLayoutMutation('till_area')).toBe(false)
    expect(isLayoutMutation('water_crops')).toBe(false)
  })

  it('retries only read-only tools after a lost response', () => {
    expect(canRetryAfterDisconnect('get_state')).toBe(true)
    expect(canRetryAfterDisconnect('get_farm_layout')).toBe(true)
    expect(canRetryAfterDisconnect('place_item')).toBe(false)
    expect(canRetryAfterDisconnect('explore_mine')).toBe(false)
  })

  it('requires owner action when the game is at the title screen', () => {
    expect(worldReadyAction({ text: '游戏还没有进入存档（在标题画面或正在加载）' })).toBe('owner-action-required')
    expect(worldReadyAction({ text: 'Farm 状态', isError: false })).toBe('ready')
    expect(worldReadyAction({ text: 'Farm 状态', isError: true })).toBe('failed')
    expect(worldReadyAction({ text: '' })).toBe('failed')
  })
})
