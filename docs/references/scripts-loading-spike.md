# Project scripts loaded into the output window (spike SB01)

This spike is the gate before SB02 (the loader). It checks decision 0022 E: main strips the types, serves the project's `scripts/**/*.ts` over a privileged scheme with a generation in the path, and rewrites specifiers, and the output window `import()`s them. Measured 2026-12-07 on branch `stage4`.

- Setup: Electron 45.5.0, Node 24.22.3 (Electron's), Chromium 156.0.8078.109. Apple Silicon Mac, background mode (`RENDER_RIFF_BACKGROUND=1`, LSUIElement copy). Both app windows are `sandbox: true` and `contextIsolation: true`, as in the product.
- Code: dev-only and flag-gated, spike quality. No product code path changes without the flags.
  - main: `apps/desktop/src/main/spike-scripts.ts`. It is active only with `RENDER_RIFF_SPIKE_SCRIPTS=1` in an unpackaged app. It registers `rr-script` before ready (`main/index.ts`), installs the handler after ready, and exposes `globalThis.__sb01Main` (the served URLs and `process.versions`).
  - renderer: `apps/desktop/src/renderer/src/spike/sb01-scripts.ts`. With `VITE_SPIKE_SCRIPTS=1` (a build-time flag in `BUILD_TIME_FLAGS`), the output window loads it next to the normal output page. It installs the API object (`globalThis.__sb01Api`) and a driver (`__sb01Spike.load / run`) that calls a loaded component's `start` / `update` by hand. There is no engine or registry: that is SB02 / SB03.
  - driver: `apps/desktop/e2e/spike-scripts.spike.ts` (run by `playwright.spike.config.ts`, not part of the harness e2e check). It writes a throwaway project (`RENDER_RIFF_SKETCH_ROOT`) with `scripts/spin.ts`, `util.ts`, `sub/deep.ts`, `boom.ts`, `top.ts`, `enum.ts`, `syntax.ts` and `npm.ts`.
- Re-run:

  ```sh
  cd apps/desktop
  VITE_SPIKE_SCRIPTS=1 npx electron-vite build --mode e2e --outDir out/spike-sb01
  RENDER_RIFF_BACKGROUND=1 npx playwright test -c playwright.spike.config.ts spike-scripts
  ```

  Every result is a `[SB01] <name> <json>` line. Variants B and C patch the BUILT `out/spike-sb01/renderer/index.html` (adding `rr-script:` to `script-src`) and restore it afterwards. The source `renderer/index.html` is never changed.

## Scheme and URLs used

- `protocol.registerSchemesAsPrivileged([{ scheme: 'rr-script', privileges: { standard: true, secure: true, corsEnabled: true, supportFetchAPI: true } }])` runs at module top level, before `app.whenReady()`. `protocol.handle('rr-script', ...)` runs after ready on the default session, which both windows use.
- Responses carry `content-type: text/javascript; charset=utf-8`, `access-control-allow-origin: *` and `cache-control: no-store`.
- `rr-script://g<gen>/scripts/<path>.ts` serves a project script. The host is the generation, so relative imports inherit it with no rewriting of the generation.
- `rr-script://api/<name>.js` serves the API shim (`render-riff`, `render-riff/math`): `const m = globalThis.__sb01Api?.[name]; if (!m) throw ...; export const { defineComponent, prop, ... } = m;`. The export names are a static list in main.
- `rr-script://g<gen>/raw/<path>.ts` serves the same file unstripped. It exists only in the spike, to see what Chromium reports for a syntax error it parses itself.
- Paths are resolved under `<project>/scripts` and anything that escapes is refused with 403 (`..%2f..%2fetc/passwd` -> 403).

## Results

| Item | Result | Evidence (`[SB01]` line) |
|---|---|---|
| A component from `scripts/spin.ts` (imports `defineComponent, prop` from `'render-riff'`, `lerp` from `'render-riff/math'`, `K` from `'./util'`, plus an `import type` from `'render-riff'`) runs in the output window | **Works.** 60 updates at dt 1/60 with speed 90 and K 2 gives `angle: 180`. `isComponentDefinition` is true. The script's `defineComponent` is the window's own function (same realm, `sameDefine: true`) | `B.run.g1`, `C.run.g1` |
| `file://` origin (e2e / packaged load path), CSP unchanged | **Blocked by CSP.** `import()` rejects with `TypeError: Failed to fetch dynamically imported module: rr-script://g1/scripts/util.ts`. The console shows `Loading the script 'rr-script://…' violates the following Content Security Policy directive: "script-src 'self'"`. The handler is never called | `A.import`, `A.console`, `A.mainLog: []` |
| `file://` origin, CSP `script-src 'self' rr-script:` | **Works** (everything below) | `B.*` |
| `http://localhost` origin (dev server origin; the built renderer served by a local http server through `ELECTRON_RENDERER_URL`), same CSP | **Works**, same results | `C.*` |
| CORS: cross-origin module fetch from `file://` (Origin `null`) and from `http://localhost:<port>` | Works with `access-control-allow-origin: *` and `corsEnabled`. **Not tried:** without the header or without `supportFetchAPI` | B, C |
| `sandbox: true` windows | **No issue.** The scheme handler runs in main, and the renderer only does `import()` | all |
| Generation in the path | **Works.** After `spin.ts` changes (VERSION 2) and `util.ts` changes (K 3), `g1` again returns the cached module (VERSION 1). `g2` re-evaluates `spin.ts` AND its relative imports `g2/scripts/util.ts` and `g2/scripts/sub/deep.ts` (`angle: 270`, `deep: 30`), while the `render-riff` shim URL stays one module. No `?v=` | `B.load.g1.again`, `B.run.g2`, `B.load.g2.deep`, `B.served` |
| `stripTypeScriptTypes` (mode `strip`) keeps positions | **Yes.** It replaces types with spaces, so every line keeps its number and length. `import type ...` becomes a blank line. A hook throw at source line 6, col 21 is reported as `rr-script://g1/scripts/boom.ts:6:21` | `B.err.hook`, Node probe |
| Specifier rewrite shifts columns on that line only | **Yes.** `import { K } from './util'; if (K > 0) throw …`: the throw is at source col 46 and is reported at col 49 (`.ts` adds 3 characters). Lines never move, and other lines keep their columns | `B.err.top` (`expectedSourceCol: 46`, frame col 49) |
| Runtime error file / line / col (hook or top-level throw) | **Works.** The stack frames carry the scheme URL, and `rr-script://g<n>/scripts/x.ts:L:C` maps to `scripts/x.ts:L:C` with one regex. The top-level throw rejects `import()` with the script's own Error | `B.err.hook`, `B.err.top` |
| Non-erasable syntax (`enum`, `namespace`, parameter properties) | Main sees it: `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` ("TypeScript enum is not supported in strip-only mode"). The error has no line / col properties, but its `stack` begins with `:<line>`, a source snippet (it may start ABOVE the error line and continue below it) and a caret line `^^^` whose offset is the column. Parsed: `scripts/enum.ts:2:1`. The spike answers with a module that throws a `SyntaxError` carrying `{file, line, col, message}` (`rrScript`) | `B.err.enum`, `D.stack` |
| JS / TS syntax error | Main sees it the same way (`ERR_INVALID_TYPESCRIPT_SYNTAX: Expression expected`, `scripts/syntax.ts:2:18`, correct). **When Chromium parses a broken module itself** (`raw/`), `import()` rejects with only `SyntaxError: Unexpected token ';'`: no URL, line or stack frame, and nothing on the console of the catching page. So the location must come from main's parse | `B.err.syntax.strip`, `B.err.syntax.raw` |
| Bare npm import (`import lodash from 'lodash'`) | Refused by main ("unsupported import: lodash"). The spike's regex rewriter has no position for it (0:0) | `B.err.npm` |
| Missing file (`./nope`) | `TypeError: Failed to fetch dynamically imported module: <url>` plus a console "404". There is no importer or line | `B.err.missing` |
| Editor window | It shares the CSP, so it **can** `import()` the scheme. The API shim throws `render-riff: the scripting API is not installed in this window`. `protocol.handle` does not tell which webContents asked | `B.editor.api` |
| packaged (`app.isPackaged`) | **Not run**, see below | - |

### CSP change needed

The only change is to add the scheme to `script-src` in the shared `renderer/index.html`:

```
script-src 'self' rr-script:
```

Nothing else is needed: `connect-src` is not used by module loading, and `default-src` falls back only for missing directives. This spike did **not** change the source file (see Variants B / C). The change applies to both windows, because one page serves both. The editor gains the ability to load `rr-script:` modules but never does so. Mitigations:

1. The shim refuses to run without `__sb01Api` (shown).
2. In the loader, the handler could check `req.headers.get('origin')` together with the per-window `?role=` (weak), or the output window could get its own session partition (strong, but it changes the window setup). Both are optional: the editor runs only the app's own code.

### packaged

This was not run. `scripts/smoke-packaged.sh` cannot exercise the spike without loosening two gates the project keeps on purpose:

1. The renderer flag `VITE_SPIKE_SCRIPTS` is stripped from every non-e2e production build (`stripBuildFlags`).
2. The main flag is ignored when `app.isPackaged`.

The smoke mode also opens no window. What packaged adds over variant B is nothing the scheme relies on:

- The renderer page is the same `file://` origin (variant B covers the origin and the CSP).
- The scripts are read from the project folder with `fs`, not from `app.asar`.
- The shim is generated in memory.
- `stripTypeScriptTypes` is in the same Electron binary (Node 24.22.3).

The remaining packaged-only risk is small: privileged-scheme registration combined with the packaged app's fuses / `asar` integrity. (Expected at the time: the packaged smoke would cover it once the loader is product code. It does not: the smoke opens no window, see "SB02: productised" below.)

## What failed or surprised

- With the unchanged CSP, `import()` fails before the handler is called (expected). The rejection says only "Failed to fetch". The CSP reason appears only on the console, so a loader must log it differently from a 404.
- A Chromium-parsed syntax error in a module carries no location. Main's strip parse is therefore required for every file, not only `.ts`.
- The first `stripTypeScriptTypes` error parser assumed `:<line>\n<source>\n<caret>`. The snippet can span several lines above and below the error line, so the caret line has to be searched for (fixed in the spike).
- The error module's own `throw` line appears in its stack (`rr-script://g1/scripts/enum.ts:2:21`). Error mapping must prefer the attached `rrScript` detail over stack frames for these.
- The spike's rewriter is a regex: it would also rewrite `from '...'` inside a string or comment, and it gives no position for a refused specifier.

## Go / no-go for SB02: **go**

Recommended design, all tested here except where noted:

1. **Scheme.** One privileged scheme registered before ready (`standard, secure, corsEnabled, supportFetchAPI`). Responses use JS MIME, `access-control-allow-origin: *` and `cache-control: no-store`. Paths are confined to `<project>/scripts`.
2. **Generation as the host** (`rr-script://g<gen>/scripts/...`). Relative imports inherit it, so a new generation re-evaluates the whole script graph, while the API shim (`rr-script://api/...`) keeps one module instance across generations. Bump the generation on Restart / Play / the Edit re-import. Old generations stay in the module map until the page reloads (a small leak per edit; an output reload clears it).
3. **CSP.** Add `rr-script:` to `script-src` in `renderer/index.html`. This is a product change, so SB02 makes it together with the loader.
4. **Types.** Run `stripTypeScriptTypes(src, { mode: 'strip' })` in main: positions are kept and it throws on non-erasable syntax. Turn its error into `{file, line, col, message}` by parsing the stack: the `:<line>` head and the column of the caret line. Report it to Console / `diagnostics` (stage `Script`) from main, and answer the request with a module that throws a `SyntaxError` carrying that detail, so the output's `import()` also fails with the location. Suppress or ignore the one-time `ExperimentalWarning` in main.
5. **Specifiers.**
   - Rewrite `'render-riff'` / `'render-riff/x'` to the shim URL, and `./a` to `./a.ts`. The `.ts` rewrite is needed: leaving `./a` and resolving it in the handler would give `./a` and `./a.ts` two module instances.
   - Use a real lexer instead of a regex: `es-module-lexer` (already in the tree through Vite; it would have to be added as a declared dependency of `apps/desktop`) or swc's own parse. Either gives specifier positions, so a refused specifier gets a line / col.
   - Keep a per-file list of `{line, col, delta}` edits and subtract the delta from reported columns AFTER an edit on the same line. Only those columns are off: +3 for `.ts`, more for the shim URL.
6. **API modules.** The renderer bundle owns the API objects and puts them on a global in the OUTPUT window only (here `__sb01Api`). This global ships, so do not name it `window.__renderRiff…`: `build-flags.test.ts` treats those as test hooks. Main serves shim modules that re-export them by name. Import maps are not usable under the CSP (no inline script), and serving a separate copy of the API module would duplicate its state. The export-name list must match the API: generate it at build time from the API module (or from the `.d.ts` written for `.render-riff/types/`), so a new export cannot be forgotten.
7. **Errors at run time.** Map stack frames `rr-script://g\d+/(scripts/...):L:C` to `scripts/...:L:C`, then apply the delta table. Missing files give only "Failed to fetch dynamically imported module: <url>": the loader should resolve the graph in main first (main can see the imports while rewriting) and report a missing import with the importing file and line.
8. **Editor window.** It can reach the scheme because the CSP is shared, but the shim refuses there. Option: refuse requests whose `Origin` belongs to the editor role, if a role is ever added to the URL; not needed for F1.

## SB02: productised (2026-12-07)

The spike code (`main/spike-scripts.ts`, `renderer/src/spike/sb01-scripts.ts`, `VITE_SPIKE_SCRIPTS`, `e2e/spike-scripts.spike.ts`) is gone; the loader is product code (docs/architecture.md "Project scripts loader"). Differences from the spike:

- The API global is `__rrScriptApi`; the shim export names come from the output window's API objects (sent with `scripts:begin`), not a static list in main. There is no `render-riff/math` (the spike's invention); the importable modules are the registered ones.
- es-module-lexer replaced the regex (declared dependency of `apps/desktop`, bundled into main because the package ships no `node_modules`). Refused specifiers now have a line / col.
- Main transforms a whole generation at `scripts:begin` and serves that snapshot (the spike transformed per request); missing imports are found then, named with the importing file and line. No `raw/` URLs.
- CSP `script-src 'self' rr-script:` is in the source `renderer/index.html`.
- packaged: the smoke transforms a built-in script (`script=ok`) in main only; it opens no window, so the import of `rr-script:` from the output window is **not verified in a packaged build** (2026-12-08). e2e `project-scripts.spec.ts` covers the window-side import on the unpackaged app (the same `file://` origin and CSP), not the packaged-only residual risk (fuses / `asar` integrity with the privileged scheme). Check it with a manual packaged run (`docs/tech-debt.md`).

