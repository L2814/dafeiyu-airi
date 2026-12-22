<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import chibiUrl from '../assets/room/pet-chibi.png'
import wholeUrl from '../assets/room/room-whole.png'

const emit = defineEmits<{ (e: 'enter', id: string): void }>()

// ---- living whole-home world ----
// The base layer is the REAL whole-house isometric composite (room-whole.png =
// whole-house-v1): one continuous navy floor, cream shared walls, real doors and a
// raised foundation, in the original whale-room art style. On top of that artwork we
// layer the living world: the chibi walks room-to-room through doors, unoccupied
// rooms dim, and the viewer can pause / speed / send her / toggle lights.
// All logic runs in composite pixel coordinates (1200x896) and is mapped to the
// canvas by a single contain-fit transform.

const CW = 1200
const CH = 896

// Whole-house isometric cutaway (whole-house-v1): one continuous navy floor, cream
// shared walls, real doors, raised foundation. The nine wireframe zones are realised
// as seven navigable rooms (entry+hall merged into `hall`, utility folded into bath).
// Each zone's floor is an isometric parallelogram in composite px; anchors sit on open
// floor in front of the furniture so she never stamps on top of it.
type Pt = [number, number]
interface Room { id: string, name: string, poly: Pt[] }
interface Door { id: string, a: string, b: string, x: number, y: number, open: number }

const POLY: Record<string, Pt[]> = {
  bedroom: [[770, 300], [1130, 480], [900, 610], [640, 430]],
  bathroom: [[210, 320], [360, 400], [230, 540], [60, 440]],
  hall: [[430, 300], [640, 410], [480, 540], [300, 420]],
  living: [[300, 450], [600, 600], [400, 770], [130, 610]],
  dining: [[560, 580], [760, 680], [600, 830], [430, 720]],
  kitchen: [[700, 410], [920, 520], [760, 660], [600, 540]],
  balcony: [[900, 560], [1160, 690], [900, 840], [760, 700]],
}
const ANCHOR: Record<string, { x: number, y: number }> = {
  bedroom: { x: 800, y: 540 },
  bathroom: { x: 280, y: 510 },
  hall: { x: 470, y: 450 },
  living: { x: 430, y: 640 },
  dining: { x: 660, y: 770 },
  kitchen: { x: 820, y: 610 },
  balcony: { x: 980, y: 720 },
}

const ROOMS: Room[] = [
  { id: 'bedroom', name: '卧室', poly: POLY.bedroom },
  { id: 'bathroom', name: '卫浴', poly: POLY.bathroom },
  { id: 'hall', name: '门厅', poly: POLY.hall },
  { id: 'living', name: '客厅', poly: POLY.living },
  { id: 'dining', name: '餐区', poly: POLY.dining },
  { id: 'kitchen', name: '厨房', poly: POLY.kitchen },
  { id: 'balcony', name: '阳台', poly: POLY.balcony },
]
const roomById = Object.fromEntries(ROOMS.map(r => [r.id, r]))

function anchor(id: string) { return ANCHOR[id] }

// doorways in the shared partition walls / open-plan thresholds
const DOORS: Door[] = [
  { id: 'd-bath-hall', a: 'bathroom', b: 'hall', x: 340, y: 440, open: 0 },
  { id: 'd-hall-bed', a: 'hall', b: 'bedroom', x: 690, y: 430, open: 0 },
  { id: 'd-hall-liv', a: 'hall', b: 'living', x: 420, y: 510, open: 0 },
  { id: 'd-liv-din', a: 'living', b: 'dining', x: 520, y: 670, open: 0 },
  { id: 'd-din-kit', a: 'dining', b: 'kitchen', x: 680, y: 650, open: 0 },
  { id: 'd-kit-bed', a: 'kitchen', b: 'bedroom', x: 820, y: 540, open: 0 },
  { id: 'd-kit-bal', a: 'kitchen', b: 'balcony', x: 870, y: 620, open: 0 },
  { id: 'd-din-bal', a: 'dining', b: 'balcony', x: 760, y: 730, open: 0 },
]

function inPoly(x: number, y: number, poly: Pt[]) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

// ---- contain-fit transform ----
const canvasRef = ref<HTMLCanvasElement | null>(null)
const wrapRef = ref<HTMLDivElement | null>(null)
let ctx: CanvasRenderingContext2D | null = null
let raf = 0
let cw = 0, ch = 0, dpr = 1
let scale = 1, ox = 0, oy = 0
function fit() {
  const el = wrapRef.value, cv = canvasRef.value
  if (!el || !cv) return
  dpr = Math.min(window.devicePixelRatio || 1, 2)
  cw = el.clientWidth; ch = el.clientHeight
  cv.width = cw * dpr; cv.height = ch * dpr
  cv.style.width = `${cw}px`; cv.style.height = `${ch}px`
  // Fill the card edge-to-edge: the old 96px bottom reserve was for a controls bar that no longer
  // exists, and the contain-fit letterbox left the house floating small in a sea of background.
  // Cover-fit (max, not min) crops a little of the composite's outer margin so the house reads full.
  const base = Math.max(cw / CW, ch / CH)
  scale = base * zoom.value
  ox = (cw - CW * scale) / 2
  oy = (ch - CH * scale) / 2
}
function P(x: number, y: number): [number, number] { return [ox + x * scale, oy + y * scale] }

// ---- character + navigation ----
const chibi = new Image(); chibi.src = chibiUrl
const whole = new Image(); whole.src = wholeUrl

const start = anchor('living')
const char = ref({ x: start.x, y: start.y, room: 'living', moving: false, facing: 1, bob: 0 })
let path: { x: number, y: number, door?: Door }[] = []
let pathIdx = 0
let doorPause = 0
const SPEED = 170 // composite px / sec

// ---- viewer controls ----
const paused = ref(false)
const speed = ref(1)
const zoom = ref(1)
const charScale = ref(1)
const showDoors = ref(true)
const currentRoom = computed(() => char.value.room)
function togglePause() { paused.value = !paused.value }
function sendTo(id: string) { paused.value = false; goTo(id) }
function randomize() {
  const ids = ROOMS.map(r => r.id).filter(id => id !== char.value.room)
  sendTo(ids[Math.floor(Math.random() * ids.length)])
}
function resetAll() {
  speed.value = 1; zoom.value = 1; charScale.value = 1
  showDoors.value = true; paused.value = false
  fit()
}
function exportPng() {
  const cv = canvasRef.value
  if (!cv) return
  const a = document.createElement('a')
  a.download = 'airi-dollhouse.png'
  a.href = cv.toDataURL('image/png')
  a.click()
}
watch(zoom, () => fit())

function doorsOf(id: string) { return DOORS.filter(d => d.a === id || d.b === id) }
function otherRoom(d: Door, id: string) { return d.a === id ? d.b : d.a }
function findPath(from: string, to: string) {
  if (from === to) return []
  const prev: Record<string, { room: string, door: Door } | null> = { [from]: null }
  const q = [from]
  while (q.length) {
    const cur = q.shift()!
    if (cur === to) break
    for (const d of doorsOf(cur)) {
      const nb = otherRoom(d, cur)
      if (!(nb in prev)) { prev[nb] = { room: cur, door: d }; q.push(nb) }
    }
  }
  if (!(to in prev)) return []
  const chain: { room: string, door: Door }[] = []
  let cur = to
  while (prev[cur]) { chain.unshift({ room: cur, door: prev[cur]!.door }); cur = prev[cur]!.room }
  const pts: { x: number, y: number, door?: Door }[] = []
  for (const s of chain) {
    pts.push({ x: s.door.x, y: s.door.y, door: s.door })
    const c = anchor(s.room)
    pts.push({ x: c.x, y: c.y })
  }
  return pts
}
function goTo(roomId: string) {
  const p = findPath(char.value.room, roomId)
  if (!p.length) return
  path = p; pathIdx = 0; char.value.moving = true
}
let wanderTimer = 0
function pickWander() {
  const ids = ROOMS.map(r => r.id).filter(id => id !== char.value.room)
  goTo(ids[Math.floor(Math.random() * ids.length)])
}

// ---- drawing ----
function drawDoor(d: Door) {
  if (!ctx || !showDoors.value || !(scale > 0)) return
  // open-plan isometric: doorways are gaps in the low partition walls. Mark each
  // with a soft floor threshold that glows as she steps through.
  const [sx, sy] = P(d.x, d.y)
  const rw = Math.max(0.1, 34 * scale), rh = Math.max(0.1, 15 * scale)
  ctx.save()
  ctx.globalAlpha = 0.5 + d.open * 0.5
  ctx.fillStyle = d.open > 0.05 ? '#ffe9b8' : '#e8dcc0'
  ctx.beginPath(); ctx.ellipse(sx, sy, rw, rh, 0, 0, Math.PI * 2); ctx.fill()
  if (d.open > 0.05) {
    ctx.globalAlpha = d.open * 0.5
    ctx.fillStyle = '#fff6da'
    ctx.beginPath(); ctx.ellipse(sx, sy, rw * 1.5, rh * 1.5, 0, 0, Math.PI * 2); ctx.fill()
  }
  ctx.restore()
}
function drawChar() {
  if (!ctx || !chibi.complete || !(scale > 0)) return
  const c = char.value
  const [sx, sy] = P(c.x, c.y)
  const hpx = 112 * scale * charScale.value
  const wpx = hpx * (366 / 467)
  const bob = c.moving ? c.bob * scale : 0
  ctx.save()
  ctx.fillStyle = 'rgba(0,0,0,0.18)'
  ctx.beginPath(); ctx.ellipse(sx, sy, wpx * 0.34, wpx * 0.13, 0, 0, Math.PI * 2); ctx.fill()
  ctx.restore()
  ctx.save()
  ctx.translate(sx, sy - bob)
  ctx.scale(c.facing, 1)
  ctx.drawImage(chibi, -wpx / 2, -hpx, wpx, hpx)
  ctx.restore()
}

// ---- main loop ----
let last = 0

function step(ts: number) {
  const dt = Math.min(0.05, (ts - last) / 1000 || 0)
  last = ts
  const c = char.value
  if (c.moving && path.length && !paused.value) {
    if (doorPause > 0) doorPause -= dt
    else {
      const tgt = path[pathIdx]
      const dx = tgt.x - c.x, dy = tgt.y - c.y
      const dist = Math.hypot(dx, dy)
      const stepLen = SPEED * speed.value * dt
      if (tgt.door) tgt.door.open = Math.max(0, Math.min(1, 1 - dist / 90))
      if (dist <= stepLen) {
        c.x = tgt.x; c.y = tgt.y
        if (tgt.door) { doorPause = 0.28; tgt.door.open = 1 }
        pathIdx++
        if (pathIdx >= path.length) {
          c.moving = false
          c.room = nearestRoom(c.x, c.y)
          path = []; pathIdx = 0
          for (const d of DOORS) d.open = 0
          wanderTimer = 4 + Math.random() * 4
        }
      }
      else {
        c.x += (dx / dist) * stepLen
        c.y += (dy / dist) * stepLen
        if (Math.abs(dx) > 0.5) c.facing = dx > 0 ? 1 : -1
        c.bob = Math.abs(Math.sin(ts / 110)) * 6
      }
    }
  }
  else {
    c.bob = 0
    if (!paused.value) { wanderTimer -= dt; if (wanderTimer <= 0) pickWander() }
  }
  c.room = nearestRoom(c.x, c.y)
  render()
  raf = requestAnimationFrame(step)
}
function nearestRoom(x: number, y: number) {
  for (const r of ROOMS) if (inPoly(x, y, r.poly)) return r.id
  return char.value.room
}

function render() {
  if (!ctx) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, cw, ch)
  ctx.fillStyle = '#eceae6'; ctx.fillRect(0, 0, cw, ch)
  // the beautiful composite of the real room renders
  if (whole.complete) ctx.drawImage(whole, ox, oy, CW * scale, CH * scale)
  // doors sit in the shared walls; character walks over them
  for (const d of DOORS) drawDoor(d)
  drawChar()
}

let ro: ResizeObserver | null = null
function onCanvasClick(ev: MouseEvent) {
  const cv = canvasRef.value
  if (!cv) return
  const rect = cv.getBoundingClientRect()
  const cx = (ev.clientX - rect.left - ox) / scale
  const cy = (ev.clientY - rect.top - oy) / scale
  for (const r of ROOMS) if (inPoly(cx, cy, r.poly)) { emit('enter', r.id); return }
}
onMounted(() => {
  ctx = canvasRef.value?.getContext('2d') || null
  fit()
  ro = new ResizeObserver(() => fit())
  if (wrapRef.value) ro.observe(wrapRef.value)
  canvasRef.value?.addEventListener('click', onCanvasClick)
  wanderTimer = 2
  raf = requestAnimationFrame(step)
})
onBeforeUnmount(() => {
  cancelAnimationFrame(raf); ro?.disconnect()
  canvasRef.value?.removeEventListener('click', onCanvasClick)
})

defineExpose({ goTo, char })
</script>

<template>
  <div ref="wrapRef" class="dollhouse-world">
    <canvas ref="canvasRef" />
  </div>
</template>

<style scoped>
.dollhouse-world { position: absolute; inset: 0; }
.dollhouse-world canvas { display: block; }
.world-controls {
  position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%);
  display: flex; flex-direction: column; gap: 6px;
  padding: 8px 12px; border-radius: 16px;
  background: rgba(247, 243, 234, 0.94);
  border: 1px solid rgba(58, 110, 165, 0.18);
  box-shadow: 0 6px 22px rgba(30, 40, 60, 0.16);
  backdrop-filter: blur(6px);
  font-family: inherit; color: #2a2f3a;
  max-width: calc(100% - 24px);
}
.wc-row { display: flex; align-items: center; gap: 8px; justify-content: center; flex-wrap: wrap; }
.wc-slider { display: inline-flex; align-items: center; gap: 5px; color: #3a6ea5; font-size: 11px; }
.wc-slider span { color: #6b7280; }
.wc-slider b { font-size: 10px; color: #6b7280; min-width: 26px; font-variant-numeric: tabular-nums; font-weight: 600; }
.wc-slider input[type="range"] {
  -webkit-appearance: none; appearance: none; width: 62px; height: 4px;
  border-radius: 3px; background: rgba(58, 110, 165, 0.25); outline: none; cursor: pointer;
}
.wc-slider input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none; width: 12px; height: 12px;
  border-radius: 50%; background: #3a6ea5; border: 2px solid #f7f3ea;
  box-shadow: 0 1px 3px rgba(0,0,0,0.25);
}
.wc-btn.off { color: #9aa0ab; }
.wc-btn {
  display: inline-flex; align-items: center; gap: 5px;
  border: none; cursor: pointer; border-radius: 10px;
  background: transparent; color: #3a6ea5; padding: 5px 7px;
  font-size: 12px; transition: background 0.15s;
}
.wc-btn:hover { background: rgba(58, 110, 165, 0.12); }
.wc-play { color: #fff; background: #3a6ea5; }
.wc-play:hover { background: #2f5d8c; }
.wc-lights.off { color: #9aa0ab; }
.wc-rooms { display: flex; gap: 4px; }
.wc-room {
  border: 1px solid rgba(58, 110, 165, 0.22); cursor: pointer;
  background: rgba(255, 255, 255, 0.6); color: #4a5568;
  border-radius: 9px; padding: 4px 9px; font-size: 12px;
  transition: all 0.15s; white-space: nowrap;
}
.wc-room:hover { background: rgba(58, 110, 165, 0.12); color: #2f5d8c; }
.wc-room.active { background: #3a6ea5; border-color: #3a6ea5; color: #fff; font-weight: 600; }
</style>
