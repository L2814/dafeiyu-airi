import type { SurfaceOpenResult } from '@proj-airi/stage-ui/stores/modules/surface-opening-voice'

/**
 * Says a short line before the reply, and never lets it stand in the way of the reply.
 *
 * Two places in the renderer start a turn without the owner typing in this window: her own thoughts and a
 * QQ message. Both are places where a person would make a sound first — "嗯，我在。" — and then answer.
 * The store does the deciding and the speaking; this wrapper only adds the rule the call sites share: an
 * opener that fails, times out or is switched off is at most a log line, and the turn still happens.
 */

/** A line older than this is history, not something somebody just said. */
export const SURFACE_OPEN_CONTEXT_MS = 12 * 60 * 60_000

export interface SurfaceOpenCall {
  /** What the owner last said, in their own words. Empty means there is nothing to open on. */
  ownerText: string
  ownerName?: string
  /** Who is being answered: `self` for her own thoughts, `qq` for the bridge. */
  source?: string
}

/**
 * Reads a stored message as plain text.
 *
 * Chat history keeps content either as a string or as parts, and this side only wants the words: a
 * notice prompt built from the owner's last line has no use for images or tool calls.
 */
export function ownerLineOf(item: unknown): string {
  const content = (item as { content?: unknown } | undefined)?.content
  if (typeof content === 'string')
    return content
  if (!Array.isArray(content))
    return ''
  return content
    .filter(part => part && typeof part === 'object' && (part as { type?: unknown }).type === 'text')
    .map(part => String((part as { text?: unknown }).text ?? ''))
    .join(' ')
    .trim()
}

export async function openWithSurface(call: SurfaceOpenCall): Promise<SurfaceOpenResult | undefined> {
  if (call.ownerText.trim().length === 0)
    return undefined
  try {
    const { useSurfaceOpeningVoiceStore } = await import('@proj-airi/stage-ui/stores/modules/surface-opening-voice')
    const result = await useSurfaceOpeningVoiceStore().openWithSurface(call)
    if (result.spoken === 'spoken')
      console.info('[surface] opening with:', result.line)
    else if (result.asked)
      console.info('[surface] no opener:', result.reason ?? result.spoken)
    return result
  }
  catch (error) {
    // The switch is off by default and this path is new: a failure here must not cost the owner the reply.
    console.warn('[surface] the opener failed, the reply goes on without one', error)
    return undefined
  }
}
