// F6-6 / F6-7: the player's dev server and its static build. `vite build` writes apps/player/dist:
// index.html (strict CSP, relative URLs: the folder may sit under any path), assets/ and the
// script shims rr/api/<module>.js (src/script-shims.ts) — what the exporter (F6-8) copies next to
// export.json. The dev server serves apps/player with the fixture export under /fixture/. Record mode (`?record=1`, src/dev-record.ts): `/__dev/compile`
// runs the shader-compiler wasm in Node and keeps every success under its shaderKey;
// `/__dev/save` writes them as shaders.json (GENERATED below, served as fixture/shaders.json) (`{table, problems}`, the export.shaders form).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { defineConfig, runnerImport, type Plugin } from 'vite';
import { loadShaderCompiler } from '../../packages/shader-compiler-wasm/src/index';
import { createCompileService } from '../desktop/src/utility/compile-service';
import type { CompileRequest, CompileResponse } from '../desktop/src/shared/compiler-protocol';
import { shaderTargetOf, type ShaderTableEntry } from '../desktop/src/shared/export/shader-table';

/** Record mode's output (outside the tree: generated, machine-specific), served over fixture/. */
const GENERATED = resolve(__dirname, '../../node_modules/.cache/render-riff/player-fixture');

function recordMiddleware(): Plugin {
  let service: ReturnType<typeof createCompileService> | null = null;
  let id = 0;
  const table: Record<string, ShaderTableEntry> = {};
  return {
    name: 'player-dev-record',
    configureServer(server) {
      server.middlewares.use('/__dev/compile', (req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          service ??= createCompileService(() => loadShaderCompiler());
          const r = JSON.parse(body) as CompileRequest;
          const m = service.handle({ id: ++id, fragmentId: r.fragmentId, code: r.code });
          const base = { sketchPath: r.sketchPath, fragmentId: r.fragmentId, revision: r.revision };
          const timing = { convertMs: 0, utilityRoundTripMs: 0, ipcRoundTripMs: 0 };
          let out: CompileResponse;
          if (m.type !== 'result')
            out = {
              ...base,
              result: null,
              hostError: m.type === 'error' ? m.message : 'not ready',
              timing,
              wasmLoads: 1,
            };
          else {
            out = { ...base, result: m.result, hostError: null, timing, wasmLoads: m.wasmLoads };
            if (m.vfxModule) out.vfxModule = m.vfxModule;
            if (m.result.ok && m.result.wgsl !== null) {
              const { kind, id: tid } = shaderTargetOf(r.fragmentId);
              const key = `${kind}/${tid}/${createHash('sha256').update(r.code).digest('hex')}`;
              table[key] = {
                kind,
                id: tid,
                source: r.sketchPath,
                text: m.result.wgsl,
                map: m.result.map,
                ...(m.vfxModule ? { vfxModule: m.vfxModule } : {}),
                ...(m.result.material ? { material: m.result.material } : {}),
                ...(m.result.post ? { post: m.result.post } : {}),
              };
            }
          }
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(out));
        });
      });
      // fixture/<path>: the generated file when there is one (record mode), else the committed one
      server.middlewares.use('/fixture/', (req, res, next) => {
        const path = decodeURIComponent((req.url ?? '/').split('?')[0]!).replace(/^\//, '');
        const file = resolve(GENERATED, path);
        if (!file.startsWith(`${GENERATED}/`) || !existsSync(file)) return next();
        res.setHeader('content-type', path.endsWith('.json') ? 'application/json' : 'text/plain');
        res.end(readFileSync(file));
      });
      server.middlewares.use('/__dev/file', (req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const { path, text } = JSON.parse(body) as { path: string; text: string };
          const dir = GENERATED;
          const to = resolve(dir, path);
          if (!to.startsWith(`${dir}/`) || !/\.(glsl|vfx\.json)$/.test(path)) {
            res.statusCode = 400;
            return void res.end('refused');
          }
          mkdirSync(dirname(to), { recursive: true });
          writeFileSync(to, text);
          res.end('ok');
        });
      });
      server.middlewares.use('/__dev/save', (_req, res) => {
        mkdirSync(GENERATED, { recursive: true });
        writeFileSync(resolve(GENERATED, 'shaders.json'), JSON.stringify({ table, problems: [] }));
        res.end(`saved ${Object.keys(table).length} shaders`);
      });
    },
  };
}

type ShimModule = typeof import('./src/shim-files');

/**
 * The script shims (F6-7): written into the build output from the app's module registry, and in
 * dev answered at any `…/rr/api/<module>.js` (an exported script's relative import).
 */
function scriptShims(): Plugin {
  return {
    name: 'player-script-shims',
    async generateBundle() {
      const { module } = await runnerImport<ShimModule>(resolve(__dirname, 'src/shim-files.ts'), {
        configFile: false,
        logLevel: 'warn',
      });
      for (const f of module.builtShimFiles())
        this.emitFile({ type: 'asset', fileName: f.path, source: f.text });
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const at = (req.url ?? '').split('?')[0]!.indexOf('/rr/api/');
        if (at < 0) return next();
        const path = decodeURIComponent(req.url!.split('?')[0]!.slice(at + 1));
        void server
          .ssrLoadModule('/src/shim-files.ts')
          .then((m) => {
            const f = (m as ShimModule).builtShimFiles().find((x) => x.path === path);
            if (!f) return next();
            res.setHeader('content-type', 'text/javascript');
            res.end(f.text);
          })
          .catch(next);
      });
    },
  };
}

export default defineConfig({
  root: resolve(__dirname),
  // the exported folder may be served under any path (GitHub Pages: /<repo>/)
  base: './',
  // a missing file is a 404 (as on a static host), not index.html
  appType: 'mpa',
  plugins: [recordMiddleware(), scriptShims()],
  build: {
    outDir: resolve(__dirname, 'dist'),
    emptyOutDir: true,
    target: 'es2022',
    // one entry, no lazy chunks to preload: keeps the polyfill out of the entry
    modulePreload: { polyfill: false },
    reportCompressedSize: true,
    // the plan's budget (f6-export.md "容量と読み込み時間の目標"): 1.5 MB minified for the player's JS
    chunkSizeWarningLimit: 1500,
  },
  server: {
    port: 5198,
    strictPort: true,
    host: '127.0.0.1',
    fs: { allow: [resolve(__dirname, '../..')] },
  },
});
