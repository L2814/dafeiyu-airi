import { createServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadHeadlessConfig } from './config.mjs'
import {
  applyRegexPipeline,
  buildPromptMessages,
  compilePromptPack,
  createDefaultBigFatFishSuite,
  encodePngTextChunk,
  ensurePersonaPack,
  extractCardJsonFromPng,
  importSillyTavernArtifact,
  sanitizeSpeechText,
  selectWorldEntries,
} from './prompt-orchestration.mjs'
import { createHeadlessServer } from './server.mjs'

const cleanups = []
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()()
  }
})

/** Construct a valid minimal PNG buffer carrying given `tEXt` metadata chunks. */
function buildMockPngCard(textChunks) {
  const sig = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
  const ihdr = Buffer.from([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 0x90, 0x77, 0x53, 0xDE])
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82])
  const chunks = Object.entries(textChunks).map(([k, v]) => encodePngTextChunk(k, Buffer.from(JSON.stringify(v), 'utf8').toString('base64')))
  return Buffer.concat([sig, ihdr, ...chunks, iend])
}

describe('SillyTavern importers, WorldBook, Regex & PromptCompiler', () => {
  it('parses SillyTavern PNG chara/ccv3 (preferring ccv3), embedded World Book & Regex scripts cleanly', () => {
    const dir = makeTempDir('airi-st-png-')
    const cfg = loadHeadlessConfig({ AIRI_DATA_DIR: dir, AIRI_PORT: '0', AIRI_NO_DESKTOP_AUTODETECT: '1' })
    const png = buildMockPngCard({
      chara: { spec: 'chara_card_v2', data: { name: '旧版名字', description: '旧描述' } },
      ccv3: {
        spec: 'chara_card_v3',
        data: {
          name: '深海大肥鱼',
          description: '一条住在桌面的小鲸鱼',
          personality: '嘴硬心软',
          creator_notes: 'SECRET_METADATA_MUST_NOT_INJECT',
          mes_example: '<START>\n{{user}}: 早呀\n{{char}}: 才刚醒 吵啥',
          character_book: {
            entries: {
              0: { uid: 0, key: ['早呀', '午安'], content: '被问候时只哼一声再回应', constant: false, order: 90 },
            },
          },
          extensions: {
            regex_scripts: [
              { scriptName: '去括号旁白', findRegex: '/（[^）]+）/g', replaceString: '', placement: [2] },
            ],
          },
        },
      },
    })

    const decoded = extractCardJsonFromPng(png)
    expect(decoded.data.name).toBe('深海大肥鱼')

    const res = importSillyTavernArtifact(cfg, { rawBuffer: png })
    expect(res.kind).toBe('card')
    expect(res.cardName).toBe('深海大肥鱼')
    expect(res.worldImported).toBe(1)
    expect(res.regexImported).toBe(1)

    const pack = ensurePersonaPack(cfg)
    const compiled = compilePromptPack(pack, { channel: 'studio', userInput: '早呀！' })
    expect(compiled.charName).toBe('深海大肥鱼')
    expect(compiled.systemPrompt).not.toContain('SECRET_METADATA_MUST_NOT_INJECT')
    expect(compiled.trace.matchedWorldIds).toContain('0')
    expect(compiled.exampleMessages.length).toBe(2)

    const cleaned = applyRegexPipeline('起床啦（揉眼睛）', pack.regexRules, { placement: 'output', channel: 'studio' })
    expect(cleaned.text).toBe('起床啦')
  })

  it('enforces World Book secondary logic, channel policy separation, budget cap, and cycle-safe recursion', () => {
    const entries = [
      { id: 'c1', enabled: true, constant: true, keys: [], secondaryKeys: [], logic: 'and_any', content: '常驻锚点', priority: 100, order: 100, position: 'before_persona', recursive: false },
      { id: 'cyc-a', enabled: true, constant: false, keys: ['量子'], secondaryKeys: ['猫'], logic: 'not_any', content: '触发折叠', priority: 90, order: 90, position: 'after_persona', recursive: true },
      { id: 'cyc-b', enabled: true, constant: false, keys: ['折叠'], secondaryKeys: [], logic: 'and_any', content: '回到量子现场', priority: 80, order: 80, position: 'after_persona', recursive: true },
      { id: 'qq-only', enabled: true, constant: false, keys: ['量子'], secondaryKeys: [], logic: 'and_any', content: '只在QQ出现', priority: 70, order: 70, position: 'after_persona', channels: ['qq'], recursive: false },
      { id: 'huge', enabled: true, constant: false, keys: ['量子'], secondaryKeys: [], logic: 'and_any', content: '很长的预算测试内容'.repeat(40), priority: 10, order: 10, position: 'after_persona', recursive: false },
    ]
    const studioHit = selectWorldEntries(entries, { scanMessages: ['聊聊量子'], channel: 'studio', budgetTokens: 60 })
    const ids = studioHit.selected.map(e => e.id)
    expect(ids).toEqual(['c1', 'cyc-a', 'cyc-b']) // A -> B terminates cleanly, cyc-a never re-triggers, qq-only filtered out, huge dropped!
    expect(studioHit.dropped.some(d => d.id === 'huge' && d.reason === 'budget_exceeded')).toBe(true)

    const blockedByNot = selectWorldEntries(entries, { scanMessages: ['量子猫'], channel: 'studio', budgetTokens: 100 })
    expect(blockedByNot.selected.some(e => e.id === 'cyc-a')).toBe(false)
  })

  it('compiles Big Fat Fish suite differently for studio vs workspace and safely strips TTS & AI openers', () => {
    const suite = createDefaultBigFatFishSuite()
    const studio = compilePromptPack(suite, { channel: 'studio', userInput: '给你买了奶茶好累啊' })
    const workspace = compilePromptPack(suite, { channel: 'workspace', userInput: '有个 bug 脚本报错了' })

    expect(studio.trace.matchedWorldIds).toContain('wb-milk-tea-gift')
    expect(studio.trace.matchedWorldIds).toContain('wb-care-tired')
    expect(studio.exampleMessages.length).toBeGreaterThan(0)
    expect(workspace.exampleMessages.length).toBe(0)
    expect(workspace.systemPrompt).toContain('允许使用列表、代码块')
    expect(workspace.trace.matchedWorldIds).toContain('wb-work-serious')

    // Invalid regex never throws (failMode: 'identity'), valid regex strips AI openers, *action*, secrets, and TTS noise
    const rules = [
      ...suite.regexRules,
      { id: 'bad-rx', name: 'bad', enabled: true, scope: 'preset', placement: ['output'], pattern: '([unclosed', flags: '', replacement: 'x', failMode: 'identity' },
    ]
    const studioOut = applyRegexPipeline('好的！*摇尾巴* 我帮你看 sk-1234567890abcdef1234', rules, { placement: 'output', channel: 'studio' })
    expect(studioOut.text).not.toContain('好的！')
    expect(studioOut.text).not.toContain('*摇尾巴*')
    expect(studioOut.text).toContain('[已脱敏]')

    const cuteKeepOut = applyRegexPipeline('好的呀~ (*/ω＼*) 马上好 🐳', rules, { placement: 'output', channel: 'qq' })
    expect(cuteKeepOut.text).toBe('好的呀~ (*/ω＼*) 马上好 🐳')

    const ttsClean = applyRegexPipeline('拿去用吧（偷偷开心）*摆尾巴* 🐳 (｡･ω･｡)~ `console.log(1)` https://example.com', rules, { placement: 'tts', channel: 'studio' })
    expect(ttsClean.text).not.toContain('偷偷开心')
    expect(ttsClean.text).not.toContain('摆尾巴')
    expect(ttsClean.text).not.toContain('🐳')
    expect(ttsClean.text).not.toContain('https://example.com')

    // TG-style promptOnly regex annotates recent AI turns with <cliche>/<ai_last_output> ONLY in LLM prompt, never in outgoing replies
    const outgoingDash = applyRegexPipeline('这玩意听着多，实际也就那样——算了', rules, { placement: 'output', target: 'outgoing', channel: 'qq' })
    expect(outgoingDash.text).not.toContain('<cliche>')
    expect(outgoingDash.text).not.toContain('<ai_last_output>')

    const built = buildPromptMessages(
      compilePromptPack(suite, { channel: 'qq', userInput: '今天咋样' }),
      [
        { role: 'user', content: '这个token多吗' },
        { role: 'assistant', content: '几个亿的token听着多，实际也就那样算了' },
        { role: 'user', content: '真的吗' },
        { role: 'assistant', content: '我跟你说——别信那个' },
      ],
      { currentUserMessage: '再问一句', channel: 'qq', rules: suite.regexRules },
    )
    const annotatedAi = built.filter(m => m.role === 'assistant' && m.content.includes('<ai_last_output>'))
    expect(annotatedAi.length).toBeGreaterThanOrEqual(2)
    expect(annotatedAi[0]?.content).toContain('<cliche>几个亿的token听着多，实际也就那样算了</cliche>')
    expect(annotatedAi[1]?.content).toContain('<cliche>——</cliche>')
    // Depth 1 assistant alive anchor sits BEFORE final user turn; depth 0 post-history stays at generation edge
    expect(built.some(m => m.role === 'assistant' && m.content.includes('<cliche> 的老毛病'))).toBe(true)
    expect(built[built.length - 1]?.role).toBe('system')
    expect(built[built.length - 1]?.content).toContain('<ai_last_output>')
  })

  it('serves /persona/pack, /persona/import, /persona/compile, /persona/transform-output & cleans /tts input end-to-end', async () => {
    const dir = makeTempDir('airi-st-srv-')
    const spokenSeen = []
    const payloadSeen = []
    const ttsServer = createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      spokenSeen.push(parsed.input)
      payloadSeen.push(parsed)
      res.writeHead(200, { 'content-type': 'audio/wav' }).end(Buffer.from('RIFF_TTS'))
    })
    await new Promise(r => ttsServer.listen(0, '127.0.0.1', r))
    cleanups.push(() => new Promise(r => ttsServer.close(r)))

    const srv = await createHeadlessServer({
      AIRI_DATA_DIR: dir,
      AIRI_HOST: '127.0.0.1',
      AIRI_PORT: '0',
      AIRI_ENGINE: 'lite',
      AIRI_NO_DESKTOP_AUTODETECT: '1',
      AIRI_TTS_URL: `http://127.0.0.1:${ttsServer.address().port}`,
    })
    const started = await srv.start()
    cleanups.push(() => srv.stop())
    const base = `http://127.0.0.1:${started.port}`

    const pack0 = await fetch(`${base}/persona/pack`).then(r => r.json())
    expect(pack0.ok).toBe(true)
    expect(pack0.worldEnabledCount).toBeGreaterThanOrEqual(4)
    expect(pack0.regexEnabledCount).toBeGreaterThanOrEqual(4)

    // Import SillyTavern World Info JSON directly
    const wbImport = await fetch(`${base}/persona/import`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        entries: {
          101: { uid: 101, key: ['咖啡'], content: '不许晚上喝美式会失眠', order: 99 },
        },
      }),
    }).then(r => r.json())
    expect(wbImport.ok).toBe(true)
    expect(wbImport.kind).toBe('worldbook')
    expect(wbImport.worldImported).toBe(1)

    // Compile check
    const comp = await fetch(`${base}/persona/compile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'qq', userInput: '半夜想喝冰咖啡' }),
    }).then(r => r.json())
    expect(comp.ok).toBe(true)
    expect(comp.trace.matchedWorldIds).toContain('101')

    // /tts applies TTS regex before speaking
    const ttsRes = await fetch(`${base}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '哼，才不是关心你（小声嘀咕）*晃尾巴*', channel: 'studio' }),
    })
    expect(ttsRes.status).toBe(200)
    expect(spokenSeen[0]).toBe('哼，才不是关心你')

    const suite = createDefaultBigFatFishSuite()
    const sanitized = sanitizeSpeechText('[小声] 晚安 啦（轻声）[多余标签]*晃尾巴*', {
      regexRules: suite.regexRules,
      channel: 'studio',
      preserveToneMarker: true,
    })
    expect(sanitized).toBe('[小声] 晚安啦')
    const strippedTone = sanitizeSpeechText('[小声] 晚安啦', {
      regexRules: suite.regexRules,
      channel: 'studio',
      preserveToneMarker: false,
    })
    expect(strippedTone).toBe('晚安啦')

    const slowRes = await fetch(`${base}/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: '[困] 早点 睡（打哈欠）', speed: 0.88, channel: 'studio' }),
    })
    expect(slowRes.status).toBe(200)
    expect(spokenSeen[1]).toBe('[困] 早点睡')
    expect(payloadSeen[1].speed).toBe(0.88)

    // Toggle a built-in WorldBook / Regex rule and verify pack summary reflects it
    const deepCheck = await fetch(`${base}/persona/compile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'qq', userInput: '说说它底层原理，认真深入聊聊', userName: '群友辉夜' }),
    }).then(r => r.json())
    expect(deepCheck.trace.matchedWorldIds).toContain('wb-deep-mode')
    expect(deepCheck.trace.matchedWorldIds).toContain('wb-qq-peer-boundary')

    const toggleRes = await fetch(`${base}/persona/toggle`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'worldbook', id: 'wb-deep-mode', enabled: false }),
    }).then(r => r.json())
    expect(toggleRes.ok).toBe(true)

    const deepAfterDisable = await fetch(`${base}/persona/compile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel: 'qq', userInput: '说说它底层原理', userName: '群友辉夜' }),
    }).then(r => r.json())
    expect(deepAfterDisable.trace.matchedWorldIds).not.toContain('wb-deep-mode')
  })

  it('normalizes unpronounceable tokens, bold/links, kaomoji, English & numbers in sanitizeSpeechText', () => {
    const suite = createDefaultBigFatFishSuite()
    // Bold text must never be eaten by single-asterisk stage-action stripping
    const boldOut = applyRegexPipeline('因为我就是**专属你的**小鲸鱼呀', suite.regexRules, { placement: 'output', channel: 'studio' })
    expect(boldOut.text).toBe('因为我就是**专属你的**小鲸鱼呀')

    expect(sanitizeSpeechText('因为我就是**专属你的**小鲸鱼呀！', { regexRules: suite.regexRules })).toBe('因为我就是专属你的小鲸鱼呀！')
    expect(sanitizeSpeechText('算你超有眼光，尾巴翘上天咯 ノ', { regexRules: suite.regexRules })).toBe('算你超有眼光，尾巴翘上天咯')
    expect(sanitizeSpeechText('那个…(｀・ω・´) 我觉得 QwQ 这样好可爱 >_< ✨🐳', { regexRules: suite.regexRules })).toBe('那个，我觉得这样好可爱')
    expect(sanitizeSpeechText('路径在 E:\\airi\\apps\\stage-tamagotchi\\opencode.vue 这里哦', { regexRules: suite.regexRules })).toBe('路径在 opencode 这里哦')
    expect(sanitizeSpeechText('端口 127.0.0.1:18810 和 localhost:9880 都通了', { regexRules: suite.regexRules })).toBe('端口一二七点零点零点一的一八八一零端口和 localhost的九八八零端口都通了')
    expect(sanitizeSpeechText('RTX 4090 24G 或者 V100 32G，延迟 80ms 跑 60 FPS', { regexRules: suite.regexRules })).toBe('RTX 四零九零，二十四GB 或者 V一百，三十二GB，延迟八十毫秒跑六十帧')
    expect(sanitizeSpeechText('Qwen4 35B A3B，有 10,000 条记录，1-2 小时，A8-1 难度 80%~90%', { regexRules: suite.regexRules })).toBe('千问四，三十五B A三B，有 10000 条记录，一到二小时，A八杠一难度百分之八十到百分之九十')
    expect(sanitizeSpeechText('看看 [这个文档](https://example.com) 和 TTS_EVIDENCE_DIR', { regexRules: suite.regexRules })).toBe('看看这个文档和 TTS EVIDENCE DIR')
    expect(sanitizeSpeechText('🐳✨ ノ ありがとう', { regexRules: suite.regexRules })).toBe('')
  })

  it('injects Live2D pose map & Conductor auto-dispatch worldbook presets on studio triggers', () => {
    const suite = createDefaultBigFatFishSuite()
    const live2dHit = selectWorldEntries(suite.worldEntries, {
      scanMessages: ['弯腰俯身把脸凑近屏幕保持久一点'],
      channel: 'studio',
      budgetTokens: 1400,
    })
    expect(live2dHit.selected.map(e => e.id)).toContain('wb-live2d-action-map')
    const live2dEntry = live2dHit.selected.find(e => e.id === 'wb-live2d-action-map')
    expect(live2dEntry?.content).toContain('"前倾"')
    expect(live2dEntry?.content).toContain('"默认手切举手"')

    const handHit = selectWorldEntries(suite.worldEntries, {
      scanMessages: ['把右手举手给我看看'],
      channel: 'studio',
      budgetTokens: 1400,
    })
    expect(handHit.selected.map(e => e.id)).toContain('wb-live2d-action-map')

    const conductorHit = selectWorldEntries(suite.worldEntries, {
      scanMessages: ['顺便排查一下语音日志并跑个全面测试'],
      channel: 'studio',
      budgetTokens: 1400,
    })
    expect(conductorHit.selected.map(e => e.id)).toContain('wb-conductor-auto')
  })
})
