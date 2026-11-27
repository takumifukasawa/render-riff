/**
 * UI side of the engine protocol: the page's `EngineClient` plus a small cache of the latest
 * state-like events (status, HUD tick, stage-3 open, apply metrics) so a component mounted late
 * still sees the current value. React / UI code reaches the engine ONLY through this module and
 * the message types in protocol.ts (T403); `host/boot.ts` connects it to the engine side.
 */
import { useSyncExternalStore } from 'react';
import type { EngineEventType, EventOf } from './protocol';
import type { EngineClient } from './transport';

/** Event types whose latest value is cached. */
const CACHED = [
  'engine.status',
  'hud.tick',
  'stage3.open',
  'apply.metrics',
  'monitor.state',
] as const;
type CachedType = (typeof CACHED)[number];

let client: EngineClient | null = null;
const latest = new Map<EngineEventType, unknown>();
const listeners = new Map<EngineEventType, Set<() => void>>();

/** Called once by the boot code (host/boot.ts). */
export function setEngineClient(c: EngineClient): void {
  client = c;
  for (const type of CACHED) {
    c.on(type, (e) => {
      latest.set(type, e);
      for (const l of [...(listeners.get(type) ?? [])]) l();
    });
  }
}

export function getEngineClient(): EngineClient {
  if (!client) throw new Error('engine client not booted (host/boot.ts bootEngine)');
  return client;
}

/** Latest cached event of `type` (null before the first one). */
export function latestEvent<T extends CachedType>(type: T): EventOf<T> | null {
  return (latest.get(type) as EventOf<T> | undefined) ?? null;
}

function subscribeLatest(type: CachedType, cb: () => void): () => void {
  let set = listeners.get(type);
  if (!set) listeners.set(type, (set = new Set()));
  set.add(cb);
  return () => void set.delete(cb);
}

/** React: the latest event of a cached type (re-renders on every new one). */
export function useEngineEvent<T extends CachedType>(type: T): EventOf<T> | null {
  return useSyncExternalStore(
    (cb) => subscribeLatest(type, cb),
    () => latestEvent(type),
  );
}
