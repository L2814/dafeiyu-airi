/*!
 * UI-UX-02 (hardened in UI-UX-03) scoped visual & cleanup overlay for the 5 utility tabs:
 *   设置 (settings) / 百宝箱 (toolbox) / 工作舱 (workspace) / 游戏库 (game-library) / VRC素材库 (vrc-library)
 *
 * UI-UX-03 Stability Guarantees:
 * - Single resolveActivePage() ensures slug and root container always match (returns null if ambiguous).
 * - "直播间" and "QQ栏" are NEVER tagged or mutated; desktop-window=1#/ is strictly skipped.
 * - Settings primary CTAs use explicit semantic class .uiux02-settings-primary (solid #1d5fb8, respects disabled).
 * - Workspace right rail collapses ONLY after verifying the restore button exists.
 * - Fragile regex auto-hiding of 0-turn sessions & center history <select> is REMOVED until native Vue state exists.
 * - DSH Bus uses an independent "展开全文" button (so card text remains freely selectable/copyable).
 * - Game Library & VRC Library use two-way class/banner synchronization (no stale offline or 0-count styles).
 * - MutationObserver ignores overlay-owned nodes ([data-uiux02-injected]) and #uiux01-root.
 */
(() => {
  'use strict'

  if (window.__airiUiUx02Loaded) return
  if (location.search.includes('desktop-window=1')) return
  window.__airiUiUx02Loaded = true

  const LS = {
    tbBrainOpen: 'airi-uiux02/tb-brain-open',
    tbQuickOpen: 'airi-uiux02/tb-quick-open',
    wsRightCollapsed: 'airi-uiux02/ws-right-collapsed',
    vrcMascotOpen: 'airi-uiux02/vrc-mascot-open',
  }

  const diag = {
    applyCount: 0,
    observerCallbackCount: 0,
    maxApplyDurationMs: 0,
    unexpectedErrorCount: 0,
  }

  const getBool = (k, def = false) => {
    try {
      const v = localStorage.getItem(k)
      return v === null ? def : v === '1'
    } catch { return def }
  }
  const setBool = (k, v) => {
    try { localStorage.setItem(k, v ? '1' : '0') } catch {}
  }

  function safeRun(fn) {
    try { fn() } catch { diag.unexpectedErrorCount++ }
  }

  function markInjected(el) {
    if (el && el.setAttribute) el.setAttribute('data-uiux02-injected', '1')
    return el
  }

  function setTextIfChanged(el, text) {
    const next = String(text ?? '')
    if (el && el.textContent !== next) el.textContent = next
  }

  function switchTopTab(label) {
    for (const b of document.querySelectorAll('button')) {
      if (b.getBoundingClientRect().top < 44 && (b.innerText || '').trim() === label) {
        b.click()
        return true
      }
    }
    return false
  }

  // Single source of truth: prefer native [data-airi-page] semantic marker first, fallback to active layer scan
  function resolveActivePage() {
    if (!location.hash.startsWith('#/opencode')) return null
    const targetSlugs = new Set(['settings', 'toolbox', 'workspace', 'game-library', 'vrc-library'])
    const semanticMatches = []
    for (const el of document.querySelectorAll('.opencode-page [data-airi-page]')) {
      const slug = el.getAttribute('data-airi-page') || ''
      if (!targetSlugs.has(slug)) continue
      const cs = getComputedStyle(el)
      if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.5) continue
      const r = el.getBoundingClientRect()
      if (r.width >= 120 && r.height >= 120) semanticMatches.push({ slug, root: el })
    }
    if (semanticMatches.length === 1) return semanticMatches[0]

    const candidates = []
    for (const layer of document.querySelectorAll('.opencode-page > div')) {
      const cs = getComputedStyle(layer)
      if (cs.visibility === 'hidden' || Number(cs.opacity) < 0.5) continue
      const r = layer.getBoundingClientRect()
      if (r.width < 120 || r.height < 120) continue
      const txt = layer.textContent || ''
      let slug = ''
      if (txt.includes('AIRI 统一设置中心') && txt.includes('模型源与 API 池')) slug = 'settings'
      else if (txt.includes('一体整合大脑 & 引擎运行设置') || txt.includes('长期记忆馆（共')) slug = 'toolbox'
      else if (txt.includes('历史对话归档') && txt.includes('DSH 协同总线')) slug = 'workspace'
      else if (txt.includes('游戏库与托管') && txt.includes('每日代肝模块')) slug = 'game-library'
      else if (txt.includes('BOOTH商店') && txt.includes('Unity工程') && txt.includes('导入工程')) slug = 'vrc-library'
      if (slug) candidates.push({ slug, root: layer })
    }
    if (candidates.length === 1) return candidates[0]
    return null
  }

  // Scoped Design Tokens + Calm Sea-Blue Styles
  const style = document.createElement('style')
  style.id = 'uiux02-style'
  style.textContent = `
    [data-uiux02-tab] {
      --airi-bg: #f9fbfe;
      --airi-surface: #ffffff;
      --airi-surface-muted: #f0f5fa;
      --airi-border: #d5e1f0;
      --airi-primary: #1d5fb8;
      --airi-primary-hover: #174e98;
      --airi-primary-soft: #eaf2fc;
      --airi-text: #243b53;
      --airi-text-secondary: #64748b;
      background: var(--airi-bg) !important;
      color: var(--airi-text);
    }

    [data-uiux02-tab] [class*="from-[#FFF7FB]"],
    [data-uiux02-tab] [class*="from-[#FFF8FC]"] {
      background-image: none !important;
      background-color: var(--airi-bg) !important;
    }

    /* Calm gradient removal for non-disabled SOLID primary buttons only (never match soft from-pink-50 cards!) */
    [data-uiux02-tab] button[class*="from-pink-"]:not(.uiux02-chip):not(:disabled):not([aria-disabled="true"]):not([class*="from-pink-50/"]):not([class*="from-pink-50 "]),
    [data-uiux02-tab] button[class*="from-sky-400"][class*="to-sky-500"]:not(:disabled) {
      background-image: none !important;
      background-color: var(--airi-primary) !important;
      border-color: var(--airi-primary) !important;
      color: #ffffff !important;
      box-shadow: 0 1px 3px rgba(29, 95, 184, 0.16) !important;
    }
    [data-uiux02-tab] button[class*="from-pink-"]:not(.uiux02-chip):not(:disabled):not([class*="from-pink-50/"]):not([class*="from-pink-50 "]):hover,
    [data-uiux02-tab] button[class*="from-sky-400"][class*="to-sky-500"]:not(:disabled):hover {
      background-color: var(--airi-primary-hover) !important;
      filter: none !important;
    }

    /* Soft active chips/tabs that previously used pink-50-to-sky-50 gradient (higher specificity than dark primary rule!) */
    [data-uiux02-tab] button[class*="from-pink-50/"],
    [data-uiux02-tab] button[class*="from-pink-50 "][class*="to-sky-50"],
    [data-uiux02-tab] [class*="from-pink-50/85"][class*="to-sky-50/85"] {
      background-image: none !important;
      background-color: var(--airi-primary-soft) !important;
      border-color: #aac8f0 !important;
      color: var(--airi-primary) !important;
      box-shadow: none !important;
    }
    [data-uiux02-tab] button[class*="from-pink-50/"]:hover,
    [data-uiux02-tab] button[class*="from-pink-50 "][class*="to-sky-50"]:hover {
      background-color: #dfecfb !important;
      color: var(--airi-primary) !important;
    }

    .uiux02-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 26px;
      padding: 0 10px;
      border-radius: 7px;
      border: 1px solid #d5e1f0;
      background: #f0f5fa;
      color: #365070;
      font-size: 11.5px;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
    }
    .uiux02-chip:hover { background: #eaf2fc; border-color: #aac8f0; color: #1d5fb8; }
    .uiux02-chip.uiux02-chip-active { background: #eaf2fc; border-color: #8ab4ea; color: #1d5fb8; font-weight: 600; }
    .uiux02-hidden { display: none !important; }

    /* ========== 1. SETTINGS (P0-01 overflow fix + P0-08 explicit solid primary buttons) ========== */
    [data-uiux02-tab="settings"] .overflow-y-auto,
    [data-uiux02-tab="settings"] .min-w-0,
    [data-uiux02-tab="settings"] .space-y-2\.5 {
      min-width: 0 !important;
      max-width: 100% !important;
    }
    [data-uiux02-tab="settings"] .uiux02-channel-row {
      display: grid !important;
      grid-template-columns: minmax(140px, 0.9fr) minmax(0, 1.05fr) minmax(0, 1.05fr) !important;
      gap: 10px !important;
      align-items: center !important;
      width: 100% !important;
      max-width: 100% !important;
      box-sizing: border-box !important;
    }
    [data-uiux02-tab="settings"] .uiux02-channel-row > * { min-width: 0 !important; max-width: 100% !important; }
    [data-uiux02-tab="settings"] .uiux02-channel-row select,
    [data-uiux02-tab="settings"] .uiux02-channel-row input {
      width: 100% !important; min-width: 0 !important; max-width: 100% !important; box-sizing: border-box !important;
    }
    @media (max-width: 1080px) {
      [data-uiux02-tab="settings"] .uiux02-channel-row { grid-template-columns: minmax(0, 1fr) !important; }
    }
    [data-uiux02-tab="settings"] button[class*="border-pink-"]:not(.uiux02-settings-primary):not([class*="from-pink-"]) {
      background-color: var(--airi-primary-soft) !important;
      border-color: #aac8f0 !important;
      color: var(--airi-primary) !important;
    }
    [data-uiux02-tab="settings"] span[class*="bg-pink-"] {
      background-color: #e6eef9 !important;
      color: #365070 !important;
    }
    /* Explicit solid primary buttons in Settings (preserves disabled visual state!) */
    [data-uiux02-tab="settings"] button.uiux02-settings-primary:not(:disabled):not([aria-disabled="true"]) {
      background-image: none !important;
      background-color: #1d5fb8 !important;
      border: 1px solid #1d5fb8 !important;
      color: #ffffff !important;
      box-shadow: 0 1px 3px rgba(29, 95, 184, 0.18) !important;
    }
    [data-uiux02-tab="settings"] button.uiux02-settings-primary:not(:disabled):not([aria-disabled="true"]):hover {
      background-color: #174e98 !important;
      border-color: #174e98 !important;
    }
    [data-uiux02-tab="settings"] input,
    [data-uiux02-tab="settings"] select {
      border-color: #d5e1f0 !important;
      border-radius: 8px !important;
    }
    [data-uiux02-tab="settings"] input:focus,
    [data-uiux02-tab="settings"] select:focus {
      border-color: #1d5fb8 !important;
      outline: none !important;
      box-shadow: 0 0 0 2px rgba(29, 95, 184, 0.12) !important;
    }
    [data-uiux02-tab="settings"] .truncate { max-width: 100% !important; min-width: 0 !important; }

    /* ========== 2. TOOLBOX ========== */
    [data-uiux02-tab="toolbox"] .uiux02-tb-card-collapsed {
      padding: 10px 14px !important;
      min-height: 0 !important;
      height: auto !important;
    }
    [data-uiux02-tab="toolbox"] .uiux02-tb-card-collapsed > :not(.uiux02-tb-header) { display: none !important; }
    [data-uiux02-tab="toolbox"] .uiux02-tb-header { margin-bottom: 0 !important; }
    [data-uiux02-tab="toolbox"] .uiux02-tb-collapsed-note {
      font-size: 12px; color: #64748b; margin-top: 6px; line-height: 1.5; display: none;
    }
    [data-uiux02-tab="toolbox"] .uiux02-tb-card-collapsed .uiux02-tb-collapsed-note { display: block !important; }
    [data-uiux02-tab="toolbox"] .uiux02-tb-mem-card { min-height: 380px !important; flex: 1 1 auto !important; }
    [data-uiux02-tab="toolbox"] .uiux02-tb-mem-scroll { min-height: 280px !important; max-height: 58vh !important; flex: 1 1 auto !important; }
    [data-uiux02-tab="toolbox"] .uiux02-tb-mem-grid { grid-template-columns: minmax(0, 1fr) !important; gap: 6px !important; }
    [data-uiux02-tab="toolbox"] .uiux02-mem-item {
      padding: 8px 11px !important; border-color: #e4ecf7 !important; background: #fbfdff !important;
    }
    [data-uiux02-tab="toolbox"] .uiux02-mem-item:hover { border-color: #c5d7ee !important; background: #f5f9ff !important; }
    [data-uiux02-tab="toolbox"] .uiux02-mem-clamp {
      display: -webkit-box !important; -webkit-line-clamp: 2 !important; -webkit-box-orient: vertical !important; overflow: hidden !important;
    }
    [data-uiux02-tab="toolbox"] .uiux02-mem-item.uiux02-expanded .uiux02-mem-clamp {
      display: block !important; -webkit-line-clamp: unset !important;
    }
    [data-uiux02-tab="toolbox"] .uiux02-weight-badge {
      background: #f0f5fa !important; color: #64748b !important; border: 1px solid #e1e9f4 !important; font-weight: 500 !important;
    }
    [data-uiux02-tab="toolbox"] button[class*="border-pink-"]:not([class*="from-pink-"]) {
      border-color: #d5e1f0 !important; background-color: #f0f5fa !important; color: #243b53 !important;
    }

    /* ========== 3. WORKSPACE ========== */
    [data-uiux02-tab="workspace"] .uiux02-ws-left { width: 248px !important; min-width: 228px !important; max-width: 258px !important; }
    [data-uiux02-tab="workspace"] .uiux02-ws-right { width: 278px !important; min-width: 256px !important; max-width: 292px !important; }
    [data-uiux02-tab="workspace"] .uiux02-ws-right.uiux02-hidden { display: none !important; }
    [data-uiux02-tab="workspace"] .uiux02-ws-subagent-bar {
      background: #ffffff !important; background-image: none !important; padding: 6px 14px !important; border-bottom: 1px solid #e1e9f4 !important;
    }
    [data-uiux02-tab="workspace"] button[class*="bg-pink-"]:not([class*="from-pink-"]),
    [data-uiux02-tab="workspace"] button[class*="border-pink-"]:not([class*="from-pink-"]) {
      background-color: #f0f5fa !important; border-color: #d5e1f0 !important; color: #1d5fb8 !important;
    }
    [data-uiux02-tab="workspace"] .uiux02-dsh-card {
      padding: 7px 10px !important; border-color: #e1e9f4 !important; background: #ffffff !important;
    }
    [data-uiux02-tab="workspace"] .uiux02-dsh-card.uiux02-dsh-alert {
      border-left: 3px solid #d97706 !important; background: #fffcf5 !important;
    }
    [data-uiux02-tab="workspace"] .uiux02-dsh-body {
      display: -webkit-box !important; -webkit-line-clamp: 2 !important; -webkit-box-orient: vertical !important;
      overflow: hidden !important; color: #475569 !important; line-height: 1.45 !important; margin-top: 2px !important;
    }
    [data-uiux02-tab="workspace"] .uiux02-dsh-card.uiux02-expanded .uiux02-dsh-body {
      display: block !important; -webkit-line-clamp: unset !important; white-space: pre-wrap !important; color: #243b53 !important;
    }
    [data-uiux02-tab="workspace"] .uiux02-dsh-toggle-btn {
      margin-top: 4px; border: none; background: transparent; padding: 0;
      font-size: 10.5px; color: #1d5fb8; font-weight: 500; cursor: pointer;
    }
    [data-uiux02-tab="workspace"] .uiux02-dsh-toggle-btn:hover { text-decoration: underline; }
    [data-uiux02-tab="workspace"] .uiux02-dsh-hint-tag {
      display: inline-block; margin-left: 6px; font-size: 10px; color: #b45309;
      background: #fef3c7; border-radius: 4px; padding: 0 4px;
    }

    /* ========== 4. GAME LIBRARY ========== */
    [data-uiux02-tab="game-library"] .uiux02-game-grid { gap: 10px !important; }
    [data-uiux02-tab="game-library"] .uiux02-game-card-offline {
      padding: 11px 14px !important; border-color: #d5e1f0 !important; border-radius: 10px !important;
      background: #ffffff !important; box-shadow: none !important;
    }
    [data-uiux02-tab="game-library"] .uiux02-game-card-offline .space-y-3 { gap: 6px !important; }
    [data-uiux02-tab="game-library"] .uiux02-game-card-offline .space-y-3 > * + * { margin-top: 6px !important; }
    [data-uiux02-tab="game-library"] .uiux02-game-card-offline .uiux02-offline-dup-hint { display: none !important; }
    [data-uiux02-tab="game-library"] .uiux02-game-card-offline .uiux02-offline-stage {
      padding: 5px 8px !important; font-size: 11px !important; background: #f5f8fd !important; border-color: #e4ecf7 !important;
    }
    [data-uiux02-tab="game-library"] .uiux02-game-card-offline button {
      height: 30px !important; padding-top: 0 !important; padding-bottom: 0 !important; font-size: 12px !important; border-radius: 8px !important;
    }
    [data-uiux02-tab="game-library"] .uiux02-game-banner {
      margin-bottom: 10px !important; padding: 7px 12px !important; border-radius: 9px !important;
      border: 1px solid #d5e1f0 !important; background: #f0f5fa !important; color: #475569 !important; font-size: 12px !important;
    }
    [data-uiux02-tab="game-library"] .uiux02-daily-section { margin-top: 12px !important; padding: 12px 14px !important; }

    /* ========== 5. VRC LIBRARY ========== */
    [data-uiux02-tab="vrc-library"] .uiux02-vrc-mascot {
      position: fixed !important; bottom: 12px !important; right: 12px !important;
      width: auto !important; height: auto !important; max-width: 170px !important;
      padding: 0 !important; border-radius: 9999px !important; border: 1px solid #d5e1f0 !important;
      background: rgba(255, 255, 255, 0.96) !important; box-shadow: 0 4px 14px rgba(17, 58, 125, 0.12) !important;
      cursor: pointer !important; overflow: hidden !important; z-index: 25 !important;
    }
    [data-uiux02-tab="vrc-library"] .uiux02-vrc-mascot:not(.uiux02-expanded) > *:not(.uiux02-mascot-pill) { display: none !important; }
    [data-uiux02-tab="vrc-library"] .uiux02-vrc-mascot.uiux02-expanded { border-radius: 14px !important; width: 176px !important; }
    [data-uiux02-tab="vrc-library"] .uiux02-mascot-pill {
      display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 11px;
      font-size: 11.5px; font-weight: 500; color: #365070; white-space: nowrap;
    }
    [data-uiux02-tab="vrc-library"] .uiux02-vrc-mascot.uiux02-expanded .uiux02-mascot-pill {
      display: flex; width: 100%; justify-content: space-between; border-bottom: 1px solid #edf2f8; background: #f5f8fd;
    }
    [data-uiux02-tab="vrc-library"] button.uiux02-import-btn,
    [data-uiux02-tab="vrc-library"] button[class*="from-sky-400"].uiux02-import-btn {
      background-image: none !important; background-color: #f0f5fa !important;
      border: 1px solid #d5e1f0 !important; color: #1d5fb8 !important; font-weight: 600 !important;
      box-shadow: none !important; height: 28px !important; border-radius: 7px !important;
    }
    [data-uiux02-tab="vrc-library"] button.uiux02-import-btn:hover,
    [data-uiux02-tab="vrc-library"] button[class*="from-sky-400"].uiux02-import-btn:hover {
      background-color: #eaf2fc !important; border-color: #8ab4ea !important; color: #174e98 !important;
    }
    [data-uiux02-tab="vrc-library"] button.uiux02-subtab-inactive {
      background-image: none !important; background-color: #ffffff !important;
      border: 1px solid #d5e1f0 !important; color: #475569 !important;
    }
    [data-uiux02-tab="vrc-library"] button.uiux02-subtab-inactive:hover { background-color: #f0f5fa !important; color: #1d5fb8 !important; }
    [data-uiux02-tab="vrc-library"] .uiux02-nocover {
      aspect-ratio: auto !important; height: 84px !important; min-height: 84px !important;
      background-image: none !important; background-color: #f4f7fb !important; color: #94a3b8 !important;
    }
    [data-uiux02-tab="vrc-library"] .uiux02-cat-zero { opacity: 0.52; }
    [data-uiux02-tab="vrc-library"] .uiux02-cat-zero-hidden { display: none !important; }
    [data-uiux02-tab="vrc-library"] .uiux02-vrc-list {
      display: flex !important;
      flex-direction: column !important;
      gap: 6px !important;
    }
    [data-uiux02-tab="vrc-library"] .uiux02-vrc-list > div {
      flex-direction: row !important;
      align-items: center !important;
      gap: 12px !important;
      padding: 6px 10px !important;
    }
    [data-uiux02-tab="vrc-library"] .uiux02-vrc-list > div > div:first-child {
      width: 64px !important;
      height: 46px !important;
      min-height: 46px !important;
      aspect-ratio: auto !important;
      flex-shrink: 0 !important;
    }
    [data-uiux02-tab="vrc-library"] .uiux02-vrc-list > div > div:nth-child(2) {
      margin-top: 0 !important;
      flex-direction: row !important;
      align-items: center !important;
      justify-content: space-between !important;
      gap: 12px !important;
    }
    [data-uiux02-tab="toolbox"] .uiux02-mem-hidden { display: none !important; }
    [data-uiux02-tab="toolbox"] .uiux02-scope-bar {
      display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 8px;
    }
  `
  document.head.appendChild(style)

  // --- Per-tab enhancers ---

  function enhanceSettings(root) {
    // P0-01: responsive channel assignment rows
    for (const s of root.querySelectorAll('select')) {
      const row = s.parentElement
      if (!(row instanceof HTMLElement)) continue
      if (row.querySelectorAll(':scope > select').length >= 2) {
        row.classList.add('uiux02-channel-row')
      }
      if (row.parentElement) {
        row.parentElement.style.minWidth = '0'
        row.parentElement.style.maxWidth = '100%'
      }
    }
    for (const row of root.querySelectorAll('.grid.grid-cols-1.items-center.gap-3')) {
      if (row.querySelectorAll('select').length >= 2) row.classList.add('uiux02-channel-row')
    }

    // P0-08: explicit semantic classification for the two primary Settings CTAs
    const primaryLabels = new Set(['新增模型源', '保存通道分配'])
    for (const button of root.querySelectorAll('button')) {
      const label = (button.textContent || '').replace(/^[+＋]\s*/, '').trim()
      button.classList.toggle('uiux02-settings-primary', primaryLabels.has(label))
    }
  }

  function findDirectChild(container, node) {
    let cur = node
    while (cur && cur.parentElement && cur.parentElement !== container) {
      cur = cur.parentElement
    }
    return cur && cur !== container ? cur : null
  }

  function syncToolboxCollapsed(card, open, btn, openLabel, closedLabel, note) {
    card.classList.toggle('uiux02-tb-card-collapsed', !open)
    if (btn) setTextIfChanged(btn, open ? openLabel : closedLabel)
    if (note) note.style.display = open ? 'none' : 'block'
  }

  function enhanceToolbox(root) {
    let brainCard = null
    let quickCard = null
    let memCard = null

    for (const h of root.querySelectorAll('h2, h3, h4')) {
      const t = (h.textContent || '').trim()
      const card = h.closest('section, div[class*="rounded-2xl"]') || h.parentElement?.parentElement
      if (!(card instanceof HTMLElement)) continue
      if (t.includes('一体整合大脑')) brainCard = { h, card }
      else if (t.includes('系统设置直达')) quickCard = { h, card }
      else if (t.includes('长期记忆馆')) memCard = { h, card }
    }

    // Self-healing wiring: checks if injected button STILL exists (survives Vue child re-render)
    if (brainCard) {
      const directHeader = findDirectChild(brainCard.card, brainCard.h)
      if (directHeader) directHeader.classList.add('uiux02-tb-header')
      const innerRow = brainCard.h.closest('.flex') || directHeader || brainCard.card

      let toggleBtn = brainCard.card.querySelector('[data-uiux02-tb-brain-toggle]')
      if (!toggleBtn) {
        const ctrlWrap = markInjected(document.createElement('span'))
        ctrlWrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px;margin-left:auto;'

        const goSettings = markInjected(document.createElement('button'))
        goSettings.type = 'button'
        goSettings.className = 'uiux02-chip'
        goSettings.textContent = '前往设置 ›'
        goSettings.addEventListener('click', (e) => {
          e.stopPropagation()
          switchTopTab('设置')
        })

        toggleBtn = markInjected(document.createElement('button'))
        toggleBtn.type = 'button'
        toggleBtn.className = 'uiux02-chip'
        toggleBtn.setAttribute('data-uiux02-tb-brain-toggle', '1')
        toggleBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          const next = !getBool(LS.tbBrainOpen, false)
          setBool(LS.tbBrainOpen, next)
          syncToolboxCollapsed(brainCard.card, next, toggleBtn, '收起配置 ▴', '展开旧版配置 ▾', null)
        })
        ctrlWrap.appendChild(goSettings)
        ctrlWrap.appendChild(toggleBtn)
        innerRow.appendChild(ctrlWrap)
      }
      // Only collapse if restore toggle button is confirmed present
      syncToolboxCollapsed(brainCard.card, getBool(LS.tbBrainOpen, false), toggleBtn, '收起配置 ▴', '展开旧版配置 ▾', null)
    }

    if (quickCard) {
      const directHeader = findDirectChild(quickCard.card, quickCard.h)
      if (directHeader) directHeader.classList.add('uiux02-tb-header')
      const innerRow = quickCard.h.closest('.flex') || directHeader || quickCard.card

      let note = quickCard.card.querySelector('.uiux02-tb-collapsed-note')
      if (!note) {
        note = markInjected(document.createElement('div'))
        note.className = 'uiux02-tb-collapsed-note uiux02-tb-header'
        note.textContent = '模型源、大脑引擎、音频设备与调试工具已统一收口至「设置」，这里默认折叠以把空间留给长期记忆馆。'
        quickCard.card.appendChild(note)
      }
      let toggleBtn = quickCard.card.querySelector('[data-uiux02-tb-quick-toggle]')
      if (!toggleBtn) {
        toggleBtn = markInjected(document.createElement('button'))
        toggleBtn.type = 'button'
        toggleBtn.className = 'uiux02-chip'
        toggleBtn.setAttribute('data-uiux02-tb-quick-toggle', '1')
        toggleBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          const next = !getBool(LS.tbQuickOpen, false)
          setBool(LS.tbQuickOpen, next)
          syncToolboxCollapsed(quickCard.card, next, toggleBtn, '收起快捷项 ▴', '展开 6 个入口 ▾', note)
        })
        innerRow.appendChild(toggleBtn)
      }
      syncToolboxCollapsed(quickCard.card, getBool(LS.tbQuickOpen, false), toggleBtn, '收起快捷项 ▴', '展开 6 个入口 ▾', note)
    }

    // Memory hall: leaf-only item targeting (never nests click handlers on outer rounded wrappers!)
    if (memCard) {
      memCard.card.classList.add('uiux02-tb-mem-card')
      const scroll = memCard.card.querySelector('[class*="overflow-y-auto"]')
      if (scroll) {
        scroll.classList.add('uiux02-tb-mem-scroll')
        if (scroll.classList.contains('grid')) scroll.classList.add('uiux02-tb-mem-grid')
        const innerGrid = scroll.querySelector(':scope > div[class*="grid"]')
        if (innerGrid) innerGrid.classList.add('uiux02-tb-mem-grid')

        for (const sp of scroll.querySelectorAll('span')) {
          if (/^权重\s*\d+/.test((sp.textContent || '').trim())) sp.classList.add('uiux02-weight-badge')
        }

        const listRoot = innerGrid || scroll
        // Read-only memory source filter pills (never modifies underlying memories.json)
        let scopeBar = memCard.card.querySelector('[data-uiux02-scope-bar]')
        if (!scopeBar) {
          scopeBar = markInjected(document.createElement('div'))
          scopeBar.setAttribute('data-uiux02-scope-bar', '1')
          scopeBar.className = 'uiux02-scope-bar'
          let activeScope = 'all'
          const applyMemScope = () => {
            for (const b of scopeBar.querySelectorAll('button')) {
              b.classList.toggle('uiux02-chip-active', b.dataset.scope === activeScope)
            }
            for (const it of listRoot.children) {
              if (!(it instanceof HTMLElement) || !it.classList.contains('uiux02-mem-item')) continue
              const tx = it.textContent || ''
              const isImg = tx.includes('[图片内容]')
              const isGrp = tx.includes('来自 群') || tx.includes('来自群')
              let match = true
              if (activeScope === 'image') match = isImg
              else if (activeScope === 'group') match = isGrp
              else if (activeScope === 'other') match = !isImg && !isGrp
              it.classList.toggle('uiux02-mem-hidden', !match)
            }
          }
          for (const opt of [
            { id: 'all', label: '全部' },
            { id: 'image', label: '图片描述' },
            { id: 'group', label: '群聊（未核验）' },
            { id: 'other', label: '其他/桌面' },
          ]) {
            const b = markInjected(document.createElement('button'))
            b.type = 'button'
            b.className = 'uiux02-chip'
            b.dataset.scope = opt.id
            b.style.cssText = 'height:24px;padding:0 9px;border-radius:9999px;font-size:11px;'
            b.textContent = opt.label
            b.addEventListener('click', (ev) => {
              ev.stopPropagation()
              activeScope = opt.id
              applyMemScope()
            })
            scopeBar.appendChild(b)
          }
          scopeBar._apply = applyMemScope
          scroll.parentElement?.insertBefore(scopeBar, scroll)
        }

        for (const item of listRoot.children) {
          if (!(item instanceof HTMLElement)) continue
          if (item.dataset.uiux02MemWired === '1') continue
          if (item.querySelector('input, button')) continue
          if ((item.textContent || '').trim().length < 18) continue
          item.dataset.uiux02MemWired = '1'
          item.classList.add('uiux02-mem-item')
          for (const bc of item.querySelectorAll('div, p')) {
            if (bc.children.length === 0 && (bc.textContent || '').trim().length > 24 && !bc.textContent.includes('来自')) {
              bc.classList.add('uiux02-mem-clamp')
              break
            }
          }
          item.addEventListener('click', (ev) => {
            if (window.getSelection?.()?.toString()) return
            if (ev.target.closest('button, a')) return
            item.classList.toggle('uiux02-expanded')
          })
        }
        if (typeof scopeBar._apply === 'function') scopeBar._apply()
      }
    }
  }

  // Neutral keyword hint (never claims to replace structured task failure/auth status!)
  function hasKeywordReminder(text) {
    const t = String(text || '')
    if (!t) return false
    // Exclude obvious negated/zero-error phrases
    const cleaned = t.replace(/\b0\s*errors?\b|无异常|未发现失败|无阻塞|已修复此前/gi, '')
    return /\bfailed\b|失败|阻塞|\bblocked\b|\berror\b|异常|等待授权|需要确认|未通过/i.test(cleaned)
  }

  function enhanceWorkspace(root) {
    const scrolls = [...root.querySelectorAll('[class*="overflow-y-auto"]')]
    const leftScroll = scrolls.find(el => (el.parentElement?.textContent || '').includes('历史对话归档'))
    const rightScroll = scrolls.find(el => (el.parentElement?.textContent || '').includes('DSH 协同总线'))

    const leftCol = leftScroll?.parentElement
    const rightCol = rightScroll?.parentElement
    if (leftCol) leftCol.classList.add('uiux02-ws-left')
    if (rightCol) rightCol.classList.add('uiux02-ws-right')

    // Note: Intentionally removed fragile auto-hiding of 0-turn sessions & center <select> per UI-UX-03 review.

    for (const d of root.querySelectorAll('div')) {
      if ((d.textContent || '').includes('总指挥下属工作窗口') && d.getBoundingClientRect().height < 72 && String(d.className || '').includes('border-b')) {
        d.classList.add('uiux02-ws-subagent-bar')
      }
    }

    // P0-09: Only collapse right rail if centerHeader & restore button actually exist!
    if (rightCol) {
      const centerHeader = [...root.querySelectorAll('div')].find(d => {
        const t = d.textContent || ''
        return t.includes('工作窗口') && t.includes('历史对话') && d.getBoundingClientRect().height >= 40 && d.getBoundingClientRect().height <= 90 && String(d.className || '').includes('border-b')
      })
      if (centerHeader) {
        let railBtn = root.querySelector('#uiux02-ws-rail-btn')
        if (!railBtn) {
          railBtn = markInjected(document.createElement('button'))
          railBtn.type = 'button'
          railBtn.id = 'uiux02-ws-rail-btn'
          railBtn.className = 'uiux02-chip'
          railBtn.title = '收起/展开右侧 DSH 协同总线'
          railBtn.addEventListener('click', () => {
            const next = !getBool(LS.wsRightCollapsed, false)
            setBool(LS.wsRightCollapsed, next)
            rightCol.classList.toggle('uiux02-hidden', next)
            setTextIfChanged(railBtn, next ? '展开总线 ‹' : '收起总线 ›')
            railBtn.classList.toggle('uiux02-chip-active', next)
          })
          centerHeader.appendChild(railBtn)
        }
        const collapsed = getBool(LS.wsRightCollapsed, false)
        rightCol.classList.toggle('uiux02-hidden', collapsed)
        setTextIfChanged(railBtn, collapsed ? '展开总线 ‹' : '收起总线 ›')
        railBtn.classList.toggle('uiux02-chip-active', collapsed)
      } else {
        // Restore button missing -> NEVER leave right rail hidden!
        rightCol.classList.remove('uiux02-hidden')
      }
    }

    // DSH Bus deterministic 2-line summaries with independent button (allows selecting/copying body text!)
    if (rightScroll) {
      for (const card of rightScroll.children) {
        if (!(card instanceof HTMLElement)) continue
        const raw = (card.textContent || '').trim()
        if (raw.length < 60) continue
        card.classList.add('uiux02-dsh-card')

        // Always re-evaluate keyword reminder dynamically when text changes
        card.classList.toggle('uiux02-dsh-alert', hasKeywordReminder(raw))

        let btn = card.querySelector('.uiux02-dsh-toggle-btn')
        if (!btn && card.children.length >= 2) {
          for (let i = 1; i < card.children.length; i++) {
            const ch = card.children[i]
            if (!ch.hasAttribute('data-uiux02-injected')) ch.classList.add('uiux02-dsh-body')
          }
          btn = markInjected(document.createElement('button'))
          btn.type = 'button'
          btn.className = 'uiux02-dsh-toggle-btn'
          btn.textContent = '展开全文'
          btn.addEventListener('click', (ev) => {
            ev.stopPropagation()
            const exp = card.classList.toggle('uiux02-expanded')
            setTextIfChanged(btn, exp ? '收起' : '展开全文')
          })
          card.appendChild(btn)
        }
      }
    }
  }

  // P0-10: Two-way sync for Game Library offline banner & card classes
  function enhanceGameLibrary(root) {
    const grid = [...root.querySelectorAll('div')].find(d => getComputedStyle(d).display === 'grid' && d.children.length === 4 && (d.textContent || '').includes('Stardew'))
    if (!grid) return
    grid.classList.add('uiux02-game-grid')

    let offlineCount = 0
    for (const card of grid.children) {
      if (!(card instanceof HTMLElement)) continue
      const txt = card.textContent || ''
      const isOffline = txt.includes('离线') && txt.includes('桥接未启动')
      card.classList.toggle('uiux02-game-card-offline', isOffline)
      if (isOffline) offlineCount++

      for (const inner of card.querySelectorAll('div')) {
        const it = (inner.textContent || '').trim()
        const isDup = isOffline && it === '桥接未启动。先启动游戏后再启用自动执行器。' && inner.children.length === 0
        inner.classList.toggle('uiux02-offline-dup-hint', isDup)
        const isStage = isOffline && it.startsWith('阶段 ') && inner.getBoundingClientRect().height < 75
        inner.classList.toggle('uiux02-offline-stage', isStage)
      }
    }

    let banner = root.querySelector('#uiux02-game-banner')
    if (offlineCount === 0) {
      banner?.remove()
    } else {
      if (!banner) {
        banner = markInjected(document.createElement('div'))
        banner.id = 'uiux02-game-banner'
        banner.className = 'uiux02-game-banner'
        grid.parentElement?.insertBefore(banner, grid)
      }
      setTextIfChanged(banner, `当前 ${offlineCount} / ${grid.children.length} 款托管游戏未启动 — 请先点「启动游戏」，连接后再启用自动执行器（保留独立授权边界）。`)
    }

    const dailyHead = [...root.querySelectorAll('h2, h3, h4')].find(h => (h.textContent || '').includes('每日代肝模块'))
    const dailySec = dailyHead?.closest('section, div[class*="rounded-"]')
    if (dailySec) dailySec.classList.add('uiux02-daily-section')
  }

  // P0-10: Two-way sync for VRC mascot count, sub-tab state (no text-white false positives!), zero-count categories
  function enhanceVrcLibrary(root) {
    const mascot = [...root.querySelectorAll('div')].find(d => {
      const cs = getComputedStyle(d)
      const txt = d.textContent || ''
      return (cs.position === 'absolute' || cs.position === 'fixed') && (txt.includes('点卡片即可导入') || d.classList.contains('uiux02-vrc-mascot'))
    })
    if (mascot) {
      mascot.classList.add('uiux02-vrc-mascot')
      const countMatch = (mascot.textContent || '').match(/\b(\d+)\s*件/)
      const countLabel = countMatch ? `🐟 ${countMatch[1]} 件素材` : '🐟 库提示'
      let pill = mascot.querySelector('.uiux02-mascot-pill')
      if (!pill) {
        pill = markInjected(document.createElement('div'))
        pill.className = 'uiux02-mascot-pill'
        const lbl = document.createElement('span')
        lbl.className = 'uiux02-mp-label'
        const arrow = document.createElement('span')
        arrow.className = 'uiux02-mp-arrow'
        arrow.style.cssText = 'font-size:10px;opacity:0.75;'
        pill.appendChild(lbl)
        pill.appendChild(arrow)
        pill.addEventListener('click', (e) => {
          e.stopPropagation()
          const next = !getBool(LS.vrcMascotOpen, false)
          setBool(LS.vrcMascotOpen, next)
          mascot.classList.toggle('uiux02-expanded', next)
          setTextIfChanged(arrow, next ? '收起 ×' : '提示 ▴')
        })
        mascot.insertBefore(pill, mascot.firstChild)
      }
      const open = getBool(LS.vrcMascotOpen, false)
      mascot.classList.toggle('uiux02-expanded', open)
      setTextIfChanged(pill.querySelector('.uiux02-mp-label'), countLabel)
      setTextIfChanged(pill.querySelector('.uiux02-mp-arrow'), open ? '收起 ×' : '提示 ▴')
    }

    for (const b of root.querySelectorAll('button')) {
      const t = (b.textContent || '').trim()
      b.classList.toggle('uiux02-import-btn', t === '导入工程')

      const r = b.getBoundingClientRect()
      if (r.top > 44 && r.top < 110 && r.width > 50 && /素材浏览|搭配图|BOOTH商店|Unity工程|AI改模|高级工具/.test(t)) {
        const cls = typeof b.className === 'string' ? b.className : ''
        // Strict active check — NEVER use text-white alone!
        const isActive = cls.includes('from-sky-400') || cls.includes('bg-[#1d5fb8]') || cls.includes('bg-sky-500') || b.getAttribute('aria-selected') === 'true'
        b.classList.toggle('uiux02-subtab-inactive', !isActive)
      }
    }

    for (const d of root.querySelectorAll('span, div')) {
      if (d.children.length === 0 && (d.textContent || '').trim() === '无封面预览') {
        let box = d.parentElement
        while (box && box !== root) {
          const cls = typeof box.className === 'string' ? box.className : ''
          if (cls.includes('aspect-') || box.classList.contains('overflow-hidden')) {
            box.classList.add('uiux02-nocover')
            break
          }
          box = box.parentElement
        }
      }
    }

    // P1/P2: Grid/List mode toggle next to 同步状态
    const syncBtn = [...root.querySelectorAll('button')].find(b => (b.textContent || '').includes('同步状态'))
    const assetGrid = [...root.querySelectorAll('div')].find(d => {
      const cls = typeof d.className === 'string' ? d.className : ''
      return cls.includes('grid-cols-2') && cls.includes('lg:grid-cols-3')
    })
    if (syncBtn && assetGrid) {
      let modeBtn = root.querySelector('#uiux02-vrc-mode-btn')
      if (!modeBtn) {
        modeBtn = markInjected(document.createElement('button'))
        modeBtn.type = 'button'
        modeBtn.id = 'uiux02-vrc-mode-btn'
        modeBtn.className = 'uiux02-chip'
        modeBtn.style.cssText = 'height:36px;border-radius:9999px;padding:0 12px;'
        modeBtn.addEventListener('click', () => {
          const next = !getBool('airi-uiux02/vrc-list-mode', false)
          setBool('airi-uiux02/vrc-list-mode', next)
          assetGrid.classList.toggle('uiux02-vrc-list', next)
          setTextIfChanged(modeBtn, next ? '⊞ 网格' : '☰ 列表')
          modeBtn.classList.toggle('uiux02-chip-active', next)
        })
        syncBtn.parentElement?.insertBefore(modeBtn, syncBtn)
      }
      const isList = getBool('airi-uiux02/vrc-list-mode', false)
      assetGrid.classList.toggle('uiux02-vrc-list', isList)
      setTextIfChanged(modeBtn, isList ? '⊞ 网格' : '☰ 列表')
      modeBtn.classList.toggle('uiux02-chip-active', isList)
    }

    // Two-way sync for 0-count categories + "隐藏0件" toggle chip
    const sidebar = [...root.querySelectorAll('div')].find(d => (d.textContent || '').includes('全部分类') && d.getBoundingClientRect().width >= 180 && d.getBoundingClientRect().width <= 260)
    if (sidebar) {
      let zeroBtn = sidebar.querySelector('#uiux02-vrc-zero-btn')
      if (!zeroBtn) {
        zeroBtn = markInjected(document.createElement('button'))
        zeroBtn.type = 'button'
        zeroBtn.id = 'uiux02-vrc-zero-btn'
        zeroBtn.className = 'uiux02-chip'
        zeroBtn.style.cssText = 'margin:4px 8px;height:22px;font-size:10.5px;align-self:flex-start;'
        zeroBtn.addEventListener('click', () => {
          const next = !getBool('airi-uiux02/vrc-hide-zero', false)
          setBool('airi-uiux02/vrc-hide-zero', next)
          apply()
        })
        sidebar.insertBefore(zeroBtn, sidebar.firstChild)
      }
      const hideZero = getBool('airi-uiux02/vrc-hide-zero', false)
      setTextIfChanged(zeroBtn, hideZero ? '已隐藏 0 件分类' : '隐藏 0 件分类')
      zeroBtn.classList.toggle('uiux02-chip-active', hideZero)

      for (const item of sidebar.querySelectorAll('button, div')) {
        if (item.hasAttribute('data-uiux02-injected')) continue
        if (item.children.length > 4 || item.getBoundingClientRect().height >= 42) continue
        const t = (item.textContent || '').trim()
        if (/\s\d+$/.test(t)) {
          const isZero = /\s0$/.test(t)
          item.classList.toggle('uiux02-cat-zero', isZero)
          item.classList.toggle('uiux02-cat-zero-hidden', isZero && hideZero)
        }
      }
    }
  }

  let lastSlug = ''
  function apply() {
    const t0 = performance.now()
    diag.applyCount++
    const resolved = resolveActivePage()

    // Clear stale tags on any non-active layer (keeps 直播间 & QQ栏 strictly untouched!)
    for (const el of document.querySelectorAll('[data-uiux02-tab]')) {
      if (!resolved || el !== resolved.root) el.removeAttribute('data-uiux02-tab')
    }
    if (!resolved) {
      lastSlug = ''
      return
    }
    if (resolved.root.getAttribute('data-uiux02-tab') !== resolved.slug) {
      resolved.root.setAttribute('data-uiux02-tab', resolved.slug)
    }
    lastSlug = resolved.slug

    safeRun(() => {
      if (resolved.slug === 'settings') enhanceSettings(resolved.root)
      else if (resolved.slug === 'toolbox') enhanceToolbox(resolved.root)
      else if (resolved.slug === 'workspace') enhanceWorkspace(resolved.root)
      else if (resolved.slug === 'game-library') enhanceGameLibrary(resolved.root)
      else if (resolved.slug === 'vrc-library') enhanceVrcLibrary(resolved.root)
    })

    const dur = performance.now() - t0
    if (dur > diag.maxApplyDurationMs) diag.maxApplyDurationMs = Math.round(dur * 100) / 100
  }

  function isIgnoredMutation(record) {
    const el = record.target instanceof Element ? record.target : record.target?.parentElement
    if (!el) return false
    return !!el.closest('[data-uiux02-injected]') || !!el.closest('#uiux01-root')
  }

  let moTimer = null
  const observer = new MutationObserver((records) => {
    diag.observerCallbackCount++
    if (records.every(isIgnoredMutation)) return
    if (moTimer) return
    moTimer = setTimeout(() => {
      moTimer = null
      apply()
    }, 150)
  })
  observer.observe(document.body, { childList: true, subtree: true })

  document.addEventListener('click', (ev) => {
    const b = ev.target?.closest?.('button')
    if (b && b.getBoundingClientRect().top < 44) {
      setTimeout(apply, 60)
      setTimeout(apply, 280)
    }
  }, true)

  window.addEventListener('hashchange', () => setTimeout(apply, 100))
  // Low-frequency fallback sanity tick (down from 1s to 3s)
  setInterval(apply, 3000)

  window.__airiUiUx02 = {
    version: '1.1.0-uiux03',
    getActiveTab: () => lastSlug,
    refresh: apply,
    getDiagnostics: () => ({ ...diag }),
    setTbBrainOpen: (v) => { setBool(LS.tbBrainOpen, v); apply() },
    setTbQuickOpen: (v) => { setBool(LS.tbQuickOpen, v); apply() },
    setWsRightCollapsed: (v) => { setBool(LS.wsRightCollapsed, v); apply() },
    setVrcMascotOpen: (v) => { setBool(LS.vrcMascotOpen, v); apply() },
  }

  setTimeout(apply, 250)
})()
