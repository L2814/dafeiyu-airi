export interface SessionSerialQueueOptions {
  maxDepth?: number
  ttlMs?: number
  now?: () => number
}

export interface EnqueueTaskOutcome {
  skipped: boolean
  reason?: 'queue_full' | 'cancelled' | 'expired'
  value?: unknown
}

export interface EnqueueResult {
  accepted: boolean
  reason?: 'queue_full'
  done: Promise<EnqueueTaskOutcome>
}

export declare class SessionSerialQueue {
  constructor(options?: SessionSerialQueueOptions)
  enqueue(key: string, task: () => Promise<unknown> | unknown): EnqueueResult
  cancel(key: string): void
  depth(key: string): number
  pendingSessions(): number
}
