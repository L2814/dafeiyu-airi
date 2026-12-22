import { app, Menu, nativeImage, Tray } from 'electron'
import type { BrowserWindow, MenuItemConstructorOptions } from 'electron'
import { join } from 'node:path'

import { scaleBounds } from './size'
import { isPetClickThrough, setPetClickThrough } from './index'

/**
 * The tray is the only handle on her when the window itself is invisible, click-through, or off
 * the side of a monitor. Without one, every one of those states is a one-way door: a window that
 * stopped being click-through, or was hidden by a stray press, has no way back except quitting.
 */
const SIZES = [
  { label: '小', width: 315, height: 420 },
  { label: '中', width: 420, height: 560 },
  { label: '大', width: 525, height: 700 },
] as const

/**
 * A tray item with no icon is a tray item nobody finds, so there is always a drawing even when the
 * character art is missing (a fresh clone, a build that skipped the assets).
 */
const FALLBACK_ICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAA5UlEQVR4nO2XQQ6EMAhF6WSu4zk805zAM3mOOVBdNSFYPtBqZOHfUvgv0EYkevWwykhSrbV2i5USrudO0EzVwk4Y1yFpvv7+3XP7toQh4AFurJlq4jAI5HOHucxB41MBZswjuV2ARjxjLiG0LpwArjT3QJgjuFu5ADzt37fl9N49MW0MoQ7w4tIIxZByjcASH40cE4ohfSMAVvGRp5trBO2jEblEXrWa8sOUqwMpAKwxWOPpxbX2dwFmIKLmRGAjQgsJ6gI/69mK1DvAE6Sh9t6j5kTZl1IEYRa+ci33woz8mLx6XAdnuYgJi+qyNQAAAABJRU5ErkJggg=='

function trayIcon(): Electron.NativeImage {
  const candidates = [
    join(app.getAppPath(), 'src/renderer/assets/room/her-face.png'),
    join(app.getAppPath(), 'out/bundle/renderer/assets/room/her-face.png'),
  ]
  for (const path of candidates) {
    const image = nativeImage.createFromPath(path)
    if (!image.isEmpty())
      return image.resize({ width: 16, height: 16 })
  }
  return nativeImage.createFromDataURL(FALLBACK_ICON).resize({ width: 16, height: 16 })
}

export function setupPetTray(pet: BrowserWindow): () => void {
  let tray: Tray
  try {
    tray = new Tray(trayIcon())
  }
  catch (error) {
    // A headless session has no notification area; she still has a window.
    console.warn('[pet] no tray available; the window is the only way to reach her', error)
    return () => {}
  }

  let topmost = pet.isAlwaysOnTop()
  let clickThrough = isPetClickThrough()

  const resizeBy = (factor: number) => {
    const bounds = pet.getBounds()
    const next = scaleBounds(bounds, factor)
    if (next.width !== bounds.width || next.height !== bounds.height)
      pet.setBounds(next)
  }

  const rebuild = () => {
    if (pet.isDestroyed())
      return
    const visible = pet.isVisible()
    const [width] = pet.getSize()
    const template: MenuItemConstructorOptions[] = [
      {
        // She is not a task, so "hide" is worded as her stepping aside rather than as closing.
        label: visible ? '先躲一会儿' : '让她出来',
        click: () => (visible ? pet.hide() : pet.show()),
      },
      { type: 'separator' },
      {
        label: '总在最前',
        type: 'checkbox',
        checked: topmost,
        click: (item) => {
          topmost = item.checked
          // Off the top layer she hides with Win+D and can be pushed behind a document, which is
          // what most people want; on it she stays in view over full-screen apps.
          pet.setAlwaysOnTop(topmost, 'normal')
          if (topmost)
            pet.show()
        },
      },
      {
        label: '点她穿透',
        type: 'checkbox',
        checked: clickThrough,
        click: (item) => {
          clickThrough = item.checked
          setPetClickThrough(clickThrough)
          pet.setIgnoreMouseEvents(clickThrough, { forward: true })
          rebuild()
        },
      },
      { type: 'separator' },
      // The presets are a shortcut; these two are the fine control a menu can offer without a
      // slider, and the wheel over her window does the same in smaller steps.
      { label: '大一点', click: () => resizeBy(1.08) },
      { label: '小一点', click: () => resizeBy(1 / 1.08) },
      ...SIZES.map(size => ({
        label: `大小：${size.label}`,
        type: 'radio' as const,
        checked: Math.abs(width - size.width) < 8,
        click: () => {
          const [x, y] = pet.getPosition()
          // Grow upwards: her feet stay where they were, or she walks through the taskbar.
          pet.setBounds({ x, y: y + (pet.getSize()[1] - size.height), width: size.width, height: size.height })
        },
      })),
    ]
    tray.setContextMenu(Menu.buildFromTemplate(template))
    tray.setToolTip(visible ? '她在桌面上' : '她躲起来了')
  }

  // A left click is the fast path: she comes and goes without opening the menu.
  tray.on('click', () => (pet.isVisible() ? pet.hide() : pet.show()))
  tray.on('double-click', () => pet.show())
  pet.on('show', rebuild)
  pet.on('hide', rebuild)
  rebuild()

  return () => {
    pet.removeListener('show', rebuild)
    pet.removeListener('hide', rebuild)
    tray.destroy()
  }
}
