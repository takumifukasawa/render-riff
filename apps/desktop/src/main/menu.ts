/**
 * Application menu. Electron's default menu is kept (role-based sub-menus) with one addition:
 * View > "Stage 3 camera view" showing the stage-3 toggle chord (shared/stage3-toggle.ts), which tells the renderer to toggle the
 * view (same action as the key).
 *
 * `registerAccelerator: false` (macOS): the chord is only displayed; the renderer's own keydown
 * handler performs the toggle, so the key and the menu never both fire. On Windows / Linux the
 * renderer calls preventDefault on the key, which stops the menu accelerator as well. The item
 * itself (a mouse click, or the key while the renderer is not focused) sends the IPC message.
 *
 * U07: Window > Panels lists every editor panel (shared/panels.ts); choosing one tells the editor
 * window to show it (command `panel.show`: re-added to its default group when closed, else its tab
 * is activated). Item ids are `panel:<id>` (e2e clicks them through `Menu.getMenuItemById`).
 *
 * SC08: the scene view is a dock tab now (Panels > Scene view); Window > Scene Monitor Window
 * (id `scene-monitor`) still opens / closes the separate scene monitor window (the editor sends
 * `monitor.setOpen` with the flipped state).
 */
import type { MenuItemConstructorOptions } from 'electron';
import { PANELS, type PanelId } from '../shared/panels';
import { STAGE3_TOGGLE_ACCELERATOR } from '../shared/stage3-toggle';

export const STAGE3_ACCELERATOR = STAGE3_TOGGLE_ACCELERATOR;

export const panelMenuItemId = (id: PanelId): string => `panel:${id}`;
export const SCENE_MONITOR_ITEM_ID = 'scene-monitor';
/** P404: Window > Output Window (show / hide the output window; it keeps rendering hidden). */
export const OUTPUT_WINDOW_ITEM_ID = 'output-window';

export function buildMenuTemplate(
  isMac: boolean,
  onToggleStage3: () => void,
  appName = 'render-riff',
  onShowPanel: (id: PanelId) => void = () => {},
  onSceneMonitor: () => void = () => {},
  onOutputWindow: () => void = () => {},
): MenuItemConstructorOptions[] {
  const view: MenuItemConstructorOptions = {
    label: 'View',
    submenu: [
      {
        id: 'stage3-toggle',
        label: 'Stage 3 camera view',
        accelerator: STAGE3_ACCELERATOR,
        registerAccelerator: false,
        click: onToggleStage3,
      },
      { type: 'separator' },
      { role: 'reload' },
      { role: 'forceReload' },
      { role: 'toggleDevTools' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ],
  };
  const template: MenuItemConstructorOptions[] = [];
  if (isMac) {
    template.push({
      label: appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    });
  }
  // the default Window menu's items (roles), plus Panels
  const window: MenuItemConstructorOptions = {
    role: 'window',
    submenu: [
      { role: 'minimize' },
      { role: 'zoom' },
      { type: 'separator' },
      {
        id: 'panels',
        label: 'Panels',
        submenu: PANELS.map((p): MenuItemConstructorOptions => ({
          id: panelMenuItemId(p.id),
          label: p.title,
          click: () => onShowPanel(p.id),
        })),
      },
      { id: SCENE_MONITOR_ITEM_ID, label: 'Scene Monitor Window', click: onSceneMonitor },
      { id: OUTPUT_WINDOW_ITEM_ID, label: 'Output Window', click: onOutputWindow },
      { type: 'separator' },
      ...(isMac
        ? ([{ role: 'front' }] satisfies MenuItemConstructorOptions[])
        : ([{ role: 'close' }] satisfies MenuItemConstructorOptions[])),
    ],
  };
  template.push({ role: 'editMenu' }, view, window);
  return template;
}
