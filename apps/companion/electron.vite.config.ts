import Vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'
import { DownloadLive2DSDK } from '@proj-airi/unplugin-live2d-sdk'
import { defineConfig } from 'electron-vite'

// Independent companion shell: one window, the Live2D stage, and the OpenCode
// conversation. It reuses the AIRI packages, never the AIRI application shell.
export default defineConfig({
  main: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: { index: 'src/main/index.ts' },
      },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: 'src/preload/index.ts' },
      },
    },
  },
  renderer: {
    base: './',
    plugins: [
      Vue(),
      // Reuse the repository's UnoCSS config: the shared packages rely on its
      // attributify preset and the chromatic theme colors.
      UnoCSS({ configFile: '../../uno.config.ts' }),
      DownloadLive2DSDK(),
    ],
  },
})
