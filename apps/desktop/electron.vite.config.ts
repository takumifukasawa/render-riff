import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        // Two main-side entries: the app main and the compiler utility process.
        input: {
          index: resolve('src/main/index.ts'),
          compiler: resolve('src/utility/compiler.ts'),
        },
      },
    },
  },
  // Sandboxed preload scripts cannot be ES modules: emit CommonJS (index.cjs).
  preload: {
    build: {
      rollupOptions: {
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    resolve: { alias: { '@shared': resolve('src/shared') } },
    plugins: [react(), tailwindcss()],
  },
});
