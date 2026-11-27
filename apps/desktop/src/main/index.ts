import { app, BrowserWindow, Menu, screen, session } from 'electron';
import { join } from 'node:path';
import { setupCapture } from './capture-ipc';
import { setupCompiler } from './compiler-ipc';
import {
  installDevScreenshot,
  installTimedShots,
  shotOptionsFrom,
  timedShotsFrom,
} from './dev-screenshot';
import { installMidiPermission } from './midi-permission';
import { buildMenuTemplate } from './menu';
import { CHANNELS } from '../shared/channels';
import { createMeasureWriter } from './measure-writer';
import { installMonitorWindows } from './monitor-windows';
import { isSmokeMode, runSmoke } from './smoke';
import { registerLastGoodIpc } from './last-good-ipc';
import { registerSketchIpc } from './sketch-files-ipc';
import {
  backgroundSwitches,
  isBackgroundMode,
  isOffscreen,
  windowOptionsFor,
} from './window-options';

const sketchIpc = registerSketchIpc();
registerLastGoodIpc();

// Background launch (agents/tests): no activation, no Dock icon, no focus steal.
if (isBackgroundMode(process.env) && process.platform === 'darwin') {
  app.setActivationPolicy('accessory');
  app.dock?.hide();
}
// Background mode keeps the window off-screen; these keep it rendering at full rate there.
for (const sw of backgroundSwitches(process.env)) app.commandLine.appendSwitch(sw);

let capture: ReturnType<typeof setupCapture> | null = null;

function createWindow(): void {
  const opts = windowOptionsFor(
    process.env,
    screen.getAllDisplays().map((d) => d.bounds),
  );
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    ...opts.offscreen,
    show: opts.show,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: opts.backgroundThrottling,
    },
  });
  // Never navigate away from the app page. Child windows: only the monitor windows (T421), under
  // the same window rules (hidden, shown inactive, off-screen in background mode).
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  installMonitorWindows(win, process.env, () => screen.getAllDisplays().map((d) => d.bounds));
  if (opts.showInactiveOnReady)
    win.once('ready-to-show', () => {
      // showInactive() orders the window front (macOS); it is off-screen, so nothing is covered.
      win.showInactive();
      if (!opts.offscreen) return;
      const b = win.getBounds();
      const off = isOffscreen(
        b,
        screen.getAllDisplays().map((d) => d.bounds),
      );
      console.log(`[window] background bounds ${JSON.stringify(b)} offscreen=${off}`);
    });
  const url = process.env['ELECTRON_RENDERER_URL'];
  if (url) void win.loadURL(url);
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  sketchIpc.watchFor(win);
  capture?.attachWindow(win);
  const shot = shotOptionsFrom(process.env, app.isPackaged);
  if (shot) installDevScreenshot(win, shot, () => app.quit());
  const timed = timedShotsFrom(process.env, app.isPackaged);
  if (timed) installTimedShots(win, timed, () => app.quit());
  // `npm run measure`: persist the renderer's result line and quit (inert unless the env is set).
  // Ignored in packaged builds (the environment must not be able to make the app write files).
  const measureOut = app.isPackaged ? undefined : process.env['RENDER_RIFF_MEASURE_OUT'];
  if (measureOut) {
    const onLine = createMeasureWriter(measureOut, () => app.quit());
    win.webContents.on('console-message', (e) => onLine(e.message));
  }
}

void app.whenReady().then(() => {
  const compiler = setupCompiler();
  if (isSmokeMode(process.env)) {
    // Packaged-app smoke: one compile through the real utility, then quit. No window.
    const timer = setTimeout(() => {
      console.log('[smoke] ok=false timeout');
      app.exit(1);
    }, 30_000);
    void runSmoke({
      compile: compiler.compile,
      loadDefaultSketch: () => sketchIpc.load('default'),
      wasmEntry: compiler.wasmEntry,
      isPackaged: app.isPackaged,
      log: (l) => console.log(l),
    })
      .catch((e: unknown) => {
        console.log(`[smoke] ok=false error=${String(e)}`);
        return 1;
      })
      .then((code) => {
        clearTimeout(timer);
        app.exit(code);
      });
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildMenuTemplate(process.platform === 'darwin', () => {
        for (const w of BrowserWindow.getAllWindows())
          w.webContents.send(CHANNELS.menuStage3Toggle);
      }),
    ),
  );
  installMidiPermission(session.defaultSession, process.env['ELECTRON_RENDERER_URL']);
  capture = setupCapture();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
