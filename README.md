# render-riff

A live-coding tool for particle VFX: an Electron + WebGPU app where you edit a GLSL `acceleration(position, velocity, time)` function and apply it with Cmd/Ctrl+Enter. The GLSL is converted to WGSL (Naga compiled to WASM, run in a utility process), the compute pipeline is swapped while the particles keep running, and compile errors are mapped back to the GLSL you typed. Stage 1 covers that edit -> apply -> diagnostics loop with a fixed particle buffer. Stage 2 (current) adds the iPhone LiDAR input: an iPhone app ([apps/ios](apps/ios/README.md)) streams RGB + depth + person mask to the Mac, which receives, decodes and previews it in a capture debug panel. Wiring the stream into the particle visuals is later work (see the spec).

Status (stage 2): the Mac capture receiver, the iPhone sender with an on-device preview, and the USB-first link policy are implemented; the on-device checks of the latest changes are still pending. The link is **USB by default**; Wi-Fi is opt-in and insecure (no auth, no encryption), see [docs/decisions/0006-usb-first-wifi-optional.md](docs/decisions/0006-usb-first-wifi-optional.md).

## Requirements

- macOS on Apple Silicon (arm64). Packaging and the packaged smoke test are arm64-only.
- Node.js 22
- Rust stable with the `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`; `scripts/build-wasm.sh` adds it if missing). `wasm-bindgen-cli` is installed repo-local into `.tools/` by the build script.
- For the iPhone app (stage 2): Xcode and a free Apple ID (Personal Team signing; provisioning expires after 7 days), and an iPhone 16 Pro (LiDAR). Without a phone, Xcode is not needed: use the fake sender below.

## Fresh clone

```sh
npm ci
node node_modules/electron/install.js   # downloads the Electron binary
npm run build:wasm                      # GLSL -> WGSL compiler (WASM); also built on demand by dev
npm run dev                             # or: npm run dev:bg
npm run dev:web                         # the same app in a browser tab, without Electron
```

`npm run dev:bg` starts the app in background mode (no Dock icon, no window activation, no focus steal), which is what you want when driving it from scripts or an agent. `npm run dev` and `dev:bg` build the WASM first if `packages/shader-compiler-wasm/dist` is missing.

`npm run dev:web` prints a URL (`http://127.0.0.1:5190/`, or the next free port: each worktree can have its own) to open in Chrome. It opens a throwaway copy of `sketches/` (or of `-- --project DIR`) that follows changes of the original; edits made in the browser are not kept. Details: [docs/web-dev.md](docs/web-dev.md).

Keys: Cmd/Ctrl+Enter apply, Cmd/Ctrl+S save, Cmd/Ctrl+Shift+L toggle overlay/split layout, Cmd/Ctrl+Shift+D toggle the capture debug panel, Cmd/Ctrl+1..9 switch look preset, Cmd/Ctrl+Shift+F next editable function (+Alt: previous). Stage 3 view: Cmd/Ctrl+Shift+C open / close (placeholder key, `apps/desktop/src/shared/stage3-toggle.ts`; also View > Stage 3 camera view), V or Cmd/Ctrl+Shift+V phone / free view, W/A/S/D/Q/E move the free camera, F re-frame, C place cube, B background debug view, G recenter field, H field debug, O orientation mode (landscape / lock / 4-way). MIDI: learn in the MIDI panel; default slots are listed in `apps/desktop/src/renderer/src/midi/targets.ts`. The status panel (bottom left of the stage-3 view: state, orientation mode buttons, field line, `+ keys` hint) and the VFX HUD (bottom right) are above the editor in the overlay layout; the VFX HUD has an on/off toggle and Throttle slider per lane (use the split layout to reach it with the mouse).

## Mac capture (stage 2)

Open the capture debug panel (Cmd/Ctrl+Shift+D) and connect. Target `auto` means USB (usbmux) only; Wi-Fi is used only when you pick it explicitly, and only if the phone's "Wi-Fi (insecure)" switch is on.

- Without a phone: run the fake sender in another terminal, then connect from the panel to Wi-Fi/manual `127.0.0.1:47800`:
  ```sh
  node scripts/fake-sender.mjs             # synthetic RGB-D frames on port 47800 (+ Bonjour); --help for options
  ```
- List the iPhones attached over USB (what `auto` would use): `node scripts/usbmux-list.mjs` (`--watch` prints attach/detach).
- With the iPhone: build and install the app per [apps/ios/README.md](apps/ios/README.md), start it, plug it in by cable, connect from the panel.
- Live scripts against a real phone (`scripts/live-soak.mjs`, `scripts/live-capture-s08.sh`): pick the phone with `RENDER_RIFF_DEVICE=<id|name>` (`xcrun devicectl list devices`) or leave it unset when exactly one iPhone is connected.

## Checks

```sh
bash .harness/bin/harness install     # once per clone (restores the managed check scripts)
bash .harness/bin/harness check       # checks relevant to your diff
bash .harness/bin/harness check --full  # everything, before a plan's final review and before a release
```

Individual commands: `npm test` (vitest), `npm run typecheck`, `npm run lint`, `npm run format:check`; end-to-end tests are `npm run test:e2e -w @render-riff/desktop` (launches the app in background mode and needs WebGPU), `npm run measure` (apply latency), `npm run smoke:packaged` (builds the unsigned `.app` and compiles once through it).

## Driving the app from an agent (MCP bridge / `--call`)

The app can be controlled from outside through a local socket (decision [0021](docs/decisions/0021-ai-control-interface.md)). It is on in dev runs (`npm run dev:bg`), off in the packaged app. The bridge `tools/rr-mcp` connects to it and never starts Electron: with no app running it says so and suggests `npm run dev:bg`.

- **Claude Code**: the repo's `.mcp.json` already registers the `render-riff` server (`node --import tsx tools/rr-mcp/src/cli.ts`, no `npx` so it also runs on Windows); start `npm run dev:bg` in another terminal, then `/mcp` in Claude Code. Each API method is one tool (`rr_status`, `scene_apply`, `capture` (returns the PNG as an image plus its path), `diagnostics_get`, ...); new methods of the app appear without changing the bridge.
- **Codex**: add the same command to `~/.codex/config.toml`, with the absolute repo path:
  ```toml
  [mcp_servers.render-riff]
  command = "node"
  args = ["--import", "tsx", "/path/to/render-riff/tools/rr-mcp/src/cli.ts"]
  ```
  Run it with the repo as the working directory (or set `cwd`) so `tsx` resolves from the repo's `node_modules`; on Windows use forward slashes or escaped backslashes in the path.
- **Shell**: `node --import tsx tools/rr-mcp/src/cli.ts --call rr.status`, `... --call capture '{"target":"game"}'`. Prints the JSON result; on an error it prints `error <code>: <message>` to stderr and exits 1 (2 for bad arguments). `--instances` lists the running apps.
- **Which app**: `--instance <pid|path>` wins; otherwise the app whose worktree / project root contains the current directory (the browser dev version `npm run dev:web` takes part too, after an app of the same worktree), else the only running one, else an error listing them. Env `RENDER_RIFF_API=<dir>` replaces the discovery directory (`~/.render-riff/instances`; `%LOCALAPPDATA%\render-riff\instances` on Windows).
- **Editing GLSL from outside**: write the file in the project folder (the editor reloads it), run `editor.apply` (`commands_run {"id": "editor.apply"}`), read `diagnostics_get`.

## Docs

- [docs/README.md](docs/README.md): index of all project docs (architecture, decisions, learnings, plans)
- [docs/spec/lidar-livecoding.md](docs/spec/lidar-livecoding.md): what we are building and the acceptance criteria
