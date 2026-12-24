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
 * SC08: the scene view is a dock tab (Panels > Scene view). SM01 removed Window > Scene Monitor
 * Window (decision 0018 Q152, 2026-12-05): it only duplicated the tab.
 *
 * PJ02: File > New Project... / Open Project... / Open Recent (decision 0016). A click does not
 * act in main: it tells the editor to run the command (`project.new` ...), because the editor
 * must flush the scene autosave and stop Play before the project switches (and relaunches). The
 * chords are displayed only (`registerAccelerator: false`, like the stage-3 item): the editor's
 * keymap performs them. Open Recent lists projects.json's recent folders (a missing one is greyed)
 * with "Remove Missing Projects" and "Clear Recent".
 *
 * PF02 F8: File > New Scene... / Open Scene... (after the project items) run the editor's
 * `scene.new` / `scene.open` the same way; the editor opens its palette on them.
 *
 * F6-8: File > Export Web Player... runs the editor's `export.webPlayer` the same way (the editor
 * gathers what the windows know, main asks for the folder and writes it).
 *
 * SB05: File > Run Project Scripts... acts in main (scripts-ipc.ts `resume`): asks for trust when
 * the project's scripts are not trusted, clears a watchdog / crash-loop stop, loads them again.
 *
 * MS1: View > Reload / Force Reload are items of our own, not Electron's roles: the editor window
 * asks first when it has unsaved shader text (main/leave-ask.ts).
 */
import type { BaseWindow, MenuItemConstructorOptions } from 'electron';
import { PANELS, panelAvailable, type PanelId } from '../shared/panels';
import {
  EXPORT_MENU_COMMAND,
  PROJECT_COMMANDS,
  PROJECT_KEYS,
  SCENE_MENU_COMMANDS,
  type ProjectMenuRequest,
  type RecentProject,
} from '../shared/project-switch';
import { STAGE3_TOGGLE_ACCELERATOR } from '../shared/stage3-toggle';

export const STAGE3_ACCELERATOR = STAGE3_TOGGLE_ACCELERATOR;

export const panelMenuItemId = (id: PanelId): string => `panel:${id}`;
/** P404: Window > Output Window (show / hide the output window; it keeps rendering hidden). */
export const OUTPUT_WINDOW_ITEM_ID = 'output-window';

export const PROJECT_NEW_ITEM_ID = 'project-new';
export const PROJECT_OPEN_ITEM_ID = 'project-open';
export const PROJECT_RECENT_ITEM_ID = 'project-recent';
export const PROJECT_REMOVE_MISSING_ITEM_ID = 'project-remove-missing';
export const PROJECT_CLEAR_RECENT_ITEM_ID = 'project-clear-recent';
export const projectRecentItemId = (i: number): string => `project-recent:${i}`;
export const SCENE_NEW_ITEM_ID = 'scene-new';
export const SCENE_OPEN_ITEM_ID = 'scene-open';
/** F6-8: File > Export Web Player... (the editor's command `export.webPlayer`). */
export const EXPORT_WEB_ITEM_ID = 'export-web-player';
/** SB05: File > Run Project Scripts... (trust them if not yet, clear a watchdog / breaker stop). */
export const SCRIPTS_RUN_ITEM_ID = 'scripts-run';
export const RELOAD_ITEM_ID = 'view-reload';
export const FORCE_RELOAD_ITEM_ID = 'view-force-reload';

/** File > project items: the recent list and what a click does (main/index.ts wires these). */
export type ProjectMenu = {
  recent: readonly RecentProject[];
  onCommand: (req: ProjectMenuRequest) => void;
  onRemoveMissing: () => void;
  onClearRecent: () => void;
  /** SB05: File > Run Project Scripts... (absent: no item). */
  onRunScripts?: () => void;
};

const accel = (chord: string): string => chord.replace(/^Mod\+/, 'CmdOrCtrl+');

function fileMenu(isMac: boolean, project: ProjectMenu): MenuItemConstructorOptions {
  const recent: MenuItemConstructorOptions[] = project.recent.map((r, i) => ({
    id: projectRecentItemId(i),
    label: r.exists ? `${r.name} (${r.path})` : `${r.name} (${r.path}) - missing`,
    enabled: r.exists,
    click: () => project.onCommand({ command: PROJECT_COMMANDS.openRecent, path: r.path }),
  }));
  return {
    label: 'File',
    submenu: [
      {
        id: PROJECT_NEW_ITEM_ID,
        label: 'New Project...',
        accelerator: accel(PROJECT_KEYS.new),
        registerAccelerator: false,
        click: () => project.onCommand({ command: PROJECT_COMMANDS.new }),
      },
      {
        id: PROJECT_OPEN_ITEM_ID,
        label: 'Open Project...',
        accelerator: accel(PROJECT_KEYS.open),
        registerAccelerator: false,
        click: () => project.onCommand({ command: PROJECT_COMMANDS.open }),
      },
      {
        id: PROJECT_RECENT_ITEM_ID,
        label: 'Open Recent',
        submenu: [
          ...recent,
          ...(recent.length > 0 ? ([{ type: 'separator' }] as const) : []),
          {
            id: PROJECT_REMOVE_MISSING_ITEM_ID,
            label: 'Remove Missing Projects',
            enabled: project.recent.some((r) => !r.exists),
            click: project.onRemoveMissing,
          },
          {
            id: PROJECT_CLEAR_RECENT_ITEM_ID,
            label: 'Clear Recent',
            enabled: project.recent.length > 0,
            click: project.onClearRecent,
          },
        ],
      },
      { type: 'separator' },
      {
        id: SCENE_NEW_ITEM_ID,
        label: 'New Scene...',
        click: () => project.onCommand({ command: SCENE_MENU_COMMANDS.new }),
      },
      {
        id: SCENE_OPEN_ITEM_ID,
        label: 'Open Scene...',
        click: () => project.onCommand({ command: SCENE_MENU_COMMANDS.open }),
      },
      { type: 'separator' },
      {
        id: EXPORT_WEB_ITEM_ID,
        label: 'Export Web Player...',
        click: () => project.onCommand({ command: EXPORT_MENU_COMMAND }),
      },
      ...(project.onRunScripts
        ? ([
            { type: 'separator' },
            {
              id: SCRIPTS_RUN_ITEM_ID,
              label: 'Run Project Scripts...',
              click: project.onRunScripts,
            },
          ] satisfies MenuItemConstructorOptions[])
        : []),
      ...(isMac ? [] : ([{ type: 'separator' }, { role: 'quit' }] as MenuItemConstructorOptions[])),
    ],
  };
}

export function buildMenuTemplate(
  isMac: boolean,
  onToggleStage3: () => void,
  appName = 'render-riff',
  onShowPanel: (id: PanelId) => void = () => {},
  onOutputWindow: () => void = () => {},
  project: ProjectMenu = {
    recent: [],
    onCommand: () => {},
    onRemoveMissing: () => {},
    onClearRecent: () => {},
  },
  /** Decision 0042: the modules that are off; their panels are not in Window > Panels. */
  inactiveModules: readonly string[] = [],
  /** View > Reload / Force Reload of the focused window. */
  onReload: (win: BaseWindow | undefined, ignoreCache: boolean) => void = () => {},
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
      {
        id: RELOAD_ITEM_ID,
        label: 'Reload',
        accelerator: 'CmdOrCtrl+R',
        click: (_item, win) => onReload(win, false),
      },
      {
        id: FORCE_RELOAD_ITEM_ID,
        label: 'Force Reload',
        accelerator: 'Shift+CmdOrCtrl+R',
        click: (_item, win) => onReload(win, true),
      },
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
        submenu: PANELS.filter((p) => panelAvailable(p.id, inactiveModules)).map(
          (p): MenuItemConstructorOptions => ({
            id: panelMenuItemId(p.id),
            label: p.title,
            click: () => onShowPanel(p.id),
          }),
        ),
      },
      { id: OUTPUT_WINDOW_ITEM_ID, label: 'Output Window', click: onOutputWindow },
      { type: 'separator' },
      ...(isMac
        ? ([{ role: 'front' }] satisfies MenuItemConstructorOptions[])
        : ([{ role: 'close' }] satisfies MenuItemConstructorOptions[])),
    ],
  };
  template.push(fileMenu(isMac, project), { role: 'editMenu' }, view, window);
  return template;
}
