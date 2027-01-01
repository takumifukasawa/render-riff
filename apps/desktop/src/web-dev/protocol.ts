/** The events of `npm run dev:web` on Vite's dev socket (values go through codec.ts). */
import type { AppRole } from '../shared/app-windows';

export const WEB_EVENTS = {
  /** page -> server, first: which window this page stands for. */
  hello: 'rr:hello',
  invoke: 'rr:invoke',
  send: 'rr:send',
  /** server -> page */
  reply: 'rr:reply',
  push: 'rr:push',
  /** Another tab opened the editor: this page is not connected any more. */
  replaced: 'rr:replaced',
  reload: 'rr:reload',
  /** server -> editor page: put this text on the clipboard. */
  clipboard: 'rr:clipboard',
  /** server -> editor page: open / close the window that shows the output; page -> server: it is. */
  output: 'rr:output',
  /** page -> server: a message for a main-side port (its other direction is PORT_PATH). */
  port: 'rr:port',
} as const;

export type WebHello = { role: AppRole };
export type WebInvoke = { id: number; channel: string; args: unknown };
export type WebSend = { channel: string; args: unknown };
export type WebReply = { id: number; value: unknown } | { id: number; error: string };
/** `port`: the push hands the page a port; its messages are the response of `PORT_PATH + port`. */
export type WebPush = { channel: string; args: unknown; port?: string };
export type WebPortMessage = { port: string; message: unknown };
export type WebOutput = { open: boolean };

/**
 * The app's own URL schemes: `rr-script://g1/scripts/a.ts` is served as `/rr-script//g1/scripts/a.ts`.
 * The same length on purpose: the columns of the served scripts' edits stay right.
 */
export const schemePath = (url: string): string => `/${url.replace('://', '//')}`;
export function schemeUrl(path: string): string | null {
  const m = /^\/(rr-[a-z]+)\/\/(.+)$/.exec(path);
  return m ? `${m[1]}://${m[2]}` : null;
}
export const PORT_PATH = '/__rr-port/';
/** POST a dropped file here (`<uuid>/<name>`); the same path then stands for it in an import. */
export const UPLOAD_PATH = '/__rr-upload/';
/** Where a replaced tab goes. */
export const REPLACED_PATH = '/__rr-replaced';
