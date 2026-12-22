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
      { id: '100000002_0_0_0_567BC219EA5D1A33B25622336A0B4C8E_0_0', md5: 'a', url: 'https://p.qpic.cn/1', desc: '九宫格恶搞银帕梗图，调侃离谱行为与围观吃瓜', uses: 0, at: 0 },
      { id: '100000002_0_0_0_B08E_0_0', md5: 'b', url: 'https://p.qpic.cn/2', desc: '粉发女孩趴在墙边，探头围观', uses: 2, at: 100 },
      { id: '100000002_0_0_0_C3A2_0_0', md5: 'c', url: 'https://p.qpic.cn/3', desc: 'X', uses: 0, at: 0 },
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
})
