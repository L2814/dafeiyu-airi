/**
 * Owns the per-conversation send reservation, duplicate guard and rolling quota.
 * A reservation does not spend quota until committed immediately before delivery.
 * Once delivery is attempted, failures are ambiguous, so the slot and duplicate
 * guard stay for their full windows.
 */
export interface SendReservation {
  readonly id: symbol
  readonly key: string
  readonly text: string
}

export type ReservationDenial = 'rate-limit' | 'duplicate' | 'pending' | 'stale'

export interface SendReservationLedger {
  reserve(key: string, text: string): { ok: true, reservation: SendReservation } | { ok: false, reason: ReservationDenial }
  commit(reservation: SendReservation): { ok: true, at: number } | { ok: false, reason: ReservationDenial }
  markDeliveryAttempted(reservation: SendReservation): void
  finish(reservation: SendReservation): void
}

interface LedgerOptions {
  now?: () => number
  rateWindowMs: number
  maxSendsPerWindow: number
  duplicateGuardMs: number
}

export function createSendReservationLedger(options: LedgerOptions): SendReservationLedger {
  const now = options.now ?? Date.now
  const sendTimes: { id: symbol, at: number }[] = []
  const lastTextByKey = new Map<string, { text: string, at: number, reservationId?: symbol }>()
  const pendingByKey = new Map<string, symbol>()
  const committedAt = new Map<symbol, number>()
  const deliveryAttempted = new Set<symbol>()

  function prune(at: number) {
    while (sendTimes.length && at - sendTimes[0]!.at > options.rateWindowMs)
      sendTimes.shift()
  }

  return {
    reserve(key, text) {
      const at = now()
      prune(at)
      if (sendTimes.length >= options.maxSendsPerWindow)
        return { ok: false, reason: 'rate-limit' }
      const previous = lastTextByKey.get(key)
      if (previous && previous.text === text && at - previous.at < options.duplicateGuardMs)
        return { ok: false, reason: 'duplicate' }
      if (pendingByKey.has(key))
        return { ok: false, reason: 'pending' }

      const reservation = { id: Symbol(key), key, text }
      pendingByKey.set(key, reservation.id)
      lastTextByKey.set(key, { text, at, reservationId: reservation.id })
      return { ok: true, reservation }
    },

    commit(reservation) {
      if (pendingByKey.get(reservation.key) !== reservation.id)
        return { ok: false, reason: 'stale' }
      const at = now()
      prune(at)
      if (sendTimes.length >= options.maxSendsPerWindow)
        return { ok: false, reason: 'rate-limit' }
      sendTimes.push({ id: reservation.id, at })
      committedAt.set(reservation.id, at)
      return { ok: true, at }
    },

    markDeliveryAttempted(reservation) {
      if (committedAt.has(reservation.id))
        deliveryAttempted.add(reservation.id)
    },

    finish(reservation) {
      if (pendingByKey.get(reservation.key) === reservation.id)
        pendingByKey.delete(reservation.key)

      const current = lastTextByKey.get(reservation.key)
      const attempted = deliveryAttempted.has(reservation.id)
      if (!attempted && current?.reservationId === reservation.id)
        lastTextByKey.delete(reservation.key)
      else if (attempted && current?.reservationId === reservation.id)
        lastTextByKey.set(reservation.key, {
          text: reservation.text,
          at: committedAt.get(reservation.id) ?? now(),
        })

      if (!attempted) {
        const slot = sendTimes.findIndex(item => item.id === reservation.id)
        if (slot >= 0)
          sendTimes.splice(slot, 1)
      }
      committedAt.delete(reservation.id)
      deliveryAttempted.delete(reservation.id)
    },
  }
}
