/**
 * `electron` for the main-side modules when they run in the dev server of `npm run dev:web`
 * (vite.web.config.ts resolves `electron` to this file there). Only what host.ts's modules use;
 * the operations that need the real app throw with a sentence the editor can show.
 */
import { EventEmitter } from 'node:events';
import { mkdir, rename } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, join, resolve } from 'node:path';
import type { ShaderCompiler } from '@render-riff/shader-compiler-wasm';
import type { UtilityMessage, UtilityRequest } from '../shared/compiler-protocol';
import { createCompileService } from '../utility/compile-service';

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
  getAppPath: () => resolve(import.meta.dirname, '../..'),
  getPath: (name: string) => {
    if (name !== 'userData') throw notHere(`The folder "${name}"`);
    return userData();
  },
  whenReady: () => Promise.resolve(),
  quit: () => {
    throw notHere('Quitting the app');
  },
  relaunch: () => {
    throw notHere('Switching the project');
  },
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

/** The compiler's utility process, in the dev server's own process (the only one needed here). */
export const utilityProcess = {
  fork: (_path: string, args: string[], opts: { serviceName: string }) => {
    if (opts.serviceName !== 'render-riff-compiler') throw notHere(opts.serviceName);
    const prefix = '--wasm-entry=';
    const entry = args.find((a) => a.startsWith(prefix))!.slice(prefix.length);
    const requireWasm = createRequire(import.meta.url);
    const service = createCompileService(() => requireWasm(entry) as ShaderCompiler);
    const child = new EventEmitter();
    const send = (m: UtilityMessage) => setImmediate(() => child.emit('message', m));
    send({ type: 'ready', wasmLoads: service.wasmLoads });
    return Object.assign(child, {
      postMessage: (m: UtilityRequest) => send(service.handle(m)),
      kill: () => child.emit('exit', 0),
    });
  },
};

let trashed = 0;
export const shell = {
  /** The project is a throwaway copy: Delete moves to a folder beside it, not to the OS trash. */
  trashItem: async (abs: string) => {
    const to = join(userData(), 'trash', `${Date.now()}-${++trashed}`);
    await mkdir(to, { recursive: true });
    await rename(abs, join(to, basename(abs)));
  },
  showItemInFolder: () => {
    throw notHere('Showing a file in Finder');
  },
};
export const clipboard = {
  writeText: () => {
    throw notHere('Copying a path');
  },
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
