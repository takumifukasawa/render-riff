// F6-6: the player's dev server (the build and its boundary are F6-7). Serves apps/player with the
// fixture export under /fixture/. Record mode (`?record=1`, src/dev-record.ts): `/__dev/compile`
// runs the shader-compiler wasm in Node and keeps every success under its shaderKey;
// `/__dev/save` writes them as shaders.json (GENERATED below, served as fixture/shaders.json) (`{table, problems}`, the export.shaders form).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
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

export default defineConfig({
  root: resolve(__dirname),
  // a missing file is a 404 (as on a static host), not index.html
  appType: 'mpa',
  plugins: [recordMiddleware()],
  server: {
    port: 5198,
    strictPort: true,
    host: '127.0.0.1',
    fs: { allow: [resolve(__dirname, '../..')] },
  },
});
