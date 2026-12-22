/** Removes blank and duplicate model IDs while preserving configured precedence. */
export function uniqueModelCandidates(primary: string, fallbacks: string[]): string[]

/** Returns true only for a complete owner-approved layout permit. */
export function hasLayoutPermit(gate: { approved?: unknown, planId?: unknown, revision?: unknown } | null | undefined): boolean

/** Identifies tools that can change farm layout or place objects. */
export function isLayoutMutation(toolName: string): boolean

/** Returns whether retrying a lost response cannot duplicate a mutation. */
export function canRetryAfterDisconnect(toolName: string): boolean

/** Classifies the read-only world probe for session startup. */
export function worldReadyAction(result: { isError?: boolean, text?: string } | null | undefined): 'failed' | 'owner-action-required' | 'ready'
