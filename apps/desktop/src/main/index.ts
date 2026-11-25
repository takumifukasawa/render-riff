import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';
import { setupCompiler } from './compiler-ipc';
import { registerSketchIpc } from './sketch-files-ipc';

const sketchIpc = registerSketchIpc();

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  const url = process.env['ELECTRON_RENDERER_URL'];
  if (url) void win.loadURL(url);
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  sketchIpc.watchFor(win);
}

void app.whenReady().then(() => {
  setupCompiler();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
