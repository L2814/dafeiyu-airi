/**
 * Shared speech-text normalization for Chinese-primary TTS (GPT-SoVITS / edge-tts).
 * Strips or normalizes unpronounceable symbols, kaomoji, file paths, IPs/ports, hashes,
 * LaTeX formulas, and mixed English/number combos so TTS never stalls or misreads numbers.
 */

const EMOJI_AND_SYMBOLS = /[\u203C\u2049\u2122\u2139\u2190-\u245F\u2500-\u2BFF\u3030\u303D\u3200-\u32FF\uFE00-\uFE0F\u200B-\u200D\uFEFF\uD83C-\uDBFF\uDC00-\uDFFF]+/g
const NON_ZH_SCRIPTS = /[\u3040-\u30FF\u31F0-\u31FF\uFF65-\uFF9F\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF\u0370-\u04FF\u3400-\u4DBF]+/g
const KAOMOJI_PARENS = /[（(][^）)\n]{0,40}[ω▽△∀Д皿益✿✧✦ﾟ･・｡っつづﾉノヽヾ╯︵╰｀´•̀́><*^~\\/|□○●★☆♪♫♬♡♥❥❣][^）)\n]{0,40}[）)]/g
const ASCII_KAOMOJI = /(?<![A-Za-z0-9])(?:[TQO]_[TQO]|QwQ|QAQ|OvO|UwU|owo|uwu|>_<|>ω<|T_T|X_X|-_-|\^_\^|:\)|:\(|:3|:D|:P|Orz|orz)(?![A-Za-z0-9])/g

const ZH_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']
const ZH_UNITS = ['', '十', '百', '千']
const CODE_FILE_EXT = /\.(?:vue|mjs|cjs|jsx?|tsx?|py|json|ya?ml|toml|ini|cfg|conf|ps1|bat|cmd|vbs|sh|exe|dll|so|dylib|log|txt|md|lock|tmp|db|sqlite|pth|ckpt|onnx|png|jpe?g|webp|gif|mp4|wav|mp3)$/i

function digitsToZh(digits) {
  return String(digits).replace(/\d/g, d => ZH_DIGITS[Number(d)])
}

function sectionToZh(num) {
  let s = ''
  let zero = false
  for (let i = 0; i < 4 && num > 0; i++) {
    const digit = num % 10
    num = Math.floor(num / 10)
    if (digit === 0) {
      if (s && !zero) {
        s = ZH_DIGITS[0] + s
        zero = true
      }
    }
    else {
      zero = false
      s = ZH_DIGITS[digit] + ZH_UNITS[i] + s
    }
  }
  return s
}

function intToZh(raw) {
  const str = String(raw).replace(/^0+(?=\d)/, '')
  if (/^0$/.test(str)) return '零'
  if (str.length > 8 || (String(raw).length > 1 && String(raw).startsWith('0')))
    return digitsToZh(raw)
  const n = Number(str)
  if (!Number.isSafeInteger(n)) return digitsToZh(raw)
  if (n < 10000) {
    const out = sectionToZh(n)
    return n >= 10 && n < 20 ? out.replace(/^一十/, '十') : out
  }
  const hi = Math.floor(n / 10000)
  const lo = n % 10000
  const hiStr = sectionToZh(hi)
  const hiClean = hi >= 10 && hi < 20 ? hiStr.replace(/^一十/, '十') : hiStr
  if (lo === 0) return `${hiClean}万`
  const loStr = sectionToZh(lo)
  return lo < 1000 ? `${hiClean}万零${loStr}` : `${hiClean}万${loStr}`
}

function decimalToZh(raw, { preferDigits = false } = {}) {
  const parts = String(raw).split('.')
  if (parts.length > 2) return parts.map(p => digitsToZh(p)).join('点')
  if (parts.length === 2) {
    const intPart = preferDigits ? digitsToZh(parts[0]) : intToZh(parts[0])
    return `${intPart}点${digitsToZh(parts[1])}`
  }
  return preferDigits ? digitsToZh(raw) : intToZh(raw)
}

function formatTechNumber(raw, { modelContext = false } = {}) {
  const s = String(raw)
  if (s.includes('.')) return decimalToZh(s)
  if (s.length > 1 && s.startsWith('0')) return digitsToZh(s)
  const isRoundHundredOrThousand = /^[1-9]0{2,3}$/.test(s)
  const preferDigits = !isRoundHundredOrThousand && (s.length >= 5 || (s.length >= 3 && modelContext) || (s.length === 4 && !isRoundHundredOrThousand))
  return preferDigits ? digitsToZh(s) : intToZh(s)
}

function cleanFilePathToken(basename) {
  const stem = String(basename || '').replace(CODE_FILE_EXT, '')
  const cleaned = stem.replace(/[_-]+/g, ' ').replace(/\./g, ' ').trim()
  return /[\p{L}\p{N}]/u.test(cleaned) ? cleaned : ''
}

/** Normalize unpronounceable symbols, paths, IPs, hashes, English identifiers, and mixed numbers. */
export function normalizeSpokenContent(rawText) {
  let text = String(rawText ?? '')
  const hasChinese = /[\u4E00-\u9FFF]/.test(text)

  text = text.replace(/\$\$[\s\S]*?\$\$/g, ' ')
  text = text.replace(/\$(?=[^$\n]*[\\^_=+{}])[^$\n]{1,80}\$/g, ' ')

  text = text.replace(/https?:\/\/[^\s\u4E00-\u9FFF，。！？；：、（）()【】《》“”"']+/gi, ' ')
  text = text.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ')
  text = text.replace(/\b0x[0-9a-f]{4,}\b/gi, ' ')
  text = text.replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/gi, ' ')

  text = text.replace(
    /(?:[A-Za-z]:(?:\\{1,2}|\/)|\\{2}|(?:\.\.?|~)?\/)(?:[^\s/\\，。！？；：、（）()【】《》"'`]+(?:\\{1,2}|\/))+([^\s/\\，。！？；：、（）()【】《》"'`]+)/g,
    (_, base) => cleanFilePathToken(base),
  )

  text = text.replace(
    /\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::(\d{1,5}))?\b/g,
    (_, a, b, c, d, port) => {
      const ip = [a, b, c, d].map(digitsToZh).join('点')
      return port ? `${ip}的${digitsToZh(port)}端口` : ip
    },
  )
  text = text.replace(
    /\b([A-Za-z][A-Za-z0-9.-]{1,40}):(\d{2,5})\b/g,
    (_, host, port) => `${host.replace(/\./g, ' ')}的${digitsToZh(port)}端口`,
  )

  while (/(\d),(\d{3})\b/.test(text)) text = text.replace(/(\d),(\d{3})\b/g, '$1$2')
  text = text.replace(/([A-Za-z_][A-Za-z0-9_]*)\([^()\n]{0,24}\)/g, '$1')

  text = text.replace(/(比如|例如)\s*e\.g\.(?=\s|$|[^A-Za-z])/gi, '$1')
  text = text.replace(/\be\.g\.(?=\s|$|[^A-Za-z])/gi, hasChinese ? '比如' : 'for example')
  text = text.replace(/\bi\.e\.(?=\s|$|[^A-Za-z])/gi, hasChinese ? '也就是' : 'that is')
  text = text.replace(/\bNo\.(\d+)\b/gi, (_, n) => (hasChinese ? `第${intToZh(n)}` : `number ${n}`))
  text = text.replace(/\b([A-Za-z0-9_-]+)(?=\.(?:vue|mjs|cjs|jsx?|tsx?|py|json|ya?ml|toml|ini|cfg|conf|ps1|bat|cmd|vbs|sh|exe|dll|so|dylib|log|txt|md|lock|tmp|db|sqlite)\b)/g, (_, stem) => stem)
  text = text.replace(/\.(?:vue|mjs|cjs|jsx?|tsx?|py|json|ya?ml|toml|ini|cfg|conf|ps1|bat|cmd|vbs|sh|exe|dll|so|dylib|log|txt|md|lock|tmp|db|sqlite)\b/gi, '')
  text = text.replace(/([A-Za-z][A-Za-z0-9_-]*)\.([A-Za-z][A-Za-z0-9_-]*)/g, '$1 $2')

  text = text.replace(KAOMOJI_PARENS, ' ')
  text = text.replace(ASCII_KAOMOJI, ' ')
  text = text.replace(NON_ZH_SCRIPTS, ' ')
  text = text.replace(EMOJI_AND_SYMBOLS, ' ')

  if (hasChinese || /\d+(?:\.\d+)?\s*(?:ms|fps|GB|MB|KB|TB|°C|℃)\b/i.test(text)) {
    text = text.replace(/\b(19\d{2}|20\d{2})-(\d{1,2})-(\d{1,2})\b/g, (_, y, m, d) => `${digitsToZh(y)}年${intToZh(m)}月${intToZh(d)}日`)
    text = text.replace(/\b([A-Za-z]\d+)-(\d+)\b/g, (_, prefix, tail) => `${prefix}杠${digitsToZh(tail)}`)
    text = text.replace(/(\d+(?:\.\d+)?)(%?)\s*[~～-]\s*(\d+(?:\.\d+)?)(%?)/g, (_, a, p1, b, p2) => {
      const left = p1 ? `百分之${decimalToZh(a)}` : formatTechNumber(a)
      const right = p2 ? `百分之${decimalToZh(b)}` : formatTechNumber(b)
      return `${left}到${right}`
    })

    text = text.replace(/([A-Za-z0-9\u4E00-\u9FFF])[_-]+([A-Za-z0-9\u4E00-\u9FFF])/g, '$1 $2')
    text = text.replace(/([A-Za-z0-9\u4E00-\u9FFF])[_-]+([A-Za-z0-9\u4E00-\u9FFF])/g, '$1 $2')
    text = text.replace(/(\d+(?:\.\d+)?)\s*[×xX*]\s*(?=\d)/g, '$1乘')

    text = text.replace(/([A-Za-z0-9])\^2\b/g, '$1的平方')
    text = text.replace(/(?<=[A-Za-z0-9的平方\s])\+(?=\s*[A-Za-z0-9])/g, '加')
    text = text.replace(/(?<=[A-Za-z0-9的平方\s])=(?=\s*[A-Za-z0-9])/g, '等于')

    text = text.replace(/\bQwen(\d*)\b/gi, (_, ver) => (ver ? `千问${intToZh(ver)}` : '千问'))
    text = text.replace(/(版本(?:号)?)\s*v(\d+(?:\.\d+)+)\b/gi, (_, label, ver) => `${label}${decimalToZh(ver, { preferDigits: true })}`)
    text = text.replace(/(?<![A-Za-z0-9])v(\d+(?:\.\d+)+)\b/gi, (_, ver) => `版本${decimalToZh(ver, { preferDigits: true })}`)

    text = text.replace(/(\d+(?:\.\d+)?)\s*ms\b/gi, (_, n) => `${decimalToZh(n)}毫秒`)
    text = text.replace(/(\d+(?:\.\d+)?)\s*fps\b/gi, (_, n) => `${decimalToZh(n)}帧`)
    text = text.replace(/(\d+(?:\.\d+)?)\s*(?:secs?|s)\b/g, (_, n) => `${decimalToZh(n)}秒`)
    text = text.replace(/(\d+(?:\.\d+)?)\s*min\b/gi, (_, n) => `${decimalToZh(n)}分钟`)
    text = text.replace(/(\d+(?:\.\d+)?)\s*(?:hrs?|h)\b/gi, (_, n) => `${decimalToZh(n)}小时`)
    text = text.replace(/(\d+(?:\.\d+)?)\s*(?:°C|℃)/g, (_, n) => `${decimalToZh(n)}摄氏度`)
    text = text.replace(/(\d+(?:\.\d+)?)\s*k(?![A-Za-z0-9])/gi, (_, n) => `${decimalToZh(n)}千`)
    text = text.replace(/(\d+(?:\.\d+)?)\s*w(?![A-Za-z0-9])/gi, (_, n) => `${decimalToZh(n)}万`)
    text = text.replace(/(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB|G)\b/gi, (_, n, unit) => {
      const normalizedUnit = unit.toUpperCase() === 'G' ? 'GB' : unit.toUpperCase()
      return `${decimalToZh(n)}${normalizedUnit}`
    })

    text = text.replace(/(\d+(?:\.\d+)?)%/g, (_, n) => `百分之${decimalToZh(n)}`)

    text = text.replace(/([A-Za-z])(\d+(?:\.\d+)?)/g, (_, ch, num) => `${ch}${formatTechNumber(num, { modelContext: true })}`)
    text = text.replace(/(\d+(?:\.\d+)?)([A-Za-z])/g, (_, num, ch) => `${formatTechNumber(num)}${ch}`)

    text = text.replace(/\b\d+(?:\.\d+)?\b(?=[ \t]+[A-Za-z]|乘)|(?<=[A-Za-z][ \t]+|乘)\b\d+(?:\.\d+)?\b/g, m => formatTechNumber(m, { modelContext: m.length >= 4 && !/^[1-9]0+$/.test(m) }))
    text = text.replace(/([零一二三四五六七八九十百千万]+)\s+(?=\d+\b)/g, '$1，')
    text = text.replace(/([零一二三四五六七八九十百千万]+)\s+(?=[零一二三四五六七八九十百千万]+)/g, '$1，')
  }

  text = text.replace(/([A-Za-z0-9\u4E00-\u9FFF])[_-]+([A-Za-z0-9\u4E00-\u9FFF])/g, '$1 $2')
  text = text.replace(/([A-Za-z0-9\u4E00-\u9FFF])[_-]+([A-Za-z0-9\u4E00-\u9FFF])/g, '$1 $2')
  text = text.replace(/([^\d\s/])\/([^\d\s/])/g, '$1 $2')
  text = text.replace(/(?<!\d)\/(?!\d)/g, ' ')
  text = text.replace(/[~`@#$%^&*_+={}|\\<>[\]]+/g, ' ')

  return text
}

/** Strip markdown, stage brackets, and normalize spoken text & punctuation collisions cleanly. */
export function cleanMarkdownAndSymbolsForSpeech(rawBody, {
  codeBlockReplacement = ' ',
  stripShortParens = true,
  stripShortBrackets = true,
} = {}) {
  let body = String(rawBody ?? '')
  body = body.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  body = body.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  body = body.replace(/```[\s\S]*?```/g, codeBlockReplacement)
  body = body.replace(/`([^`]*)`/g, '$1')
  body = body.replace(/^\s{0,3}#{1,6}\s*/gm, '')
  body = body.replace(/^\s{0,3}[-*+]\s+/gm, '')
  body = body.replace(/^\s{0,3}\d+[.)、]\s+/gm, '')
  body = body.replace(/(\*\*|__)(.*?)\1/g, '$2')
  body = body.replace(/(?<![A-Za-z0-9_*])\*[^*\n]{1,24}\*(?![*A-Za-z0-9])/g, ' ')
  body = body.replace(/(?<![A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_])/g, '$1')
  body = body.replace(/~~(.*?)~~/g, '$1')
  if (stripShortParens) {
    body = body.replace(/[（(][^）)\n]{1,24}[）)]/g, ' ')
  }
  if (stripShortBrackets) {
    body = body.replace(/[[【][^\]】\n]{1,16}[\]】]/g, ' ')
  }
  body = normalizeSpokenContent(body)
  body = body
    .replace(/…{2,}|…|\.{3,}|—{1,}/g, '，')
    .replace(/。{2,}/g, '。')
    .replace(/！{2,}/g, '！')
    .replace(/？{2,}/g, '？')
    .replace(/\s*\n\s*/g, '，')
    .replace(/\s+/g, ' ')
    .replace(/，{2,}/g, '，')
    .replace(/([\u4E00-\u9FFF])\s+(?=[\u4E00-\u9FFF])/g, '$1')
    .replace(/\s*([，。！？；：、])\s*/g, '$1')
    .replace(/([，。！？；：…、])[，、]+/g, '$1')
    .replace(/[，、；]+\s*([。！？；：])/g, '$1')
    .replace(/^[，、；:：。！？\s]+/, '')
    .replace(/[，、；]\s*$/, '')
    .trim()
  return body
}
