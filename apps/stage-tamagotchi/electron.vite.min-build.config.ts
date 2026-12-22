import { resolve } from 'node:path'

import { defineConfig } from 'electron-vite'

const root = import.meta.dirname

// Keep every bare import external; only source files and relative imports are bundled.
// This config is a build-environment diagnostic: it needs no third-party plugins.
const external = [/^[^./\u0000]/]

export default defineConfig({
  main: {
    build: {
      outDir: 'out/bundle/main',
      emptyOutDir: false,
      rolldownOptions: {
        input: resolve(root, 'src/main/index.ts'),
        external,
        output: {
          format: 'es',
          entryFileNames: 'index.mjs',
          chunkFileNames: 'chunks/[name]-[hash].mjs',
        },
      },
    },
  },
  preload: {
    build: {
      outDir: 'out/bundle/preload',
      emptyOutDir: false,
      rolldownOptions: {
        input: {
          'index': resolve(root, 'src/preload/index.ts'),
          'beat-sync': resolve(root, 'src/preload/beat-sync.ts'),
        },
        external,
        output: {
          format: 'es',
          entryFileNames: '[name].mjs',
        },
      },
    },
  },
})
