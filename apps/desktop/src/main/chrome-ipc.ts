/**
 * The editor's designed window chrome as IPC (UI04, decision 0017): a frameless editor window
 * (Windows / Linux) has no OS caption buttons or menu bar, so the page's title bar asks main to
 * minimise / maximise / close it and to show / run the application menu. Editor role only
 * (guardedHandle), and each call acts on the window of the sender, never on another one.
 */
import { BrowserWindow, ipcMain, Menu } from 'electron';
import { CHANNELS } from '../shared/channels';
import { menuModelOf, runMenuPath, type MenuItemLike } from './app-menu-model';
import { guardedHandle } from './ipc-guard';

const editor = ['editor'] as const;
/** Electron's `MenuItem.click` is typed `Function`; the model code needs its call shape. */
const liveMenu = () => Menu.getApplicationMenu() as unknown as { items: MenuItemLike[] } | null;

export function registerChromeIpc(): void {
  const win = (e: { sender: Electron.WebContents }) => BrowserWindow.fromWebContents(e.sender);
  guardedHandle(ipcMain, CHANNELS.chromeMinimize, (e) => win(e)?.minimize(), editor);
  guardedHandle(
    ipcMain,
    CHANNELS.chromeToggleMaximize,
    (e) => {
      const w = win(e);
      if (!w) return;
      if (w.isMaximized()) w.unmaximize();
      else w.maximize();
    },
    editor,
  );
  guardedHandle(ipcMain, CHANNELS.chromeClose, (e) => win(e)?.close(), editor);
  guardedHandle(ipcMain, CHANNELS.chromeIsMaximized, (e) => win(e)?.isMaximized() ?? false, editor);
  guardedHandle(
    ipcMain,
    CHANNELS.chromeMenuModel,
    () => menuModelOf(liveMenu(), process.platform),
    editor,
  );
  guardedHandle(
    ipcMain,
    CHANNELS.chromeMenuRun,
    (e, path: unknown) => runMenuPath(liveMenu(), path, win(e), e.sender),
    editor,
  );
}

/** Tell the page when its window is maximised / restored (the caption button swaps its icon). */
export function watchMaximized(w: BrowserWindow): void {
  const send = () => {
    if (!w.isDestroyed() && !w.webContents.isDestroyed())
      w.webContents.send(CHANNELS.chromeMaximizedChanged, w.isMaximized());
  };
  w.on('maximize', send);
  w.on('unmaximize', send);
}
