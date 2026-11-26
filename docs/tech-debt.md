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

## 2026-11-26 RGB arrives in camera-native landscape
- The Mac debug view shows the camera-native landscape image (a standing person appears rotated 90 degrees). Stage 3 must apply the orientation (ARKit displayTransform / interface orientation in metadata) when projecting.

## 2026-11-26 Compact dense cells for the field boxes debug view
- The `boxes` debug view of the 3D grid field (T308) draws an instance per cell of the visible window and costs about 2 ms in a wide view. Accepted as default-off (T308 review).
- Fix: compact the dense cells first (stream-compact the cells above the threshold into an indirect instance list, one pass over the density) so the box draw is proportional to occupied cells, not the window.
