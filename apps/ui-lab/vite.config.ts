import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// UL1: a browser-only page (no Electron). It reads the desktop kit by relative path
// (src/kit.ts); Vite serves files from the whole npm workspace, so no fs.allow is needed.
// 5180: free of the desktop dev server and apps/ios (5174).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5180, strictPort: true, open: false },
  build: { outDir: 'dist', emptyOutDir: true },
});
