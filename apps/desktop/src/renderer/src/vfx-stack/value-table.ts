/**
 * VX3b2 (plan vfx-expressions.md "VX3: 値の表"): the store of the VFX panel's value table: up to 32
 * particles of the selected entity as numbers, from `vfx.call {method: 'sample'}`. Plain data +
 * functions; React reads it through `useValueTable`.
 *
 * - It asks only while the table is open, the panel shown, the output linked, an entity to read is
 *   selected and Freeze is off: one request at a time, `VALUE_TABLE_INTERVAL_MS` between two starts.
 *   Nothing is sent to close it: the output's probe closes by itself after the last answer
 *   (`VFX_SAMPLE_EXPIRE_MS`).
 * - `table` is the last answer with rows. It stays while the lane prepares or waits, and goes away
 *   with the entity or effect it was read from, so its numbers never stand under another name.
 * - `gen` grows with everything that makes an answer on its way stale (another target, closed,
 *   frozen, link down): such an answer is dropped.
 * - An answer says the effect it was read from; one of another effect is dropped too (the scene edit
 *   that gave the entity this effect may reach the output after the request).
 * - The answer's `revision` is not shown: opening and closing the table raise it too.
 */
import { useSyncExternalStore } from 'react';
import type { VfxSampleResult } from '../../../shared/api/methods-vfx';
import type { VfxCallReply, VfxCallRequest } from '../host/protocol';
import type { VfxLiveTarget } from './live';

/** 4 Hz, the rate at which the output reads the rows back. */
export const VALUE_TABLE_INTERVAL_MS = 250;

/** The last answer, without its rows. */
export type ValueTableNote =
  | { kind: 'none' }
  | {
      kind: 'answer';
      status: VfxSampleResult['status'];
      running: boolean;
      reason: string | null;
    }
  | { kind: 'refused'; message: string; stage3Closed: boolean }
  /** The request itself failed. */
  | { kind: 'lost'; message: string };

export type ValueTableState = {
  open: boolean;
  frozen: boolean;
  /** Show the particle's slot and the `Value` columns only. */
  onlyValues: boolean;
  linked: boolean;
  target: VfxLiveTarget | null;
  table: VfxSampleResult | null;
  note: ValueTableNote;
};

export type ValueTableStore = {
  state: ValueTableState;
  readonly call: (req: VfxCallRequest) => Promise<VfxCallReply>;
  readonly listeners: Set<() => void>;
  shown: boolean;
  gen: number;
  inFlight: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  /** When the last request was sent (`performance.now`). */
  sentAt: number;
  /** The next request spreads the rows anew. */
  reselect: boolean;
};

const NONE: ValueTableNote = { kind: 'none' };

export function createValueTable(call: ValueTableStore['call']): ValueTableStore {
  return {
    state: {
      open: false,
      frozen: false,
      onlyValues: false,
      linked: false,
      target: null,
      table: null,
      note: NONE,
    },
    call,
    listeners: new Set(),
    shown: false,
    gen: 0,
    inFlight: false,
    timer: null,
    sentAt: -Infinity,
    reselect: false,
  };
}

function setState(t: ValueTableStore, patch: Partial<ValueTableState>): void {
  t.state = { ...t.state, ...patch };
  for (const l of [...t.listeners]) l();
}

const wanted = (t: ValueTableStore): boolean =>
  t.shown && t.state.open && t.state.linked && !t.state.frozen && t.state.target !== null;

/** Send the next request now, or when its time comes; nothing while one is in flight. */
function pump(t: ValueTableStore): void {
  if (t.timer !== null) clearTimeout(t.timer);
  t.timer = null;
  if (t.inFlight || !wanted(t)) return;
  const wait = t.sentAt + VALUE_TABLE_INTERVAL_MS - performance.now();
  if (wait > 0) t.timer = setTimeout(() => pump(t), Math.ceil(wait));
  else void ask(t, t.state.target!);
}

async function ask(t: ValueTableStore, { entity, name }: VfxLiveTarget): Promise<void> {
  const gen = t.gen;
  const reselect = t.reselect;
  t.reselect = false;
  t.inFlight = true;
  t.sentAt = performance.now();
  let next: Partial<ValueTableState>;
  try {
    const reply = await t.call({
      method: 'sample',
      params: { entity, wait: false, ...(reselect ? { reselect: true } : {}) },
    });
    if (reply.ok && (reply.result as VfxSampleResult).effect !== name) {
      // the entity was just given this effect, and its lane still ran the one before
      next = {};
      if (gen === t.gen) t.reselect ||= reselect;
    } else next = stateOf(reply);
  } catch (e) {
    next = { note: { kind: 'lost', message: e instanceof Error ? e.message : String(e) } };
  }
  t.inFlight = false;
  if (gen === t.gen) setState(t, next);
  pump(t);
}

function stateOf(reply: VfxCallReply): Partial<ValueTableState> {
  if (!reply.ok) {
    const { message, data } = reply.error;
    const stage3Closed = (data as { reason?: unknown } | undefined)?.reason === 'stage3Closed';
    return { table: null, note: { kind: 'refused', message, stage3Closed } };
  }
  const r = reply.result as VfxSampleResult;
  const note: ValueTableNote = {
    kind: 'answer',
    status: r.status,
    running: r.running,
    reason: r.reason ?? null,
  };
  if (r.status === 'ok') return { table: r, note };
  // a lane that cannot be read has no rows; one that prepares or waits keeps the last ones shown
  return r.status === 'unsupported' || r.status === 'failed' ? { table: null, note } : { note };
}

/** Forget what was read; an answer on its way is dropped. */
function forget(t: ValueTableStore, patch: Partial<ValueTableState>): void {
  t.gen++;
  t.reselect = false;
  setState(t, { table: null, note: NONE, frozen: false, ...patch });
  pump(t);
}

export function setOpenValueTable(t: ValueTableStore, open: boolean): void {
  if (open !== t.state.open) forget(t, { open });
}

/** The entity to read (null: none selected that runs the shown effect). */
export function setTargetValueTable(t: ValueTableStore, target: VfxLiveTarget | null): void {
  if (!sameTarget(t.state.target, target)) forget(t, { target });
}

export const sameTarget = (a: VfxLiveTarget | null, b: VfxLiveTarget | null): boolean =>
  a?.entity === b?.entity && a?.name === b?.name;

/** Freeze: the rows shown stay and nothing is asked. Only with rows to keep. */
export function setFrozenValueTable(t: ValueTableStore, frozen: boolean): void {
  if (frozen === t.state.frozen || (frozen && !t.state.table)) return;
  t.gen++;
  setState(t, { frozen });
  pump(t);
}

/** Spread the rows over the particles alive now (with the next request). */
export function reselectValueTable(t: ValueTableStore): void {
  if (!wanted(t)) return;
  t.reselect = true;
  pump(t);
}

export function setOnlyValuesValueTable(t: ValueTableStore, onlyValues: boolean): void {
  setState(t, { onlyValues });
}

export function setLinkedValueTable(t: ValueTableStore, linked: boolean): void {
  // frozen rows outlive the output they came from; live ones would look current
  const { frozen, table } = t.state;
  forget(t, frozen ? { linked, frozen, table } : { linked });
}

/** What `connectValueTable` needs of the page (`page.ts` `pageVfxStackDeps`). */
export type ValueTableDeps = {
  isShown: () => boolean;
  subscribeShown: (cb: () => void) => () => void;
  subscribeLink: (cb: (up: boolean) => void) => () => void;
};

/** Follow the panel's presence and the output link. Returns the function that disconnects. */
export function connectValueTable(t: ValueTableStore, deps: ValueTableDeps): () => void {
  const follow = () => {
    t.shown = deps.isShown();
    pump(t);
  };
  const offShown = deps.subscribeShown(follow);
  const offLink = deps.subscribeLink((up) => setLinkedValueTable(t, up));
  follow();
  return () => {
    offShown();
    offLink();
    t.shown = false;
    // nobody follows the link until the panel is there again
    setLinkedValueTable(t, false);
  };
}

let pageStore: ValueTableStore | null = null;

/** The page's store (created on first use with `call`). */
export function getValueTable(call: ValueTableStore['call']): ValueTableStore {
  pageStore ??= createValueTable(call);
  return pageStore;
}

export function useValueTable(t: ValueTableStore): ValueTableState {
  return useSyncExternalStore(
    (cb) => {
      t.listeners.add(cb);
      return () => void t.listeners.delete(cb);
    },
    () => t.state,
  );
}
