import { defineStore } from 'pinia'
import { computed, ref } from 'vue'

/**
 * A sustained Stardew Valley play session.
 *
 * Her chat is turn-based: the model acts a few times, writes a reply, and the turn
 * ends — so left alone she "moves once then stops". The game mod's own built-in AI
 * never stops because it is an outer loop that always feeds state back and asks for
 * the next action. This store is that outer loop for HER brain: while a session is
 * active, `useStardewSession` keeps firing continuation turns (get_state → act →
 * repeat) until the owner stops her, the game closes, or a session ceiling is hit.
 *
 * The decision of whether to fire the next turn is a pure function (`planSessionTurn`)
 * so the pacing — cooldown, owner priority, turn/time ceilings — is unit-testable
 * without a live model.
 */

/** Default ceiling on continuation turns in one session (each turn is up to 12 actions). */
export const STARDEW_SESSION_MAX_TURNS = 40
/** Default ceiling on session wall-clock minutes. */
export const STARDEW_SESSION_MAX_MINUTES = 20
/** Quiet gap after a turn ends before the next continuation, so she is not a machine gun. */
export const STARDEW_SESSION_COOLDOWN_MS = 4_000
/** If the owner spoke this recently, hold off — a live conversation outranks the game. */
export const STARDEW_SESSION_OWNER_PAUSE_MS = 12_000

export interface SessionTurnInput {
  active: boolean
  now: number
  startedAt: number
  turnsPlayed: number
  lastTurnAt: number
  /** A chat turn is currently running. */
  busy: boolean
  /** Timestamp of the owner's last real (non-notice) message, if any. */
  ownerLastAt?: number
  /** The stardew MCP server is connected and running. */
  gameConnected: boolean
  maxTurns?: number
  maxMinutes?: number
  cooldownMs?: number
  ownerPauseMs?: number
}

export interface SessionTurnDecision {
  go: boolean
  reason: string
  /** Set when the session should end (not merely wait). */
  stop?: string
}

export function planSessionTurn(input: SessionTurnInput): SessionTurnDecision {
  const maxTurns = input.maxTurns ?? STARDEW_SESSION_MAX_TURNS
  const maxMinutes = input.maxMinutes ?? STARDEW_SESSION_MAX_MINUTES
  const cooldownMs = input.cooldownMs ?? STARDEW_SESSION_COOLDOWN_MS
  const ownerPauseMs = input.ownerPauseMs ?? STARDEW_SESSION_OWNER_PAUSE_MS

  if (!input.active)
    return { go: false, reason: 'idle' }
  if (!input.gameConnected)
    return { go: false, reason: 'game not connected', stop: '游戏已关闭或连接断开' }
  if (input.turnsPlayed >= maxTurns)
    return { go: false, reason: 'turn ceiling', stop: `已玩 ${input.turnsPlayed} 轮，先到这里` }
  if (input.now - input.startedAt >= maxMinutes * 60_000)
    return { go: false, reason: 'time ceiling', stop: `已玩约 ${maxMinutes} 分钟，先到这里` }
  if (input.busy)
    return { go: false, reason: 'turn running' }
  if (input.ownerLastAt !== undefined && input.now - input.ownerLastAt < ownerPauseMs)
    return { go: false, reason: 'owner talking' }
  if (input.lastTurnAt > 0 && input.now - input.lastTurnAt < cooldownMs)
    return { go: false, reason: 'cooldown' }
  return { go: true, reason: 'play' }
}

/** The standing instruction handed to her each continuation turn. */
export function composePlayPrompt(turnIndex: number): string {
  return [
    `【星露谷持续游玩 · 第 ${turnIndex + 1} 轮】主人让你玩星露谷，这是一场持续的游玩，不是一两下就停。`,
    '先用 builtIn_mcpCallTool 调 name="stardew::get_state" 看当前时间/天气/金钱/体力/背包/地图，再决定这一批动作。',
    '按一天的节奏持续行动：收获成熟作物 → 浇水 → 出货箱卖钱 → 买种子补种 → 钓鱼/挖矿/清理/觅食/照顾动物 → 体力低或天黑就回家睡觉进入下一天。用 stardew::move_to / travel_to / water_crops / harvest_crops / plant_seeds / ship_items / fish / explore_mine / care_animals / sleep 等工具。',
    '一直玩下去，不要做几个动作就停下来只汇报；每轮简短说一句你在做什么即可，然后继续。需要攻略就调 stardew::get_guide。',
    '安全边界：用专门给 AI 的存档，别动主人的主存档；别调 stardew::toggle_ai。主人说「别玩了/停下」就调 stardew_stop 结束。工具失败就如实说，别假装在玩。',
  ].join('\n')
}

export const useStardewSessionStore = defineStore('stardew-session', () => {
  const active = ref(false)
  const startedAt = ref(0)
  const turnsPlayed = ref(0)
  const lastTurnAt = ref(0)
  const stopReason = ref('')

  function start() {
    if (active.value)
      return
    active.value = true
    startedAt.value = Date.now()
    turnsPlayed.value = 0
    lastTurnAt.value = 0
    stopReason.value = ''
    console.info('[stardew-session] play session started')
  }

  function stop(reason: string) {
    if (!active.value)
      return
    active.value = false
    stopReason.value = reason
    console.info('[stardew-session] play session stopped:', reason)
  }

  function noteTurn() {
    turnsPlayed.value += 1
    lastTurnAt.value = Date.now()
  }

  const elapsedMinutes = computed(() => (startedAt.value ? (Date.now() - startedAt.value) / 60_000 : 0))

  return { active, startedAt, turnsPlayed, lastTurnAt, stopReason, elapsedMinutes, start, stop, noteTurn }
})