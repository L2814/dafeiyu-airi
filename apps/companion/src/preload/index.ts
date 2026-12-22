import { contextBridge, ipcRenderer } from 'electron'

// Kept intentionally tiny: the M1 build only needs the window itself. Anything
// the renderer needs from the host (model paths, brain config) is added here as
// an explicit, typed bridge instead of a general-purpose ipc escape hatch.
contextBridge.exposeInMainWorld('companionHost', {
  platform: process.platform,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  },
})

// @proj-airi/electron-vueuse resolves the eventa context from
// `window.electron.ipcRenderer`; without it any page that imports it throws at
// mount time. Expose the same shape the AIRI shell preload exposes so shared
// renderer pages can load unchanged.
contextBridge.exposeInMainWorld('electron', {
  ipcRenderer: {
    send: (channel: string, ...args: unknown[]) => ipcRenderer.send(channel, ...args),
    sendSync: (channel: string, ...args: unknown[]) => ipcRenderer.sendSync(channel, ...args),
    invoke: (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args),
    postMessage: (channel: string, message: unknown, transfer?: MessagePort[]) => ipcRenderer.postMessage(channel, message, transfer),
    // Pass the listener through untouched: @moeru/eventa's renderer adapter
    // expects `(ipcRendererEvent, inner)` and uses the event object for its
    // bookkeeping. Dropping it (the old wrapper) made restoreInner() see
    // `undefined` and every eventa reply fail with "Invalid EventaInner.".
    on: (channel: string, listener: (...args: unknown[]) => void) => {
      ipcRenderer.on(channel, listener as never)
      return () => {
        ipcRenderer.removeListener(channel, listener as never)
      }
    },
    once: (channel: string, listener: (...args: unknown[]) => void) => {
      ipcRenderer.once(channel, listener as never)
    },
    removeListener: (channel: string, listener: never) => ipcRenderer.removeListener(channel, listener),
    removeAllListeners: (channel: string) => ipcRenderer.removeAllListeners(channel),
  },
})
