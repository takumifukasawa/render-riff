# Browser dev version (`npm run dev:web`)

The editor and the output in one Chrome tab, without Electron: to look at a change, or at several worktrees side by side. Dev only, nothing of it is in a build.

## How it runs

- `scripts/web-dev.mjs` starts Vite with `apps/desktop/vite.web.config.ts` on `127.0.0.1` (port 5190, or the next free one; `-- --port N` fixes it). It opens `sketches/`, or the folder of `-- --project DIR`.
- The project is always a copy in a temp folder (`scripts/web-dev-project.mjs`), removed at the end: the editor saves by itself, so the original is never written. Changes of the original are brought into the copy, never back; a file changed on both sides takes the original's text.
- Kept per checkout in `node_modules/.cache/render-riff/web-dev/`: the panel layout, the Play settings, the recent projects, the answer to "Run this project's scripts?".
- Recordings are the ones of `npm run dev` (read and written there, not in the temp folder: they cannot be made again). Deleting one is refused here.
- The renderer and the preload are the app's own. `electron` resolves to a stand-in: `src/web-dev/electron-browser.ts` in the page (`ipcRenderer` over Vite's dev socket), `src/web-dev/electron-node.ts` in the dev server.
- `src/web-dev/host.ts` registers main's IPC modules in the dev server, as `src/main/index.ts` does in the app. Window role checks (`guardedHandle`) work as in the app.
- The output page is a transparent frame behind the editor's page (`src/web-dev/page-link.ts`): a second tab would stop drawing while hidden. The editor's page makes the three message channels that main makes in the app.
- The app's utility processes (shader compiler, capture) run in the dev server's process (`src/web-dev/utilities.ts`). Capture frames reach the page as one long HTTP response (`port-stream.ts`), everything else as JSON over the dev socket.
- `rr-script:` / `rr-audio:` URLs are served as `/rr-script//...` / `/rr-audio//...` on the page's origin.
- A dropped file is uploaded to the run's temp folder; its upload path stands for it in the import.
- File > Open copies the chosen project and starts the dev server again in it.
- The output window is a popup that shows the output page's canvas (`src/web-dev/output-window.ts`); a double click makes it full screen.
- The external API (MCP) is the app's. With an app of the same worktree running too, the bridge takes the app; `--instance <pid>` (`--instances` lists them) names this one (`src/web-dev/external-api.ts`). API edits go to the copy like any other edit here; to keep a change, write the original's file.
- One editor at a time: opening the URL in a second tab takes over, the first tab says so.
- Pages of other origins, other local ports included, can neither read from the server (`cors: false`) nor open its socket; it listens on this machine only. Other programs of this computer can connect.

## What reloads

| Changed | Effect |
|---|---|
| a React component | replaced in place where React Fast Refresh can |
| other renderer code, the preload | the page reloads |
| `src/main`, `src/web-dev`, `src/shared` code main uses | the dev server starts again, the page reloads |
| a file of the original project (`sketches/`) | copied into the open project, which reloads it as the app does |

## Different here

- New Project, the placement settings of the output window, deleting a recording and the API's `capture` of the editor window are not available.
- A script that never ends hangs the tab: the output shares the editor's process, so nothing can stop it alone. Close the tab and fix the file.
- Export Web Player needs the player's build once: `npm run build -w @render-riff/player`.
- Show in Finder, Open in editor and Copy path use the original file, where there is one.
- MIDI and sound follow Chrome's rules: it asks for MIDI, and sound starts after a click. iPhone capture takes one connection at a time: disconnect it in the app first.
- Window behaviour, the real menu bar and the sandboxed preload are Electron's: check those, and a release, in the app.

## Adding an IPC channel

`src/web-dev/host.test.ts` fails when the preload invokes a channel that is neither registered in `host.ts` nor listed in its `UNSUPPORTED`. Register the module there when it needs only files; otherwise add the channel with the name the editor shows ("<name> is not available in the browser version").
