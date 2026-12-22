/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
/** The first characters of a reply, collapsed to one line. */
function openingOf(text: string, chars = 10) {
  return text.replace(/\s+/g, '').replace(/^[\u005B\u3010][^\u005D\u3011]*[\u005D\u3011]/, '').slice(0, chars)
}

/** The openings of the last `count` replies, oldest first, skipping empty ones. */
function openingsOf(replies: string[], count = 3, chars = 10) {
  return replies
    .filter(reply => typeof reply === 'string' && reply.trim().length > 0)
    .slice(-count)
    .map(reply => openingOf(reply, chars))
    .filter(opening => opening.length > 0)
}

function sharedPrefix(a: string, b: string) {
  let index = 0
  while (index < a.length && index < b.length && a[index] === b[index])
    index += 1
  return index
}

function habitPrompt(openings: string[]) {
  if (!openings.some((opening, index) => openings.slice(0, index).some(earlier => sharedPrefix(earlier, opening) >= 4)))
    return ''

  return `\n## 你最近几次开口\n${openings.map(opening => `「${opening}…」`).join('')}\n上次和上上次是从同一句话起手的。换一种开头，别每次都用同一句起手。\n`
}

const SENTENCE = /[^。！？!?…~～]*[。！？!?…~～]+|[^。！？!?…~～]+$/g

/**
 * Drops sentences she repeated inside one reply. Streaming and retries both produce this: the tail of a reply can
 * restate its head, and reading the same line twice is the clearest tell that nobody is home.
 */
function dedupeSentences(text: string) {
  const sentences = text.match(SENTENCE) ?? [text]
  const kept: string[] = []
  const seen = new Set<string>()
  for (const sentence of sentences) {
    const key = sentence.replace(/[\s。！？!?…~～]/g, '')
    if (key.length >= 4) {
      if (seen.has(key))
        continue
      seen.add(key)
    }
    kept.push(sentence)
  }
  return kept.join('')
}

function sentenceKeys(text: string) {
  return (text.match(SENTENCE) ?? []).map(sentence => sentence.replace(/[\s。！？!?…~～]/g, '')).filter(key => key.length >= 5)
}

/**
 * Sentences in the newest reply that she already used, word for word, in one of the earlier ones.
 * Deliberately exact-match: a paraphrase is her recalling, an exact sentence is a loop.
 */
function repeatedSentences(latest: string, earlier: string[], window = 6) {
  const seen = new Set(earlier.slice(-window).flatMap(sentenceKeys))
  const found: string[] = []
  for (const key of sentenceKeys(latest)) {
    if (seen.has(key) && !found.includes(key))
      found.push(key)
  }
  return found
}

/**
 * Names the loop instead of hiding it. Removing the sentence silently would leave her with the same
 * thought and one fewer way to say it; telling her is what changes the next reply.
 */
function repeatNote(latest: string, earlier: string[], window = 6) {
  const repeats = repeatedSentences(latest, earlier, window)
  if (repeats.length === 0)
    return ''

  return `\n## 你刚才重复了自己\n${repeats.slice(0, 2).map(key => `「${key}」`).join('')}这句你之前已经说过一遍了。别复述，换个说法，或者干脆不说这句。\n`
}

function normalizeReply(text: string) {
  return text.replace(/^[\u005B\u3010][^\u005D\u3011]*[\u005D\u3011]/, '').replace(/[\s。！？!?…~～，,、；;：:"'“”‘’]/g, '')
}

/**
 * The earlier reply that says exactly the same thing, or an empty string. Compared on the whole reply because a
 * companion stuck on one line often repeats two short sentences rather than one long one — neither half trips the
 * sentence-level check.
 */
function sameReplyAs(latest: string, earlier: string[], window = 6) {
  const key = normalizeReply(latest)
  if (key.length < 6)
    return ''
  return earlier.slice(-window).find(reply => normalizeReply(reply) === key) ? latest.trim() : ''
}

function sameReplyNote(latest: string, earlier: string[], window = 6) {
  const repeated = sameReplyAs(latest, earlier, window)
  if (!repeated)
    return ''

  return `
## 你刚才整句重复了
你这次回的和之前那句一模一样：「${repeated.length > 30 ? `${repeated.slice(0, 30)}…` : repeated}」。别再说同一句，说点别的，或者只应一声。
`
}

export { dedupeSentences, habitPrompt, openingOf, openingsOf, repeatNote, repeatedSentences, sameReplyAs, sameReplyNote, sentenceKeys, sharedPrefix }
