/**
 * Local Event-Filtered Desktop Perception Gate (NO continuous 1 fps cloud screenshots!).
 *
 * Cost & privacy invariants:
 * - Privacy blocklist (passwords, banking, auth/OTP, `.env`, credentials, incognito, private chats)
 *   HARD-DROPS the event locally before ANY cloud Vision call can ever occur.
 * - Requires meaningful local visual change (`frameDiffScore >= minDiffScore`) OR significant
 *   foreground app/window transition to escalate beyond local-only state updates.
 * - Enforces BOTH per-call cooldown (`minCloudIntervalMs`) AND a strict daily cloud Vision cap
 *   (`dailyCloudBudget`), making runaway 30M–90M tokens/day bills structurally impossible.
 */

export type DesktopPerceptionDecisionKind
  = | 'ignore_privacy_blocked'
    | 'ignore_no_change'
    | 'ignore_cooldown'
    | 'ignore_daily_budget'
    | 'local_window_event_only'
    | 'escalate_cloud_vision'

export interface DesktopObservationSample {
  tsMs: number
  appName: string
  windowTitle: string
  /** Normalized local pixel/dHash difference against previous frame [0..1]. */
  frameDiffScore: number
  /** Whether the user is currently idle/AFK. */
  userIdle?: boolean
  /** Optional explicit owner ask ("帮我看看屏幕") bypassing diff threshold (still respects privacy & daily cap). */
  ownerRequested?: boolean
}

export interface DesktopPerceptionConfig {
  minDiffScore: number
  minCloudIntervalMs: number
  dailyCloudBudget: number
  /** Optional extra privacy title/app regex patterns. */
  extraPrivacyPatterns?: RegExp[]
  /** Windows/apps that generate local presence context without needing cloud Vision. */
  lowValueCloudApps?: string[]
}

export const DEFAULT_DESKTOP_PERCEPTION_CONFIG: DesktopPerceptionConfig = {
  minDiffScore: 0.22,
  minCloudIntervalMs: 120_000, // at most 1 cloud Vision call per 2 minutes
  dailyCloudBudget: 120, // hard cap: ~125k tokens/day max instead of 30M-90M/day!
  lowValueCloudApps: ['explorer', 'taskmgr', 'searchhost', 'shellexperiencehost', 'lockapp'],
}

const DEFAULT_PRIVACY_PATTERNS: RegExp[] = [
  /1password|bitwarden|keepass|lastpass|keychain|vault/i,
  /bank|alipay|wechat\s*pay|paypal|stripe|checkout|支付|银行|网银|转账/i,
  /password|passcode|otp|2fa|authenticator|verification\s*code|验证码|密码/i,
  /\.env\b|credentials|id_rsa|api[-_ ]?key|secret|token/i,
  /incognito|inprivate|无痕|隐私模式/i,
  /private\s*chat|私聊|微信|qq.*消息/i,
]

export interface DesktopPerceptionDecision {
  kind: DesktopPerceptionDecisionKind
  reasonCode: string
  shouldCallCloudVision: boolean
  windowChanged: boolean
  dailyCloudUsed: number
  dailyCloudRemaining: number
}

function shanghaiDayKey(tsMs: number): string {
  return new Date(tsMs + 8 * 3600_000).toISOString().slice(0, 10)
}

export class LocalDesktopPerceptionGate {
  private readonly cfg: DesktopPerceptionConfig
  private lastWindowKey = ''
  private lastCloudTsMs = -Infinity
  private currentDayKey = ''
  private dailyCloudUsed = 0

  public stats = {
    samplesSeen: 0,
    privacyBlocked: 0,
    droppedNoChange: 0,
    droppedCooldown: 0,
    droppedDailyBudget: 0,
    localWindowOnly: 0,
    escalatedCloudVision: 0,
  }

  constructor(cfg: Partial<DesktopPerceptionConfig> = {}) {
    this.cfg = {
      ...DEFAULT_DESKTOP_PERCEPTION_CONFIG,
      ...cfg,
    }
  }

  private rollDay(tsMs: number) {
    const day = shanghaiDayKey(tsMs)
    if (day !== this.currentDayKey) {
      this.currentDayKey = day
      this.dailyCloudUsed = 0
    }
  }

  private isPrivacySensitive(appName: string, windowTitle: string): boolean {
    const hay = `${appName} ${windowTitle}`
    for (const re of DEFAULT_PRIVACY_PATTERNS) {
      if (re.test(hay)) return true
    }
    for (const re of this.cfg.extraPrivacyPatterns ?? []) {
      if (re.test(hay)) return true
    }
    return false
  }

  evaluate(sample: DesktopObservationSample): DesktopPerceptionDecision {
    this.rollDay(sample.tsMs)
    this.stats.samplesSeen++

    const app = String(sample.appName ?? '').trim()
    const title = String(sample.windowTitle ?? '').trim()
    const diff = Number.isFinite(sample.frameDiffScore) ? Math.max(0, Math.min(1, sample.frameDiffScore)) : 0
    const remaining = () => Math.max(0, this.cfg.dailyCloudBudget - this.dailyCloudUsed)

    // 1. Privacy HARD BLOCK (even when ownerRequested is true, never ship passwords/banking to cloud!)
    if (this.isPrivacySensitive(app, title)) {
      this.stats.privacyBlocked++
      return {
        kind: 'ignore_privacy_blocked',
        reasonCode: 'PRIVACY_WINDOW_BLOCKED',
        shouldCallCloudVision: false,
        windowChanged: false,
        dailyCloudUsed: this.dailyCloudUsed,
        dailyCloudRemaining: remaining(),
      }
    }

    const windowKey = `${app.toLowerCase()}|${title.toLowerCase().slice(0, 80)}`
    const windowChanged = windowKey !== this.lastWindowKey
    if (windowChanged) this.lastWindowKey = windowKey

    // 2. Skip idle/AFK frames unless owner explicitly asks
    if (sample.userIdle && !sample.ownerRequested) {
      this.stats.droppedNoChange++
      return {
        kind: 'ignore_no_change',
        reasonCode: 'USER_IDLE',
        shouldCallCloudVision: false,
        windowChanged,
        dailyCloudUsed: this.dailyCloudUsed,
        dailyCloudRemaining: remaining(),
      }
    }

    // 3. Low-value system shells only update local presence, never hit cloud Vision
    const lowApps = new Set((this.cfg.lowValueCloudApps ?? []).map(s => s.toLowerCase()))
    if (!sample.ownerRequested && lowApps.has(app.toLowerCase())) {
      this.stats.localWindowOnly++
      return {
        kind: 'local_window_event_only',
        reasonCode: 'LOW_VALUE_SYSTEM_APP',
        shouldCallCloudVision: false,
        windowChanged,
        dailyCloudUsed: this.dailyCloudUsed,
        dailyCloudRemaining: remaining(),
      }
    }

    // 4. Require significant visual change or window switch unless owner explicitly asks
    if (!sample.ownerRequested && !windowChanged && diff < this.cfg.minDiffScore) {
      this.stats.droppedNoChange++
      return {
        kind: 'ignore_no_change',
        reasonCode: 'FRAME_DIFF_BELOW_THRESHOLD',
        shouldCallCloudVision: false,
        windowChanged: false,
        dailyCloudUsed: this.dailyCloudUsed,
        dailyCloudRemaining: remaining(),
      }
    }

    // 5. Hard daily cloud Vision cap (cannot be exceeded!)
    if (this.dailyCloudUsed >= this.cfg.dailyCloudBudget) {
      this.stats.droppedDailyBudget++
      return {
        kind: 'ignore_daily_budget',
        reasonCode: 'DAILY_CLOUD_VISION_BUDGET_REACHED',
        shouldCallCloudVision: false,
        windowChanged,
        dailyCloudUsed: this.dailyCloudUsed,
        dailyCloudRemaining: 0,
      }
    }

    // 6. Rate-limit cooldown (unless owner explicitly asked)
    if (!sample.ownerRequested && sample.tsMs - this.lastCloudTsMs < this.cfg.minCloudIntervalMs) {
      this.stats.droppedCooldown++
      return {
        kind: 'ignore_cooldown',
        reasonCode: 'CLOUD_VISION_COOLDOWN',
        shouldCallCloudVision: false,
        windowChanged,
        dailyCloudUsed: this.dailyCloudUsed,
        dailyCloudRemaining: remaining(),
      }
    }

    // 7. Escalate to cloud Vision (counts against budget & cooldown)
    this.dailyCloudUsed++
    this.lastCloudTsMs = sample.tsMs
    this.stats.escalatedCloudVision++
    return {
      kind: 'escalate_cloud_vision',
      reasonCode: sample.ownerRequested ? 'OWNER_REQUESTED' : (windowChanged ? 'WINDOW_CHANGED' : 'SIGNIFICANT_FRAME_DIFF'),
      shouldCallCloudVision: true,
      windowChanged,
      dailyCloudUsed: this.dailyCloudUsed,
      dailyCloudRemaining: remaining(),
    }
  }

  getFilterRatio(): number {
    if (!this.stats.samplesSeen) return 0
    return Number((1 - this.stats.escalatedCloudVision / this.stats.samplesSeen).toFixed(4))
  }
}
