# UI Overlays (`UI-UX-01` / `UI-UX-02` / `UI-UX-03`)

Lightweight, reversible runtime overlay scripts for the `stage-tamagotchi` renderer (`#/opencode`).

- **`ui-ux-01.js`** — Companion view (`直播间`):
  - Real-event status capsule (`在陪你` / `让我想想…` / `正在听你说话` / `准备开口…` / `正在说话` / `声音暂时出了点问题`)
  - Read-only system status popover (fixed loopback health checks, `textContent`-only rendering, in-flight dedup, strict timeout; zero `/qq/sessions` fetch)
  - Scoped TTS voice control bar (persisted volume, `AbortController + generationId` cancel protection, `WeakSet` + `activeAudios` cleanup, non-TTS media untouched)
  - Pure-companion toggle (`收起` / `展开`) & assistant message hover quick actions (`朗读 / 复制 / 引用`)
- **`ui-ux-02.js`** — Utility tabs (`设置` / `百宝箱` / `工作舱` / `游戏库` / `VRC素材库`), strictly scoped via `[data-uiux02-tab="..."]`:
  - `设置`: fixes horizontal overflow in channel model rows + solid sea-blue primary buttons (`.uiux02-settings-primary`)
  - `百宝箱`: collapses duplicate Brain/Settings panels & gives Long-Term Memory Hall more vertical breathing room
  - `工作舱`: deterministic 2-line DSH bus summary cards with independent expand button, safe right-rail collapse
  - `游戏库`: compact offline cards with single shared notice banner & two-way status sync
  - `VRC素材库`: collapses floating corner tip pill so card #6 is unblocked, calms button palette, shrinks empty cover boxes

## Usage

In the built renderer `index.html`, load both scripts with `defer` right after `pet-live2d.js`:

```html
<script defer src="./ui-ux-01.js"></script>
<script defer src="./ui-ux-02.js"></script>
```

Both scripts strictly skip secondary pet windows (`desktop-window=1#/`) and leave `直播间` and `QQ栏` isolated from `ui-ux-02.js`.

## Rollback

Remove the two `<script>` tags (or restore the backed-up `index.html`) and reload the renderer window.
