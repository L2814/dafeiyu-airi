import type { Plugin } from 'vue'
import type { RouteRecordRaw } from 'vue-router'

import Tres from '@tresjs/core'

import { autoAnimatePlugin } from '@formkit/auto-animate/vue'
import { PiniaColada } from '@pinia/colada'
import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { settingsSearchModules } from '@proj-airi/stage-pages/settings-search'
import { backdropSurfaceHostKey } from '@proj-airi/stage-ui/composables/backdrop-surface'
import { pushToTalkTriggerKey } from '@proj-airi/stage-ui/composables/push-to-talk-trigger'
import { trackButtonPlugin } from '@proj-airi/stage-ui/directives/track-button'
import { browserAuthorizationHandler, registerAuthorizationHandler } from '@proj-airi/stage-ui/libs/auth'
import { piniaPluginTracing, setupSynced } from '@proj-airi/stage-ui/libs/pinia'
import { configureAnalyticsAdapter } from '@proj-airi/stage-ui/libs/product-signals'
import { settingsSearch } from '@proj-airi/stage-ui/libs/settings-search'
import { installCacheProbe } from './cache-probe'
import { MotionPlugin } from '@vueuse/motion'
import { createPinia } from 'pinia'
import { setupLayouts } from 'virtual:generated-layouts'
import { createApp } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import { handleHotUpdate, routes } from 'vue-router/auto-routes'

import App from './App.vue'

import { electronWindowBackdropUpdate } from '../shared/eventa'
import { nestFullscreenSurfaces } from './components/fullscreen/surfaces'
import { createWindowBackdropHost } from './composables/window-backdrop'
import { setStoreI18nFallback } from '@proj-airi/stage-ui/libs/i18n/fallback'

import { i18n } from './modules/i18n'
import { resolveRendererWindowContext } from './window-context'

import '@unocss/reset/tailwind.css'
import 'splitpanes/dist/splitpanes.css'
import 'vue-sonner/style.css'
import './styles/main.css'
import 'uno.css'
// Fonts
import '@proj-airi/font-cjkfonts-allseto/index.css'
import '@proj-airi/font-xiaolai/index.css'
import '@fontsource-variable/dm-sans/index.css'
import '@fontsource-variable/jura/index.css'
import '@fontsource-variable/quicksand/index.css'
import '@fontsource-variable/urbanist/index.css'
import '@fontsource-variable/comfortaa/index.css'
import '@fontsource/dm-serif-display/index.css'
import '@fontsource/gugi/index.css'
import '@fontsource/kiwi-maru/index.css'
import '@fontsource/m-plus-rounded-1c/index.css'
import '@fontsource/maple-mono/index.css'
import '@fontsource-variable/nunito/index.css'

configureAnalyticsAdapter(async (options) => {
  const { createOpenpanelAdapter } = await import('@proj-airi/stage-ui/libs/product-signals/openpanel')
  return createOpenpanelAdapter(options)
})
registerAuthorizationHandler(browserAuthorizationHandler)

// The settings search lists only what these modules hold. Each module decides at runtime whether it is on.
for (const [name, source] of Object.entries({
  ...settingsSearchModules,
  'modules:home-assistant': () => import('./pages/settings/modules/home-assistant.search'),
  'modules:mcp': () => import('./pages/settings/modules/mcp.search'),
}))
  settingsSearch.provide(name, source)

const windowContext = resolveRendererWindowContext()

// Only one window may put her voice into the speakers. Both the shell and the desktop window mount
// a stage, and both stages play the reply, so the same line came out twice and sounded like two
// people talking over each other. The desktop window is the one always on screen with a stage, so
// it owns the audio and the others stay silent but keep their lip sync. sessionStorage is per
// window; localStorage is shared by every window on the same origin, so it cannot carry this.
try {
  sessionStorage.setItem('runtime/audio-owner', windowContext.desktopWindow ? 'window' : 'silent')
}
catch {}

const pinia = createPinia()
// The pet process owns only ephemeral interaction state; it must not join the app-wide
// Pinia broadcast channel or pull chat/provider settings into its renderer.
const synced = windowContext.petWindow ? null : setupSynced({ leadership: windowContext.leadership })
if (synced)
  pinia.use(synced.pinia)
if (import.meta.env.DEV && !windowContext.petWindow)
  pinia.use(piniaPluginTracing)

/** The app routes with layouts. A window that hosts the fullscreen mode also routes the surfaces under its own page. */
function windowRoutes(appRoutes: RouteRecordRaw[]) {
  const withLayouts = setupLayouts(appRoutes)
  return windowContext.fullscreenHost ? nestFullscreenSurfaces(withLayouts, windowContext.fullscreenHost) : withLayouts
}

const router = createRouter({
  history: createWebHashHistory(),
  // TODO: vite-plugin-vue-layouts is long deprecated, replace with another layout solution
  routes: windowRoutes(routes as RouteRecordRaw[]),
})

if (import.meta.hot) {
  handleHotUpdate(router, (updatedRoutes) => {
    router.clearRoutes()
    for (const route of windowRoutes(updatedRoutes))
      router.addRoute(route)
  })
}

// Stores created before the first component (controllers, bootstraps) still resolve the same
// translations the UI shows.
setStoreI18nFallback(i18n)

// The provider's own prompt-cache numbers are the only honest measure of whether the head stayed
// byte-identical. Installed before the first request; it never records the text.
installCacheProbe()

const app = createApp(App)
if (synced)
  app.use(synced.vue)

app
  .use(MotionPlugin)
  // TODO: Fix autoAnimatePlugin type error
  .use(autoAnimatePlugin as unknown as Plugin)
  .use(router)
  .use(pinia)
  .use(PiniaColada)
  .use(i18n)
  .use(Tres)
  .use(trackButtonPlugin)
  // The stage window registers a global hold shortcut. Every window shares this app, so the settings window offers the mode too.
  .provide(pushToTalkTriggerKey, true)
  // Translucent surfaces in every window get native glass where the platform has it.
  .provide(backdropSurfaceHostKey, createWindowBackdropHost(useElectronEventaInvoke(electronWindowBackdropUpdate)))
  .mount('#app')

// The studio rebuilt the Live2D model from a cold archive on every entry: 45 MB zip, five PNG
// textures (one 4096×8192), moc3 — the stage stayed empty for as long as that took. Warm the
// archive and its texture bitmaps while the window is idle so the first entry starts from a warm
// cache. Data only: the prewarm never creates a renderer, and a failure leaves the cold path alone.
if (!windowContext.petWindow) setTimeout(() => {
  void (async () => {
    try {
      const { useSettingsStageModel } = await import('@proj-airi/stage-ui/stores/settings/stage-model')
      const { scheduleLive2DArchivePrewarm } = await import('@proj-airi/stage-ui-live2d/utils/live2d-zip-loader')
      // Read the URL late: the store restores the selected model asynchronously after mount.
      // Archive only (`decodeTextures: false`): decoding the five textures costs 592 MB of bitmaps for
      // this avatar and Blink discards them again before the next entry (measured: warm hits 5/5 but
      // model creation still ~2 s), so the idle work buys nothing while the first render has to upload
      // the same 592 MB anyway. Numbers: E:\MCP总线共享文件夹\任务-2026-12-05-性能\measure-after.json
      scheduleLive2DArchivePrewarm(useSettingsStageModel(pinia).stageModelSelectedUrl, { decodeTextures: false })
    }
    catch (error) {
      console.debug('[live2d] prewarm not scheduled', error)
    }
  })()
}, 1500)

// The local bridge slice publishes its speech source as an OpenAI-compatible endpoint. When that provider is
// configured, the stage speaks through it instead of the silent default, so the character has a voice out of the box.
if (!windowContext.petWindow) setTimeout(() => {
  void (async () => {
    try {
      const { useSpeechStore } = await import('@proj-airi/stage-ui/stores/modules/speech')
      const speech = useSpeechStore(pinia)
      await speech.selectSource('app-local-audio-speech')
      // The bridge advertises a single model and Windows exposes its installed voices; name both so the
      // stage can synthesize instead of failing on an empty model/voice pair.
      // edge-tts voices end in "Neural"; the local bridge routes those to Microsoft's hosted voice and
      // keeps SAPI for anything else.
      await speech.selectProviderModel('app-local-audio-speech', 'sapi-tts', process.env.AIRI_SPEECH_VOICE || 'tribbie')
      // Mirror every metered round into the sqlite ledger: localStorage is capped, this is not.
      try {
        const { setUsageLedgerSink } = await import('@proj-airi/stage-ui/stores/usage')
        const { usageLedgerRecord } = await import('../shared/eventa/usage-ledger')
        const { defineInvoke } = await import('@moeru/eventa')
        const { createContext } = await import('@moeru/eventa/adapters/electron/renderer')
        const { context } = createContext(window.electron.ipcRenderer)
        const send = defineInvoke(context, usageLedgerRecord)
        setUsageLedgerSink((entry) => {
          void send({
            id: `${entry.at}-${Math.random().toString(36).slice(2, 8)}`,
            model: entry.model,
            startedAt: new Date(entry.at).toISOString(),
            inputTokens: entry.inputTokens,
            outputTokens: entry.outputTokens,
            totalTokens: entry.totalTokens,
            costUsd: entry.costUsd,
            pricingJson: JSON.stringify({ source: 'stage-ui USAGE_RATES', usageSource: entry.usageSource }),
          }).catch(() => undefined)
        })
        console.info('[usage] rounds also land in the sqlite ledger')
      }
      catch (error) {
        console.warn('[usage] no sqlite ledger', error)
      }

      console.info('[speech] local bridge source active', {
        provider: speech.activeSpeechProvider,
        model: speech.activeSpeechModel,
        voice: speech.activeSpeechVoiceId,
      })
    }
    catch (error) {
      console.warn('[speech] local bridge source not activated', error)
    }
  })()
}, 4000)

// Hearing: Push to Talk needs a transcriber, and this machine cannot reach a hosted speech
// service. The local STT bridge answers the OpenAI audio API with faster-whisper, so a hold is
// transcribed at home. Without a configured provider the shortcut only explains itself in a toast.
setTimeout(() => {
  void (async () => {
    try {
      const [{ useHearingStore }, { useSettingsAudioDevice }, { useProviderConfigStore }] = await Promise.all([
        import('@proj-airi/stage-ui/stores/modules/hearing'),
        import('@proj-airi/stage-ui/stores/settings/audio-device'),
        import('@proj-airi/stage-ui/stores/providers/config'),
      ])
      const providers = useProviderConfigStore(pinia)
      const definitionId = 'app-local-audio-transcription'
      const baseUrl = process.env.AIRI_STT_BASE_URL || 'http://127.0.0.1:8932/v1'
      // Reuse the provider an earlier start created, so repeated starts do not pile up copies.
      let providerId = Object.values(providers.providers)
        .find(provider => provider.definitionId === definitionId
          && (provider.config as { baseUrl?: string } | undefined)?.baseUrl === baseUrl)?.id
      if (!providerId) {
        const created = await providers.addProvider(definitionId, { baseUrl })
        providerId = created.id
      }

      const hearing = useHearingStore(pinia)
      hearing.activeTranscriptionProvider = providerId
      await hearing.loadModelsForProvider(providerId)
      hearing.activeTranscriptionModel = process.env.AIRI_STT_MODEL || 'faster-whisper-small'
      // The bridge answers plain JSON, so do not ask it for verbose_json segments.
      hearing.verboseJsonNotSupported = true
      hearing.inputMode = 'push-to-talk'
      // Push to Talk stays disabled while the microphone preference is off. `listening` is
      // derived from these two flags, and it is the one the hold checks.
      const devices = useSettingsAudioDevice(pinia)
      devices.enabled = true
      devices.off = false
      console.info('[hearing] push to talk ready', {
        provider: hearing.activeTranscriptionProvider,
        model: hearing.activeTranscriptionModel,
        mode: hearing.inputMode,
        microphone: devices.listening,
      })
    }
    catch (error) {
      console.warn('[hearing] push to talk not activated', error)
    }
  })()
}, 6000)

// Screen Q&A needs a vision model. The host hands over the backend it was started with, and the renderer
// registers it as an OpenAI-compatible provider so `screen_look` captures have somewhere to go.
setTimeout(() => {
  void (async () => {
    try {
      const [{ defineInvoke }, { createContext }] = await Promise.all([
        import('@moeru/eventa'),
        import('@moeru/eventa/adapters/electron/renderer'),
      ])
      const { screenVisionConfig } = await import('../shared/eventa/screen-vision')
      const { context } = createContext(window.electron.ipcRenderer)
      const config = await defineInvoke(context, screenVisionConfig)({})
      if (!config)
        return

      const [{ useProviderConfigStore }, { useVisionStore }] = await Promise.all([
        import('@proj-airi/stage-ui/stores/providers/config'),
        import('@proj-airi/stage-ui/stores/modules/vision'),
      ])
      const providers = useProviderConfigStore(pinia)
      const vision = useVisionStore(pinia)
      // The model name can change between starts (a reasoning model returns empty descriptions), so it is
      // re-applied every time; the provider itself is reused when its base URL still matches.
      const current = vision.activeProvider ? providers.providers[vision.activeProvider] : undefined
      if (current && vision.activeModel === config.model)
        return

      const existing = Object.values(providers.providers)
        .find(entry => entry.definitionId === 'openai-compatible' && (entry.config as { baseUrl?: string }).baseUrl === config.baseUrl)
      const provider = existing ?? await providers.addProvider('openai-compatible', { baseUrl: config.baseUrl, apiKey: config.apiKey })
      vision.activeProvider = provider.id
      vision.activeModel = config.model
      console.info('[vision] screen Q&A backend ready', { provider: provider.id, model: config.model })
    }
    catch (error) {
      console.warn('[vision] backend not configured', error)
    }
  })()
}, 5000)

// Human preemption: the person always wins. Typing into any text field while the character is still
// answering stops that reply and its speech, so the character never talks over a human who has picked
// the conversation back up. This is the desktop half of the same rule the QQ send path enforces.
void (async () => {
  try {
    const { useVoiceStore } = await import('@proj-airi/stage-ui/stores/voice')
    const voice = useVoiceStore(pinia)
    let lastInterruptAt = 0
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      const tagName = target?.tagName
      const editable = tagName === 'TEXTAREA' || tagName === 'INPUT' || target?.isContentEditable === true
      if (!editable)
        return
      const turns = Array.isArray(voice.activeTurns) ? [...voice.activeTurns] : []
      if (!turns.length)
        return
      const now = Date.now()
      // One interrupt per burst of typing: the second keystroke has nothing left to stop.
      if (now - lastInterruptAt < 1500)
        return
      lastInterruptAt = now
      // `interrupt` returns two boundaries: `silenced` is the playback stopping now, `done` also
      // waits for the durable agent notification. Stopping the voice is the part the human feels.
      const interruption = voice.interrupt(turns, 'user-typing')
      void interruption.silenced.then(
        results => console.info('[preempt] user started typing; speech stopped', { turns: results.length }),
        (error: unknown) => console.warn('[preempt] interrupt failed', error),
      )
    }
    window.addEventListener('keydown', onKeyDown, true)
    console.info('[preempt] human typing interrupts the companion')
  }
  catch (error) {
    console.warn('[preempt] not wired', error)
  }
})()

// Only the window that owns the conversation runs proactivity. The desktop window is a
// picture of her standing on the wallpaper: when it also answered the QQ watcher and the
// self-thought timer, two renderers spoke different lines at the same time. One AIRI, one voice.
const ownsConversation = windowContext.leadership === 'leader-only' && !windowContext.desktopWindow

// A turn is the only thing that builds the system prompt, and the prompt is only measured when a
// turn happens. Waiting for her to feel like talking makes cache work unmeasurable, so the window
// that owns the conversation carries a manual trigger: a probe starts one turn and reads what the
// request looked like. Nothing calls it on its own.
if (ownsConversation) {
  ;(window as unknown as Record<string, unknown>).__airiTurn = async (text: string) => {
    const { useChatStore } = await import('@proj-airi/stage-ui/stores/chat')
    const { useChatSessionStore } = await import('@proj-airi/stage-ui/stores/chat/session-store')
    const chat = useChatStore()
    const sessionId = useChatSessionStore().activeSessionId
    if (!sessionId)
      return 'no session'
    await chat.notifyConversation(sessionId, { source: 'probe', text })
    return sessionId
  }
}

// Proactivity: a QQ conversation the main-process watcher flagged reaches the companion as a notice,
// but only while somebody is looking at the window. QQ_WATCH=1 turns the watcher on.
if (ownsConversation) void (async () => {
  try {
    const { useQqAttention } = await import('./composables/use-qq-attention')
    useQqAttention()
    console.info('[qq-attention] notices from the QQ watcher are wired')
  }
  catch (error) {
    console.warn('[qq-attention] not wired', error)
  }
})()

// The other half of proactivity: somebody was working next door and stopped.
if (ownsConversation) void (async () => {
  try {
    const { useDshWatch } = await import('./composables/use-dsh-watch')
    useDshWatch()
    console.info('[dsh] the coding session next door is being watched')
  }
  catch (error) {
    console.warn('[dsh] not wired', error)
  }
})()

// Where she is when she is not in the room: the main process polls the farm game and
// the room shows it; the chat only needs the one line.
if (ownsConversation) void (async () => {
  try {
    const { useFarmPresenceSync } = await import('./composables/use-farm-presence')
    useFarmPresenceSync()
    console.info('[farm-presence] the room state is mirrored into the conversation')
  }
  catch (error) {
    console.warn('[farm-presence] not wired', error)
  }
})()

// Her own track: between messages she may start a turn of her own. The planner
// keeps it rare - the gap since the last message, quiet hours, an hourly cap and
// "somebody is actually looking at the window" all have to line up.
if (ownsConversation) void (async () => {
  try {
    const { useSelfThoughts } = await import('./composables/use-self-thoughts')
    const intervalMs = Number(process.env.AIRI_THOUGHTS_INTERVAL_MS || 30_000)
    useSelfThoughts({ intervalMs: Number.isFinite(intervalMs) ? intervalMs : 30_000 })
    console.info('[self-thoughts] she may speak up on her own')
  }
  catch (error) {
    console.warn('[self-thoughts] not wired', error)
  }
})()

// Whatever she says in this window also lands in the desktop pet's bubble: the pet is a
// separate renderer with no chat store, so the reply text is broadcast rather than read.
// Leader only: every follower window would otherwise answer the same pet request.
if (!windowContext.petWindow && windowContext.leadership === 'leader-only') {
  void (async () => {
    try {
      const { usePetMirror } = await import('./composables/use-pet-mirror')
      usePetMirror({ intervalMs: 2_000 })
      console.info('[pet] her replies are mirrored onto the desktop pet')
    }
    catch (error) {
      console.warn('[pet] the mirror is not wired', error)
    }
  })()
}

// Memory extraction: the memory tools only fire when the owner says "remember this". Once she has answered,
// a small task request reads the exchange and files anything worth keeping for months. Off in one switch,
// silent when nothing new came up.
void (async () => {
  try {
    // Background cognition (memory / digest / clerk / qq / turnover / ops) makes bulk model
    // calls on a clock. Run it only in the leader window: the follower windows (desktop pet,
    // widgets) used to fire the very same periodic calls again, tripling the short-prompt
    // traffic that barely caches (ops-watch alone was a 368-token call in all 3 windows every
    // 15 min, ~8.8% hit). One leader doing the thinking is enough; followers just display.
    if (ownsConversation) {
    const { useMemoryExtraction } = await import('./composables/use-memory-extraction')
    const intervalMs = Number(process.env.AIRI_MEMORY_EXTRACTION_INTERVAL_MS || 25_000)
    useMemoryExtraction({ intervalMs: Number.isFinite(intervalMs) ? intervalMs : 25_000 })
    console.info('[memory] she files what the exchange was worth')
      const { useHistoryDigest } = await import('./composables/use-history-digest')
      useHistoryDigest({ intervalMs: Number(process.env.AIRI_DIGEST_INTERVAL_MS || 60_000) })
      console.info('[digest] older turns fold into one memory')

    // The clerk: once she has answered the owner, read what she promised and hand the
    // task to the helper agent — but only after she speaks, and only with a verbatim
    // quote from her own reply. Additive: it never touches the inline tool loop.
    const { useHelperClerk } = await import('./composables/use-helper-clerk')
    const clerkInterval = Number(process.env.AIRI_HELPER_CLERK_INTERVAL_MS || 5_000)
    useHelperClerk({ intervalMs: Number.isFinite(clerkInterval) ? clerkInterval : 5_000 })
    console.info('[helper-clerk] she speaks first, then the helper gets the job')
    }

    // The emotion contract's heartbeat: let feelings fade on their own clock so a
    // mood never sticks forever. Pure decay lives in the store; this only ticks it.
    const { useEmotionClock } = await import('./composables/use-emotion-clock')
    const emotionInterval = Number(process.env.AIRI_EMOTION_INTERVAL_MS || 30_000)
    useEmotionClock({ intervalMs: Number.isFinite(emotionInterval) ? emotionInterval : 30_000 })

    // The Stardew play loop: a chat turn ends when she writes a reply, so "go play"
    // alone only buys a few actions. This heartbeat keeps firing continuation turns
    // while a play session is active, so she actually keeps playing the farm.
    if (ownsConversation) {
      const { useStardewSession } = await import('./composables/use-stardew-session')
      const stardewInterval = Number(process.env.AIRI_STARDEW_SESSION_INTERVAL_MS || 5_000)
      useStardewSession({ intervalMs: Number.isFinite(stardewInterval) ? stardewInterval : 5_000 })
    }

    // The fast continuous play engine (stardew-play worker) plays with a compact context +
    // fast model so actions chain back-to-back. This heartbeat only observes its progress
    // (current action / turn / voice) for the stage; the worker runs the loop itself.
    const { useStardewPlay } = await import('./composables/use-stardew-play')
    const stardewPlayInterval = Number(process.env.AIRI_STARDEW_PLAY_INTERVAL_MS || 2_000)
    useStardewPlay({ intervalMs: Number.isFinite(stardewPlayInterval) ? stardewPlayInterval : 2_000 })

    // What the owner types in QQ also belongs in her memory: same extraction, tagged with the conversation it
    // came from. It reads the same read-only bridge contract as the QQ watcher, and stays off until the switch
    // `settings/memory/qq/enabled` is turned on.
    if (ownsConversation) {
    const { useMemoryQq } = await import('./composables/use-memory-qq')
    const qqInterval = Number(process.env.AIRI_MEMORY_QQ_INTERVAL_MS || 60_000)
    useMemoryQq({ intervalMs: Number.isFinite(qqInterval) ? qqInterval : 60_000 })

    // Long conversations outgrow their window: hand over to a new one instead of
    // quietly losing the beginning. Off until someone turns it on.
    const { useSessionTurnover } = await import('./composables/use-session-turnover')
    const turnoverInterval = Number(process.env.AIRI_TURNOVER_INTERVAL_MS || 5 * 60_000)
    useSessionTurnover({ intervalMs: Number.isFinite(turnoverInterval) ? turnoverInterval : 5 * 60_000 })

    // Third track: an ops model on a clock. It only ever sees numbers.
    const { useOpsWatch } = await import('./composables/use-ops-watch')
    const opsInterval = Number(process.env.AIRI_OPS_INTERVAL_MS || 15 * 60_000)
    useOpsWatch({ intervalMs: Number.isFinite(opsInterval) ? opsInterval : 15 * 60_000 })
    console.info('[memory] QQ conversations soak in while the switch is on')
    }
  }
  catch (error) {
    console.warn('[memory] extraction not wired', error)
  }
})()

// Memory: once there are more entries than fit in a prompt, the entries that matter for the
// message are recalled by embedding similarity. The key stays in the main process; this side
// only asks for vectors. A failure leaves the whole index in place, as before.
void (async () => {
  try {
    const [{ defineInvoke }, { createContext }, { memoryEmbed }, { setMemoryEmbedder }] = await Promise.all([
      import('@moeru/eventa'),
      import('@moeru/eventa/adapters/electron/renderer'),
      import('../shared/eventa/memory-embed'),
      import('@proj-airi/stage-ui/stores/modules/memory-retrieval'),
    ])
    const { context } = createContext(window.electron.ipcRenderer)
    const embed = defineInvoke(context, memoryEmbed)
    setMemoryEmbedder(async (texts) => {
      const result = await embed({ texts })
      if (!result?.ok || !result.vectors) {
        console.info('[memory] the embedder answered without vectors:', result?.error)
        return undefined
      }
      return result.vectors
    })
    console.info('[memory] retrieval by embedding is available')

  }
  catch (error) {
    console.warn('[memory] retrieval stays off, the whole index is used', error)
  }
})()

// World: the hour, the day, the city the companion shares with its owner and one small thing
// from her own day. These reach the system prompt, so she answers like someone who is here
// instead of a service that only sees the current message.
setTimeout(() => {
  void (async () => {
    try {
      const { useWorldStore } = await import('@proj-airi/stage-ui/stores/modules/world')
      const world = useWorldStore(pinia)
      const city = (process.env.AIRI_WORLD_CITY || world.city || '').trim()
      const ownerName = (process.env.AIRI_OWNER_NAME || world.ownerName || '主人').trim()
      if (city)
        world.city = city
      if (ownerName)
        world.ownerName = ownerName
      // On by default; AIRI_WORLD=0 leaves the prompt untouched.
      world.enabled = process.env.AIRI_WORLD !== '0'
      console.info('[world] the companion knows where and when she is', {
        enabled: world.enabled,
        city: world.city,
        ownerName: world.ownerName,
      })
    }
    catch (error) {
      console.warn('[world] not seeded', error)
    }
  })()
}, 5500)
