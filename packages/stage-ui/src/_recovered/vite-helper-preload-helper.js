export function t(fn, ...rest) { try { return typeof fn === "function" ? fn(...rest) : fn } catch { return undefined } }
export function __vitePreload(fn, ...rest) { try { return typeof fn === "function" ? fn(...rest) : fn } catch { return undefined } }
