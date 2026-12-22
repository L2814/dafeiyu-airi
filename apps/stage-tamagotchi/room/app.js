import './panels/home-room-3d.source.js'

const STORAGE_KEY = 'airi.voxelRoom.prefs.v4'
const LEGACY_STORAGE_KEY = 'airi.voxelRoom.prefs.v3'

const OUTFIT_PRESETS = [
  {
    id: 'mv-knit',
    name: '三视图 AI 还原 · 像素体素版',
    note: '奶油麻花帽 · 鲸鱼毛衣 · 3.5万微体素',
    appearance: { variant: 'mv-knit', skin: '#ffebe2', hair: '#2956c2', top: '#faf4ee', bottom: '#23345e', hair_style: 'long', accessory: 'none', height: 1.0 },
  },
  {
    id: 'live2d-classic',
    name: 'Live2D 经典大肥鱼女仆',
    note: '高精度体素 · DS发卡 · 蓝宝胸针',
    appearance: { variant: 'live2d-classic', skin: '#ffebe2', hair: '#2956c2', top: '#1b3066', bottom: '#121e42', hair_style: 'long', accessory: 'none', height: 1.0 },
  },
  {
    id: 'live2d-riceball',
    name: 'Live2D 铁盆干饭版',
    note: '经典头顶银盆白米饭荷包蛋',
    appearance: { variant: 'live2d-riceball', skin: '#ffebe2', hair: '#2956c2', top: '#1b3066', bottom: '#121e42', hair_style: 'long', accessory: 'rice-bowl', height: 0.96 },
  },
  {
    id: 'live2d-cyber',
    name: 'Live2D 全息护目镜 R1',
    note: '青蓝全息目镜 · 女仆大肥鱼',
    appearance: { variant: 'live2d-cyber', skin: '#ffebe2', hair: '#2956c2', top: '#1b3066', bottom: '#121e42', hair_style: 'long', accessory: 'visor', height: 1.0 },
  },
]

const HOUSE_STYLE_LIST = [
  { id: 'classic', name: '原木小屋', note: '木地板 · 绿墙裙' },
  { id: 'washitsu', name: '日式和室', note: '榻榻米 · 木格窗' },
  { id: 'loft', name: '红砖阁楼', note: '红砖墙 · 钢框架' },
  { id: 'french', name: '法式奶油', note: '线板墙 · 拼花地' },
  { id: 'coastal', name: '海边白屋', note: '蓝白砖 · 百叶窗' },
  { id: 'cabin', name: '林间木屋', note: '横木墙 · 宽木板' },
]

const STATION_HINTS = {
  overview: ['小屋全景', '左键拖动旋转视角，滚轮缩放，右键无干扰'],
  desk: ['窗边书桌', '她处理 QQ 对话与查资料时会坐回这张桌子'],
  shelf: ['故事书架', '陈列着近期的聊天话题与长期记忆片段'],
  wardrobe: ['衣柜 · 房间陈设', '点开「小人装扮 / 小屋装修」即可换装与换风格'],
  bed: ['床与床头柜', '深夜休息时间打开自动灯光，会有暖灯伴眠'],
  radio: ['见闻电台', '播报星露谷农场/矿洞状态与本地守护进展'],
  garden: ['慢慢成长', '窗外庭院随天气晴雨雪变化'],
  calendar: ['生活挂历', '记录今天与主人互动的时间线'],
  album: ['相框与照片', '留着陪伴日常里的小小剪影'],
}

function loadPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return JSON.parse(raw)
    const legacy = localStorage.getItem(LEGACY_STORAGE_KEY)
    if (legacy) {
      const parsed = JSON.parse(legacy)
      return {
        houseStyle: parsed.houseStyle,
        lightPref: parsed.lightPref,
        weather: parsed.weather,
        layout: parsed.layout,
        workForced: parsed.workForced,
      }
    }
    return null
  }
  catch {
    return null
  }
}

function savePrefs(prefs) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
  }
  catch {}
}

function inferAutoLight() {
  const h = new Date().getHours()
  if (h >= 20 || h < 5) return 'night'
  if (h >= 5 && h < 8) return 'dawn'
  if (h >= 17 && h < 20) return 'dusk'
  return 'day'
}

const saved = loadPrefs() || {}
const state = {
  presetId: saved.presetId || 'mv-knit',
  appearance: saved.appearance || { ...OUTFIT_PRESETS[0].appearance },
  houseStyle: saved.houseStyle || 'classic',
  lightPref: saved.lightPref || 'auto',
  weather: saved.weather || 'clear',
  layout: saved.layout || null,
  workForced: saved.workForced === true,
  editing: false,
  drawerOpen: false,
  activeTab: 'status',
  latestSnapshot: null,
}

const stageEl = document.getElementById('room-stage')
const speechEl = document.getElementById('speech-bubble')
const speechTextEl = document.getElementById('speech-text')
const phaseBadgeEl = document.getElementById('resident-phase-badge')
const liveDotEl = document.getElementById('live-dot')
const liveSublineEl = document.getElementById('live-subline')
const sideDrawerEl = document.getElementById('side-drawer')
const drawerTitleEl = document.getElementById('drawer-title')
const drawerSubtitleEl = document.getElementById('drawer-subtitle')
const btnWorkMode = document.getElementById('btn-work-mode')
const btnEditLayout = document.getElementById('btn-edit-layout')
const btnUndoLayout = document.getElementById('btn-undo-layout')
const btnResetLayout = document.getElementById('btn-reset-layout')

let speechTimer = null
function showSpeech(text, durationMs = 4500) {
  if (!text) return
  speechTextEl.textContent = text
  speechEl.hidden = false
  if (speechTimer) clearTimeout(speechTimer)
  speechTimer = setTimeout(() => {
    speechEl.hidden = true
  }, durationMs)
}

function persist() {
  savePrefs({
    presetId: state.presetId,
    appearance: state.appearance,
    houseStyle: state.houseStyle,
    lightPref: state.lightPref,
    weather: state.weather,
    layout: controller ? controller.getLayout() : state.layout,
    workForced: state.workForced,
  })
}

let controller = null
const api = window.PrivateCompanionHomeRoom3D

function showResidentGreeting() {
  const snap = state.latestSnapshot
  const customGreeting = snap?.pose === 'out' && snap?.game?.where
    ? `我刚在星露谷「${snap.game.where}」忙着${snap.game.action || '探索'}呢，你来看我啦～`
    : (state.workForced || snap?.companion?.work)
        ? '我正坐在书桌前翻最近的 QQ 消息和笔记呢，有什么事直接叫我呀！'
        : '欢迎回来！在 3D 小屋里可以拖动旋转看角落，或者点下面的按钮让我换身衣服~'
  showSpeech(customGreeting, 5000)
}

if (!api || typeof api.mount !== 'function') {
  liveSublineEl.textContent = '3D 小屋引擎加载失败（PrivateCompanionHomeRoom3D 未就绪）'
}
else {
  const initialLight = state.lightPref === 'auto' ? inferAutoLight() : state.lightPref
  try {
    controller = api.mount(stageEl, {
      light: initialLight,
      layout: state.layout || undefined,
      onSelect(stationId) {
        const info = STATION_HINTS[stationId]
        if (info) {
          drawerTitleEl.textContent = info[0]
          drawerSubtitleEl.textContent = info[1]
        }
        highlightDock(stationId)
        if (stationId === 'wardrobe') {
          openDrawer('wardrobe')
        }
        else if (['desk', 'radio', 'shelf', 'calendar', 'bed', 'garden'].includes(stationId)) {
          openDrawer('status')
        }
      },
      onResidentSelect() {
        showResidentGreeting()
      },
      onResidentChange(residentState) {
        if (!residentState) return
        if (residentState.phase === 'seated') phaseBadgeEl.textContent = '书桌忙碌中'
        else if (residentState.phase === 'walking') phaseBadgeEl.textContent = '屋内散步中'
        else phaseBadgeEl.textContent = '小屋小憩中'
      },
      onDoorChange(open) {
        const btn = document.querySelector('[data-action="door"]')
        if (btn) btn.classList.toggle('is-active', Boolean(open))
      },
      onTourChange(running) {
        const btn = document.querySelector('[data-action="tour"]')
        if (btn) btn.classList.toggle('is-active', Boolean(running))
      },
      onError(err) {
        liveSublineEl.textContent = `渲染异常: ${String(err)}`
      },
    })

    controller.setActive(true)
    if (state.houseStyle !== 'classic') {
      controller.updateHouseStyle(state.houseStyle)
    }
    if (state.weather && state.weather !== 'clear') {
      controller.setAtmosphere({ condition: state.weather })
    }
    applyResident()
  }
  catch (err) {
    liveSublineEl.textContent = `WebGL 初始化失败: ${err instanceof Error ? err.message : String(err)}`
  }
}

function applyResident() {
  if (!controller) return
  const snap = state.latestSnapshot
  const shouldWork = state.workForced || Boolean(snap?.companion?.work)
  controller.setResident({
    appearance: state.appearance,
    presentation: { mode: 'voxel' },
    work: shouldWork ? { title: snap?.companion?.workTitle || '整理近况笔记', ref: 'airi:work' } : null,
  })
  btnWorkMode.classList.toggle('is-active', state.workForced)
  btnWorkMode.textContent = state.workForced ? '🚶 自由散步' : '🪑 去书桌'
}

function applyLight() {
  if (!controller) return
  const next = state.lightPref === 'auto' ? inferAutoLight() : state.lightPref
  controller.setLight(next)
  document.querySelectorAll('[data-light]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.light === state.lightPref)
  })
}

function applyWeather(cond) {
  state.weather = cond || 'clear'
  controller?.setAtmosphere({ condition: state.weather })
  document.querySelectorAll('[data-weather]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.weather === state.weather)
  })
  persist()
}

function highlightDock(focusId) {
  document.querySelectorAll('.dock-btn[data-focus]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.focus === focusId)
  })
}

function openDrawer(tab) {
  state.drawerOpen = true
  sideDrawerEl.hidden = false
  document.getElementById('btn-drawer-toggle').classList.add('is-active')
  if (tab) setDrawerTab(tab)
}

function closeDrawer() {
  state.drawerOpen = false
  sideDrawerEl.hidden = true
  document.getElementById('btn-drawer-toggle').classList.remove('is-active')
}

function setDrawerTab(tab) {
  state.activeTab = tab
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.tab === tab)
  })
  document.querySelectorAll('.drawer-body').forEach((sec) => {
    sec.hidden = sec.dataset.panel !== tab
  })
}

function renderWardrobeControls() {
  const presetGrid = document.getElementById('outfit-presets')
  presetGrid.replaceChildren()
  for (const preset of OUTFIT_PRESETS) {
    const btn = document.createElement('button')
    btn.className = `preset-card${state.presetId === preset.id ? ' is-active' : ''}`
    const nameEl = document.createElement('span')
    nameEl.className = 'preset-name'
    nameEl.textContent = preset.name
    const noteEl = document.createElement('span')
    noteEl.className = 'preset-note'
    noteEl.textContent = preset.note
    btn.append(nameEl, noteEl)
    btn.addEventListener('click', () => {
      state.presetId = preset.id
      state.appearance = { ...preset.appearance }
      applyResident()
      renderWardrobeControls()
      persist()
      showSpeech(`换上了「${preset.name}」，怎么样好看吗？`, 3200)
    })
    presetGrid.appendChild(btn)
  }

  document.querySelectorAll('[data-hair]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.dataset.hair === state.appearance.hair_style)
  })
  const glassesBtn = document.querySelector('[data-glasses]')
  if (glassesBtn) {
    glassesBtn.classList.toggle('is-active', state.appearance.accessory === 'glasses')
  }
  const slider = document.getElementById('height-slider')
  const valEl = document.getElementById('height-value')
  const h = Number(state.appearance.height || 1.0)
  slider.value = h.toFixed(2)
  valEl.textContent = `${h.toFixed(2)}×`
}

function renderDecorControls() {
  const grid = document.getElementById('house-style-grid')
  grid.replaceChildren()
  for (const s of HOUSE_STYLE_LIST) {
    const btn = document.createElement('button')
    btn.className = `preset-card${state.houseStyle === s.id ? ' is-active' : ''}`
    const nameEl = document.createElement('span')
    nameEl.className = 'preset-name'
    nameEl.textContent = s.name
    const noteEl = document.createElement('span')
    noteEl.className = 'preset-note'
    noteEl.textContent = s.note
    btn.append(nameEl, noteEl)
    btn.addEventListener('click', () => {
      state.houseStyle = s.id
      controller?.updateHouseStyle(s.id)
      renderDecorControls()
      persist()
      showSpeech(`小屋换成了「${s.name}」风格～`, 3200)
    })
    grid.appendChild(btn)
  }
}

async function pollLiveState() {
  try {
    const res = await fetch('/room/state', { cache: 'no-store' })
    if (!res.ok) return
    const snap = await res.json()
    state.latestSnapshot = snap

    const out = snap?.pose === 'out'
    liveDotEl.classList.toggle('is-away', out)
    const game = snap?.game || {}
    const comp = snap?.companion || {}

    if (out && game.where) {
      liveSublineEl.textContent = `星露谷 · ${game.where}${game.clock ? ` (${game.clock})` : ''} · ${game.action || '游玩中'}`
      document.getElementById('card-presence').textContent = `正在游玩星露谷 · ${game.where}`
    }
    else if (comp.work) {
      liveSublineEl.textContent = `书桌在线 · ${comp.workTitle || '近期 QQ 热聊中'} (${comp.clockLabel || ''})`
      document.getElementById('card-presence').textContent = comp.workTitle || '在书桌整理消息'
    }
    else {
      liveSublineEl.textContent = comp.clockLabel
        ? `小屋日常中 · ${comp.clockLabel}`
        : '大肥鱼小姐正在 3D 小屋陪伴中'
      document.getElementById('card-presence').textContent = '在 3D 小屋休息散步'
    }

    document.getElementById('card-presence-meta').textContent = comp.brainModel
      ? `灵魂模型: ${comp.brainModel} · 更新于 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`
      : `状态更新于 ${new Date().toLocaleTimeString('zh-CN', { hour12: false })}`

    const stardewEl = document.getElementById('card-stardew')
    const stardewMetaEl = document.getElementById('card-stardew-meta')
    if (game.where || game.action) {
      stardewEl.textContent = `${game.where || '星露谷'} · ${game.action || '运行中'}`
      stardewMetaEl.textContent = game.guardSummary || (game.clock ? `游戏内时间：${game.clock}` : '执勤联动正常')
    }
    else {
      stardewEl.textContent = '当前未在矿洞/农场执勤'
      stardewMetaEl.textContent = game.guardSummary || '可以从 AIRI 面板启动星露谷伴玩'
    }

    const feedEl = document.getElementById('card-qq-feed')
    feedEl.replaceChildren()
    const lines = Array.isArray(comp.qqLines) ? comp.qqLines : []
    if (lines.length === 0) {
      const li = document.createElement('li')
      li.className = 'qq-empty'
      li.textContent = '暂无最近 QQ 对话记录'
      feedEl.appendChild(li)
    }
    else {
      for (const item of lines) {
        const li = document.createElement('li')
        const who = document.createElement('span')
        who.className = 'qq-who'
        who.textContent = item.who || '对话'
        const txt = document.createElement('span')
        txt.textContent = item.text || ''
        li.append(who, txt)
        feedEl.appendChild(li)
      }
    }

    if (state.lightPref === 'auto') applyLight()
    applyResident()
  }
  catch {}
}

// Wire top controls
document.querySelectorAll('[data-light]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.lightPref = btn.dataset.light || 'auto'
    applyLight()
    persist()
  })
})

document.querySelectorAll('[data-weather]').forEach((btn) => {
  btn.addEventListener('click', () => {
    applyWeather(btn.dataset.weather || 'clear')
  })
})

btnWorkMode.addEventListener('click', () => {
  state.workForced = !state.workForced
  applyResident()
  persist()
  showSpeech(state.workForced ? '好嘞，我回书桌坐着陪你处理消息～' : '伸个懒腰，在屋里走走看看！', 3000)
})

document.getElementById('btn-drawer-toggle').addEventListener('click', () => {
  if (state.drawerOpen) closeDrawer()
  else openDrawer()
})
document.getElementById('btn-drawer-close').addEventListener('click', closeDrawer)

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    setDrawerTab(btn.dataset.tab || 'status')
  })
})

// Hair, glasses & height controls
document.querySelectorAll('[data-hair]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.appearance = { ...state.appearance, hair_style: btn.dataset.hair }
    applyResident()
    renderWardrobeControls()
    persist()
  })
})

document.querySelector('[data-glasses]').addEventListener('click', () => {
  const next = state.appearance.accessory === 'glasses' ? 'none' : 'glasses'
  state.appearance = { ...state.appearance, accessory: next }
  applyResident()
  renderWardrobeControls()
  persist()
})

document.getElementById('height-slider').addEventListener('input', (event) => {
  const val = Number(event.target.value)
  state.appearance = { ...state.appearance, height: val }
  document.getElementById('height-value').textContent = `${val.toFixed(2)}×`
  applyResident()
  persist()
})

// Layout editing buttons
btnEditLayout.addEventListener('click', () => {
  if (!controller) return
  state.editing = !state.editing
  controller.setEditing(state.editing)
  btnEditLayout.classList.toggle('is-active', state.editing)
  btnEditLayout.textContent = state.editing ? '完成摆放并保存' : '开始拖拽家具'
  btnUndoLayout.disabled = !state.editing
  btnResetLayout.disabled = !state.editing
  if (!state.editing) persist()
})

btnUndoLayout.addEventListener('click', () => {
  controller?.undoEdit()
  persist()
})

btnResetLayout.addEventListener('click', () => {
  controller?.restoreDefaults()
  persist()
})

// Bottom dock controls
document.querySelectorAll('.dock-btn[data-focus]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const target = btn.dataset.focus || 'overview'
    controller?.focus(target)
    highlightDock(target)
  })
})

document.querySelector('[data-action="resident"]').addEventListener('click', () => {
  controller?.focusResident()
  showResidentGreeting()
})

document.querySelector('[data-action="door"]').addEventListener('click', () => {
  controller?.toggleDoor()
})

document.querySelector('[data-action="tour"]').addEventListener('click', () => {
  controller?.toggleTour()
})

renderWardrobeControls()
renderDecorControls()
applyLight()
applyWeather(state.weather)
void pollLiveState()
setInterval(() => void pollLiveState(), 5000)
