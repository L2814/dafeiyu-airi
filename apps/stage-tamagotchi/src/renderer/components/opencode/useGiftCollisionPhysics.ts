import type { CSSProperties, Ref } from 'vue'

import { computed, onScopeDispose, ref, shallowRef, triggerRef } from 'vue'

import type { GiftDefinition } from './types'

export interface ActiveGiftDrop {
  id: string
  giftId: string
  name: string
  iconUrl: string
  x: number
  y: number
  vx: number
  vy: number
  size: number
  rotation: number
  vr: number
  mass: number
  restitution: number
  hitCount: number
  opacity: number
  colors: string[]
  createdAt: number
  settled: boolean
  draining?: boolean
}

export interface CollisionSparkParticle {
  id: string
  x: number
  y: number
  vx: number
  vy: number
  size: number
  color: string
  opacity: number
  life: number
  maxLife: number
}

interface GiftPhysicsProfile {
  mass: number
  restitution: number
  size: number
  dropCount: number
  colors: string[]
}

interface PendingGiftQueueItem {
  gift: GiftDefinition
  centerWeighted: boolean
}

const DEFAULT_PROFILE: GiftPhysicsProfile = {
  mass: 1.15,
  restitution: 0.3,
  size: 92,
  dropCount: 2,
  colors: ['#f472b6', '#fbbf24', '#38bdf8', '#ffffff'],
}

const GIFT_PROFILES: Record<string, GiftPhysicsProfile> = {
  fish: {
    mass: 1.0,
    restitution: 0.32,
    size: 88,
    dropCount: 3,
    colors: ['#fb923c', '#fde047', '#fef3c7', '#f97316'],
  },
  rice: {
    mass: 1.55,
    restitution: 0.24,
    size: 98,
    dropCount: 2,
    colors: ['#ffffff', '#fed7aa', '#f43f5e', '#fbbf24'],
  },
  boba: {
    mass: 1.35,
    restitution: 0.26,
    size: 94,
    dropCount: 2,
    colors: ['#d97706', '#f9a8d4', '#fef08a', '#78350f'],
  },
  star: {
    mass: 0.95,
    restitution: 0.34,
    size: 84,
    dropCount: 3,
    colors: ['#fde047', '#f472b6', '#60a5fa', '#ffffff'],
  },
  whale: {
    mass: 1.95,
    restitution: 0.25,
    size: 112,
    dropCount: 2,
    colors: ['#38bdf8', '#93c5fd', '#f472b6', '#e0f2fe'],
  },
  charm: {
    mass: 1.2,
    restitution: 0.28,
    size: 90,
    dropCount: 3,
    colors: ['#ec4899', '#fde047', '#a855f7', '#fb7185'],
  },
}

export const FULL_SCREEN_FILL_THRESHOLD = 0.96
export const RESUME_SPAWN_FILL_THRESHOLD = 0.72
const MAX_ACTIVE_DROPS = 150
const MAX_QUEUED_DROPS = 240
const MAX_PARTICLES = 110
const GRAVITY = 1320
const FLOOR_DOCK_RESERVE = 84
const PILE_HOLD_IDLE_MS = 6500
const BURIAL_PEAK_MIN_HOLD_MS = 4200
const DRAIN_INTERVAL_MS = 50
const SPRING_K_Y = 44
const DAMPING_Y = 10.6
const SPRING_K_X = 68
const DAMPING_X = 11.8
const SPRING_K_ROT = 82
const DAMPING_ROT = 12
const SPRING_K_SQUISH = 86
const DAMPING_SQUISH = 12.5

export interface GiftPileStats {
  fillRatio: number
  isBuried: boolean
}

/** Compute normalized full-screen pile fill ratio [0..1] from drop circle coverage. */
export function computeGiftPileFillRatio(
  drops: ReadonlyArray<{ size: number, draining?: boolean }>,
  width: number,
  height: number,
): number {
  const playableHeight = Math.max(180, height - FLOOR_DOCK_RESERVE - 44)
  const stageArea = Math.max(90_000, width * playableHeight)
  let totalArea = 0
  for (const drop of drops) {
    if (drop.draining)
      continue
    const radius = drop.size * 0.45
    totalArea += Math.PI * radius * radius
  }
  // Irregular stacked circles fill visual viewport around 0.72 packing density.
  return Math.max(0, Math.min(1, totalArea / (stageArea * 0.72)))
}

/** Estimate how many drops of `sampleSize` fit before crossing full-screen capacity. */
export function computeRemainingDropSlots(
  drops: ReadonlyArray<{ size: number, draining?: boolean }>,
  sampleSize: number,
  width: number,
  height: number,
): number {
  const activeCount = drops.reduce((acc, d) => acc + (d.draining ? 0 : 1), 0)
  if (activeCount >= MAX_ACTIVE_DROPS)
    return 0
  const fill = computeGiftPileFillRatio(drops, width, height)
  if (fill >= FULL_SCREEN_FILL_THRESHOLD)
    return 0
  const playableHeight = Math.max(180, height - FLOOR_DOCK_RESERVE - 44)
  const stageArea = Math.max(90_000, width * playableHeight)
  const targetArea = stageArea * 0.72 * FULL_SCREEN_FILL_THRESHOLD
  let currentArea = 0
  for (const drop of drops) {
    if (drop.draining)
      continue
    const r = drop.size * 0.45
    currentArea += Math.PI * r * r
  }
  const perDropArea = Math.PI * Math.pow(Math.max(36, sampleSize) * 0.45, 2)
  const areaSlots = Math.max(0, Math.ceil((targetArea - currentArea) / perDropArea))
  return Math.min(MAX_ACTIVE_DROPS - activeCount, areaSlots)
}

/**
 * Calm XPBD-inspired pairwise circle solver:
 * - skips settled-vs-settled pairs within resting tolerance so heaps never quiver;
 * - deterministic fallback normal so resting columns never vibrate left/right;
 * - bounce impulses only trigger on genuinely fast impacts (`relVn < -110`).
 */
export function solveDropPairCollisions(drops: ActiveGiftDrop[]): void {
  const n = drops.length
  if (n < 2)
    return

  const ordered = drops.filter(d => !d.draining).sort((a, b) => a.x - b.x)
  const m = ordered.length
  if (m < 2)
    return

  const slop = 0.8
  for (let pass = 0; pass < 4; pass += 1) {
    for (let i = 0; i < m; i += 1) {
      const a = ordered[i]
      const ra = a.size * 0.42
      for (let j = i + 1; j < m; j += 1) {
        const b = ordered[j]
        const rb = b.size * 0.42
        const minDist = ra + rb
        const dx = b.x - a.x
        if (dx >= minDist)
          break
        const dy = b.y - a.y
        if (Math.abs(dy) >= minDist)
          continue

        const distSq = dx * dx + dy * dy
        if (distSq >= minDist * minDist)
          continue

        const bothSettled = a.settled && b.settled
        const dist = Math.sqrt(distSq)
        const nx = dist > 0.5 ? dx / dist : (i % 2 === 0 ? 0.14 : -0.14)
        const ny = dist > 0.5 ? dy / dist : -0.99
        const penetration = minDist - dist - slop
        if (penetration <= 0 || (bothSettled && penetration <= 3.0))
          continue

        const corr = penetration * 0.72
        const aLower = a.y >= b.y
        let weightA = 0.5
        let weightB = 0.5
        if (aLower && a.settled && !b.settled) {
          weightA = 0
          weightB = 1
        }
        else if (!aLower && b.settled && !a.settled) {
          weightA = 1
          weightB = 0
        }
        else if (a.settled && b.settled) {
          weightA = aLower ? 0 : 0.45
          weightB = 1 - weightA
        }

        a.x -= nx * corr * weightA
        a.y -= ny * corr * weightA
        b.x += nx * corr * weightB
        b.y += ny * corr * weightB

        if (pass === 0) {
          const rvx = b.vx - a.vx
          const rvy = b.vy - a.vy
          const relVn = rvx * nx + rvy * ny
          if (relVn < 0) {
            const impactBounce = relVn < -110 && (!a.settled || !b.settled)
              ? Math.min(0.18, (a.restitution + b.restitution) * 0.22)
              : 0
            const invMassA = (aLower && a.settled) ? 0 : (a.settled ? 0.15 / a.mass : 1 / a.mass)
            const invMassB = (!aLower && b.settled) ? 0 : (b.settled ? 0.15 / b.mass : 1 / b.mass)
            const invSum = invMassA + invMassB
            const jImpulse = invSum > 0 ? (-(1 + impactBounce) * relVn) / invSum : 0

            a.vx -= jImpulse * nx * invMassA
            a.vy -= jImpulse * ny * invMassA
            b.vx += jImpulse * nx * invMassB
            b.vy += jImpulse * ny * invMassB

            const tx = -ny
            const ty = nx
            const relVt = rvx * tx + rvy * ty
            const friction = Math.max(-45, Math.min(45, relVt * 0.28))
            const totalMass = a.mass + b.mass
            a.vx += tx * friction * (a.mass / totalMass)
            b.vx -= tx * friction * (b.mass / totalMass)
            a.vr *= 0.72
            b.vr *= 0.72

            if (relVn < -180) {
              if (a.settled && !aLower)
                a.settled = false
              if (b.settled && aLower)
                b.settled = false
            }
          }
        }
      }
    }
  }
}

export function useGiftCollisionPhysics(
  stageRef: Ref<HTMLElement | null>,
  isPipMode?: Ref<boolean>,
) {
  const drops = shallowRef<ActiveGiftDrop[]>([])
  const particles = shallowRef<CollisionSparkParticle[]>([])
  const pendingQueue = shallowRef<PendingGiftQueueItem[]>([])
  const queuedGiftCount = computed(() => pendingQueue.value.length)
  const isScreenFull = ref(false)
  const offsetX = ref(0)
  const offsetY = ref(0)
  const tiltDeg = ref(0)
  const squishAmount = ref(0)
  const totalCollisionHits = ref(0)
  const comboHits = ref(0)
  const pileFillRatio = ref(0)
  const isBuried = ref(false)
  const drainingPile = ref(false)

  let velX = 0
  let velY = 0
  let velRot = 0
  let velSquish = 0
  let rafId: number | null = null
  let lastFrameMs = 0
  let lastCollisionMs = 0
  let lastSpawnMs = 0
  let buriedSinceMs = 0
  let lastDrainTickMs = 0
  let lastQueueReleaseMs = 0
  let seq = 0

  function getStageSize() {
    const el = stageRef.value
    const rect = el?.getBoundingClientRect()
    return {
      width: rect && rect.width > 120 ? rect.width : 820,
      height: rect && rect.height > 120 ? rect.height : 560,
    }
  }

  function nextId(prefix: string) {
    seq += 1
    return `${prefix}_${Date.now()}_${seq}`
  }

  function createSingleDrop(gift: GiftDefinition, index: number, centerWeighted: boolean, width: number, now: number): ActiveGiftDrop {
    const profile = GIFT_PROFILES[gift.id] || DEFAULT_PROFILE
    const margin = Math.max(44, profile.size * 0.52)
    const span = Math.max(120, width - margin * 2)
    const targetX = centerWeighted
      ? width * 0.5 + (Math.random() - 0.5) * Math.min(260, width * 0.36)
      : margin + Math.random() * span

    return {
      id: nextId(`drop_${gift.id}`),
      giftId: gift.id,
      name: gift.name,
      iconUrl: gift.iconUrl || '',
      x: Math.max(margin, Math.min(width - margin, targetX)),
      y: -36 - (index % 8) * 42 - Math.random() * 26,
      vx: (Math.random() - 0.5) * 65,
      vy: 170 + Math.random() * 120,
      size: profile.size * (0.94 + Math.random() * 0.14),
      rotation: (Math.random() - 0.5) * 26,
      vr: (Math.random() - 0.5) * 140,
      mass: profile.mass,
      restitution: profile.restitution,
      hitCount: 0,
      opacity: 1,
      colors: profile.colors,
      createdAt: now,
      settled: false,
    }
  }

  function spawnParticles(cx: number, cy: number, colors: string[], speedBoost = 1) {
    const batch: CollisionSparkParticle[] = []
    const count = 6
    for (let i = 0; i < count; i += 1) {
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.45
      const speed = (100 + Math.random() * 175) * speedBoost
      batch.push({
        id: nextId('spark'),
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 75,
        size: 5 + Math.random() * 5,
        color: colors[i % colors.length] || '#fbbf24',
        opacity: 1,
        life: 0,
        maxLife: 0.42 + Math.random() * 0.24,
      })
    }
    particles.value = [...particles.value.slice(-(MAX_PARTICLES - count)), ...batch]
  }

  function resolveCircleCollider(
    drop: ActiveGiftDrop,
    cx: number,
    cy: number,
    colliderRadius: number,
    isHead: boolean,
  ): boolean {
    const dropRadius = drop.size * 0.42
    const dx = drop.x - cx
    const dy = drop.y - cy
    const minDist = colliderRadius + dropRadius
    const distSq = dx * dx + dy * dy
    if (distSq >= minDist * minDist)
      return false

    const dist = Math.max(0.001, Math.sqrt(distSq))
    const nx = dx / dist
    const ny = dy / dist
    const overlap = minDist - dist
    drop.x += nx * (overlap + 1.5)
    drop.y += ny * (overlap + 1.5)

    const relVn = drop.vx * nx + drop.vy * ny
    if (relVn < 0) {
      const impactSpeed = Math.abs(relVn)
      const bounce = -(1 + drop.restitution) * relVn
      drop.vx += bounce * nx + (Math.random() - 0.5) * 75
      drop.vy += bounce * ny
      if (ny < -0.15)
        drop.vy = Math.min(drop.vy, -120 - Math.random() * 80)
      drop.vr = (nx >= 0 ? 1 : -1) * (140 + Math.random() * 160)
      drop.settled = false

      const now = performance.now()
      if (now - lastCollisionMs > 950)
        comboHits.value = 0
      lastCollisionMs = now
      comboHits.value += 1
      totalCollisionHits.value += 1
      drop.hitCount += 1

      const spamScale = 1 + Math.min(0.85, (comboHits.value - 1) * 0.1)
      const momentum = Math.max(130, Math.min(720, impactSpeed)) * drop.mass
      const downImpulse = (momentum * 0.45 + (isHead ? 105 : 75)) * spamScale
      velY = Math.min(820, velY + downImpulse)
      velX += Math.max(-240, Math.min(240, -nx * momentum * 0.16))
      velRot += Math.max(-180, Math.min(180, -nx * (isHead ? 115 : 75)))
      velSquish = Math.min(1.5, velSquish + 0.35 * drop.mass)

      spawnParticles(
        cx + nx * colliderRadius * 0.92,
        cy + ny * colliderRadius * 0.92,
        drop.colors,
        isHead ? 1.05 : 0.85,
      )
      return true
    }
    return false
  }

  function flushPendingQueue(now: number, width: number, height: number) {
    if (!pendingQueue.value.length)
      return
    const fill = computeGiftPileFillRatio(drops.value, width, height)
    if (fill > RESUME_SPAWN_FILL_THRESHOLD)
      return
    const firstProfile = GIFT_PROFILES[pendingQueue.value[0].gift.id] || DEFAULT_PROFILE
    const slots = computeRemainingDropSlots(drops.value, firstProfile.size, width, height)
    if (slots <= 0)
      return

    const releaseCount = Math.min(slots, pendingQueue.value.length, 14)
    const releasing = pendingQueue.value.slice(0, releaseCount)
    pendingQueue.value = pendingQueue.value.slice(releaseCount)
    triggerRef(pendingQueue)

    const spawned: ActiveGiftDrop[] = []
    for (let i = 0; i < releasing.length; i += 1)
      spawned.push(createSingleDrop(releasing[i].gift, i, releasing[i].centerWeighted, width, now))

    drops.value = [...drops.value, ...spawned]
    lastSpawnMs = now
    lastQueueReleaseMs = now
    drainingPile.value = false
  }

  function stepSimulation(now: number) {
    if (!lastFrameMs)
      lastFrameMs = now
    const dt = Math.min(0.036, Math.max(0.008, (now - lastFrameMs) / 1000))
    lastFrameMs = now

    const { width, height } = getStageSize()
    const floorBaseY = Math.max(200, height - FLOOR_DOCK_RESERVE)
    const maxBurialY = Math.min(440, Math.max(180, height * 0.56))

    const pip = isPipMode?.value === true
    const headCx = (pip ? width * 0.16 : width * 0.5) + offsetX.value
    const headCy = (pip ? height * 0.68 : height * 0.36) + offsetY.value
    const headRadius = pip ? 42 : Math.max(46, Math.min(width, height) * 0.12)
    const torsoCx = (pip ? width * 0.16 : width * 0.5) + offsetX.value * 0.72
    const torsoCy = (pip ? height * 0.84 : height * 0.58) + offsetY.value * 0.88
    const torsoRadius = pip ? 52 : Math.max(64, Math.min(width, height) * 0.165)

    // Decide whether the gift heap should start gradually draining out from below.
    const fill = computeGiftPileFillRatio(drops.value, width, height)
    pileFillRatio.value = fill
    isScreenFull.value = fill >= FULL_SCREEN_FILL_THRESHOLD

    if (fill >= 0.52 && !isBuried.value) {
      isBuried.value = true
      buriedSinceMs = now
    }
    else if (fill < 0.22 && isBuried.value) {
      isBuried.value = false
    }

    // When screen reaches full capacity, hold cleanly then begin draining bottom batch so queued drops can fall.
    const fullReadyToDrain = isScreenFull.value
      && buriedSinceMs > 0
      && now - buriedSinceMs >= 2600
      && now - lastQueueReleaseMs >= 1800
    const idleTooLong = drops.value.length > 0 && lastSpawnMs > 0 && now - lastSpawnMs >= PILE_HOLD_IDLE_MS
    const peakHeldLongEnough = isBuried.value
      && buriedSinceMs > 0
      && now - buriedSinceMs >= BURIAL_PEAK_MIN_HOLD_MS
      && now - lastSpawnMs >= 2800
    if ((fullReadyToDrain || idleTooLong || peakHeldLongEnough) && !drainingPile.value)
      drainingPile.value = true

    if (drainingPile.value && drops.value.length > 0 && now - lastDrainTickMs >= DRAIN_INTERVAL_MS) {
      lastDrainTickMs = now
      // Drain oldest bottom drops first so the upper stack visibly settles down before queued gifts resume.
      const drainCount = pendingQueue.value.length > 0 || drops.value.length > 65 ? 5 : 2
      let marked = 0
      for (const drop of drops.value) {
        if (!drop.draining) {
          drop.draining = true
          drop.settled = false
          drop.vy = Math.max(drop.vy, 210)
          marked += 1
          if (marked >= drainCount)
            break
        }
      }
      // Wake remaining stacked drops whenever a bottom batch exits so the pile collapses smoothly downward.
      for (const drop of drops.value) {
        if (!drop.draining)
          drop.settled = false
      }
    }

    // If enough bottom gifts have drained away and queued gifts are waiting, release next wave from the top!
    if (pendingQueue.value.length > 0 && fill <= RESUME_SPAWN_FILL_THRESHOLD)
      flushPendingQueue(now, width, height)

    // 1. Integrate gravity & Live2D collisions; keep settled resting drops locked without frame-to-frame quiver.
    for (const drop of drops.value) {
      const r = drop.size * 0.42
      if (!drop.settled || drop.draining) {
        drop.vy += GRAVITY * dt
        drop.vx *= 0.985
        drop.x += drop.vx * dt
        drop.y += drop.vy * dt
        drop.rotation += drop.vr * dt
      }
      else {
        drop.vx = 0
        drop.vy = 0
        drop.vr = 0
      }

      if (!drop.draining && !drop.settled && drop.hitCount < 2 && drop.y < floorBaseY - r * 1.4) {
        const hitHead = resolveCircleCollider(drop, headCx, headCy, headRadius, true)
        if (!hitHead)
          resolveCircleCollider(drop, torsoCx, torsoCy, torsoRadius, false)
      }

      if (drop.x < r + 8) {
        drop.x = r + 8
        drop.vx = Math.abs(drop.vx) * 0.3
        drop.vr *= -0.45
      }
      else if (drop.x > width - r - 8) {
        drop.x = width - r - 8
        drop.vx = -Math.abs(drop.vx) * 0.3
        drop.vr *= -0.45
      }

      if (!drop.draining) {
        const maxY = floorBaseY - r
        if (drop.y >= maxY) {
          drop.y = maxY
          if (Math.abs(drop.vy) > 130)
            drop.vy = -drop.vy * 0.16
          else
            drop.vy = 0
          drop.vx *= 0.72
          drop.vr *= 0.55
        }
      }
      else {
        drop.opacity = Math.max(0, drop.opacity - dt * 2.1)
      }
    }

    // 2. Stack gifts calmly with sleep-biased XPBD passes.
    const preSolveY = drops.value.map(d => d.y)
    solveDropPairCollisions(drops.value)

    // 3. Re-clamp walls/floor after pairwise solve & detect true resting equilibrium.
    const nextDrops: ActiveGiftDrop[] = []
    for (let i = 0; i < drops.value.length; i += 1) {
      const drop = drops.value[i]
      const r = drop.size * 0.42
      if (drop.x < r + 8)
        drop.x = r + 8
      else if (drop.x > width - r - 8)
        drop.x = width - r - 8

      if (!drop.draining) {
        if (drop.y > floorBaseY - r) {
          drop.y = floorBaseY - r
          if (drop.vy > 0)
            drop.vy = 0
        }
        const dyMove = Math.abs(drop.y - (preSolveY[i] ?? drop.y))
        const speedSq = drop.vx * drop.vx + drop.vy * drop.vy
        const supportedAtFloor = drop.y >= floorBaseY - r - 1.5
        const supportedByStack = dyMove > 0.01 && Math.abs(drop.vy) < 42
        if (drop.settled) {
          // Keep settled drops locked in place unless significantly displaced.
          drop.vx = 0
          drop.vy = 0
          drop.vr = 0
          if (dyMove > 5)
            drop.settled = false
        }
        else if (speedSq < 1800 && (supportedAtFloor || supportedByStack)) {
          drop.vx *= 0.45
          drop.vr *= 0.4
          if (speedSq < 450) {
            drop.vx = 0
            drop.vy = 0
            drop.vr = 0
            drop.settled = true
          }
        }
        nextDrops.push(drop)
      }
      else if (drop.y < height + 120 && drop.opacity > 0.03) {
        nextDrops.push(drop)
      }
    }
    drops.value = nextDrops
    triggerRef(drops)
    if (drops.value.length === 0)
      drainingPile.value = false

    // 4. Particles
    const nextParticles: CollisionSparkParticle[] = []
    for (const p of particles.value) {
      p.life += dt
      if (p.life >= p.maxLife)
        continue
      p.vy += 420 * dt
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.opacity = Math.max(0, 1 - p.life / p.maxLife)
      nextParticles.push(p)
    }
    particles.value = nextParticles
    triggerRef(particles)

    // 5. Weighted spring equilibrium: piled gift weight pushes Live2D downward underneath the heap,
    // then springs her smoothly back up once gifts drain or get cleared.
    const targetRestY = fill > 0.06
      ? Math.pow(Math.min(1, fill / 0.85), 0.9) * maxBurialY
      : 0
    const targetRestSquish = Math.min(0.16, fill * 0.16)

    const accY = -SPRING_K_Y * (offsetY.value - targetRestY) - DAMPING_Y * velY
    velY += accY * dt
    offsetY.value = Math.max(-24, Math.min(maxBurialY + 32, offsetY.value + velY * dt))

    const accX = -SPRING_K_X * offsetX.value - DAMPING_X * velX
    velX += accX * dt
    offsetX.value = Math.max(-44, Math.min(44, offsetX.value + velX * dt))

    const accRot = -SPRING_K_ROT * tiltDeg.value - DAMPING_ROT * velRot
    velRot += accRot * dt
    tiltDeg.value = Math.max(-13, Math.min(13, tiltDeg.value + velRot * dt))

    const accSquish = -SPRING_K_SQUISH * (squishAmount.value - targetRestSquish) - DAMPING_SQUISH * velSquish
    velSquish += accSquish * dt
    squishAmount.value = Math.max(-0.04, Math.min(0.24, squishAmount.value + velSquish * dt))

    const settled = (
      drops.value.length === 0
      && pendingQueue.value.length === 0
      && particles.value.length === 0
      && Math.abs(offsetY.value) < 0.25
      && Math.abs(velY) < 1
      && Math.abs(offsetX.value) < 0.25
      && Math.abs(tiltDeg.value) < 0.1
      && Math.abs(squishAmount.value) < 0.004
    )

    if (settled) {
      offsetX.value = 0
      offsetY.value = 0
      tiltDeg.value = 0
      squishAmount.value = 0
      pileFillRatio.value = 0
      isScreenFull.value = false
      isBuried.value = false
      drainingPile.value = false
      velX = 0
      velY = 0
      velRot = 0
      velSquish = 0
      rafId = null
      lastFrameMs = 0
      return
    }

    rafId = requestAnimationFrame(stepSimulation)
  }

  function ensureRunning() {
    if (rafId !== null)
      return
    lastFrameMs = performance.now()
    rafId = requestAnimationFrame(stepSimulation)
  }

  function spawnGiftDrops(gift: GiftDefinition, countOverride?: number) {
    const profile = GIFT_PROFILES[gift.id] || DEFAULT_PROFILE
    const requested = Math.max(1, Math.min(40, countOverride ?? profile.dropCount))
    const { width, height } = getStageSize()
    const now = performance.now()

    const currentFill = computeGiftPileFillRatio(drops.value, width, height)
    const slots = computeRemainingDropSlots(drops.value, profile.size, width, height)
    const spawnNow = Math.min(requested, slots)
    const overflowCount = requested - spawnNow

    if (spawnNow > 0) {
      lastSpawnMs = now
      // Only cancel idle drain while the screen is still below full capacity.
      if (currentFill < FULL_SCREEN_FILL_THRESHOLD)
        drainingPile.value = false

      const created: ActiveGiftDrop[] = []
      for (let i = 0; i < spawnNow; i += 1)
        created.push(createSingleDrop(gift, i, i % 3 === 0, width, now))

      drops.value = [...drops.value, ...created]
      triggerRef(drops)
    }

    if (overflowCount > 0) {
      const room = Math.max(0, MAX_QUEUED_DROPS - pendingQueue.value.length)
      const queueBatch: PendingGiftQueueItem[] = []
      for (let i = 0; i < Math.min(overflowCount, room); i += 1) {
        queueBatch.push({
          gift,
          centerWeighted: (spawnNow + i) % 3 === 0,
        })
      }
      if (queueBatch.length > 0) {
        pendingQueue.value = [...pendingQueue.value, ...queueBatch]
        triggerRef(pendingQueue)
      }
      // Refresh fill status immediately so UI knows screen capacity is saturated & queued.
      pileFillRatio.value = Math.max(currentFill, computeGiftPileFillRatio(drops.value, width, height))
      isScreenFull.value = pileFillRatio.value >= FULL_SCREEN_FILL_THRESHOLD
      if (isScreenFull.value && buriedSinceMs === 0)
        buriedSinceMs = now
    }

    ensureRunning()
  }

  /** Erupt and scatter the gift pile off Live2D so she pops back up dramatically. */
  function eruptionClear() {
    pendingQueue.value = []
    triggerRef(pendingQueue)
    isScreenFull.value = false
    if (!drops.value.length)
      return
    const { width, height } = getStageSize()
    const cx = width * 0.5
    const cy = height * 0.65
    drainingPile.value = true
    isBuried.value = false
    velY = -360
    velSquish = -0.5
    for (const drop of drops.value) {
      const dx = drop.x - cx
      const dy = drop.y - cy
      drop.draining = true
      drop.settled = false
      drop.vx = (dx >= 0 ? 1 : -1) * (160 + Math.random() * 280)
      drop.vy = -420 - Math.random() * 340 + dy * 0.3
      drop.vr = (Math.random() - 0.5) * 520
    }
    spawnParticles(cx, cy - 60, ['#ff63ab', '#fbbf24', '#38bdf8', '#ffffff'], 1.45)
    ensureRunning()
  }

  function clearDrops() {
    drops.value = []
    pendingQueue.value = []
    particles.value = []
    comboHits.value = 0
    pileFillRatio.value = 0
    isScreenFull.value = false
    isBuried.value = false
    drainingPile.value = false
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    offsetX.value = 0
    offsetY.value = 0
    tiltDeg.value = 0
    squishAmount.value = 0
    velX = 0
    velY = 0
    velRot = 0
    velSquish = 0
  }

  const modelTransformStyle = computed<CSSProperties>(() => {
    const scaleY = 1 - squishAmount.value * 0.68
    const scaleX = 1 + squishAmount.value * 0.48
    return {
      transform: `translate3d(${offsetX.value.toFixed(2)}px, ${offsetY.value.toFixed(2)}px, 0) rotate(${tiltDeg.value.toFixed(2)}deg) scale(${scaleX.toFixed(3)}, ${scaleY.toFixed(3)})`,
      transformOrigin: '50% 88%',
      willChange: 'transform',
    }
  })

  const headBubbleOffsetStyle = computed<CSSProperties>(() => {
    const clampedY = Math.min(220, offsetY.value * 0.65)
    return {
      transform: `translate3d(${(offsetX.value * 0.8).toFixed(2)}px, ${clampedY.toFixed(2)}px, 0)`,
      willChange: 'transform',
    }
  })

  onScopeDispose(() => {
    clearDrops()
  })

  return {
    drops,
    particles,
    queuedGiftCount,
    isScreenFull,
    offsetX,
    offsetY,
    tiltDeg,
    squishAmount,
    totalCollisionHits,
    comboHits,
    pileFillRatio,
    isBuried,
    drainingPile,
    modelTransformStyle,
    headBubbleOffsetStyle,
    spawnGiftDrops,
    eruptionClear,
    clearDrops,
  }
}
