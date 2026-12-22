import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_TOOLS, buildCameraArgs, captureCamera, createBuiltinMcpHandler, parseDshowVideoDevices } from './builtin-mcp.mjs'
import { classifyBuiltinTool, queryToolCatalog } from './tool-catalog.mjs'

// Reserved example names only. Never copy a real device name from a local machine.
const FFMPEG_DEVICE_LIST = [
  '[in#0 @ 0000018a995b3f00] "Example Webcam 1" (video)',
  '[in#0 @ 0000018a995b3f00]   Alternative name "@device_pnp_\\\\?\\usb#vid_0000&pid_0000"',
  '[in#0 @ 0000018a995b3f00] "Example Webcam 2" (video)',
  '[in#0 @ 0000018a995b3f00] "Example Microphone" (audio)',
  '[in#0 @ 0000018a995b3f00] "Example Webcam 1" (video)',
  'Error opening input file dummy.',
].join('\n')

const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
  vi.restoreAllMocks()
})

function makeWorkspace() {
  const dir = mkdtempSync(join(tmpdir(), 'airi-camera-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Fake child_process.execFile that answers the device listing and records every call. */
function makeFakeExec(onCapture: (outPath: string) => void) {
  const calls: string[][] = []
  const execFile = async (_file: string, args: string[]) => {
    calls.push(args)
    if (args.includes('-list_devices')) return { stdout: '', stderr: FFMPEG_DEVICE_LIST }
    onCapture(args[args.length - 1])
    return { stdout: '', stderr: '' }
  }
  return { calls, execFile }
}

describe('camera_look builtin tool', () => {
  it('is listed in BUILTIN_TOOLS with the expected schema', () => {
    const tool = BUILTIN_TOOLS.find(t => t.name === 'camera_look')
    expect(tool).toBeTruthy()
    expect(tool.description).toContain('read')
    expect(tool.description).toContain('摄像头')
    expect(tool.inputSchema.type).toBe('object')
    expect(tool.inputSchema.properties.device.type).toBe('string')
    expect(tool.inputSchema.properties.device.description).toContain('默认第一台')
  })

  it('parses video device names from ffmpeg dshow output', () => {
    expect(parseDshowVideoDevices(FFMPEG_DEVICE_LIST)).toEqual(['Example Webcam 1', 'Example Webcam 2'])
    expect(parseDshowVideoDevices('"mic" (audio)\n"alt" (none)')).toEqual([])
    expect(parseDshowVideoDevices('')).toEqual([])
  })

  it('is classified as a workspace tool and reachable by the 摄像头 keyword alias', () => {
    expect(classifyBuiltinTool('camera_look')).toBe('workspace')
    const dir = makeWorkspace()
    const catalog = queryToolCatalog({ workspaceDir: dir }, { query: '摄像头' }, { builtinTools: BUILTIN_TOOLS })
    expect(catalog.matchedNames).toContain('camera_look')
  })

  it('returns a Windows-only error on non-Windows platforms', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const dir = makeWorkspace()
    const handler = createBuiltinMcpHandler({ workspaceDir: dir }, { nodeRegistry: { list: () => [], findToolOwner: () => null } })
    const res = await handler.callTool('camera_look', {})
    expect(res).toEqual({ ok: false, error: 'camera_look is Windows-only (current platform: linux)' })
  })
})

describe('buildCameraArgs', () => {
  it('keeps spaces in the device name inside a single argv entry', () => {
    const args = buildCameraArgs('Example Webcam 1', 'C:\\ws\\camera\\camera-1.jpg')
    expect(args).toEqual([
      '-hide_banner',
      '-loglevel',
      'error',
      '-f',
      'dshow',
      '-i',
      'video=Example Webcam 1',
      '-frames:v',
      '1',
      '-y',
      'C:\\ws\\camera\\camera-1.jpg',
    ])
  })

  it('escapes colons in the device name for the dshow input spec', () => {
    const args = buildCameraArgs('Example Cam: USB', 'out.jpg')
    expect(args[args.indexOf('-i') + 1]).toBe('video=Example Cam\\: USB')
  })
})

describe('captureCamera', () => {
  it('captures a JPEG and checks the FF D8 marker', async () => {
    const dir = makeWorkspace()
    const fake = makeFakeExec(outPath => writeFileSync(outPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])))
    const res = await captureCamera({ workspaceDir: dir }, {}, { platform: 'win32', ffmpeg: 'ffmpeg', execFile: fake.execFile })
    expect(res).toEqual({ ok: true, path: expect.stringContaining(join('camera', 'camera-')), device: 'Example Webcam 1', bytes: 6 })
    expect(existsSync(res.path)).toBe(true)
    expect(fake.calls[1].at(-1)).toBe(res.path)
  })

  it('matches the device substring case-insensitively', async () => {
    const dir = makeWorkspace()
    const fake = makeFakeExec(outPath => writeFileSync(outPath, Buffer.from([0xff, 0xd8, 0xff, 0xe0])))
    const res = await captureCamera({ workspaceDir: dir }, { device: 'example webcam 2' }, { platform: 'win32', ffmpeg: 'ffmpeg', execFile: fake.execFile })
    expect(res.ok).toBe(true)
    expect(res.device).toBe('Example Webcam 2')
  })

  it('reports a missing ffmpeg binary', async () => {
    const dir = makeWorkspace()
    const enoent = Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' })
    const res = await captureCamera({ workspaceDir: dir }, {}, {
      platform: 'win32',
      ffmpeg: 'ffmpeg',
      execFile: async () => {
        throw enoent
      },
    })
    expect(res).toEqual({ ok: false, error: 'ffmpeg not found (ffmpeg). Install ffmpeg and add it to PATH, or set AIRI_FFMPEG to the ffmpeg executable path.' })
  })

  it('reports no devices with the ffmpeg output tail', async () => {
    const dir = makeWorkspace()
    const stderr = `${'x'.repeat(500)}\nError opening input file dummy.\n`
    const res = await captureCamera({ workspaceDir: dir }, {}, {
      platform: 'win32',
      ffmpeg: 'ffmpeg',
      execFile: async () => ({ stdout: '', stderr }),
    })
    expect(res.ok).toBe(false)
    expect(res.error).toContain('no camera devices found')
    expect(res.error).toContain('Error opening input file dummy.')
    expect(res.error.length).toBeLessThan(300 + 120)
  })

  it('lists the available devices when the requested device does not match', async () => {
    const dir = makeWorkspace()
    const res = await captureCamera({ workspaceDir: dir }, { device: 'Missing Cam' }, {
      platform: 'win32',
      ffmpeg: 'ffmpeg',
      execFile: async () => ({ stdout: '', stderr: FFMPEG_DEVICE_LIST }),
    })
    expect(res).toEqual({ ok: false, error: 'camera device not found: Missing Cam. Available: Example Webcam 1, Example Webcam 2' })
  })

  it('removes a partial file when ffmpeg fails', async () => {
    const dir = makeWorkspace()
    let outPath = ''
    const res = await captureCamera({ workspaceDir: dir }, {}, {
      platform: 'win32',
      ffmpeg: 'ffmpeg',
      execFile: async (_file: string, args: string[]) => {
        if (args.includes('-list_devices')) return { stdout: '', stderr: FFMPEG_DEVICE_LIST }
        outPath = args[args.length - 1]
        writeFileSync(outPath, Buffer.from([0xff, 0xd8, 0x00]))
        throw Object.assign(new Error('Command failed'), { stderr: 'Error opening device\n' })
      },
    })
    expect(res).toEqual({ ok: false, error: 'Error opening device' })
    expect(outPath).not.toBe('')
    expect(existsSync(outPath)).toBe(false)
  })

  it('rejects a capture without the JPEG marker and removes the file', async () => {
    const dir = makeWorkspace()
    let outPath = ''
    const res = await captureCamera({ workspaceDir: dir }, {}, {
      platform: 'win32',
      ffmpeg: 'ffmpeg',
      execFile: async (_file: string, args: string[]) => {
        if (args.includes('-list_devices')) return { stdout: '', stderr: FFMPEG_DEVICE_LIST }
        outPath = args[args.length - 1]
        writeFileSync(outPath, 'not-a-jpeg')
        return { stdout: '', stderr: '' }
      },
    })
    expect(res).toEqual({ ok: false, error: 'camera capture produced an unreadable JPEG (missing FF D8 header)' })
    expect(existsSync(outPath)).toBe(false)
  })
})
