/**
 * `electron` for the main-side modules when they run in the dev server of `npm run dev:web`
 * (vite.web.config.ts resolves `electron` to this file there). Only what host.ts's modules use;
 * the operations that need the real app throw with a sentence the editor can show.
 */
import { EventEmitter } from 'node:events';
import { execFile } from 'node:child_process';
import { mkdir, realpath, rename } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import desktopPackage from '../../package.json';
import { webDevLauncher } from './launcher';
import { createPortPair, forkUtility, type NodePort } from './utilities';

export const USER_DATA_ENV = 'RENDER_RIFF_WEB_USER_DATA';

const notHere = (what: string) => new Error(`${what} is not available in the browser version`);

function userData(): string {
  const dir = process.env[USER_DATA_ENV];
  if (!dir) throw new Error(`${USER_DATA_ENV} is not set: start it with npm run dev:web`);
  return dir;
}

const appEvents = new EventEmitter();
export const app = Object.assign(appEvents, {
  isPackaged: false,
  getVersion: () => desktopPackage.version,
  getAppPath: () => resolve(import.meta.dirname, '../..'),
  getPath: (name: string) => {
    if (name !== 'userData') throw notHere(`The folder "${name}"`);
    return userData();
  },
  whenReady: () => Promise.resolve(),
  /** Only a project switch quits, right after it asked for the relaunch. */
  quit: () => {},
  relaunch: () => void appEvents.emit('relaunch'),
});

type Handler = (e: unknown, ...args: unknown[]) => unknown;
const handlers = new Map<string, Handler>();
export const ipcMain = Object.assign(new EventEmitter(), {
  handle: (channel: string, fn: Handler) => {
    if (handlers.has(channel)) throw new Error(`a second handler for '${channel}'`);
    handlers.set(channel, fn);
  },
});
export const ipcHandler = (channel: string): Handler | undefined => handlers.get(channel);
export const handledChannels = (): string[] => [...handlers.keys()];

type SchemeHandler = (req: Request) => Response | Promise<Response>;
const schemes = new Map<string, SchemeHandler>();
export const protocol = {
  registerSchemesAsPrivileged: () => {},
  handle: (scheme: string, fn: SchemeHandler) => void schemes.set(scheme, fn),
};
export const schemeHandler = (scheme: string): SchemeHandler | undefined => schemes.get(scheme);

/** Both utilities run in the dev server's own process. */
export const utilityProcess = {
  fork: (_path: string, args: string[], opts: { serviceName: string }) =>
    forkUtility(opts.serviceName, args),
};

export class MessageChannelMain {
  readonly port1: NodePort;
  readonly port2: NodePort;
  constructor() {
    [this.port1, this.port2] = createPortPair();
  }
}

/** The user's own programs, on the original file where there is one (not on the throwaway copy). */
const original = (abs: string) => webDevLauncher()?.original(abs) ?? abs;
function run(command: string, args: string[]): Promise<string> {
  return new Promise((done) => {
    execFile(command, args, (e) => {
      // Windows Explorer answers 1 also when it worked
      done(e && process.platform !== 'win32' ? e.message : '');
    });
  });
}
const isInside = (folder: string, abs: string): boolean => {
  const rel = relative(folder, abs);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

let trashed = 0;
export const shell = {
  /**
   * The project is a throwaway copy: Delete moves to a folder beside it, not to the OS trash.
   * Anything else (a recording) is the user's only one and would go with that folder: refused.
   */
  trashItem: async (abs: string) => {
    const project = process.env['RENDER_RIFF_SKETCH_ROOT'];
    if (!project || !isInside(await realpath(project), await realpath(abs)))
      throw notHere('Deleting a file outside the project');
    const to = join(userData(), 'trash', `${Date.now()}-${++trashed}`);
    await mkdir(to, { recursive: true });
    await rename(abs, join(to, basename(abs)));
  },
  showItemInFolder: (abs: string) => {
    const file = original(abs);
    if (process.platform === 'darwin') void run('open', ['-R', file]);
    else if (process.platform === 'win32') void run('explorer.exe', [`/select,${file}`]);
    else void run('xdg-open', [dirname(file)]);
  },
  openPath: (abs: string): Promise<string> => {
    const file = original(abs);
    if (process.platform === 'darwin') return run('open', [file]);
    return run(process.platform === 'win32' ? 'explorer.exe' : 'xdg-open', [file]);
  },
};
export const clipboard = {
  /** The page does it (host.ts listens). */
  writeText: (text: string) => void appEvents.emit('clipboard', original(text)),
};

export type MenuItem = {
  id?: string;
  label: string;
  type: string;
  enabled: boolean;
  visible: boolean;
  accelerator?: string;
  submenu: { items: MenuItem[] } | null;
  click: (...args: unknown[]) => void;
};
type MenuTemplate = Partial<Omit<MenuItem, 'submenu'>> & {
  role?: string;
  submenu?: MenuTemplate[];
};

/** Role items act on a real window (minimise, devtools, ...): the browser has its own, left out. */
function menuItems(template: MenuTemplate[]): MenuItem[] {
  const items = template
    .filter((t) => !t.role || t.submenu)
    .map((t): MenuItem => ({
      ...(t.id !== undefined ? { id: t.id } : {}),
      label: t.label ?? (t.role === 'window' ? 'Window' : ''),
      type: t.type ?? (t.submenu ? 'submenu' : 'normal'),
      enabled: t.enabled ?? true,
      visible: t.visible ?? true,
      ...(t.accelerator ? { accelerator: t.accelerator } : {}),
      submenu: t.submenu ? { items: menuItems(t.submenu) } : null,
      click: (...args) => t.click?.(...args),
    }));
  const separator = (i: MenuItem | undefined) => i === undefined || i.type === 'separator';
  // the separators the left-out items stood between
  return items
    .filter((it, i) => it.type !== 'separator' || !separator(items[i + 1]))
    .filter((it, i) => i > 0 || it.type !== 'separator');
}
let menu: { items: MenuItem[] } | null = null;
export const Menu = {
  buildFromTemplate: (t: MenuTemplate[]) => ({ items: menuItems(t) }),
  setApplicationMenu: (m: { items: MenuItem[] } | null) => void (menu = m),
  getApplicationMenu: () => menu,
};

/** chrome-ipc.ts asks for the sender's window; the browser's own window is not ours to move. */
export const BrowserWindow = { fromWebContents: () => null };
