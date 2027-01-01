/// <reference types="vite/client" />
/**
 * `electron` for the preload when it runs in a browser page (`npm run dev:web`): `ipcRenderer`
 * over Vite's dev socket, `contextBridge` as a plain global. The preload itself is the app's.
 */
import { roleFromSearch } from '../shared/app-windows';
import { decodeIpc, encodeIpc } from './codec';
import {
  REPLACED_PATH,
  WEB_EVENTS,
  type WebHello,
  type WebInvoke,
  type WebPush,
  type WebReply,
  type WebSend,
} from './protocol';

type Listener = (e: { ports: readonly MessagePort[] }, ...args: unknown[]) => void;

const hot = import.meta.hot;
if (!hot) throw new Error('the browser version runs on its dev server only (npm run dev:web)');

const listeners = new Map<string, Set<Listener>>();
const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
let nextId = 1;

/** Calls the page's listeners of `channel` (the dev socket's pushes; page-link.ts's ports). */
export function deliver(
  channel: string,
  args: unknown[],
  ports: readonly MessagePort[] = [],
): void {
  for (const l of [...(listeners.get(channel) ?? [])]) l({ ports }, ...args);
}

/** The dev server went away (stopped, or starting again): Vite's client reloads the page after. */
let connected = true;
hot.on('vite:ws:disconnect', () => {
  connected = false;
  for (const w of waiting.values()) w.reject(new Error('the dev server is not connected'));
  waiting.clear();
});

const hello: WebHello = { role: roleFromSearch(location.search) };
hot.send(WEB_EVENTS.hello, hello);
hot.on(WEB_EVENTS.reply, (r: WebReply) => {
  const w = waiting.get(r.id);
  waiting.delete(r.id);
  if ('error' in r) w?.reject(new Error(r.error));
  else w?.resolve(decodeIpc(r.value));
});
hot.on(WEB_EVENTS.push, (p: WebPush) => deliver(p.channel, decodeIpc(p.args) as unknown[]));
hot.on(WEB_EVENTS.reload, () => location.reload());
// only the editor's tab leaves: the output page is a frame in it
hot.on(WEB_EVENTS.replaced, () => {
  if (window.parent === window) location.replace(REPLACED_PATH);
});

export const ipcRenderer = {
  on: (channel: string, l: Listener) => {
    const set = listeners.get(channel) ?? new Set();
    listeners.set(channel, set.add(l));
  },
  removeListener: (channel: string, l: Listener) => void listeners.get(channel)?.delete(l),
  invoke: (channel: string, ...args: unknown[]) =>
    new Promise<unknown>((resolve, reject) => {
      if (!connected) return reject(new Error('the dev server is not connected'));
      const m: WebInvoke = { id: nextId++, channel, args: encodeIpc(args) };
      waiting.set(m.id, {
        resolve,
        // Electron's wording: the pages take their messages out of it
        reject: (e) => reject(new Error(`Error invoking remote method '${channel}': ${e.message}`)),
      });
      hot.send(WEB_EVENTS.invoke, m);
    }),
  send: (channel: string, ...args: unknown[]) => {
    if (!connected) return;
    const m: WebSend = { channel, args: encodeIpc(args) };
    hot.send(WEB_EVENTS.send, m);
  },
};

export const contextBridge = {
  exposeInMainWorld: (name: string, api: unknown) => {
    (window as unknown as Record<string, unknown>)[name] = api;
  },
};

/** A browser does not say where a dropped file is: the import refuses an empty path. */
export const webUtils = { getPathForFile: () => '' };
