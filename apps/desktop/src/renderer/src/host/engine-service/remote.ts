/**
 * F5-3b: the iPhone remote in the output window (docs/plans/active/f5-iphone-control.md "どうつなぐか",
 * "失敗時の動き", "性能"). Wires the pure executor (remote/exec.ts, remote/surface.ts) to the
 * capture port hub, main's layout (`remote.json` over IPC), the trigger poll MIDI uses and the
 * timeline transport.
 *
 * - Closed (no phone has the remote open): a passive hub listener and the layout (read once at
 *   start, then main's change pushes: F5-R1, so `remote.json` problems show in the Remote panel,
 *   the chip and `remote.get` before any phone opens it). No timer, no surface, nothing sent; an
 *   input is dropped (counted). The hub listener never asks for a port and frame messages never
 *   reach it (capture/capture-source.ts `onRemote`).
 * - `remoteOpen true`: build the surface (a new `rev`), send it, start one 10 Hz timer. A layout
 *   that could not be read is a problem line and the surface has the fixed controls only (the phone
 *   does not say "Mac unsupported"). Again while open (the utility re-announces it on a new port):
 *   resend the surface with the current values. `remoteOpen false`: the surface and timer are dropped.
 * - Each tick: rebuild when a layout param now resolves to another declaration (script reload,
 *   Restart, the stage-3 view opening / closing), else send the changed values (and the last
 *   input's `seq` once). Nothing changed = nothing sent.
 * - Input: a stale `rev` runs nothing and the surface is resent (once per stale rev). Inputs are
 *   capped at `REMOTE_INPUT_RATE` per second (token bucket): writes over the cap wait (latest per
 *   id) and go in on a later input or tick; a press / action over the cap is dropped (one warning
 *   per open). Warnings go to `warn` (the Console).
 * - F5-R1: an input whose params now resolve to other sets (a Restart / script reload since the last
 *   tick) is dropped as stale and the surface rebuilt at once. Values the port did not take are sent
 *   again (`unsent`); a surface part over the control cap is a problem line.
 *
 * Plain data + functions.
 */
import type { RemoteInputMessage, RemoteOpenMessage, RemoteWrite } from '@render-riff/frame-format';
import type { RemoteLastInput, RemoteStateEvent } from '../protocol';
import type { CapturePortInbound } from '../../../../shared/capture';
import {
  layoutParams,
  type RemoteLayout,
  type RemoteLayoutState,
} from '../../../../shared/remote/layout';
import {
  createRemoteExec,
  planRemoteInput,
  runRemotePlan,
  type RemoteExec,
  type RemoteStep,
  type RemoteTimelineOp,
} from '../../remote/exec';
import {
  buildRemoteSurface,
  createRemoteValueState,
  diffRemoteValues,
  forgetRemoteValues,
  remoteSurfaceMessages,
  remoteSurfaceOversize,
  remoteValuesMessages,
  type RemoteResolve,
  type RemoteSurface,
  type RemoteTarget,
  type RemoteValueState,
} from '../../remote/surface';

const EMPTY_LAYOUT: RemoteLayout = { pages: [], presets: [] };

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
  /** main's layout, kept while closed too (F5-R1); null until the first read / push. */
  layout: RemoteLayoutState | null;
  /** The last layout read failed (cleared by a later read / push). */
  layoutError: string | null;
  /** Surface parts over the control cap (problem lines of the current surface). */
  sendProblems: string[];
  surface: RemoteSurface | null;
  exec: RemoteExec | null;
  values: RemoteValueState | null;
  /** Each layout param's set + declaration as of the last build (null: unresolved). */
  decls: unknown[];
  rev: number;
  timer: unknown;
  tokens: number;
  refilledAt: number;
  pending: Pending | null;
  sentSeq: number;
  resentFor: number | null;
  warnedRate: boolean;
  warned: Set<string>;
  counts: { inputs: number; dropped: number; stale: number; limited: number; unsent: number };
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
    layoutError: null,
    sendProblems: [],
    surface: null,
    exec: null,
    values: null,
    decls: [],
    rev: 0,
    timer: null,
    tokens: REMOTE_INPUT_RATE,
    refilledAt: clock.now(),
    pending: null,
    sentSeq: 0,
    resentFor: null,
    warnedRate: false,
    warned: new Set(),
    counts: { inputs: 0, dropped: 0, stale: 0, limited: 0, unsent: 0 },
    limitedOpen: 0,
    lastInput: null,
  };
  const changed = () => d.onChange?.();

  const warnOnce = (line: string) => {
    if (st.warned.has(line)) return;
    st.warned.add(line);
    d.warn(line);
  };

  const send = (m: CapturePortInbound): boolean => {
    if (d.hub.send(m)) return true;
    st.counts.unsent++;
    return false;
  };

  const sendSurface = (): boolean => {
    if (!st.surface) return true;
    const msgs = remoteSurfaceMessages(st.surface);
    st.sendProblems = remoteSurfaceOversize(msgs);
    for (const p of st.sendProblems) warnOnce(`[remote] ${p}`);
    let ok = true;
    for (const m of msgs) ok = send({ type: 'remote-send', message: m }) && ok;
    return ok;
  };

  /** The built surface again, with the values as they are now (CF1), not as of its build. */
  const resendSurface = () => {
    if (!st.surface || !st.values) return;
    diffRemoteValues(st.values, st.surface);
    const { last } = st.values;
    st.surface.params = st.surface.params.map((p) => ({ ...p, ...last.get(p.id) }));
    if (!sendSurface()) forgetRemoteValues(st.values, st.surface.params); // the next tick sends them
  };

  const layoutOf = (): RemoteLayout => st.layout?.layout ?? EMPTY_LAYOUT;

  /** Each layout param's set and declaration, flat (a re-created set resolves to another one). */
  const declsOf = (layout: RemoteLayout): unknown[] =>
    layoutParams(layout).flatMap((id) => {
      const r = d.resolve(id);
      return [r?.set ?? null, r?.decl ?? null];
    });

  const build = () => {
    st.rev++;
    const layout = layoutOf();
    const surface = buildRemoteSurface(layout, d.resolve, st.rev);
    const seq = st.exec?.seq ?? 0;
    const exec = createRemoteExec(layout, surface);
    exec.seq = seq;
    if (st.exec) for (const k of st.exec.warned) exec.warned.add(k);
    st.surface = surface;
    st.exec = exec;
    st.values = createRemoteValueState(surface);
    st.decls = declsOf(layout);
    st.resentFor = null;
    st.pending = null; // its rev is gone
    for (const p of st.layout?.problems ?? []) warnOnce(`[remote] remote.json: ${p}`);
    for (const p of surface.problems) warnOnce(`[remote] ${p}`);
    sendSurface();
    st.sentSeq = seq;
    changed();
  };

  const declsChanged = (): boolean => {
    const now = declsOf(layoutOf());
    return now.length !== st.decls.length || now.some((x, i) => x !== st.decls[i]);
  };

  const targetsOf = (step: RemoteStep): RemoteTarget[] =>
    step.kind === 'write' || step.kind === 'press'
      ? [step.target]
      : step.kind === 'preset'
        ? step.values.map((v) => v.target)
        : [];

  /** A step's param now resolves to another set (Restart / script reload before the next tick). */
  const moved = (steps: RemoteStep[]): boolean =>
    steps.some((step) =>
      targetsOf(step).some((t) => {
        const r = d.resolve(t.id);
        return !r || r.set !== t.set || r.param !== t.param;
      }),
    );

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
        resendSurface();
      }
      return;
    }
    if (moved(plan.steps)) {
      // the ParamSets were replaced: writing into the old ones would be lost silently
      st.counts.stale++;
      build();
      return;
    }
    runRemotePlan(plan, { poll: d.poll, timeline: d.timeline, warn: d.warn });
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
    let ok = true;
    for (const m of remoteValuesMessages(st.surface, st.exec.seq, vals))
      if (!send({ type: 'remote-send', message: m })) {
        forgetRemoteValues(st.values, m.values); // not sent: the next tick tries again
        ok = false;
      }
    if (ok) st.sentSeq = st.exec.seq;
  };

  const stop = () => {
    st.gen++;
    st.open = false;
    if (st.timer !== null) clock.clearInterval(st.timer);
    st.timer = null;
    st.surface = null;
    st.sendProblems = [];
    st.exec = null;
    st.values = null;
    st.decls = [];
    st.pending = null;
    st.warnedRate = false;
    st.limitedOpen = 0;
  };

  /** The surface and the 10 Hz timer of an open that has none yet. */
  const show = () => {
    if (!st.open || st.surface) return;
    build();
    if (st.timer === null) st.timer = clock.setInterval(tick, REMOTE_VALUES_MS);
  };

  /** Read main's layout now (start, and an open that has none yet). */
  const read = () => {
    const gen = st.gen;
    d.layout.get().then(
      (s) => {
        if (!st.layout || s.rev > st.layout.rev) st.layout = s;
        st.layoutError = null;
        if (gen === st.gen) show();
        changed();
      },
      (e: unknown) => {
        st.layoutError = `could not read the remote layout: ${String(e)}`;
        d.warn(`[remote] ${st.layoutError}`);
        if (gen === st.gen) show(); // the fixed controls only
        changed();
      },
    );
  };

  const offLayout = d.layout.onChange((s) => {
    st.layout = s;
    st.layoutError = null;
    if (st.open && st.surface) build();
    else show();
    changed();
  });

  const start = () => {
    if (st.open) {
      resendSurface(); // the utility re-announced it (a new port): the device may need it again
      return;
    }
    st.open = true;
    st.gen++;
    if (st.layout && st.layoutError === null) show();
    else read();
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
  read();

  return {
    status: () => ({
      open: st.open,
      rev: st.surface?.rev ?? 0,
      ...st.counts,
      limitedOpen: st.limitedOpen,
      lastInput: st.lastInput,
      problems: [
        ...(st.layoutError !== null ? [st.layoutError] : []),
        ...(st.layout?.problems ?? []),
        ...(st.surface?.problems ?? []),
        ...st.sendProblems,
      ],
      presets: (st.layout?.layout.presets ?? []).map((p) => p.name),
    }),
    dispose() {
      off();
      offLayout();
      stop();
    },
  };
}
