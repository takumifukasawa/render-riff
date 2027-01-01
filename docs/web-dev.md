# Browser dev version (`npm run dev:web`)

The editor and the output in one Chrome tab, without Electron: to look at a change, or at several worktrees side by side. Dev only, nothing of it is in a build.

## How it runs

- `scripts/web-dev.mjs` copies `sketches/` and an empty userData to a temp folder, starts Vite with `apps/desktop/vite.web.config.ts` on `127.0.0.1` (port 5190, or the next free one; `-- --port N` fixes it) and removes the folder at the end. The editor saves by itself, so the repository's files are never the project. The panel layout is kept in `node_modules/.cache/render-riff/web-dev/`.
- The renderer and the preload are the app's own. `electron` resolves to a stand-in: `src/web-dev/electron-browser.ts` in the page (`ipcRenderer` over Vite's dev socket), `src/web-dev/electron-node.ts` in the dev server.
- `src/web-dev/host.ts` registers main's IPC modules in the dev server, as `src/main/index.ts` does in the app. Window role checks (`guardedHandle`) work as in the app.
- The output page is a transparent frame behind the editor's page (`src/web-dev/page-link.ts`): a second tab would stop drawing while hidden. The editor's page makes the three message channels that main makes in the app.
- One editor at a time: opening the URL in a second tab takes over, the first tab says so.
- Vite's dev socket refuses pages of other origins; the server listens on this machine only.

## What reloads

| Changed | Effect |
|---|---|
| a React component | replaced in place where React Fast Refresh can |
| other renderer code, the preload | the page reloads |
| `src/main`, `src/web-dev`, `src/shared` code main uses | the dev server starts again, the page reloads |
| `sketches/` | not seen: start `npm run dev:web` again (the project is a copy) |

## Not available here

iPhone capture and recordings, project scripts, the output window and its placement, opening another project, web player export, Open in editor, copying a path / showing a file in Finder, importing files by drag and drop, the external API (MCP). Window behaviour, the real menu bar and the sandboxed preload are Electron's: check those, and a release, in the app.

## Adding an IPC channel

`src/web-dev/host.test.ts` fails when the preload invokes a channel that is neither registered in `host.ts` nor listed in its `UNSUPPORTED`. Register the module there when it needs only files; otherwise add the channel with the name the editor shows ("<name> is not available in the browser version").
