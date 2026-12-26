import { describe, expect, it } from 'vitest'
import {
  computeBlueprintDiff,
  formatBlueprintDiffBlock,
  parseLayoutBlockGrid,
} from './farm-blueprint-engine.mjs'

describe('farm-blueprint-engine', () => {
  const sampleBlueprint = {
    styleLabel: '对称棋盘量产风',
    saveId: 'Whale_374042593',
    zones: {
      cropGrid: {
        rect: { x1: 72, y1: 22, x2: 75, y2: 25 },
        qualitySprinklers: [[73, 23]],
        scarecrows: [[71, 25], [75, 25]],
      },
      artisanBlock: {
        rect: { x1: 45, y1: 22, x2: 46, y2: 23 },
        furnaces: [[45, 22], [46, 22]],
      },
    },
    roads: [
      { id: 'r1', label: '测试路', x1: 71, y1: 21, x2: 74, y2: 21 },
    ],
  }

  it('parses get_farm_layout detail blocks and computes exact diff + tasks', () => {
    const cropTxt = [
      '【农场区块细查】(71,21)-(75,25)',
      '    12345',
      ' 21 ==..=',
      ' 22 .uu..',
      ' 23 .u,B.',
      ' 24 .....',
      ' 25 W....',
    ].join('\n')
    const artTxt = [
      '【农场区块细查】(45,22)-(46,23)',
      '    56',
      ' 22 .T',
      ' 23 ..',
    ].join('\n')
    const p1 = parseLayoutBlockGrid(cropTxt)
    const p2 = parseLayoutBlockGrid(artTxt)
    const merged = new Map([...p1.grid, ...p2.grid])

    const diff = computeBlueprintDiff(sampleBlueprint, merged)
    expect(diff.progress.roads).toEqual({ done: 2, total: 4, pct: 50 })
    expect(diff.progress.scarecrows).toEqual({ done: 1, total: 2, pct: 50 })
    expect(diff.progress.qualitySprinklers).toEqual({ done: 0, total: 1, pct: 0 })
    expect(diff.progress.artisanObstaclesLeft).toBe(1)
    expect(diff.progress.strayChestsInCrop).toEqual([[74, 23]])

    const block = formatBlueprintDiffBlock(diff)
    expect(block).toContain('主路 2/4(50%)')
    expect(block).toContain('place_item 稻草人 @(75,25)')
    expect(block).toContain('place_item 熔炉 @(45,22)')
    expect(block).toContain('clear_zone(45,22,46,23)')
    expect(block).toContain('pave_path(71,21,74,21)')

    // Save-ID guard: mismatched saveId returns null so old farm coords never leak into a new save
    expect(computeBlueprintDiff(sampleBlueprint, merged, 'NewSave_999999')).toBeNull()
    expect(computeBlueprintDiff(sampleBlueprint, merged, 'Whale_374042593')).not.toBeNull()
  })
})
