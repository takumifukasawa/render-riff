import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteAction } from '@render-riff/frame-format';
import type { RemoteBridge } from './bridge';
import {
  act,
  createRemoteModel,
  hasPending,
  markOpened,
  mode,
  noteRx,
  openMessage,
  press,
  receive,
  setLink,
  setLocked,
  takeInput,
  tick,
  touchEnd,
  touchMove,
  touchStart,
  type RemoteMode,
  type RemoteModel,
} from './model';

const FLUSH_MS = 16;
const TICK_MS = 500;

export type RemoteApi = {
  model: RemoteModel;
  mode: RemoteMode;
  down(ids: string[]): void;
  move(writes: Record<string, number>): void;
  up(ids: string[]): void;
  press(id: string): void;
  act(a: RemoteAction): void;
  setLocked(l: boolean): void;
};

/** Owns the model while the remote screen is mounted: tells the Mac it is open, batches input. */
export function useRemote(bridge: RemoteBridge | null, connected: boolean): RemoteApi {
  // `ref` is the latest model for handlers and timers; `view` is what renders (model + the time it
  // was computed at, so render stays pure).
  const ref = useRef<RemoteModel>(createRemoteModel());
  const [view, setView] = useState(() => ({ m: createRemoteModel(), now: Date.now() }));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRef = useRef<() => void>(() => undefined);

  const set = useCallback((f: (m: RemoteModel, now: number) => RemoteModel) => {
    const now = Date.now();
    ref.current = f(ref.current, now);
    setView({ m: ref.current, now });
  }, []);

  useEffect(() => {
    flushRef.current = () => {
      timer.current = null;
      if (!bridge) return;
      const now = Date.now();
      const [m, msg] = takeInput(ref.current, now, now);
      ref.current = m;
      setView({ m, now });
      if (msg) bridge.send(msg).catch(() => undefined);
      if (hasPending(m)) timer.current = setTimeout(() => flushRef.current(), FLUSH_MS);
    };
  }, [bridge]);

  const schedule = useCallback(() => {
    if (timer.current === null && hasPending(ref.current))
      timer.current = setTimeout(() => flushRef.current(), FLUSH_MS);
  }, []);

  // Connection: every (re)connection re-sends `open` so the Mac sends the surface again.
  useEffect(() => {
    set((m, now) => markOpened(setLink(m, connected, now), now));
    if (connected && bridge) bridge.send(openMessage(true)).catch(() => undefined);
  }, [bridge, connected, set]);

  // Closing the screen tells the Mac (zero cost on its side) and drops timers.
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      bridge?.send(openMessage(false)).catch(() => undefined);
    },
    [bridge],
  );

  useEffect(() => {
    if (!bridge) return;
    let offs: Array<() => void> = [];
    let dead = false;
    void Promise.all([
      bridge.onMessage((msg) => set((m, now) => receive(m, msg, now))),
      bridge.onRx(() => set((m, now) => noteRx(m, now))),
    ]).then((o) => (dead ? o.forEach((f) => f()) : (offs = o)));
    const iv = setInterval(() => set((m, now) => tick(m, now)), TICK_MS);
    return () => {
      dead = true;
      offs.forEach((f) => f());
      clearInterval(iv);
    };
  }, [bridge, set]);

  return {
    model: view.m,
    mode: mode(view.m, view.now),
    down: (ids) => set((x, now) => touchStart(x, ids, now)),
    move: (w) => {
      set((x, now) => touchMove(x, w, now));
      schedule();
    },
    up: (ids) => {
      set((x, now) => touchEnd(x, ids, now));
      schedule();
    },
    press: (id) => {
      set((x, now) => press(x, id, now));
      schedule();
    },
    act: (a) => {
      set((x, now) => act(x, a, now));
      schedule();
    },
    setLocked: (l) => set((x) => setLocked(x, l)),
  };
}
