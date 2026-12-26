/**
 * Phase F Round 6 (F-R6-02 / F-R6-03) — Business adapter connecting QQ OneBot callers
 * to OutboundGateway + OneBotTransport so direct `obApi('send_private_msg')` bypasses are eliminated.
 */
import { randomUUID } from 'node:crypto'
import {
  defaultPriorityForOrigin,
  OutboundGateway,
  type MultiPartReplyOutcome,
  type OutboundAccessContext,
  type OutboundIntent,
  type OutboundKind,
  type OutboundOrigin,
  type OutboundRecord,
  type OutboundTransport,
} from './qq-outbound-gateway'

export interface QqOutboundCfgLike {
  ownerId: number
  whitelistGroups: number[]
  privateAllowList?: number[]
  proactive?: { enabled?: boolean, privateEnabled?: boolean }
}

export interface QqOutboundConvoLike {
  key: string
  type: 'private' | 'group'
  id: number
}

export function buildQqOutboundAccessContext(
  convo: QqOutboundConvoLike,
  cfg: QqOutboundCfgLike,
  opts: {
    actorId?: number | string | null
    actorVerified?: boolean
    isOwner?: boolean
    allowProactive?: boolean
  } = {},
): OutboundAccessContext {
  const ownerId = Number(cfg.ownerId) > 0 ? Number(cfg.ownerId) : null
  const actorId = opts.actorId ?? (convo.type === 'private' ? convo.id : null)
  const actorVerified = opts.actorVerified ?? (actorId !== null && Number(actorId) > 0)
  const isOwner = opts.isOwner ?? (actorVerified && ownerId !== null && Number(actorId) === ownerId)
  return {
    actorId,
    ownerId,
    actorVerified,
    isOwner,
    conversationKey: convo.key,
    whitelistGroups: Array.isArray(cfg.whitelistGroups) ? cfg.whitelistGroups : [],
    privateAllowList: Array.isArray(cfg.privateAllowList) ? cfg.privateAllowList : [],
    allowProactive: opts.allowProactive ?? (convo.type === 'private' ? cfg.proactive?.privateEnabled !== false : cfg.proactive?.enabled !== false),
  }
}

export interface QqOutboundAdapterOptions {
  transport: OutboundTransport
  stateFilePath?: string | null
  requirePersistentState?: boolean
  expectExistingState?: boolean
  requireInitMarker?: boolean
  allowFirstTimeInit?: boolean
  initMarkerPath?: string | null
  storeId?: string
  disableProcessLock?: boolean
  resolveAccessOnRecover?: ConstructorParameters<typeof OutboundGateway>[0]['resolveAccessOnRecover']
  maxClosedReplyIds?: number
  renameRetryDelaysMs?: number[]
  renameFn?: (tmpPath: string, destPath: string) => void
  sleepSyncFn?: (ms: number) => void
  maxQueueSize?: number
  maxRetries?: number
  perConvoPerMinute?: number
  globalPerMinute?: number
  now?: () => number
  onAudit?: ConstructorParameters<typeof OutboundGateway>[0]['onAudit']
}

export function createQqOutboundAdapter(options: QqOutboundAdapterOptions) {
  const gateway = new OutboundGateway({
    transport: options.transport,
    stateFilePath: options.stateFilePath ?? null,
    requirePersistentState: options.requirePersistentState,
    expectExistingState: options.expectExistingState,
    requireInitMarker: options.requireInitMarker,
    allowFirstTimeInit: options.allowFirstTimeInit,
    initMarkerPath: options.initMarkerPath,
    storeId: options.storeId,
    disableProcessLock: options.disableProcessLock,
    resolveAccessOnRecover: options.resolveAccessOnRecover,
    maxClosedReplyIds: options.maxClosedReplyIds,
    renameRetryDelaysMs: options.renameRetryDelaysMs,
    renameFn: options.renameFn,
    sleepSyncFn: options.sleepSyncFn,
    maxQueueSize: options.maxQueueSize,
    maxRetries: options.maxRetries,
    perConvoPerMinute: options.perConvoPerMinute,
    globalPerMinute: options.globalPerMinute,
    now: options.now,
    onAudit: options.onAudit,
  })
  const now = options.now ?? (() => Date.now())

  async function sendSingle(input: {
    convo: QqOutboundConvoLike
    cfg: QqOutboundCfgLike
    origin: OutboundOrigin
    kind: OutboundKind
    text?: string
    audioRef?: string
    stickerId?: string
    rawSegments?: Array<Record<string, unknown>>
    replyToMessageId?: string | number
    atUserId?: string | number
    idempotencyKey?: string
    traceId?: string
    turnId?: string
    replyId?: string
    partIndex?: number
    priority?: number
    expiresAt?: number
    actorVerified?: boolean
    isOwner?: boolean
  }): Promise<OutboundRecord> {
    const intentId = `int_${randomUUID().slice(0, 12)}`
    const access = buildQqOutboundAccessContext(input.convo, input.cfg, {
      actorVerified: input.actorVerified,
      isOwner: input.isOwner,
    })
    const intent: OutboundIntent = {
      intentId,
      traceId: input.traceId || randomUUID(),
      turnId: input.turnId,
      replyId: input.replyId,
      partId: input.replyId ? `${input.replyId}:p${input.partIndex ?? 0}` : undefined,
      partIndex: input.partIndex,
      attemptId: `att_${randomUUID().slice(0, 8)}`,
      idempotencyKey: input.idempotencyKey || `${input.origin}:${input.convo.key}:${intentId}`,
      origin: input.origin,
      kind: input.kind,
      target: {
        type: input.convo.type,
        id: input.convo.id,
        convoKey: input.convo.key,
      },
      payload: {
        text: input.text,
        audioRef: input.audioRef,
        stickerId: input.stickerId,
        rawSegments: input.rawSegments,
        replyToMessageId: input.replyToMessageId,
        atUserId: input.atUserId,
      },
      priority: input.priority ?? defaultPriorityForOrigin(input.origin, access.isOwner),
      createdAt: now(),
      expiresAt: input.expiresAt,
    }
    const sub = gateway.submit(intent, access)
    if (!sub.accepted) {
      return gateway.getRecord(sub.intentId) ?? {
        intent,
        state: sub.state,
        attempts: 0,
        reasonCode: sub.reasonCode,
        updatedAt: now(),
      }
    }
    const finalRec = await gateway.waitForIntent(intentId)
    return finalRec ?? {
      intent,
      state: 'failed_permanent',
      attempts: 0,
      reasonCode: 'INTENT_MISSING_AFTER_DRAIN',
      updatedAt: now(),
    }
  }

  async function sendOwnerNotice(input: {
    cfg: QqOutboundCfgLike
    text: string
    origin: 'tool' | 'reply' | 'reminder' | 'proactive'
    idempotencyKey: string
    traceId?: string
    expiresAt?: number
  }): Promise<OutboundRecord> {
    const ownerConvo: QqOutboundConvoLike = {
      key: `private:${Number(input.cfg.ownerId)}`,
      type: 'private',
      id: Number(input.cfg.ownerId),
    }
    return await sendSingle({
      convo: ownerConvo,
      cfg: input.cfg,
      origin: input.origin,
      kind: 'text',
      text: input.text,
      idempotencyKey: input.idempotencyKey,
      traceId: input.traceId,
      expiresAt: input.expiresAt,
      actorVerified: true,
      isOwner: true,
    })
  }

  async function sendMultiPartReply(input: {
    replyId: string
    convo: QqOutboundConvoLike
    cfg: QqOutboundCfgLike
    parts: Array<{
      kind: OutboundKind
      text?: string
      audioRef?: string
      stickerId?: string
      replyToMessageId?: string | number
      idempotencyKey?: string
    }>
    traceId?: string
    turnId?: string
    actorVerified?: boolean
    isOwner?: boolean
  }): Promise<MultiPartReplyOutcome> {
    const access = buildQqOutboundAccessContext(input.convo, input.cfg, {
      actorVerified: input.actorVerified,
      isOwner: input.isOwner,
    })
    const intents: OutboundIntent[] = input.parts.map((p, idx) => ({
      intentId: `int_${input.replyId}_p${idx}`,
      traceId: input.traceId || randomUUID(),
      turnId: input.turnId,
      replyId: input.replyId,
      partId: `${input.replyId}:p${idx}`,
      partIndex: idx,
      attemptId: `att_${randomUUID().slice(0, 8)}`,
      idempotencyKey: p.idempotencyKey || `reply:${input.replyId}:p${idx}`,
      origin: 'reply',
      kind: p.kind,
      target: {
        type: input.convo.type,
        id: input.convo.id,
        convoKey: input.convo.key,
      },
      payload: {
        text: p.text,
        audioRef: p.audioRef,
        stickerId: p.stickerId,
        replyToMessageId: p.replyToMessageId,
      },
      priority: defaultPriorityForOrigin('reply', access.isOwner),
      createdAt: now(),
    }))
    return await gateway.dispatchMultiPartReply(input.replyId, intents, access)
  }

  async function sendRawSegments(input: {
    convo: QqOutboundConvoLike
    cfg: QqOutboundCfgLike
    origin: OutboundOrigin
    kind: OutboundKind
    segments: Array<Record<string, unknown>>
    idempotencyKey?: string
    replyId?: string
    partIndex?: number
  }): Promise<{ message_id?: number | string }> {
    const rec = await sendSingle({
      convo: input.convo,
      cfg: input.cfg,
      origin: input.origin,
      kind: input.kind,
      rawSegments: input.segments,
      idempotencyKey: input.idempotencyKey,
      replyId: input.replyId,
      partIndex: input.partIndex,
      actorVerified: true,
      isOwner: input.convo.type === 'private' && Number(input.convo.id) === Number(input.cfg.ownerId),
    })
    if (rec.state === 'sent' && rec.receipt) {
      return { message_id: rec.receipt.messageId }
    }
    if (rec.state === 'unknown') {
      throw new Error(`outbound delivery unknown (${rec.reasonCode})`)
    }
    throw new Error(`outbound send blocked/failed (${rec.state}:${rec.reasonCode})`)
  }

  return {
    gateway,
    sendSingle,
    sendRawSegments,
    sendOwnerNotice,
    sendMultiPartReply,
  }
}

export type QqOutboundAdapter = ReturnType<typeof createQqOutboundAdapter>
