// Unit tests for helper-tools.mjs — run with: node --test src/helper-tools.test.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'
import { handleHelperTool, helperToolDefs, isoWeekNumber, resolveHelperPaths } from './helper-tools.mjs'

function makeWorkspace() {
  const root = mkdtempSync(join(tmpdir(), 'airi-helper-'))
  const dataDir = join(root, 'headless-data')
  const workspaceDir = join(dataDir, 'workspace')
  return {
    root,
    cfg: { dataDir, workspaceDir, schedulesFile: join(dataDir, 'schedules', 'schedules.json') },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  }
}

describe('helper_now', () => {
  it('formats Asia/Shanghai time, weekday and a natural sentence', async () => {
    const ws = makeWorkspace()
    // 2026-11-30T09:45:41Z == 17:45:41 in Asia/Shanghai (UTC+8).
    const r = await handleHelperTool('helper_now', {}, { cfg: ws.cfg, now: new Date('2026-11-30T09:45:41Z') })
    ws.cleanup()

    assert.equal(r.ok, true)
    assert.equal(r.timestamp, '2026-11-30 17:45:41')
    assert.equal(r.iso, '2026-11-30T17:45:41+08:00')
    assert.equal(r.weekday, '星期一')
    assert.equal(r.timezone, 'Asia/Shanghai')
    assert.equal(r.utcOffset, '+08:00')
    assert.match(r.sentence, /^现在是 11 月 30 日星期一晚上 17:45$/)
  })

  it('never reports hour 24 for midnight', async () => {
    const ws = makeWorkspace()
    const r = await handleHelperTool('helper_now', {}, { cfg: ws.cfg, now: new Date('2026-11-30T16:00:00Z') })
    ws.cleanup()
    assert.equal(r.timestamp, '2026-12-01 00:00:00')
    assert.match(r.sentence, /凌晨 00:00$/)
  })
})

describe('helper_tool_defs', () => {
  it('exposes exactly the five helper tools with schemas', () => {
    const names = helperToolDefs.map(t => t.name)
    assert.deepEqual(names, ['helper_now', 'helper_daily', 'helper_weather', 'helper_note_add', 'helper_note_list'])
    for (const def of helperToolDefs) {
      assert.equal(typeof def.description, 'string')
      assert.ok(def.description.length > 0)
      assert.equal(def.inputSchema.type, 'object')
    }
    const add = helperToolDefs.find(t => t.name === 'helper_note_add')
    assert.deepEqual(add.inputSchema.required, ['text'])
  })
})

describe('helper_weather', () => {
  it('returns {ok:false,error} instead of throwing when the network fails', async () => {
    const ws = makeWorkspace()
    const r = await handleHelperTool('helper_weather', { city: '上海' }, {
      cfg: ws.cfg,
      fetchImpl: async () => { throw new Error('getaddrinfo ENOTFOUND geocoding-api.open-meteo.com') },
    })
    ws.cleanup()

    assert.equal(r.ok, false)
    assert.match(r.error, /天气查询失败/)
    assert.match(r.error, /ENOTFOUND/)
    assert.equal(r.queriedAt.length > 0, true)
  })

  it('treats a non-2xx HTTP reply as a failure, not a crash', async () => {
    const ws = makeWorkspace()
    const r = await handleHelperTool('helper_weather', {}, {
      cfg: ws.cfg,
      fetchImpl: async () => ({ ok: false, status: 429, statusText: 'Too Many Requests' }),
    })
    ws.cleanup()
    assert.equal(r.ok, false)
    assert.match(r.error, /HTTP 429/)
  })

  it('maps mocked Open-Meteo payloads into a Chinese summary', async () => {
    const ws = makeWorkspace()
    const calls = []
    const fetchImpl = async (url) => {
      calls.push(String(url))
      if (String(url).includes('geocoding-api')) {
        return { ok: true, json: async () => ({ results: [{ name: '上海', admin1: '上海市', country: '中国', latitude: 31.22, longitude: 121.46 }] }) }
      }
      return {
        ok: true,
        json: async () => ({
          timezone: 'Asia/Shanghai',
          current: { temperature_2m: 12.4, apparent_temperature: 10.1, relative_humidity_2m: 63, weather_code: 2 },
          daily: {
            time: ['2026-11-30'],
            weathercode: [61],
            temperature_2m_max: [15.2],
            temperature_2m_min: [7.8],
            precipitation_probability_max: [80],
          },
        }),
      }
    }
    const r = await handleHelperTool('helper_weather', { city: '上海', days: 3 }, { cfg: ws.cfg, fetchImpl })
    ws.cleanup()

    assert.equal(r.ok, true)
    assert.equal(r.city, '上海')
    assert.equal(r.days, 3)
    assert.equal(r.current.temperature, 12.4)
    assert.equal(r.current.weather, '多云')
    assert.equal(r.forecast[0].temperatureMax, 15.2)
    assert.match(r.summary, /当前 12\.4°C/)
    assert.match(r.summary, /降水概率 80%/)
    assert.equal(calls.length, 2)
    assert.match(calls[1], /forecast_days=3/)
  })
})

describe('helper notes', () => {
  let ws
  before(() => { ws = makeWorkspace() })
  after(() => { ws.cleanup() })

  it('rejects empty text and writes nothing', async () => {
    const r = await handleHelperTool('helper_note_add', { text: '   ' }, { cfg: ws.cfg })
    assert.equal(r.ok, false)
    assert.match(r.error, /text 不能为空/)
    assert.equal(existsSync(ws.cfg.workspaceDir + '/notes.jsonl'), false)
  })

  it('appends notes as jsonl and lists newest first', async () => {
    const a = await handleHelperTool('helper_note_add', { text: '买牛奶', tags: ['生活'] }, { cfg: ws.cfg })
    const b = await handleHelperTool('helper_note_add', { text: '给 Coffee 续豆子', tags: ['COFFEE'] }, { cfg: ws.cfg })
    const c = await handleHelperTool('helper_note_add', { text: '下午三点开会' }, { cfg: ws.cfg })
    assert.equal(a.ok, true)
    assert.equal(b.ok, true)
    assert.equal(c.ok, true)
    assert.notEqual(a.id, b.id)

    const lines = readFileSync(join(ws.cfg.workspaceDir, 'notes.jsonl'), 'utf8').trim().split('\n')
    assert.equal(lines.length, 3)
    const first = JSON.parse(lines[0])
    assert.deepEqual(Object.keys(first).sort(), ['createdAt', 'id', 'tags', 'text'])
    assert.equal(first.text, '买牛奶')

    const list = await handleHelperTool('helper_note_list', {}, { cfg: ws.cfg })
    assert.equal(list.ok, true)
    assert.equal(list.total, 3)
    assert.equal(list.matched, 3)
    assert.equal(list.items[0].text, '下午三点开会')
    assert.equal(list.items[2].text, '买牛奶')
  })

  it('filters case-insensitively across text and tags', async () => {
    const r = await handleHelperTool('helper_note_list', { query: 'coffee' }, { cfg: ws.cfg })
    assert.equal(r.ok, true)
    assert.equal(r.matched, 1)
    assert.equal(r.items[0].text, '给 Coffee 续豆子')
  })

  it('honours limit and reports an empty list for a missing file', async () => {
    const r = await handleHelperTool('helper_note_list', { limit: 1 }, { cfg: ws.cfg })
    assert.equal(r.items.length, 1)

    const fresh = makeWorkspace()
    const empty = await handleHelperTool('helper_note_list', {}, { cfg: fresh.cfg })
    fresh.cleanup()
    assert.equal(empty.ok, true)
    assert.equal(empty.total, 0)
    assert.deepEqual(empty.items, [])
  })
})

describe('helper_daily', () => {
  it('reports date, iso week and pending reminders from schedules.json', async () => {
    const ws = makeWorkspace()
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(join(ws.cfg.dataDir, 'schedules'), { recursive: true })
    writeFileSync(ws.cfg.schedulesFile, JSON.stringify([
      { id: 'sch-1', title: '喝水', prompt: '该喝水了', runAt: '2099-01-01T09:00:00+08:00', enabled: true },
      { id: 'sch-2', title: '旧的', prompt: '过期', runAt: '2020-01-01T09:00:00+08:00', enabled: true },
      { id: 'sch-3', title: '关掉的', prompt: '停用', runAt: '2099-01-02T09:00:00+08:00', enabled: false },
    ]), 'utf8')

    const r = await handleHelperTool('helper_daily', {}, { cfg: ws.cfg, now: new Date('2026-11-30T09:45:41Z') })
    ws.cleanup()

    assert.equal(r.ok, true)
    assert.equal(r.date, '2026-11-30')
    assert.equal(r.weekday, '星期一')
    assert.equal(r.time, '17:45:41')
    assert.equal(r.isoWeek, isoWeekNumber(2026, 11, 30))
    assert.equal(r.pendingCount, 1)
    assert.equal(r.reminders.length, 3)
    assert.equal(r.reminders[0].id, 'sch-2') // sorted by runAt ascending
    assert.match(r.summary, /今年第 \d+ 周；待提醒 1 条/)
  })

  it('says clearly when schedules.json is missing instead of inventing reminders', async () => {
    const ws = makeWorkspace()
    const r = await handleHelperTool('helper_daily', {}, { cfg: ws.cfg, now: new Date('2026-11-30T09:45:41Z') })
    ws.cleanup()
    assert.equal(r.ok, true)
    assert.deepEqual(r.reminders, [])
    assert.match(r.remindersNote, /暂无定时提醒/)
  })

  it('flags unreadable schedules.json as failed', async () => {
    const ws = makeWorkspace()
    const { mkdirSync, writeFileSync } = await import('node:fs')
    mkdirSync(join(ws.cfg.dataDir, 'schedules'), { recursive: true })
    writeFileSync(ws.cfg.schedulesFile, '{not json', 'utf8')
    const r = await handleHelperTool('helper_daily', {}, { cfg: ws.cfg })
    ws.cleanup()
    assert.equal(r.ok, false)
    assert.match(r.error, /提醒列表读取失败/)
  })
})

describe('resolveHelperPaths', () => {
  it('prefers an explicit cfg and otherwise mirrors config.mjs env order', () => {
    const cfgPaths = resolveHelperPaths({}, { dataDir: 'D:/x', workspaceDir: 'D:/x/ws' })
    assert.equal(cfgPaths.notesFile.replace(/\\/g, '/'), 'D:/x/ws/notes.jsonl')

    const envPaths = resolveHelperPaths({ AIRI_DATA_DIR: 'D:/env-data', AIRI_WORKSPACE_DIR: '' })
    assert.match(envPaths.notesFile.replace(/\\/g, '/'), /^D:\/env-data\/workspace\/notes\.jsonl$/)
    assert.match(envPaths.schedulesFile.replace(/\\/g, '/'), /^D:\/env-data\/schedules\/schedules\.json$/)
  })
})
