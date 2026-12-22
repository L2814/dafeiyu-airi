const LEADING_TONE_TAG_RE = /^\s*[[【]\s*(小声|困|笑|累|急|安慰|问候|开心|赞|夸|感谢|惊讶|得意|谢|难过|认真|正经)\s*[\]】]\s*/
const KAOMOJI_PARENS_RE = /[（(][^）)\n]{0,40}[ω▽△∀Д皿益✿✧✦ﾟ･・｡っつづﾉノヽヾ╯︵╰｀´•̀́><*^~\\/|□○●★☆♪♫♬♡♥❥❣][^）)\n]{0,40}[）)]/g
const ASCII_KAOMOJI_RE = /(?<![A-Za-z0-9])(?:[TQO]_[TQO]|QwQ|QAQ|OvO|UwU|owo|uwu|>_<|>ω<|T_T|X_X|-_-|\^_\^|:\)|:\(|:3|:D|:P|Orz|orz)(?![A-Za-z0-9])/g
const EMOJI_AND_SYMBOLS_RE = /[\u203C\u2049\u2122\u2139\u2190-\u245F\u2500-\u2BFF\u3030\u303D\u3200-\u32FF\uFE00-\uFE0F\u200B-\u200D\uFEFF\uD83C-\uDBFF\uDC00-\uDFFF]+/g
const NON_ZH_SCRIPTS_RE = /[\u3040-\u30FF\u31F0-\u31FF\uFF65-\uFF9F\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF\u0370-\u04FF\u3400-\u4DBF]+/g
const CODE_FILE_EXT_RE = /\.(?:vue|mjs|cjs|jsx?|tsx?|py|json|ya?ml|toml|ini|cfg|conf|ps1|bat|cmd|vbs|sh|exe|dll|so|dylib|log|txt|md|lock|tmp|db|sqlite|pth|ckpt|onnx|png|jpe?g|webp|gif|mp4|wav|mp3)$/i

function cleanPathBasename(basename: string): string {
  const stem = basename.replace(CODE_FILE_EXT_RE, '')
  const cleaned = stem.replace(/[_-]+/g, ' ').replace(/\./g, ' ').trim()
  return /[\p{L}\p{N}]/u.test(cleaned) ? cleaned : ''
}

function smoothFillersForSpeech(text: string): string {
  let out = String(text || '')
  // Collapse consecutive laughs/hums (e.g. "嘿嘿哼哼，最喜欢你啦" -> "嘿嘿，最喜欢你啦") to avoid GSV onset drag loops
  out = out.replace(/(哈哈|嘿嘿|嘻嘻|呵呵|哼哼|呜呜|嗯哼|嗯嗯|唔唔)[，,\s]*(?:哈哈|嘿嘿|嘻嘻|呵呵|哼哼|呜呜|嗯哼|嗯嗯|唔唔)+/gu, '$1')
  out = out.replace(/([哈嘿嘻呵哼])\1{2,}/gu, '$1$1')
  // Strip unstable onset nasal fillers ("唔，..." / "呃，..." / "嘶，...") when followed by real content
  out = out.replace(/^(?:[唔呃嘶]+)[，,、\s]+(?=[\p{L}\p{N}])/u, '')
  // Single bare hesitation syllable with nothing meaningful to speak -> omit rather than glitch TTS
  if (/^[唔呃嘶]+$/.test(out.trim()))
    return ''
  return out.trim()
}

/**
 * Prepare desktop chat output for TTS playback & brain-server status lookup:
 * unwraps bold/links/readable inline code before stripping stage directions, kaomoji,
 * emojis, URLs, long file paths, hashes, and punctuation collisions.
 */
export function cleanTextForSpeech(raw: string): { forBrain: string, plain: string } {
  const toneMatch = LEADING_TONE_TAG_RE.exec(raw)
  const toneTag = toneMatch ? `[${toneMatch[1]}]` : ''
  const rawBody = toneMatch ? raw.slice(toneMatch[0].length) : raw

  const cleaned = rawBody
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/```[\s\S]*?```/g, '，内容在屏幕上，')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/https?:\/\/[^\s\u4E00-\u9FFF，。！？；：、（）()【】《》“”"']+/gi, ' ')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, ' ')
    .replace(/\b0x[0-9a-f]{4,}\b/gi, ' ')
    .replace(/\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{12,}\b/gi, ' ')
    .replace(
      /(?:[A-Za-z]:(?:\\{1,2}|\/)|\\{2}|(?:\.\.?|~)?\/)(?:[^\s/\\，。！？；：、（）()【】《》"'`]+(?:\\{1,2}|\/))+([^\s/\\，。！？；：、（）()【】《》"'`]+)/g,
      (_, base) => cleanPathBasename(base),
    )
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(?<![A-Za-z0-9_*])\*[^*\n]{1,24}\*(?![*A-Za-z0-9])/g, ' ')
    .replace(/(?<![A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_])/g, '$1')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(KAOMOJI_PARENS_RE, ' ')
    .replace(/[（(][^）)\n]{1,24}[）)]/g, ' ')
    .replace(/[[【][^\]】\n]{1,16}[\]】]/g, ' ')
    .replace(ASCII_KAOMOJI_RE, ' ')
    .replace(NON_ZH_SCRIPTS_RE, ' ')
    .replace(EMOJI_AND_SYMBOLS_RE, ' ')
    .replace(/[~`@#$^*_+=|<>[\]\\]+/g, ' ')
    .replace(/…{2,}|…|\.{3,}|—{1,}/g, '，')
    .replace(/。{2,}/g, '。')
    .replace(/！{2,}/g, '！')
    .replace(/？{2,}/g, '？')
    .replace(/\s*\n\s*/g, '，')
    .replace(/\s+/g, ' ')
    .replace(/([\u4E00-\u9FFF])\s+(?=[\u4E00-\u9FFF])/g, '$1')
    .replace(/\s*([，。！？；：、])\s*/g, '$1')
    .replace(/([，。！？；：…、])[，、]+/g, '$1')
    .replace(/[，、；]+\s*([。！？；：])/g, '$1')
    .replace(/^[，、；:：。！？\s]+/, '')
    .replace(/[，、；]\s*$/, '')
    .trim()
    .slice(0, 320)

  const plain = smoothFillersForSpeech(cleaned)

  return {
    forBrain: plain ? (toneTag ? `${toneTag} ${plain}` : plain) : '',
    plain,
  }
}
