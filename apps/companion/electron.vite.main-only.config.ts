import baseConfig from './electron.vite.config'

const base = baseConfig as any

// Build only the main process. Used by the environment-restore agent because the
// renderer side of this wrapper app is not needed to refresh out/main/index.js.
// Keeps emptyOutDir disabled so a main-only build does not wipe renderer output.
export default {
  main: {
    ...base.main,
    build: {
      ...base.main?.build,
      externalizeDeps: false,
      emptyOutDir: false,
    },
  },
}
