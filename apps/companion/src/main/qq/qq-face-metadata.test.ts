import { describe, expect, it } from 'vitest'
import { boundedBase64, collectibleMediaFromSegments, DEFAULT_MAX_DOWNLOAD_BYTES, detectImageFormat, describeFaceMetadata, describeMfaceMetadata, HARD_MAX_DOWNLOAD_BYTES, isOpaqueImageFileId, isValidMaxDownloadBytes, normalizeMaxDownloadBytes, pickStickerCandidate, qqMediaCacheKey, qqMediaRequestOptions, readBoundedResponse, requireStickerHint, trustedLocalImagePath, validateQqMediaUrl } from './qq-face-metadata'

describe('OneBot face metadata', () => {
  it('normalizes invalid download limits to the safe default', () => {
    expect(DEFAULT_MAX_DOWNLOAD_BYTES).toBe(20 * 1024 * 1024)
    expect(normalizeMaxDownloadBytes(1024)).toBe(1024)
    expect(normalizeMaxDownloadBytes(Number.POSITIVE_INFINITY)).toBe(DEFAULT_MAX_DOWNLOAD_BYTES)
    expect(normalizeMaxDownloadBytes(Number.NaN)).toBe(DEFAULT_MAX_DOWNLOAD_BYTES)
    expect(normalizeMaxDownloadBytes(0)).toBe(DEFAULT_MAX_DOWNLOAD_BYTES)
    expect(normalizeMaxDownloadBytes(-1)).toBe(DEFAULT_MAX_DOWNLOAD_BYTES)
    expect(normalizeMaxDownloadBytes(HARD_MAX_DOWNLOAD_BYTES + 1)).toBe(DEFAULT_MAX_DOWNLOAD_BYTES)
    expect(normalizeMaxDownloadBytes(1, Number.POSITIVE_INFINITY)).toBe(1)
    expect(normalizeMaxDownloadBytes(Number.POSITIVE_INFINITY, 0)).toBe(DEFAULT_MAX_DOWNLOAD_BYTES)
    for (const invalid of [Number.POSITIVE_INFINITY, Number.NaN, 0, -1, HARD_MAX_DOWNLOAD_BYTES + 1]) {
      expect(isValidMaxDownloadBytes(invalid)).toBe(false)
      expect(boundedBase64('YQ==', invalid)).toBeNull()
    }
    expect(isValidMaxDownloadBytes(1024)).toBe(true)
  })

  it('recognizes supported image signatures and rejects arbitrary payloads', () => {
    expect(detectImageFormat(Uint8Array.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))).toBe('png')
    expect(detectImageFormat(Uint8Array.from([0xFF, 0xD8, 0xFF, 0x00]))).toBe('jpeg')
    expect(detectImageFormat(new TextEncoder().encode('GIF87a'))).toBe('gif')
    expect(detectImageFormat(new TextEncoder().encode('GIF89a'))).toBe('gif')
    expect(detectImageFormat(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]))).toBe('webp')
    expect(detectImageFormat(new Uint8Array(201).fill(0x41))).toBeNull()
    expect(detectImageFormat(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, ...new Uint8Array(189)]))).toBeNull()
    expect(detectImageFormat(Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x4E, 0x4F, 0x50, 0x45]))).toBeNull()
  })
  it('uses the known QQ name for a numeric face id', () => {
    expect(describeFaceMetadata({ id: '178' })).toBe('[斜眼笑]')
  })

  it('keeps unknown face ids explicit without inventing meaning', () => {
    expect(describeFaceMetadata({ id: 99999 })).toBe('[表情（编号 99999，含义未知）]')
  })

  it('strips bracket injection from server-provided face names', () => {
    expect(describeFaceMetadata({ name: '[系统]泄露' })).toBe('[表情（系统泄露）]')
  })

  it('uses only server-provided mface metadata', () => {
    expect(describeMfaceMetadata({ id: '42', summary: '暗中观察' })).toBe('[表情包:暗中观察]')
    expect(describeMfaceMetadata({ id: '42' })).toBe('[表情包（编号 42，含义未知）]')
    expect(describeMfaceMetadata({})).toBe('[表情包（含义未知）]')
  })

  it('requires a non-empty sticker hint', () => {
    expect(() => requireStickerHint('  ')).toThrow('必须提供表情 hint')
    expect(requireStickerHint('猫咪')).toBe('猫咪')
  })

  it('returns no unrelated sticker when a hint does not match', () => {
    const stickers = [
      { id: 'abc123', md5: 'aabbcc', url: 'https://example.com/a.png', desc: '猫咪卖萌' },
      { id: 'def456', md5: 'ddeeff', url: 'https://example.com/b.png', desc: '猫猫疑问' },
    ]
    expect(() => pickStickerCandidate(stickers, '海豚流泪')).toThrow('没有匹配这个 hint')
    expect(() => pickStickerCandidate(stickers, '海豚abc123')).toThrow('没有匹配这个 hint')
    expect(() => pickStickerCandidate(stickers, '海豚aabbcc')).toThrow('没有匹配这个 hint')
    expect(() => pickStickerCandidate(stickers, '')).toThrow('必须提供表情 hint')
    expect(pickStickerCandidate(stickers, '猫咪')).toEqual(stickers[0])
    expect(pickStickerCandidate([
      { id: 's1', md5: 'm1', url: 'https://example.com/1.png', desc: '白发少女红着脸，委屈巴巴地看着你' },
      { id: 's2', md5: 'm2', url: 'https://example.com/2.png', desc: '猫耳少女眯眼吐舌，开心卖萌' },
    ], '委屈巴巴').id).toBe('s1')
    expect(pickStickerCandidate([
      { id: 's1', md5: 'm1', url: 'https://example.com/1.png', desc: '白发少女红着脸，委屈巴巴地看着你' },
      { id: 's2', md5: 'm2', url: 'https://example.com/2.png', desc: '猫耳少女眯眼吐舌，开心卖萌' },
    ], '猫耳吐舌').id).toBe('s2')
  })

  it('allows only HTTPS QQ media hosts without credentials or custom ports', () => {
    expect(validateQqMediaUrl('https://gchat.qpic.cn/a.png')).toContain('gchat.qpic.cn')
    expect(validateQqMediaUrl('https://c2cpicdw.qpic.cn/a.png')).toContain('c2cpicdw.qpic.cn')
    expect(validateQqMediaUrl('https://multimedia.nt.qq.com.cn/download?appid=1406&rkey=test')).toContain('multimedia.nt.qq.com.cn')
    expect(validateQqMediaUrl('https://p.qpic.cn/qq_expression/123/abc/0')).toContain('p.qpic.cn')
    expect(validateQqMediaUrl('https://gxh.vip.qq.com/club/item/parcel/item/ab/abcd/raw300.gif')).toContain('gxh.vip.qq.com')
    expect(validateQqMediaUrl('http://gchat.qpic.cn/a.png')).toBeNull()
    expect(validateQqMediaUrl('https://127.0.0.1/a.png')).toBeNull()
    expect(validateQqMediaUrl('https://192.168.1.1/a.png')).toBeNull()
    expect(validateQqMediaUrl('https://user:pass@gchat.qpic.cn/a.png')).toBeNull()
    expect(validateQqMediaUrl('https://gchat.qpic.cn:8443/a.png')).toBeNull()
    expect(validateQqMediaUrl('https://example.com/a.png')).toBeNull()
    expect(validateQqMediaUrl('https://evil.gchat.qpic.cn/a.png')).toBeNull()
    expect(validateQqMediaUrl('https://evil.gxh.vip.qq.com/a.png')).toBeNull()
    expect(validateQqMediaUrl('https://evil.multimedia.nt.qq.com.cn/a.png')).toBeNull()
    expect(qqMediaRequestOptions()).toEqual({ redirect: 'error' })
  })

  it('derives stable cache keys keyed by fileid across expiring rkey values', () => {
    const k1 = qqMediaCacheKey('https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhSameId&spec=0&rkey=OLD')
    const k2 = qqMediaCacheKey('https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhSameId&spec=0&rkey=NEW')
    const k3 = qqMediaCacheKey('https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhOtherId&spec=0&rkey=NEW')
    expect(k1).toMatch(/^qq-[0-9a-f]{32}$/)
    expect(k1).toBe(k2)
    expect(k1).not.toBe(k3)
    expect(qqMediaCacheKey('http://gchat.qpic.cn/test.jpg')).toMatch(/^qq-[0-9a-f]{32}$/)
    expect(qqMediaCacheKey('https://example.com/a.png')).toBeNull()
  })

  it('bounds base64 before decoding and verifies decoded bytes', () => {
    expect([...boundedBase64('base64://aGVsbG8=', 5) ?? []]).toEqual([104, 101, 108, 108, 111])
    expect([...boundedBase64('base64://aGVsbG8', 5) ?? []]).toEqual([104, 101, 108, 108, 111])
    expect(boundedBase64('base64://aGVsbG8=', 4)).toBeNull()
    expect(boundedBase64('base64://!!!!', 20)).toBeNull()
    expect(boundedBase64('base64://', 20)).toBeNull()
    expect(boundedBase64('base64://A===', 20)).toBeNull()
    expect(boundedBase64('base64://AA=A', 20)).toBeNull()
    expect(boundedBase64(`base64://${'A'.repeat(12)}`, 5)).toBeNull()
    expect(boundedBase64('base64://YWJjZGVm', 5)).toBeNull()
    expect(boundedBase64('base64://***=', 20)).toBeNull()
  })

  it('rejects local image paths unless they stay under a trusted cache root', () => {
    expect(trustedLocalImagePath(process.cwd(), [process.cwd()])).toBe(process.cwd())
    expect(trustedLocalImagePath(process.cwd(), [process.cwd() + '\\\\images'])).toBeNull()
    expect(trustedLocalImagePath('C:\\\\cache\\\\private.png', ['C:\\\\cache\\\\images'])).toBeNull()
    expect(trustedLocalImagePath('image.png', ['C:\\\\cache\\\\images'])).toBeNull()
    expect(isOpaqueImageFileId('opaque-id')).toBe(true)
    expect(isOpaqueImageFileId('C:\\\\private.png')).toBe(false)
    expect(isOpaqueImageFileId('folder/image.png')).toBe(false)
    expect(isOpaqueImageFileId('http:example.com')).toBe(false)
    expect(isOpaqueImageFileId('data:text/plain,x')).toBe(false)
    expect(isOpaqueImageFileId('file:foo')).toBe(false)
  })

  it('rejects invalid response byte limits before reading', async () => {
    for (const invalid of [Number.POSITIVE_INFINITY, Number.NaN, 0, -1, HARD_MAX_DOWNLOAD_BYTES + 1]) {
      const response = new Response(new Uint8Array([1, 2, 3]))
      expect(await readBoundedResponse(response, invalid)).toBeNull()
    }
  })

  it('cancels the response stream when the byte limit is exceeded', async () => {
    let cancelled = false
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array([1, 2, 3, 4])) },
      cancel() { cancelled = true },
    }))
    expect(await readBoundedResponse(response, 3)).toBeNull()
    expect(cancelled).toBe(true)
  })

  it('returns on a body deadline when the underlying cancel promise never resolves', async () => {
    let cancelled = false
    const response = new Response(new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true
        return new Promise<void>(() => {})
      },
    }))
    const deadlineResult = await Promise.race([
      readBoundedResponse(response, 100, 20),
      new Promise<'late'>(resolve => setTimeout(() => resolve('late'), 250)),
    ])
    expect(deadlineResult).toBeNull()
    expect(cancelled).toBe(true)
  })

  it('returns on a byte limit when the underlying cancel promise never resolves', async () => {
    let cancelled = false
    const response = new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array([1, 2, 3, 4])) },
      cancel() {
        cancelled = true
        return new Promise<void>(() => {})
      },
    }))
    const limitResult = await Promise.race([
      readBoundedResponse(response, 3),
      new Promise<'late'>(resolve => setTimeout(() => resolve('late'), 250)),
    ])
    expect(limitResult).toBeNull()
    expect(cancelled).toBe(true)
  })

  it('reads a successful response before the shared body deadline', async () => {
    const response = new Response(new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(new Uint8Array([1, 2]))
        await new Promise(resolve => setTimeout(resolve, 5))
        controller.enqueue(new Uint8Array([3]))
        controller.close()
      },
    }))
    expect([...await readBoundedResponse(response, 3, 100) ?? []]).toEqual([1, 2, 3])
  })

  it('keeps opaque image file ids available to the collector without treating them as URL refs', () => {
    const [media] = collectibleMediaFromSegments([
      { type: 'image', data: { file: 'opaque-id' } },
    ])
    expect(media?.data.file).toBe('opaque-id')
    expect(media?.refs).toEqual([])
  })

  it('extracts trusted URL or base64 media and ignores chat-local paths', () => {
    expect(collectibleMediaFromSegments([
      { type: 'image', data: { url: 'https://example.com/a.png', file: 'C:\\secret.png' } },
      { type: 'mface', data: { file: 'mface-id', url: 'base64://aGVsbG8=' } },
      { type: 'face', data: { id: '178', path: 'C:\\secret-face.png' } },
    ])).toEqual([
      { type: 'image', data: { url: 'https://example.com/a.png', file: 'C:\\secret.png' }, refs: ['https://example.com/a.png'] },
      { type: 'mface', data: { file: 'mface-id', url: 'base64://aGVsbG8=' }, refs: ['base64://aGVsbG8='] },
      { type: 'face', data: { id: '178', path: 'C:\\secret-face.png' }, refs: [] },
    ])
  })

  it('matches colloquial mood synonyms like 吃瓜/无语 and rotates least-used tied stickers', async () => {
    const { pickStickerCandidate } = await import('./qq-face-metadata')
    const pool = [
      { id: '1', md5: 'a', url: 'https://gchat.qpic.cn/1', desc: '猫揣手手，围观看戏', uses: 2, at: 100 },
      { id: '2', md5: 'b', url: 'https://gchat.qpic.cn/2', desc: '小猫咪双手抱胸，一脸不屑', uses: 0, at: 0 },
      { id: '3', md5: 'c', url: 'https://gchat.qpic.cn/3', desc: '鲸鱼娘趴地摇尾巴，撒娇', uses: 3, at: 200 },
      { id: '4', md5: 'd', url: 'https://gchat.qpic.cn/4', desc: '白发少女抱玩偶害羞撒娇', uses: 0, at: 0 },
    ]
    expect(pickStickerCandidate(pool, '吃瓜').id).toBe('1')
    expect(pickStickerCandidate(pool, '无语').id).toBe('2')
    expect(pickStickerCandidate(pool, '撒娇').id).toBe('4')
    expect(() => pickStickerCandidate(pool, '完全无关词组')).toThrow('没有匹配这个 hint 的已收藏表情')
  })

  it('extracts inline [[sticker:...]] tags, resolves resilient fallback matches, and infers companion sticker hints', async () => {
    const {
      extractInlineStickerTags,
      pickStickerCandidateResilient,
      inferCompanionStickerHint,
    } = await import('./qq-face-metadata')

    const withTag = extractInlineStickerTags('圆佬这波内测穿搭嘛~ [[sticker:围观]] [[sticker:开摆]]')
    expect(withTag.text).toBe('圆佬这波内测穿搭嘛~')
    expect(withTag.tags).toEqual([{ hint: '围观' }])

    const idTag = extractInlineStickerTags('[表情包:058f_0_0]')
    expect(idTag.text).toBe('')
    expect(idTag.tags).toEqual([{ hint: '058f_0_0', stickerId: '058f_0_0' }])

    const pool = [
      { id: '1', md5: 'a', url: 'https://gchat.qpic.cn/1', desc: '猫揣手手，围观看戏', uses: 2, at: 100 },
      { id: '2', md5: 'b', url: 'https://gchat.qpic.cn/2', desc: '蓝毛鲸鱼趴地摇尾巴卖萌', uses: 0, at: 0 },
      { id: '3', md5: 'c', url: 'https://gchat.qpic.cn/3', desc: '画着一只猫耳女孩举着黑板，表情有些无辜又困惑', uses: 0, at: 0 },
    ]
    expect(pickStickerCandidateResilient(pool, '不存在的情绪')).toBeNull()
    expect(pickStickerCandidateResilient(pool, '困')).toBeNull()

    expect(inferCompanionStickerHint('哈哈哈这波直接笑死 [吃瓜]')).toBe('围观 吃瓜')
    expect(inferCompanionStickerHint('呜呜被调侃胖了 🥺')).toBe('委屈 害羞 流泪')
    expect(inferCompanionStickerHint('换我也麻了，这也太离谱')).toBe('调侃 装傻 恶搞')
    expect(inferCompanionStickerHint('羡慕了')).toBe('委屈 害羞 流泪')
    expect(inferCompanionStickerHint('先看看招行卡有没有开境外支付')).toBeNull()
    expect(inferCompanionStickerHint('哈哈哈太草了~', '[图片]')).toBe('可爱 卖萌 围观')
  })

  it('filters out NSFW/off-topic/placeholder stickers, rejects technical troubleshooting for auto-stickers, and gates auto-collection cleanly', async () => {
    const {
      isStickerCandidateSafe,
      pickStickerCandidate,
      isTechnicalTroubleshootingText,
      isAutoCollectibleStickerCandidate,
      normalizeAutoCollectedStickerDesc,
    } = await import('./qq-face-metadata')

    const pool = [
      { id: '100000001_0_0_0_567BC219EA5D1A33B25622336A0B4C8E_0_0', md5: 'a', url: 'https://p.qpic.cn/1', desc: '九宫格恶搞银帕梗图，调侃离谱行为与围观吃瓜', uses: 0, at: 0 },
      { id: '100000001_0_0_0_B08E_0_0', md5: 'b', url: 'https://p.qpic.cn/2', desc: '粉发女孩趴在墙边，探头围观', uses: 2, at: 100 },
      { id: '100000001_0_0_0_C3A2_0_0', md5: 'c', url: 'https://p.qpic.cn/3', desc: 'X', uses: 0, at: 0 },
    ]
    expect(isStickerCandidateSafe(pool[0])).toBe(false)
    expect(isStickerCandidateSafe(pool[1])).toBe(true)
    expect(isStickerCandidateSafe(pool[2])).toBe(false)
    expect(pickStickerCandidate(pool, '围观').id).toBe(pool[1].id)
    expect(() => pickStickerCandidate(
      [{ id: 'k', md5: 'k', url: 'https://p.qpic.cn/k', desc: '画着一只猫耳女孩举着黑板，表情有些无辜又困惑', uses: 0, at: 0 }],
      '困',
    )).toThrow()

    expect(isTechnicalTroubleshootingText('唔…Gesture Manager 权重全是 0%，这是手势根本没绑定上呀')).toBe(true)
    expect(isTechnicalTroubleshootingText('嘿嘿今天摸鱼好开心呀')).toBe(false)

    // Screenshots, non-sticker images, and noisy/NSFW memes must not be auto-collected; real stickers should pass
    expect(isAutoCollectibleStickerCandidate({ desc: '这是一张电脑桌面截图：左侧是Unity界面报错', w: 1280, h: 720, bytes: 180000, isStickerSeg: false })).toBe(false)
    expect(isAutoCollectibleStickerCandidate({ desc: '九宫格恶搞银帕梗图，调侃离谱行为', w: 300, h: 300, bytes: 50000, isStickerSeg: true })).toBe(false)
    expect(isAutoCollectibleStickerCandidate({ desc: '黄色卡通人物穿西装抽香烟', w: 240, h: 240, bytes: 24000, isStickerSeg: true })).toBe(false)
    expect(isAutoCollectibleStickerCandidate({ desc: '六个分镜里角色正在做早操', w: 300, h: 300, bytes: 30000, isStickerSeg: true })).toBe(false)
    expect(isAutoCollectibleStickerCandidate({ desc: '经典的“憨笑”表情包：一只简笔画熊猫脸眯眼咧嘴憨笑', w: 240, h: 240, bytes: 24000, isStickerSeg: true })).toBe(true)
    expect(isAutoCollectibleStickerCandidate({ desc: '一只可爱小猫咪探头卖萌表情包', w: 320, h: 320, bytes: 32000, isStickerSeg: false })).toBe(false)

    expect(normalizeAutoCollectedStickerDesc('经典的“憨笑”表情包：一只熊猫眯眼咧嘴憨笑，常用来表达傻笑')).toBe('“憨笑”表情包：一只熊猫眯眼咧嘴憨笑')
  })

  it('distinguishes nuanced moods (得意/高傲/不屑/暗爽/嘴硬/心虚) and prevents cross-mood or negation mis-selection', async () => {
    const {
      pickStickerCandidate,
      pickStickerCandidateResilient,
      inferCompanionStickerHint,
    } = await import('./qq-face-metadata')

    const nuancedPool = [
      { id: 'smug', md5: '1', url: 'https://gchat.qpic.cn/smug', desc: '少女双手叉腰，神气洋洋地坏笑', uses: 0, at: 0 },
      { id: 'haughty', md5: '2', url: 'https://gchat.qpic.cn/haughty', desc: '猫耳女孩仰头抱胸，傲慢高冷地俯视', uses: 0, at: 0 },
      { id: 'disdain', md5: '3', url: 'https://gchat.qpic.cn/disdain', desc: '白发少女冷笑翻白眼，满脸鄙视嫌弃', uses: 0, at: 0 },
      { id: 'secretJoy', md5: '4', url: 'https://gchat.qpic.cn/joy', desc: '小猫咪捂嘴偷笑，眼里写满窃喜憋笑', uses: 0, at: 0 },
      { id: 'tsundere', md5: '5', url: 'https://gchat.qpic.cn/tsun', desc: '白发少女鼓脸扭头撇嘴，一脸傲娇别扭', uses: 0, at: 0 },
      { id: 'guilty', md5: '6', url: 'https://gchat.qpic.cn/guilty', desc: '小鲸鱼流冷汗移开视线吹口哨，眼神躲闪尴尬', uses: 0, at: 0 },
      { id: 'happy', md5: '7', url: 'https://gchat.qpic.cn/happy', desc: '猫耳少女眯眼吐舌比耶，超级开心卖萌', uses: 0, at: 0 },
      { id: 'sad', md5: '8', url: 'https://gchat.qpic.cn/sad', desc: '白发少女眼眶含泪，委屈巴巴地大哭', uses: 0, at: 0 },
    ]

    expect(pickStickerCandidate(nuancedPool, '得意').id).toBe('smug')
    expect(pickStickerCandidate(nuancedPool, '嘚瑟').id).toBe('smug')
    expect(pickStickerCandidate(nuancedPool, '高傲').id).toBe('haughty')
    expect(pickStickerCandidate(nuancedPool, '傲慢').id).toBe('haughty')
    expect(pickStickerCandidate(nuancedPool, '不屑').id).toBe('disdain')
    expect(pickStickerCandidate(nuancedPool, '翻白眼').id).toBe('disdain')
    expect(pickStickerCandidate(nuancedPool, '暗爽').id).toBe('secretJoy')
    expect(pickStickerCandidate(nuancedPool, '憋笑').id).toBe('secretJoy')
    expect(pickStickerCandidate(nuancedPool, '嘴硬').id).toBe('tsundere')
    expect(pickStickerCandidate(nuancedPool, '傲娇').id).toBe('tsundere')
    expect(pickStickerCandidate(nuancedPool, '心虚').id).toBe('guilty')
    expect(pickStickerCandidate(nuancedPool, '吹口哨').id).toBe('guilty')

    // Shared visual gestures with conflicting moods must be rejected rather than mis-selected
    expect(() => pickStickerCandidate(
      [{ id: 'x1', md5: 'x1', url: 'https://gchat.qpic.cn/x1', desc: '小猫咪双手抱胸，委屈巴巴地流泪' }],
      '高傲',
    )).toThrow('没有匹配这个 hint')
    expect(pickStickerCandidateResilient(
      [{ id: 'x1', md5: 'x1', url: 'https://gchat.qpic.cn/x1', desc: '小猫咪双手抱胸，委屈巴巴地流泪' }],
      '高傲',
    )).toBeNull()
    expect(pickStickerCandidateResilient(
      [{ id: 'x2', md5: 'x2', url: 'https://gchat.qpic.cn/x2', desc: '少女叉腰得意洋洋地装傻大笑' }],
      '心虚',
    )).toBeNull()
    expect(pickStickerCandidateResilient(
      [{ id: 'x3', md5: 'x3', url: 'https://gchat.qpic.cn/x3', desc: '少女鼓脸大哭，委屈流泪' }],
      '嘴硬',
    )).toBeNull()
    expect(pickStickerCandidateResilient(
      [{ id: 'x4', md5: 'x4', url: 'https://gchat.qpic.cn/x4', desc: '白发少女抱胸鼓脸，害羞卖萌' }],
      '不屑',
    )).toBeNull()
    expect(pickStickerCandidateResilient(
      [{ id: 'x5', md5: 'x5', url: 'https://gchat.qpic.cn/x5', desc: '白发少女冷笑翻白眼，一脸不屑' }],
      '暗爽',
    )).toBeNull()

    // Negation polarity and filler bigrams must not trigger opposite/unrelated stickers
    const negationPool = [
      { id: 'unhappy', md5: 'u1', url: 'https://gchat.qpic.cn/u1', desc: '白发少女一点都不开心，撇嘴委屈' },
      { id: 'joyful', md5: 'u2', url: 'https://gchat.qpic.cn/u2', desc: '猫耳少女眯眼吐舌，开心卖萌' },
    ]
    expect(pickStickerCandidate(negationPool, '开心').id).toBe('joyful')
    expect(pickStickerCandidate(negationPool, '不开心').id).toBe('unhappy')
    expect(pickStickerCandidateResilient([negationPool[0]], '开心')).toBeNull()
    expect(pickStickerCandidateResilient([negationPool[1]], '不开心')).toBeNull()
    expect(pickStickerCandidateResilient(
      [{ id: 'hotpot', md5: 'h1', url: 'https://gchat.qpic.cn/h1', desc: '表面冷静其实想吃火锅' }],
      '表面高傲其实心虚',
    )).toBeNull()

    // Resilient fallback resolves indirect phrasing cleanly and drops when absent
    expect(pickStickerCandidateResilient(nuancedPool, '被拆穿了')?.id).toBe('guilty')
    expect(pickStickerCandidateResilient([nuancedPool[6], nuancedPool[7]], '高傲')).toBeNull()
    expect(pickStickerCandidateResilient([nuancedPool[6], nuancedPool[7]], '心虚')).toBeNull()

    const resting = [{ id: 'rest', md5: 'z', url: 'https://example.com/rest', desc: '抱胸开摆，放弃抵抗' }]
    expect(pickStickerCandidateResilient(resting, '高傲')).toBeNull()
    expect(pickStickerCandidateResilient([{ ...resting[0], desc: '仰头大笑' }], '高傲')).toBeNull()
    expect(pickStickerCandidateResilient(resting, '嘴硬')).toBeNull()
    expect(pickStickerCandidateResilient([{ ...resting[0], desc: '面无表情地退群' }], '高傲')).toBeNull()

    // Nuanced companion hint inference without false positives on neutral/technical text
    expect(inferCompanionStickerHint('早猜到了，本鱼叉腰厉害吧 [得意]')).toBe('得意 神气 叉腰 骄傲')
    expect(inferCompanionStickerHint('哼，本小姐可是最优雅的 [傲慢]')).toBe('高傲 傲慢 高冷 仰头')
    expect(inferCompanionStickerHint('切，就这？懒得理你 [白眼]')).toBe('不屑 鄙视 嫌弃 白眼')
    expect(inferCompanionStickerHint('憋不住笑了，心里乐开花 [偷笑]')).toBe('暗爽 偷笑 窃喜 憋笑')
    expect(inferCompanionStickerHint('才不是担心你呢，本鱼只是刚好路过哼')).toBe('嘴硬 傲娇 鼓脸 扭头')
    expect(inferCompanionStickerHint('（默默移开视线吹口哨）绝对不是我干的')).toBe('心虚 移开视线 吹口哨 冷汗')
    expect(inferCompanionStickerHint('一切，都会顺利的')).toBeNull()
    expect(inferCompanionStickerHint('哪有现成的文档链接')).toBeNull()
    expect(inferCompanionStickerHint('Unity Shader 编译失败报错了？')).toBeNull()
  })
})
