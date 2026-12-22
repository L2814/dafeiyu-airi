# AIRI Code Map

This map helps you find the first file for a feature.

Use the map before searching the full repository. Trace the feature from the entrypoint to the renderer, IPC contract, tests, and build command.

## Scope

This map describes the Electron desktop app in `apps/stage-tamagotchi`.

Shared character behavior belongs in `packages/stage-ui`.
Browser-only behavior belongs in `apps/stage-web`.

## Fast Routing

| Task | Start here | Continue with |
| --- | --- | --- |
| Desktop app startup | `apps/stage-tamagotchi/src/main/index.ts` | `src/main/windows`, `src/main/services`, `src/shared` |
| Character window | `apps/stage-tamagotchi/src/main/windows/pet/index.ts` | `src/renderer/pages/index.vue`, `packages/stage-ui/src/components/scenes` |
| Main desktop page | `apps/stage-tamagotchi/src/renderer/pages/index.vue` | `src/renderer/widgets`, `packages/stage-ui` |
| Settings | `apps/stage-tamagotchi/src/renderer/pages/settings` | `src/renderer/layouts/settings.vue`, `src/main/windows/settings` |
| Fullscreen workspace | `apps/stage-tamagotchi/src/renderer/pages/index.vue` | `src/renderer/components/fullscreen`, `src/renderer/stores/fullscreen.ts`, `src/main/windows/shared/fullscreen.ts` |
| Chat and OpenCode integration | `apps/stage-tamagotchi/src/main/windows/chat/index.ts` | `src/renderer/pages/opencode.vue`, `src/renderer/components/opencode` |
| Voice input and output | `apps/stage-tamagotchi/src/renderer/composables` | `packages/audio`, `packages/stage-ui`, `src/main/services/airi` |
| QQ bridge | `apps/stage-tamagotchi/src/renderer/stores/tools/builtin/qq-bridge.ts` | `src/shared/eventa/qq-bridge.ts`, `src/main/services/airi/qq-bridge.ts` |
| QQ message projection | `apps/stage-tamagotchi/src/renderer/widgets/qq` | message projection helpers, media parsing, `QqPanel.vue` |
| Built-in tools | `apps/stage-tamagotchi/src/renderer/stores/tools` | `stores/tools/builtin`, `stores/tools/built-in.ts`, tool tests |
| Model providers | `packages/provider-inference` | provider registry, provider settings, model stores |
| Live2D rendering | `packages/stage-ui/src/components/scenes` | `packages/stage-ui-live2d/src/components/scenes/live2d` |
| Shared character state | `packages/stage-ui/src/stores` | `stores/providers`, `stores/modules`, composables |
| Electron IPC | `apps/stage-tamagotchi/src/shared/eventa` | matching main and renderer handlers |
| Tray behavior | `apps/stage-tamagotchi/src/main/tray` | `src/main/index.ts`, window managers |
| Build and release | `apps/stage-tamagotchi/electron.vite.config.ts` | package scripts, `.github/workflows` |

## Feature Chains

### Desktop Character

- Native window: `src/main/windows/pet/index.ts`
- Renderer page: `src/renderer/pages/index.vue`
- Stage component: `packages/stage-ui/src/components/scenes/Stage.vue`
- Live2D canvas: `packages/stage-ui-live2d/src/components/scenes/live2d/Canvas.vue`
- Window context: `src/renderer/window-context.ts`
- Native interaction IPC: search `petInteractive` in `src/shared` and `src/main`

For a desktop-only visual change, start in `src/renderer/pages/index.vue`.
Keep the normal main page behavior unchanged.

### Chat and OpenCode

- Window manager: `src/main/windows/chat/index.ts`
- Renderer route: `src/renderer/pages/opencode.vue`
- OpenCode components: `src/renderer/components/opencode`
- Main OpenCode service: search `createOpenCodeService` in `src/main`
- Brain connection: search `18800`, `OpenCode`, and `oc-brain` in runtime launch code

The OpenCode page and its components are protected project scope.
Do not edit them unless the owner gives a direct request for that page.

### Voice

- Renderer voice state: search `useVoiceStore` in `src/renderer` and `packages/stage-ui`
- Speech synthesis: search `synthesizeLine` and `speech` in `src/renderer` and `packages`
- Electron voice IPC: search `qqBridgeSendVoice` and `QqBridgeVoiceRequest` in `src/shared/eventa`
- Main QQ audio send: `src/main/services/airi/qq-bridge.ts`
- Native QQ audio path: `src/main/services/airi/qq-onebot/index.ts`
- Provider implementation: `packages/provider-inference/src/providers`

When a UI shows `[语音]`, inspect message media projection before changing the send pipeline.
The send path and the display path are separate.

### QQ Bridge

- Tool entry: `src/renderer/stores/tools/builtin/qq-bridge.ts`
- IPC contract: `src/shared/eventa/qq-bridge.ts`
- Main handler: `src/main/services/airi/qq-bridge.ts`
- OneBot integration: `src/main/services/airi/qq-onebot/index.ts`
- QQ widgets: `src/renderer/widgets/qq`
- Tool tests: search `qq-bridge` under `src/**/*.test.*`

Trace one request in this order:

1. Tool call.
2. Eventa contract.
3. Main handler.
4. Bridge HTTP or OneBot call.
5. Message projection.
6. QQ widget rendering.

### Built-in Tools

- Registry and defaults: `src/renderer/stores/tools/built-in.ts`
- Tool selection: `src/renderer/stores/tools`
- Tool implementations: `src/renderer/stores/tools/builtin`
- Tests: keep tests beside the implementation when possible

A tool can be present in the registry but disabled by default.
Check both registration and selection tests.

### Settings and Window Features

- Settings pages: `src/renderer/pages/settings`
- Settings layout: `src/renderer/layouts/settings.vue`
- Main settings window: `src/main/windows/settings`
- Window contracts: `src/shared/eventa`
- Tray: `src/main/tray`
- Window lifecycle: `src/main/windows/shared`

For a new settings page, add the route metadata and the settings navigation entry.

## IPC Rules

Define cross-process contracts in `apps/stage-tamagotchi/src/shared`.
Use `@moeru/eventa` for IPC and RPC.
Keep the renderer caller and main handler in the same feature map entry.

Search by the event name when the feature crosses processes.
Do not infer an IPC contract from a component name alone.

## Verification Routes

Run a focused test when the feature has one:

```sh
pnpm -F @proj-airi/stage-tamagotchi exec vitest run <path>
```

Run the desktop build after renderer or main changes:

```sh
cd apps/stage-tamagotchi
$env:NODE_OPTIONS='--import tsx'
cmd /c "node ..\..\node_modules\electron-vite\bin\electron-vite.js build"
```

Run the workspace build for the standard typecheck and build sequence:

```sh
pnpm -F @proj-airi/stage-tamagotchi build
```

Do not run `pnpm install`, `pnpm install --force`, or `pnpm up` in this repository.

## Maintenance Rules

Update this file when a feature gains a new process boundary or entrypoint.
Add the renderer file, main file, IPC contract, and focused test path.
Keep entries at feature level. Do not list every helper file.

When a feature is unclear, add a route before adding a workaround.
