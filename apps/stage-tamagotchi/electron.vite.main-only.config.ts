// Main-only build config for fast iteration on main-process services (native QQ).
// Builds ONLY the main bundle + launcher; renderer/preload outputs stay untouched.
// emptyOutDir:false is critical: ErgosphereMain points main's outDir at the whole
// out/ directory, and vite would otherwise wipe out/bundle/renderer + preload.
// Usage: node_modules\.bin\electron-vite.cmd build -c electron.vite.main-only.config.ts
import baseConfig from './electron.vite.config'

const base = baseConfig as { main: Record<string, any> }

export default {
  main: {
    ...base.main,
    build: {
      ...base.main.build,
      emptyOutDir: false,
    },
  },
}