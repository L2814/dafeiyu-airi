export type ConsentAnswer = 'once' | 'session' | 'deny'

export type ConsentAsk = (reason: string) => Promise<ConsentAnswer>

/** Every renderer-originated request is untrusted and must pass through the native consent dialog. */
export function createScreenConsent(ask: ConsentAsk) {
  let grantedForSession = false

  return {
    get granted() {
      return grantedForSession
    },
    revoke() {
      const revoked = grantedForSession
      grantedForSession = false
      return revoked
    },
    async allow(reason?: string): Promise<boolean> {
      if (grantedForSession)
        return true

      const answer = await ask(reason?.trim() || '想看一下你的屏幕，好回答你现在的问题。')
      if (answer === 'session')
        grantedForSession = true
      return answer !== 'deny'
    },
  }
}
