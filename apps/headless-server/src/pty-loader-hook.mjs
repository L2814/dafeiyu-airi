/**
 * ESM loader resolve hook ensuring `@opencode/pty` never crashes startup on platforms
 * like Android/Termux or unsupported Linux libc combinations where `@opencode/pty-*`
 * prebuilt binaries do not exist.
 */
export async function resolve(specifier, context, nextResolve) {
  return nextResolve(specifier, context)
}

export async function load(url, context, nextLoad) {
  if (url.endsWith('/@opencode/pty/index.js') || url.endsWith('\\@opencode\\pty\\index.js')) {
    try {
      return await nextLoad(url, context)
    }
    catch {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export const binaryPath = undefined;\n',
      }
    }
  }
  return nextLoad(url, context)
}
