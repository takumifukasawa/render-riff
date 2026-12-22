// The remote screen talks to the Mac through a RemoteBridge. The real one wraps the RcamCapture
// Capacitor plugin (F5-5a adds the native side); a browser mock is used in dev when it is absent.
import type {
  RemoteInputMessage,
  RemoteOpenMessage,
  RemoteSurfaceMessage,
  RemoteValuesMessage,
} from '@render-riff/frame-format';
import { RcamCapture } from '../rcam-capture';
import { createMockBridge } from './mock-bridge';

export type RemoteInbound = RemoteSurfaceMessage | RemoteValuesMessage;
export type RemoteOutbound = RemoteOpenMessage | RemoteInputMessage;

export type RemoteBridge = {
  /** Send to the Mac (best effort: rejected / dropped while disconnected). */
  send(msg: RemoteOutbound): Promise<void>;
  /** remoteSurface / remoteValues from the Mac. Returns an unsubscribe. */
  onMessage(listener: (m: RemoteInbound) => void): Promise<() => void>;
  /** Any message at all arrived from the Mac (ping included): the stale timer. */
  onRx(listener: () => void): Promise<() => void>;
};

/**
 * Plugin surface F5-5a must provide on `RcamCapture` (names are the contract):
 *  - `sendRemote({ message })`: encode + send `remoteOpen` / `remoteInput` (coalesceKey for writes-only inputs).
 *  - event `'remote'` with the decoded `remoteSurface` / `remoteValues` message as payload.
 *  - event `'rx'` (no payload) for every message received from the Mac.
 */
type RemoteCapable = {
  sendRemote(o: { message: RemoteOutbound }): Promise<void>;
  addListener(
    name: 'remote' | 'rx',
    l: (p: never) => void,
  ): Promise<{ remove(): Promise<void> | void }>;
};

export function createCapacitorBridge(p: RemoteCapable): RemoteBridge {
  const sub = async (name: 'remote' | 'rx', l: (p: never) => void) => {
    const h = await p.addListener(name, l);
    return () => void h.remove();
  };
  return {
    send: (message) => p.sendRemote({ message }),
    onMessage: (l) => sub('remote', l as (p: never) => void),
    onRx: (l) => sub('rx', l as (p: never) => void),
  };
}

export function selectBridge(): RemoteBridge | null {
  const p = RcamCapture as unknown as Partial<RemoteCapable>;
  if (typeof p.sendRemote === 'function') return createCapacitorBridge(p as RemoteCapable);
  return import.meta.env.DEV ? createMockBridge() : null;
}
