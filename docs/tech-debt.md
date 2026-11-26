# tech-debt — 既知の負債

<!-- 負債は高金利のローン。溜めて一括返済するより、小さく継続的に返す。
     `harness gc` はここに載っている項目の放置日数を報告する。返済したら行を消さず「返済済 (コミット)」にする。 -->

Entries below use one heading per item (date + title).

## 2026-11-25 `scripts/build-wasm.sh` ignores `CARGO_TARGET_DIR`
- It reads a relative `target/`, so a shared target dir needs a `target` symlink (seen in parallel worktrees, T04).
- Fix: resolve the target dir via `cargo metadata --format-version 1 | jq -r .target_directory`.

## 2026-11-25 Renderer tsconfig includes `node` types
- `apps/desktop/tsconfig.web.json` got `types: ["node", "vite/client"]` because the renderer type-imports `packages/shader-compiler-wasm/src/index.ts`, which imports `node:*`.
- Fix: split the WASM package's pure result types into a node-free module and drop `node` from the renderer types.

## 2026-11-25 Node-only renderer tests type-check under the web tsconfig
- `packages/vfx/src/free/layout.test.ts` and `engine/fixtures.test.ts` use `/// <reference types="node" />`, so Node globals leak into the web type check (T05).
- Fix: exclude `**/*.test.ts` from `tsconfig.web.json` and add a test tsconfig. Same fix covers the `node` types entry above.

## 2026-11-25 Inlined constant expressions have no map entry of their own
- WebGPU-only errors in constant-evaluated calls (`smoothstep` with equal edges, `ldexp` overflow) underline the enclosing `vec3(...)` instead of the call (T06), because the WGSL writer inlines constant expressions without a span entry.
- Accepted for stage 1 as "narrowest available evidence". Fix: record spans for inlined const expressions in `crates/shader-compiler/patches/0002-record-span-map.patch`.

## 2026-11-25 GPU device loss has no recovery
- After device loss the app shows a diagnostic (final review fix F1) but does not re-create the device, buffers and pipelines; the user must restart.
- Fix: re-request adapter/device, rebuild buffers (reseed), re-apply the last good WGSL.

## 2026-11-25 Monospace font not bundled
- Spec says the font is bundled; which font is still undecided (spec 未確定). Currently the system fallback `ui-monospace, 'SF Mono', Menlo, 'Hiragino Sans'` is used; drop a file per `apps/desktop/src/renderer/src/assets/fonts/README.md`.

## 2026-11-25 Compiler host restart is not wired to the UI
- After the crash cap (F2) the compiler stays unavailable until the next app start; `restart()` exists in `apps/desktop/src/main/compiler-host.ts` but nothing calls it.

## 2026-11-25 CSP has no img-src; a dependency's data: SVG logs a violation
- Harmless today (falls back to default-src). Fix: add `img-src 'self' data:` in `apps/desktop/src/renderer/index.html` if the image is needed.

## 2026-11-25 UX e2e writes the repo's dev sketch file
- `apps/desktop/e2e/stage1-ux.spec.ts` edits `sketches/default/acceleration.glsl` and restores it after each test. Fix: an isolated sketch root for e2e (env override in `sketch-files-ipc.ts`).

## 2026-11-26 .rrclip index has no sessionId
- Playback detects a phone restart inside a clip only by an ARKit timestamp rewind or a > 1 s jump (S10). A restart whose clock stays within 1 s is not detected.
- Fix: add sessionId (or a session-change flag) to the index entry in a future RRCL version; keep v1 readable.

## 2026-11-26 Wi-Fi link is insecure and saturates (decision 0006)
- Opt-in Wi-Fi has no pairing/auth/encryption; control messages are unauthenticated; the Mac trusts any `_renderriff._tcp`. Textured scenes saturate Wi-Fi at about 80 Mbit/s (21-26 fps, 240-600 ms). Hardening + payload reduction steps are listed in docs/decisions/0006. Also: loopback is reachable by other apps on the phone (pairing closes it).

## 2026-11-26 Sender in-flight limit counts socket handoff, not TCP drain
- StreamServer's in-flight limit (2) releases when the frame is handed to NWConnection, not when it drains, so on a slow link frames pile up in the kernel/NW buffers (the Wi-Fi latency growth). Fix with send-completion-based credits / latest-wins (0006 step 5).

## 2026-11-26 Compact dense cells for the field boxes debug view
- The `boxes` debug view of the 3D grid field (T308) draws an instance per cell of the visible window and costs about 2 ms in a wide view. Accepted as default-off (T308 review).
- Fix: compact the dense cells first (stream-compact the cells above the threshold into an indirect instance list, one pass over the density) so the box draw is proportional to occupied cells, not the window.

## 2026-11-26 Metal timestamp queries are coarse (~0.065 ms)
- Per-lane GPU ms (VFX HUD, docs/references/stage3-budget.md) are often 0 or one timer step; draw passes are not timed per lane. Judge budgets by the lane sum and the submit-to-done wall time.
- Fix: time a group of lanes per query, or accumulate over N frames before reading back.

## 2026-11-26 Free particles anchor needs a phone pose
- `vfx.free-particles` places the cloud relative to the first phone pose; before any pose (no capture, pose-less source) it sits at world offset 0, i.e. the origin.
- Fix: a fallback anchor in front of the free camera, or an explicit "anchor now" action.

## 2026-11-26 e2e creates per-lane sketch files in the repo
- e2e writes `sketches/vfx-<lane>/update.glsl` for lanes that have no tracked file; they are gitignored (`/sketches/vfx-*/`) but the run still mutates the repo tree. Same root cause as "UX e2e writes the repo's dev sketch file".
- Fix: point the sketch root at a temp dir in e2e.

## 2026-11-26 HUD lane controls are not clickable in the overlay layout
- In the overlay layout the editor covers the stage-3 view, so the VFX HUD sliders/toggles can be used only in the split layout (F303). MIDI works in both.
- Fix: decide with the iPhone-side control surface (spec 操作); or lift the HUD above the editor.

## 2026-11-26 PaleGL port material lives outside the repo
- The stage-4 porting inventory and Naga spike (PaleGL is a private repo) are in the session scratchpad, not in a durable place. Its license table (CC BY-NC-SA / All Rights Reserved items to rewrite) matters for stage 4.
- Fix: move it to a private, durable location before stage 4 design; record only provenance/license conclusions in public docs.
