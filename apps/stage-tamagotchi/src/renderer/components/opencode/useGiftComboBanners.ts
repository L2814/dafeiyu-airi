import { onScopeDispose, shallowRef, triggerRef } from 'vue'

import type { GiftDefinition } from './types'

export type GiftComboTier = 'normal' | 'combo' | 'super' | 'rain'

export interface GiftComboBanner {
  key: string
  giftId: string
  giftName: string
  emoji: string
  iconUrl?: string
  sender: string
  count: number
  bumpTick: number
  isRain: boolean
  tier: GiftComboTier
  updatedAt: number
  expiresAt: number
  progressPct: number
}

export interface SettledGiftSummaryItem {
  giftId: string
  giftName: string
  emoji: string
  count: number
  promptHint: string
}

export interface UseGiftComboOptions {
  lingerMs?: number
  reactionDebounceMs?: number
  maxVisible?: number
  onSettledReaction?: (items: SettledGiftSummaryItem[]) => void
}

function resolveTier(count: number, isRain: boolean): GiftComboTier {
  if (isRain)
    return 'rain'
  if (count >= 25)
    return 'super'
  if (count >= 8)
    return 'combo'
  return 'normal'
}

export function useGiftComboBanners(options: UseGiftComboOptions = {}) {
  const lingerMs = options.lingerMs ?? 5500
  const reactionDebounceMs = options.reactionDebounceMs ?? 2400
  const maxVisible = options.maxVisible ?? 6

  const banners = shallowRef<GiftComboBanner[]>([])
  const spotlightBanner = shallowRef<GiftComboBanner | null>(null)

  const pendingReaction = new Map<string, SettledGiftSummaryItem>()
  let expiryTimer: ReturnType<typeof setInterval> | null = null
  let reactionTimer: ReturnType<typeof setTimeout> | null = null
  let spotlightTimer: ReturnType<typeof setTimeout> | null = null

  function tickExpiry(now = Date.now()) {
    const active = banners.value
    if (!active.length) {
      if (expiryTimer !== null) {
        clearInterval(expiryTimer)
        expiryTimer = null
      }
      return
    }
    const next: GiftComboBanner[] = []
    for (const item of active) {
      const remaining = item.expiresAt - now
      if (remaining <= 0)
        continue
      item.progressPct = Math.max(0, Math.min(100, (remaining / lingerMs) * 100))
      next.push(item)
    }
    banners.value = next
    triggerRef(banners)
    if (!next.length && expiryTimer !== null) {
      clearInterval(expiryTimer)
      expiryTimer = null
    }
  }

  function ensureTicker() {
    if (expiryTimer !== null)
      return
    expiryTimer = setInterval(() => tickExpiry(), 80)
  }

  function triggerSpotlight(banner: GiftComboBanner) {
    spotlightBanner.value = { ...banner }
    triggerRef(spotlightBanner)
    if (spotlightTimer !== null)
      clearTimeout(spotlightTimer)
    spotlightTimer = setTimeout(() => {
      spotlightBanner.value = null
      triggerRef(spotlightBanner)
      spotlightTimer = null
    }, 3400)
  }

  function scheduleReactionFlush() {
    if (!options.onSettledReaction)
      return
    if (reactionTimer !== null)
      clearTimeout(reactionTimer)
    reactionTimer = setTimeout(() => {
      reactionTimer = null
      if (!pendingReaction.size)
        return
      const items = [...pendingReaction.values()]
      pendingReaction.clear()
      options.onSettledReaction?.(items)
    }, reactionDebounceMs)
  }

  function pushGift(
    gift: GiftDefinition,
    opts: { sender?: string, increment?: number, isRain?: boolean, now?: number } = {},
  ): GiftComboBanner {
    const sender = opts.sender ?? '主人'
    const increment = Math.max(1, opts.increment ?? 1)
    const isRain = Boolean(opts.isRain)
    const now = opts.now ?? Date.now()
    const key = `${sender}:${gift.id}`

    const existing = banners.value.find(b => b.key === key)
    let activeBanner: GiftComboBanner
    if (existing) {
      existing.count += increment
      existing.bumpTick += 1
      existing.isRain = existing.isRain || isRain
      existing.tier = resolveTier(existing.count, existing.isRain)
      existing.updatedAt = now
      existing.expiresAt = now + lingerMs
      existing.progressPct = 100
      activeBanner = existing
      banners.value = [...banners.value]
    }
    else {
      activeBanner = {
        key,
        giftId: gift.id,
        giftName: gift.name,
        emoji: gift.emoji,
        iconUrl: gift.iconUrl,
        sender,
        count: increment,
        bumpTick: 1,
        isRain,
        tier: resolveTier(increment, isRain),
        updatedAt: now,
        expiresAt: now + lingerMs,
        progressPct: 100,
      }
      const trimmed = banners.value.length >= maxVisible
        ? banners.value.slice(banners.value.length - maxVisible + 1)
        : banners.value
      banners.value = [...trimmed, activeBanner]
    }
    triggerRef(banners)
    ensureTicker()

    // Bilibili-style top celebration ribbon on rain or combo milestones (10, 25, 50...).
    const prevCount = activeBanner.count - increment
    const crossedMilestone = (
      isRain
      || Math.floor(activeBanner.count / 10) > Math.floor(prevCount / 10)
      || (prevCount < 5 && activeBanner.count >= 5)
    )
    if (crossedMilestone)
      triggerSpotlight(activeBanner)

    const prevPending = pendingReaction.get(gift.id)
    if (prevPending) {
      prevPending.count += increment
    }
    else {
      pendingReaction.set(gift.id, {
        giftId: gift.id,
        giftName: gift.name,
        emoji: gift.emoji,
        count: increment,
        promptHint: gift.promptHint,
      })
    }
    scheduleReactionFlush()
    return activeBanner
  }

  function clearCombos() {
    banners.value = []
    spotlightBanner.value = null
    pendingReaction.clear()
    if (expiryTimer !== null) {
      clearInterval(expiryTimer)
      expiryTimer = null
    }
    if (reactionTimer !== null) {
      clearTimeout(reactionTimer)
      reactionTimer = null
    }
    if (spotlightTimer !== null) {
      clearTimeout(spotlightTimer)
      spotlightTimer = null
    }
    triggerRef(banners)
    triggerRef(spotlightBanner)
  }

  onScopeDispose(() => {
    clearCombos()
  })

  return {
    banners,
    spotlightBanner,
    pushGift,
    tickExpiry,
    clearCombos,
  }
}
