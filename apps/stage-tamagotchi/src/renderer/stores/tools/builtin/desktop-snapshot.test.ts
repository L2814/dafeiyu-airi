import type { DesktopProvider, RawWindow } from '@proj-airi/stage-ui/tools/desktop-snapshot/provider'

import { DesktopCaptureUnsupportedError } from '@proj-airi/stage-ui/tools/desktop-snapshot'
import { describe, expect, it } from 'vitest'

import { desktopSnapshotTools, DESKTOP_SNAPSHOT_TOOL_NAME } from './desktop-snapshot'

const WINDOWS: RawWindow[] = [
  { title: 'Notepad', bounds: { x: 0, y: 0, width: 800, height: 600 }, focused: true, enabled: true, interactive: true },
  { title: 'Calculator', bounds: { x: 900, y: 0, width: 400, height: 300 }, enabled: true },
]

function okProvider(): DesktopProvider {
  return {
    async listWindows() {
      return WINDOWS
    },
    screenBounds() {
      return { x: 0, y: 0, width: 2560, height: 1440 }
    },
  }
}

interface SnapshotReply {
  snapshotId?: string
  focusWindow?: string
  elements?: Array<{ ref: string, name: string }>
  truncated?: boolean
  error?: { code: string, message: string }
}

async function call(provider: DesktopProvider, input: unknown = {}): Promise<SnapshotReply> {
  const [tool] = await desktopSnapshotTools({ provider })
  const result = await tool.execute!(input as never, {} as never)
  return typeof result === 'string' ? JSON.parse(result) : result as SnapshotReply
}

describe('desktopSnapshotTools', () => {
  it('registers exactly one read-only tool under the agreed name', async () => {
    const tools = await desktopSnapshotTools({ provider: okProvider() })

    expect(tools).toHaveLength(1)
    expect(tools[0].function.name).toBe(DESKTOP_SNAPSHOT_TOOL_NAME)
    expect(tools[0].function.description).toContain('Read-only')
  })

  it('returns the windows as refs the model can quote', async () => {
    const reply = await call(okProvider())

    expect(reply.error).toBeUndefined()
    expect(reply.snapshotId).toBeTruthy()
    expect(reply.focusWindow).toBe('Notepad')
    expect(reply.elements?.map(element => element.name)).toEqual(['Notepad', 'Calculator'])
    expect(reply.elements?.[0].ref).toMatch(/^@e\d+$/)
    expect(reply.truncated).toBe(false)
  })

  it('honours max_elements while keeping the reply honest about the cut', async () => {
    const reply = await call(okProvider(), { max_elements: 1 })

    expect(reply.elements).toHaveLength(1)
    expect(reply.truncated).toBe(true)
  })

  it('reports an unsupported host as UNSUPPORTED instead of an empty desktop', async () => {
    const provider: DesktopProvider = {
      async listWindows() {
        throw new DesktopCaptureUnsupportedError('No PowerShell 5.1 on this machine.')
      },
    }

    const reply = await call(provider)

    expect(reply.error?.code).toBe('UNSUPPORTED')
    expect(reply.error?.message).toContain('No PowerShell 5.1')
  })

  it('reports an unexplained capture failure as CAPTURE_FAILED', async () => {
    const provider: DesktopProvider = {
      async listWindows() {
        throw new Error('powershell exited 1')
      },
    }

    const reply = await call(provider)

    expect(reply.error?.code).toBe('CAPTURE_FAILED')
    expect(reply.error?.message).toContain('powershell exited 1')
  })

  it('rejects arguments that do not parse without touching the provider', async () => {
    let called = false
    const provider: DesktopProvider = {
      async listWindows() {
        called = true
        return WINDOWS
      },
    }

    const reply = await call(provider, { max_elements: 0 })

    expect(reply.error?.code).toBe('INVALID_ARGS')
    expect(called).toBe(false)
  })
})
