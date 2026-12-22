import { describe, expect, it } from 'vitest'
import { resolveVoiceLibrary, sendVoiceToBridge } from './qq-bridge'

const config = { base: 'http://127.0.0.1:3100', token: 'test-token' }

describe('resolveVoiceLibrary', () => {
  it('honours an explicit directory', () => {
    expect(resolveVoiceLibrary({ QDB_VOICE_DIR: 'D:\\voices' })).toBe('D:\\voices')
  })

  it('falls back to <bridge root>/audio', () => {
    expect(resolveVoiceLibrary({ QDB_BRIDGE_ROOT: 'D:\\bridge' })).toContain('audio')
    expect(resolveVoiceLibrary({ QDB_BRIDGE_ROOT: 'D:\\bridge' })).toContain('bridge')
  })

  it('ignores blank values', () => {
    expect(resolveVoiceLibrary({ QDB_VOICE_DIR: '   ', QDB_BRIDGE_ROOT: 'D:\\bridge' })).toContain('audio')
  })
})

describe('sendVoiceToBridge validation', () => {
  // Every case below must be refused before the confirmation dialog appears, so these
  // run without Electron and without a bridge on 3100.
  it('refuses a conversation key that is not group:/private:', async () => {
    const result = await sendVoiceToBridge(config, { key: 'nonsense', audio: 'AAAA', format: 'mp3' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/Invalid QQ session key/)
  })

  it('refuses empty audio', async () => {
    const result = await sendVoiceToBridge(config, { key: 'group:1', audio: '   ', format: 'mp3' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/空的/)
  })

  it('refuses an unknown container', async () => {
    const result = await sendVoiceToBridge(config, { key: 'group:1', audio: 'AAAA', format: 'flac' as never })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/不支持的音频格式/)
  })

  it('refuses audio over the size cap', async () => {
    const oversized = Buffer.alloc(9 * 1024 * 1024, 1).toString('base64')
    const result = await sendVoiceToBridge(config, { key: 'group:1', audio: oversized, format: 'mp3' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/上限/)
  })
})
