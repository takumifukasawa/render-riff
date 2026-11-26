/**
 * Application menu. Electron's default menu is kept (role-based sub-menus) with one addition:
 * View > "Stage 3 camera view" showing the stage-3 toggle chord (shared/stage3-toggle.ts), which tells the renderer to toggle the
 * view (same action as the key).
 *
 * `registerAccelerator: false` (macOS): the chord is only displayed; the renderer's own keydown
 * handler performs the toggle, so the key and the menu never both fire. On Windows / Linux the
 * renderer calls preventDefault on the key, which stops the menu accelerator as well. The item
 * itself (a mouse click, or the key while the renderer is not focused) sends the IPC message.
 */
import type { MenuItemConstructorOptions } from 'electron';
import { STAGE3_TOGGLE_ACCELERATOR } from '../shared/stage3-toggle';

export const STAGE3_ACCELERATOR = STAGE3_TOGGLE_ACCELERATOR;

export function buildMenuTemplate(
  isMac: boolean,
  onToggleStage3: () => void,
  appName = 'render-riff',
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
  template.push({ role: 'editMenu' }, view, { role: 'windowMenu' });
  return template;
}
