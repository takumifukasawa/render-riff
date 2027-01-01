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
} as const;

export type WebHello = { role: AppRole };
export type WebInvoke = { id: number; channel: string; args: unknown };
export type WebSend = { channel: string; args: unknown };
export type WebReply = { id: number; value: unknown } | { id: number; error: string };
export type WebPush = { channel: string; args: unknown };

/** The app's own URL schemes (`rr-audio://...`) are answered under this path. */
export const SCHEME_PATH = '/__rr-scheme/';
/** Where a replaced tab goes. */
export const REPLACED_PATH = '/__rr-replaced';
