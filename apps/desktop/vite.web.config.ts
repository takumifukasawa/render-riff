// `npm run dev:web` (scripts/web-dev.mjs): the editor and the output in a browser tab, without
// Electron. Dev only: nothing here is part of a build. The pages run the app's renderer and
// preload, the dev server runs main's project-file IPC (src/web-dev/host.ts); `electron` is a small
// stand-in on each side. See docs/web-dev.md.
import { Readable } from 'node:stream';
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { defineConfig, type Plugin, type ViteDevServer, type WebSocketClient } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { usageMap } from './usage-map-plugin';
import type { WebClient, WebHost } from './src/web-dev/host';
import { webDevLauncher } from './src/web-dev/launcher';
import {
  PORT_PATH,
  REPLACED_PATH,
  schemePath,
  schemeUrl,
  UPLOAD_PATH,
  WEB_EVENTS,
} from './src/web-dev/protocol';

const here = import.meta.dirname;
const webDev = (file: string) => resolve(here, 'src/web-dev', file);

/** What the app's loader writes for `from 'render-riff'` (shared/scripts.ts `apiModuleUrl`). */
const API_IMPORT = 'rr-script://api/';

const REPLACED_PAGE = `<!doctype html><meta charset="utf-8"><title>render-riff</title>
<body style="font:13px system-ui;background:#111;color:#ccc;padding:24px">
render-riff was opened in another tab. <a style="color:#8bf" href="/">Use it here</a></body>`;

function webDevHost(): Plugin {
  let restart: (() => Promise<void>) | null = null;
  let stopHost = async (): Promise<void> => {};
  let failed = false; // an error in main's code: any saved file tries again
  const load = (server: ViteDevServer) =>
    server.ssrLoadModule(webDev('host.ts')) as Promise<typeof import('./src/web-dev/host')>;
  const start = async (server: ViteDevServer): Promise<WebHost> => {
    const m = await load(server);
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
    // Vite closes the server on a signal by itself: a running recording is still closed first
    buildEnd: () => stopHost(),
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
      on(WEB_EVENTS.hello, (h, c, m: Parameters<WebHost['hello']>[1]) => {
        h.hello(c, m);
        (c as WebSocketClient).socket.once('close', () => h.bye(c));
      });
      on(WEB_EVENTS.invoke, (h, c, m: Parameters<WebHost['invoke']>[1]) => h.invoke(c, m));
      on(WEB_EVENTS.send, (h, c, m: Parameters<WebHost['send']>[1]) => h.send(c, m));
      on(WEB_EVENTS.port, (h, c, m: Parameters<WebHost['portMessage']>[1]) => h.portMessage(c, m));
      on(WEB_EVENTS.output, (h, c, m: Parameters<WebHost['output']>[1]) => h.output(c, m));
      let stopped: Promise<void> | null = null;
      const stop = () =>
        (stopped ??= host.then(
          (h) => h.dispose(),
          () => {},
        ));
      stopHost = stop;
      const launcher = webDevLauncher();
      if (launcher) launcher.stop = stop;
      host.then(
        (h) =>
          h.onRelaunch(() => {
            launcher?.openRecorded();
            void restart?.();
          }),
        () => {}, // logged above
      );
      restart = async () => {
        restart = null;
        await stop();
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
        } else if (schemeUrl(url.pathname)) {
          void host
            .then((h) => h.scheme(schemeUrl(url.pathname)! + url.search))
            .then(async (r) => {
              // the page is on the same origin: no cross-origin reading of project files
              r.headers.delete('access-control-allow-origin');
              res.writeHead(r.status, Object.fromEntries(r.headers));
              if (/javascript/.test(r.headers.get('content-type') ?? ''))
                res.end((await r.text()).replaceAll(API_IMPORT, schemePath(API_IMPORT)));
              else if (r.body) Readable.fromWeb(r.body as never).pipe(res);
              else res.end();
            })
            .catch(next);
        } else if (url.pathname.startsWith(PORT_PATH)) {
          void host
            .then((h) => {
              // before the port opens: it writes what it kept at once
              res.setHeader('content-type', 'application/octet-stream');
              const close = h.openPort(
                url.pathname.slice(PORT_PATH.length),
                (b) => res.write(b),
                () => res.end(),
              );
              if (!close) return void res.writeHead(404).end();
              res.flushHeaders();
              res.on('close', close);
            })
            .catch(next);
        } else if (url.pathname.startsWith(UPLOAD_PATH)) {
          // a page of another site can send a POST, not with our origin
          if (req.method !== 'POST' || req.headers.origin !== `http://${req.headers.host}`)
            return void res.writeHead(403).end();
          void load(server)
            .then(async ({ uploadFile }) => {
              const file = uploadFile(url.pathname);
              if (!file) return void res.writeHead(400).end();
              await mkdir(dirname(file), { recursive: true });
              await pipeline(req, createWriteStream(file, { flags: 'wx' }));
              res.writeHead(204).end();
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
    // Vite's default lets pages of any local port read its client, and with it the socket's token
    cors: false,
    port: 5190, // the next free one when taken: one server per worktree
    fs: { allow: [resolve(here, '../..')] },
  },
});
