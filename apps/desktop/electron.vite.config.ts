import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { stripBuildFlags } from './src/shared/build-flags';
import { usageMap } from './usage-map-plugin';

/**
 * Dev check for the capture path (VITE_CAPTURE_LOG=1): adds the frame logger
 * (src/renderer/src/capture/dev-log.ts) to index.html. Without the flag the page is unchanged
 * and the logger is not part of the bundle. See docs/architecture.md (flags).
 */
function captureDevLog(): Plugin {
  return {
    name: 'capture-dev-log',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        if (process.env['VITE_CAPTURE_LOG'] !== '1') return html;
        return html.replace(
          '</body>',
          '  <script type="module" src="/src/capture/dev-log.ts"></script>\n  </body>',
        );
      },
    },
  };
}

export default defineConfig(({ command, mode }) => {
  // Production builds ignore the dev/test switches (only `--mode e2e` keeps them).
  const removed = stripBuildFlags(command, mode, process.env);
  if (removed.length > 0) {
    console.warn(`[build] ignoring dev/test flags in a ${mode} build: ${removed.join(', ')}`);
  }
  return {
    main: {
      build: {
        // SB02: the packaged app ships no node_modules (electron-builder.yml), so main bundles
        // the runtime dependencies it imports (the project scripts loader's lexer, the external
        // API's `app-mcp-bridge/host`)
        externalizeDeps: { exclude: ['es-module-lexer', 'app-mcp-bridge'] },
        rollupOptions: {
          // Main-side entries: the app main and the utility processes (compiler, capture).
          input: {
            index: resolve('src/main/index.ts'),
            compiler: resolve('src/utility/compiler.ts'),
            capture: resolve('src/utility/capture.ts'),
          },
        },
      },
    },
    // Sandboxed preload scripts cannot be ES modules: emit CommonJS (index.cjs).
    // Nor can they load a package: the API's guards (`app-mcp-bridge/contract`) are bundled too.
    preload: {
      build: {
        externalizeDeps: { exclude: ['app-mcp-bridge'] },
        rollupOptions: {
          output: { format: 'cjs', entryFileNames: '[name].cjs' },
        },
      },
    },
    renderer: {
      resolve: { alias: { '@shared': resolve('src/shared') } },
      plugins: [react(), tailwindcss(), captureDevLog(), usageMap()],
    },
  };
});
