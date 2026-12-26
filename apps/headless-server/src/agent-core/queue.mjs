/**
 * Stage C-1 (P1-2) — Per-session serial execution queue (pure JS, zero side effects).
 *
 * Guarantees that messages within the same conversation run strictly in FIFO order
 * without concurrent overlapping model calls or replies, while distinct conversations
 * execute in parallel. Supports optional queue depth cap, TTL expiry, and cancellation.
 */
export class SessionSerialQueue {
  /**
   * @param {{ maxDepth?: number, ttlMs?: number, now?: () => number }} [options]
   */
  constructor(options = {}) {
    this.maxDepth = Number.isFinite(Number(options.maxDepth)) && Number(options.maxDepth) > 0
      ? Math.floor(Number(options.maxDepth))
      : 64
    this.ttlMs = Number.isFinite(Number(options.ttlMs)) && Number(options.ttlMs) > 0
      ? Number(options.ttlMs)
      : 0
    this.now = typeof options.now === 'function' ? options.now : () => Date.now()
    this.chains = new Map()
    this.depths = new Map()
    this.epochs = new Map()
  }

  /**
   * Enqueue an async task under `key`.
   * Returns `{ accepted, reason?, done }`.
   * @param {string} key
   * @param {(ctx: { signal?: { cancelled: boolean } }) => Promise<unknown> | unknown} task
   */
  enqueue(key, task) {
    const k = String(key ?? '')
    const curDepth = this.depths.get(k) || 0
    if (curDepth >= this.maxDepth) {
      return { accepted: false, reason: 'queue_full', done: Promise.resolve({ skipped: true, reason: 'queue_full' }) }
    }
    const enqueuedAt = this.now()
    const epoch = this.epochs.get(k) || 0
    this.depths.set(k, curDepth + 1)

    const prev = this.chains.get(k) || Promise.resolve()
    const done = prev
      .catch(() => undefined)
      .then(async () => {
        if ((this.epochs.get(k) || 0) !== epoch) {
          return { skipped: true, reason: 'cancelled' }
        }
        if (this.ttlMs > 0 && this.now() - enqueuedAt > this.ttlMs) {
          return { skipped: true, reason: 'expired' }
        }
        const value = await task()
        return { skipped: false, value }
      })
      .finally(() => {
        const nextDepth = (this.depths.get(k) || 1) - 1
        if (nextDepth <= 0) this.depths.delete(k)
        else this.depths.set(k, nextDepth)
        if (this.chains.get(k) === done) this.chains.delete(k)
      })
    this.chains.set(k, done)
    return { accepted: true, done }
  }

  cancel(key) {
    const k = String(key ?? '')
    this.epochs.set(k, (this.epochs.get(k) || 0) + 1)
  }

  depth(key) {
    return this.depths.get(String(key ?? '')) || 0
  }

  pendingSessions() {
    return this.chains.size
  }
}
