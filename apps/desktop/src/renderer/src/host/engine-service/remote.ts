/**
 * F5-3b: the iPhone remote in the output window (docs/plans/active/f5-iphone-control.md "どうつなぐか",
 * "失敗時の動き", "性能"). Wires the pure executor (remote/exec.ts, remote/surface.ts) to the
 * capture port hub, main's layout (`remote.json` over IPC), the trigger poll MIDI uses and the
 * timeline transport.
 *
 * - Closed (no phone has the remote open): only a passive hub listener exists. No timer, no layout
 *   read or subscription, no surface; an input is dropped (counted). The hub listener never asks for
 *   a port and frame messages never reach it (capture/capture-source.ts `onRemote`).
 * - `remoteOpen true`: read the layout, build the surface (a new `rev`), send it, start one 10 Hz
 *   timer and follow layout changes. Again while open (the utility re-announces it on a new port):
 *   resend the surface. `remoteOpen false`: everything above is dropped.
 * - Each tick: rebuild when a layout param now resolves to another declaration (script reload,
 *   Restart, the stage-3 view opening / closing), else send the changed values (and the last
 *   input's `seq` once). Nothing changed = nothing sent.
 * - Input: a stale `rev` runs nothing and the surface is resent (once per stale rev). Inputs are
 *   capped at `REMOTE_INPUT_RATE` per second (token bucket): writes over the cap wait (latest per
 *   id) and go in on a later input or tick; a press / action over the cap is dropped (one warning
 *   per open). Warnings go to `warn` (the Console).
 *
 * Plain data + functions.
 */
import type { RemoteInputMessage, RemoteOpenMessage, RemoteWrite } from '@render-riff/frame-format';
import type { RemoteLastInput, RemoteStateEvent } from '../protocol';
import type { CapturePortInbound } from '../../../../shared/capture';
import { layoutParams, type RemoteLayoutState } from '../../../../shared/remote/layout';
import {
  createRemoteExec,
  planRemoteInput,
  runRemotePlan,
  type RemoteExec,
  type RemoteTimelineOp,
} from '../../remote/exec';
import {
  buildRemoteSurface,
  createRemoteValueState,
  diffRemoteValues,
  remoteSurfaceMessages,
  remoteValuesMessage,
  type RemoteResolve,
  type RemoteSurface,
  type RemoteValueState,
} from '../../remote/surface';

/** Mac -> iPhone values: every 100 ms (10 Hz) while open. */
export const REMOTE_VALUES_MS = 100;
/** iPhone -> Mac inputs per second (the utility already folds writes-only bursts). */
export const REMOTE_INPUT_RATE = 240;

export type RemoteHub = {
  onRemote(cb: (m: RemoteOpenMessage | RemoteInputMessage) => void): () => void;
  send(m: CapturePortInbound): boolean;
};

export type RemoteLayoutSource = {
  get(): Promise<RemoteLayoutState>;
  onChange(cb: (s: RemoteLayoutState) => void): () => void;
};

export type RemoteClock = {
  /** `now()` + origin = Mac clock (ms since epoch); default 0 (the global clock: `performance.timeOrigin`). */
  origin?: number;
  now(): number;
  setInterval(cb: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
};

export type RemoteDeps = {
  hub: RemoteHub;
  layout: RemoteLayoutSource;
  /** Global param id -> set + declaration (host post, stage-3 view, panic / trigger registries). */
  resolve: RemoteResolve;
  /** The trigger poll MIDI uses (play / restart / particles.reset / camera edges). */
  poll: () => void;
  timeline: (op: RemoteTimelineOp) => void;
  /** A Console line. */
  warn: (line: string) => void;
  /**
   * F5-7: something the header chip shows may have changed (open / close, a new surface or
   * layout problems, the first input over the cap of an open). Not called per input.
   */
  onChange?: () => void;
  clock?: RemoteClock;
};

/** The remote's state (protocol.ts `RemoteStateEvent`: the Remote panel shows it). */
export type RemoteStatus = RemoteStateEvent;

export type RemoteFeature = {
  status(): RemoteStatus;
  dispose(): void;
};

type Pending = { rev: number; seq: number; t: number; writes: Map<string, number> };

type RemoteState = {
  open: boolean;
  /** Bumped on every open / close: a layout read of an older open is ignored. */
  gen: number;
  layout: RemoteLayoutState | null;
  surface: RemoteSurface | null;
  exec: RemoteExec | null;
  values: RemoteValueState | null;
  /** Each layout param's set + declaration as of the last build (null: unresolved). */
  decls: unknown[];
  rev: number;
  timer: unknown;
  offLayout: (() => void) | null;
  tokens: number;
  refilledAt: number;
  pending: Pending | null;
  sentSeq: number;
  resentFor: number | null;
  warnedRate: boolean;
  warned: Set<string>;
  counts: { inputs: number; dropped: number; stale: number; limited: number };
  /** Inputs over the cap since the last open. */
  limitedOpen: number;
  lastInput: RemoteLastInput | null;
};

const globalClock: RemoteClock = {
  origin: performance.timeOrigin,
  now: () => performance.now(),
  setInterval: (cb, ms) => setInterval(cb, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

/** What an input did, for the Remote panel: a pressed trigger, the action, or the written params. */
export function inputWhat(m: RemoteInputMessage): string {
  if (m.press.length > 0)
    return m.press.length > 1 ? `${m.press[0]} +${m.press.length - 1}` : m.press[0]!;
  if (m.action) return m.action.name ? `${m.action.op} ${m.action.name}` : m.action.op;
  const w = m.writes;
  if (w.length === 0) return '-';
  return w.length > 1 ? `${w[0]!.id} +${w.length - 1}` : w[0]!.id;
}

export function createRemote(d: RemoteDeps): RemoteFeature {
  const clock = d.clock ?? globalClock;
  const st: RemoteState = {
    open: false,
    gen: 0,
    layout: null,
    surface: null,
    exec: null,
    values: null,
    decls: [],
    rev: 0,
    timer: null,
    offLayout: null,
    tokens: REMOTE_INPUT_RATE,
    refilledAt: clock.now(),
    pending: null,
    sentSeq: 0,
    resentFor: null,
    warnedRate: false,
    warned: new Set(),
    counts: { inputs: 0, dropped: 0, stale: 0, limited: 0 },
    limitedOpen: 0,
    lastInput: null,
  };
  const changed = () => d.onChange?.();

  const warnOnce = (line: string) => {
    if (st.warned.has(line)) return;
    st.warned.add(line);
    d.warn(line);
  };

  const sendSurface = () => {
    if (!st.surface) return;
    for (const m of remoteSurfaceMessages(st.surface))
      d.hub.send({ type: 'remote-send', message: m });
  };

  /** Each layout param's set and declaration, flat (a re-created set resolves to another one). */
  const declsOf = (layout: RemoteLayoutState): unknown[] =>
    layoutParams(layout.layout).flatMap((id) => {
      const r = d.resolve(id);
      return [r?.set ?? null, r?.decl ?? null];
    });

  const build = () => {
    if (!st.layout) return;
    st.rev++;
    const surface = buildRemoteSurface(st.layout.layout, d.resolve, st.rev);
    const seq = st.exec?.seq ?? 0;
    const exec = createRemoteExec(st.layout.layout, surface);
    exec.seq = seq;
    if (st.exec) for (const k of st.exec.warned) exec.warned.add(k);
    st.surface = surface;
    st.exec = exec;
    st.values = createRemoteValueState(surface);
    st.decls = declsOf(st.layout);
    st.resentFor = null;
    st.pending = null; // its rev is gone
    for (const p of st.layout.problems) warnOnce(`[remote] remote.json: ${p}`);
    for (const p of surface.problems) warnOnce(`[remote] ${p}`);
    sendSurface();
    st.sentSeq = seq;
    changed();
  };

  const declsChanged = (): boolean => {
    if (!st.layout) return false;
    const now = declsOf(st.layout);
    return now.length !== st.decls.length || now.some((x, i) => x !== st.decls[i]);
  };

  const refill = () => {
    const t = clock.now();
    st.tokens = Math.min(
      REMOTE_INPUT_RATE,
      st.tokens + ((t - st.refilledAt) * REMOTE_INPUT_RATE) / 1000,
    );
    st.refilledAt = t;
  };

  const run = (m: RemoteInputMessage) => {
    if (!st.exec) return;
    st.counts.inputs++;
    st.lastInput = { at: (clock.origin ?? 0) + clock.now(), t: m.t, what: inputWhat(m) };
    const plan = planRemoteInput(st.exec, m);
    for (const w of plan.warnings) d.warn(w);
    if (plan.stale) {
      st.counts.stale++;
      if (st.resentFor !== m.rev) {
        st.resentFor = m.rev;
        sendSurface();
      }
      return;
    }
    runRemotePlan(plan, { poll: d.poll, timeline: d.timeline });
  };

  /** The held writes, merged under `m` (its own ids win); `m` alone when none / another rev. */
  const withPending = (m: RemoteInputMessage): RemoteInputMessage => {
    const p = st.pending;
    st.pending = null;
    if (!p || p.rev !== m.rev) return m;
    const own = new Set(m.writes.map((w) => w.id));
    const older: RemoteWrite[] = [];
    for (const [id, n] of p.writes) if (!own.has(id)) older.push({ id, n });
    return { ...m, writes: [...older, ...m.writes] };
  };

  const runPending = () => {
    const p = st.pending;
    if (!p) return;
    refill();
    if (st.tokens < 1) return;
    st.tokens -= 1;
    st.pending = null;
    const writes = [...p.writes].map(([id, n]) => ({ id, n }));
    run({ kind: 'remoteInput', rev: p.rev, seq: p.seq, t: p.t, writes, press: [] });
  };

  const onInput = (m: RemoteInputMessage) => {
    if (!st.open || !st.exec) {
      st.counts.dropped++;
      return;
    }
    refill();
    if (st.tokens >= 1) {
      st.tokens -= 1;
      run(withPending(m));
      return;
    }
    st.counts.limited++;
    if (++st.limitedOpen === 1) changed();
    if (m.press.length === 0 && !m.action) {
      const p: Pending =
        st.pending && st.pending.rev === m.rev
          ? st.pending
          : { rev: m.rev, seq: m.seq, t: m.t, writes: new Map() };
      p.seq = m.seq;
      p.t = m.t;
      for (const w of m.writes) {
        p.writes.delete(w.id); // keep the newest last
        p.writes.set(w.id, w.n);
      }
      st.pending = p;
      return;
    }
    if (!st.warnedRate) {
      st.warnedRate = true;
      d.warn(`[remote] more than ${REMOTE_INPUT_RATE} inputs / s: presses and actions dropped`);
    }
  };

  const tick = () => {
    if (!st.open || !st.surface || !st.exec || !st.values) return;
    runPending();
    if (declsChanged()) {
      build();
      return;
    }
    const vals = diffRemoteValues(st.values, st.surface);
    if (vals.length === 0 && st.exec.seq === st.sentSeq) return;
    st.sentSeq = st.exec.seq;
    d.hub.send({
      type: 'remote-send',
      message: remoteValuesMessage(st.surface, st.exec.seq, vals),
    });
  };

  const stop = () => {
    st.gen++;
    st.open = false;
    if (st.timer !== null) clock.clearInterval(st.timer);
    st.timer = null;
    st.offLayout?.();
    st.offLayout = null;
    st.layout = null;
    st.surface = null;
    st.exec = null;
    st.values = null;
    st.decls = [];
    st.pending = null;
    st.warnedRate = false;
    st.limitedOpen = 0;
  };

  const start = () => {
    if (st.open) {
      sendSurface(); // the utility re-announced it (a new port): the device may need it again
      return;
    }
    st.open = true;
    const gen = ++st.gen;
    st.offLayout = d.layout.onChange((s) => {
      if (gen !== st.gen) return;
      st.layout = s;
      build();
    });
    d.layout.get().then(
      (s) => {
        if (gen !== st.gen) return;
        if (!st.layout || s.rev > st.layout.rev) {
          st.layout = s;
          build();
        }
        if (st.timer === null) st.timer = clock.setInterval(tick, REMOTE_VALUES_MS);
      },
      (e: unknown) => {
        if (gen === st.gen) d.warn(`[remote] could not read the remote layout: ${String(e)}`);
      },
    );
  };

  const off = d.hub.onRemote((m) => {
    if (m.kind === 'remoteOpen') {
      if (m.open) {
        const was = st.open;
        start();
        if (!was) changed();
      } else if (st.open) {
        stop();
        changed();
      }
    } else if (m.kind === 'remoteInput') onInput(m);
  });

  return {
    status: () => ({
      open: st.open,
      rev: st.surface?.rev ?? 0,
      ...st.counts,
      limitedOpen: st.limitedOpen,
      lastInput: st.lastInput,
      problems: [...(st.layout?.problems ?? []), ...(st.surface?.problems ?? [])],
    }),
    dispose() {
      off();
      stop();
    },
  };
}
