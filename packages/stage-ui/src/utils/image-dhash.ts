/**
 * dHash of a 9x8 greyscale grid, row major: 64 bits, one per horizontal neighbour pair.
 */
export function dhashFromGray(gray: ArrayLike<number>): string | null {
  if (!gray || gray.length < 72)
    return null
  let bits = 0n
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      const left = Number(gray[y * 9 + x] ?? 0)
      const right = Number(gray[y * 9 + x + 1] ?? 0)
      bits = (bits << 1n) | (left > right ? 1n : 0n)
    }
  }
  return bits.toString(16).padStart(16, '0')
}

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    if (!url.startsWith('data:'))
      image.crossOrigin = 'anonymous'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('the picture did not load'))
    image.src = url
  })
}

/**
 * The dHash of a picture, computed the way the QQ bridge computes it.
 *
 * The bridge shells out to ffmpeg for a 9x8 greyscale frame; here the picture is already in the
 * browser, so a canvas does the same job without a subprocess. Anything that fails (no document,
 * a picture the canvas refuses to read, a tainted canvas) returns `null`, which callers treat as
 * "no memory" rather than an error.
 */
export async function dhashOfImageUrl(url: string): Promise<string | null> {
  if (!url || typeof document === 'undefined')
    return null
  let image: HTMLImageElement
  try {
    image = await loadImage(url)
  }
  catch {
    return null
  }
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 9
    canvas.height = 8
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context)
      return null
    context.drawImage(image, 0, 0, 9, 8)
    const { data } = context.getImageData(0, 0, 9, 8)
    const gray: number[] = []
    for (let i = 0; i < 72; i += 1) {
      const r = data[i * 4] ?? 0
      const g = data[i * 4 + 1] ?? 0
      const b = data[i * 4 + 2] ?? 0
      gray.push(0.299 * r + 0.587 * g + 0.114 * b)
    }
    return dhashFromGray(gray)
  }
  catch {
    return null
  }
}
