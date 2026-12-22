/**
 * F5-7: the header's Remote chip (decision 0042 §2): `remote.state` + the capture status through
 * model.ts (`nextRemoteLink` remembers whether the link dropped while the remote was open). The
 * memory is one page-wide store fed by both subscriptions (started by the first subscriber, the
 * always-mounted header), so it follows both reports whether or not the panel is shown.
 */
import { useSyncExternalStore } from 'react';
import { getSourceStore, subscribeSourceStore } from '../capture/source-store';
import type { Chip } from '../header/header-model';
import { latestEvent, subscribeLatest, useEngineEvent } from '../host/engine-client';
import { initialRemoteLink, nextRemoteLink, remoteAlertChip, type RemoteLinkMemory } from './model';

type Store = { memory: RemoteLinkMemory; listeners: Set<() => void>; stop: (() => void) | null };

const store: Store = { memory: initialRemoteLink(), listeners: new Set(), stop: null };

function update(): void {
  const next = nextRemoteLink(store.memory, {
    open: latestEvent('remote.state')?.open === true,
    capture: getSourceStore().snapshot.status?.state ?? null,
    now: Date.now(),
  });
  if (next === store.memory) return;
  store.memory = next;
  for (const cb of [...store.listeners]) cb();
}

function subscribe(cb: () => void): () => void {
  if (!store.stop) {
    const offRemote = subscribeLatest('remote.state', update);
    const offSource = subscribeSourceStore(getSourceStore(), update);
    store.stop = () => {
      offRemote();
      offSource();
    };
    update();
  }
  store.listeners.add(cb);
  return () => {
    store.listeners.delete(cb);
    if (store.listeners.size === 0) {
      store.stop?.();
      store.stop = null;
    }
  };
}

/** The chip, or null when nothing is wrong or the plugin is off (`on` false). */
export function useRemoteAlertChip(on: boolean): Chip | null {
  const state = useEngineEvent('remote.state');
  const memory = useSyncExternalStore(subscribe, () => store.memory);
  return on ? remoteAlertChip(state, memory.lost) : null;
}
