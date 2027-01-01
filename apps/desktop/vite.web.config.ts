// `npm run dev:web` (scripts/web-dev.mjs): the editor and the output in a browser tab, without
// Electron. Dev only: nothing here is part of a build. The pages run the app's renderer and
// preload, the dev server runs main's project-file IPC (src/web-dev/host.ts); `electron` is a small
// stand-in on each side. See docs/web-dev.md.
import { Readable } from 'node:stream';
import { resolve } from 'node:path';
import { defineConfig, type Plugin, type ViteDevServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { usageMap } from './usage-map-plugin';
import type { WebClient, WebHost } from './src/web-dev/host';
import { REPLACED_PATH, SCHEME_PATH, WEB_EVENTS } from './src/web-dev/protocol';

const here = import.meta.dirname;
const webDev = (file: string) => resolve(here, 'src/web-dev', file);

const REPLACED_PAGE = `<!doctype html><meta charset="utf-8"><title>render-riff</title>
<body style="font:13px system-ui;background:#111;color:#ccc;padding:24px">
render-riff was opened in another tab. <a style="color:#8bf" href="/">Use it here</a></body>`;

function webDevHost(): Plugin {
  let restart: (() => Promise<void>) | null = null;
  let failed = false; // an error in main's code: any saved file tries again
  const start = async (server: ViteDevServer): Promise<WebHost> => {
    const m = (await server.ssrLoadModule(
      webDev('host.ts'),
    )) as typeof import('./src/web-dev/host');
    return m.createWebHost();
  };
  return {
    name: 'render-riff-web-dev',
    enforce: 'pre',
    resolveId(source, _importer, options) {
      if (source !== 'electron') return null;
      return webDev(options.ssr ? 'electron-node.ts' : 'electron-browser.ts');
    },
    transformIndexHtml: (html) => ({
      // Vite's client waits for a restarted server in a blob worker, which the app's policy refuses
      html: html.replace("default-src 'self';", "default-src 'self'; worker-src 'self' blob:;"),
      tags: [
        {
          tag: 'script',
          attrs: { type: 'module', src: `/@fs${webDev('boot.ts')}` },
          injectTo: 'head',
        },
      ],
    }),
    hotUpdate({ modules }) {
      // main's code is loaded once: a change of it starts the dev server again (the page reloads)
      if (this.environment.name === 'ssr' && (modules.length > 0 || failed)) void restart?.();
    },
    configureServer(server) {
      const host = start(server);
      failed = false;
      host.catch((e: unknown) => {
        failed = true;
        server.config.logger.error(`[web-dev] main's side did not start: ${String(e)}`);
      });
      const on = <T>(event: string, fn: (h: WebHost, c: WebClient, data: T) => unknown) =>
        server.ws.on(
          event,
          (data: T, client) =>
            void host.then(
              (h) => fn(h, client, data),
              () => {}, // logged above
            ),
        );
      on(WEB_EVENTS.hello, (h, c, m: Parameters<WebHost['hello']>[1]) => h.hello(c, m));
      on(WEB_EVENTS.invoke, (h, c, m: Parameters<WebHost['invoke']>[1]) => h.invoke(c, m));
      on(WEB_EVENTS.send, (h, c, m: Parameters<WebHost['send']>[1]) => h.send(c, m));
      restart = async () => {
        restart = null;
        await host.then(
          (h) => h.dispose(),
          () => {},
        );
        await server.restart();
      };
      server.middlewares.use((req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost');
        if (url.pathname === '/' && !url.searchParams.has('role')) {
          // the designed title bar carries the application menu
          url.searchParams.set('role', 'editor');
          url.searchParams.set('titlebar', 'win');
          res.writeHead(302, { location: url.pathname + url.search }).end();
        } else if (url.pathname === REPLACED_PATH) {
          res.writeHead(200, { 'content-type': 'text/html' }).end(REPLACED_PAGE);
        } else if (url.pathname.startsWith(SCHEME_PATH)) {
          const [scheme, ...rest] = url.pathname.slice(SCHEME_PATH.length).split('/');
          void host
            .then((h) => h.scheme(`${scheme}://${rest.join('/')}${url.search}`))
            .then((r) => {
              // the page is on the same origin: no cross-origin reading of project files
              r.headers.delete('access-control-allow-origin');
              res.writeHead(r.status, Object.fromEntries(r.headers));
              if (r.body) Readable.fromWeb(r.body as never).pipe(res);
              else res.end();
            })
            .catch(next);
        } else next();
      });
    },
  };
}

export default defineConfig({
  root: resolve(here, 'src/renderer'),
  // apart from electron-vite's pre-bundled dependencies: both can run at once
  cacheDir: resolve(here, 'node_modules/.vite-web'),
  resolve: { alias: { '@shared': resolve(here, 'src/shared') } },
  optimizeDeps: { exclude: ['electron'] },
  ssr: { noExternal: ['electron'] }, // else Node loads the real package, past resolveId
  plugins: [webDevHost(), react(), tailwindcss(), usageMap()],
  server: {
    host: '127.0.0.1',
    port: 5190, // the next free one when taken: one server per worktree
    fs: { allow: [resolve(here, '../..')] },
  },
});
