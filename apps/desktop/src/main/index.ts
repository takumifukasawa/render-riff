import { app, BrowserWindow } from 'electron';
import { join } from 'node:path';
import { setupCompiler } from './compiler-ipc';
import { createMeasureWriter } from './measure-writer';
import { registerSketchIpc } from './sketch-files-ipc';
import { isBackgroundMode, windowOptionsFor } from './window-options';

const sketchIpc = registerSketchIpc();

// Background launch (agents/tests): no activation, no Dock icon, no focus steal.
if (isBackgroundMode(process.env) && process.platform === 'darwin') {
  app.setActivationPolicy('accessory');
  app.dock?.hide();
}

function createWindow(): void {
  const opts = windowOptionsFor(process.env);
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: opts.show,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: opts.backgroundThrottling,
    },
  });
  if (opts.showInactiveOnReady) win.once('ready-to-show', () => win.showInactive());
  const url = process.env['ELECTRON_RENDERER_URL'];
  if (url) void win.loadURL(url);
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  sketchIpc.watchFor(win);
  // `npm run measure`: persist the renderer's result line and quit (inert unless the env is set).
  const measureOut = process.env['RENDER_RIFF_MEASURE_OUT'];
  if (measureOut) {
    const onLine = createMeasureWriter(measureOut, () => app.quit());
    win.webContents.on('console-message', (e) => onLine(e.message));
  }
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
