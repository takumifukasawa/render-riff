// F6-0 spike (throwaway; deleted when F6-5 lands). A plain Vite page that boots the output side
// (`startEngineService`) with no preload / window.api. Dev server only: `/__spike/compile` runs
// the shader-compiler wasm in Node (stand-in for the export-time shaders table) and logs each
// request, so question (3) of F6-0 can read which compile requests the output sends and when.
import { resolve } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { loadShaderCompiler } from '../../packages/shader-compiler-wasm/src/index';
import { createCompileService } from '../desktop/src/utility/compile-service';

function compileMiddleware(): Plugin {
  let service: ReturnType<typeof createCompileService> | null = null;
  let id = 0;
  return {
    name: 'spike-compile',
    configureServer(server) {
      server.middlewares.use('/__spike/compile', (req, res) => {
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          service ??= createCompileService(() => loadShaderCompiler());
          const r = JSON.parse(body) as { fragmentId: string; code: string };
          const m = service.handle({ id: ++id, fragmentId: r.fragmentId, code: r.code });
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(m));
        });
      });
    },
  };
}

export default defineConfig({
  root: resolve(__dirname),
  resolve: { alias: { '@shared': resolve(__dirname, '../desktop/src/shared') } },
  plugins: [compileMiddleware()],
  server: {
    port: 5199,
    strictPort: true,
    host: '127.0.0.1',
    fs: { allow: [resolve(__dirname, '../..')] },
  },
  build: { outDir: resolve(__dirname, 'dist'), emptyOutDir: true, sourcemap: false },
});
