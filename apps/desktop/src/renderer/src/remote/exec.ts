/**
 * F5-3a: the remote executor (docs/plans/active/f5-iphone-control.md "どうつなぐか", "失敗時の動き").
 * Pure: `planRemoteInput` checks one `remoteInput` against the surface the device was sent and
 * returns what to do; `runRemotePlan` does it with the caller's poll / timeline hooks. No wiring
 * (that is F5-3b).
 *
 * - `rev` must match the surface: otherwise the input is stale (Restart / script reload just
 *   happened): nothing runs and the caller resends the surface. Its `seq` is still acknowledged so
 *   the device does not wait for it.
 * - `writes` reach only params of enabled fader / xy / toggle controls (resolved, `midi: true`, in
 *   the layout); `n` is clamped to 0..1, a non-finite `n` is dropped. `press` reaches only enabled
 *   button controls. Everything dropped warns once per id (Console).
 * - Writes use the `'remote'` source: a param the timeline holds takes it into its base (the shown
 *   value stays) and a `liveOverride` track pauses, as for MIDI (0028 §5, A3).
 * - A press is a trigger edge: true -> the caller's poll (the same one MIDI uses) -> false -> poll
 *   (an edge poll remembers the last value, so it must see the off), so two presses in one input
 *   fire twice.
 * - `action`: `timeline.play | pause | stop | rewind` go to the caller; `preset.recall` writes the
 *   layout preset's values of writable layout params (others and wrong types are warned, not
 *   written). The Mac recalls the same presets with `planRemotePreset` and the `'live'` source.
 * - F5-R1 bounds: at most `MAX_REMOTE_PRESS_PER_INPUT` presses and the surface's writable count
 *   (+ a margin) of writes per input; at most `MAX_REMOTE_WARNED` distinct warnings per executor
 *   chain (then one "more" line). A press is an edge even when the trigger was left true (by
 *   `params.set` or a held MIDI button), and a throwing poll still turns the trigger off.
 *
 * Faders are relative on the device (the finger's movement, not its position): the wire still
 * carries the resulting absolute `n`, computed from the shown value the surface reported.
 *
 * Plain data + functions.
 */
import type { RemoteInputMessage } from '@render-riff/frame-format';
import {
  coerce,
  setParamAny,
  setParamNormalized,
  type ParamValue,
  type ParamWriteSource,
} from '@render-riff/params';
import type { RemoteLayout } from '../../../shared/remote/layout';
import type { RemoteSurface, RemoteTarget } from './surface';

export type RemoteTimelineOp = 'play' | 'pause' | 'stop' | 'rewind';

/** Presses one input may carry (a phone sends one per tap; more is a broken / modified peer). */
export const MAX_REMOTE_PRESS_PER_INPUT = 16;
/** Writes past the surface's writable count that one input may carry (unknown ids, warned). */
export const REMOTE_WRITES_MARGIN = 16;
/** Distinct warnings kept per executor chain (the set is copied to the next surface's executor). */
export const MAX_REMOTE_WARNED = 64;
const MORE_KEY = '#more';

const TIMELINE_OPS: Record<string, RemoteTimelineOp> = {
  'timeline.play': 'play',
  'timeline.pause': 'pause',
  'timeline.stop': 'stop',
  'timeline.rewind': 'rewind',
};

export type RemoteStep =
  | { kind: 'write'; target: RemoteTarget; n: number }
  | { kind: 'press'; target: RemoteTarget }
  | { kind: 'timeline'; op: RemoteTimelineOp }
  | { kind: 'preset'; name: string; values: { target: RemoteTarget; value: ParamValue }[] };

export type RemotePlan = {
  /** `rev` did not match: nothing to run; resend the surface. */
  stale: boolean;
  steps: RemoteStep[];
  /** New Console lines (each problem once per executor). */
  warnings: string[];
};

export type RemoteExec = {
  layout: RemoteLayout;
  surface: RemoteSurface;
  /** Last `remoteInput.seq` handled (0 = none): goes out with `remoteValues`. */
  seq: number;
  readonly warned: Set<string>;
};

/** A fresh executor for one surface (a new rev = a new executor, or reassign `surface`). */
export function createRemoteExec(layout: RemoteLayout, surface: RemoteSurface): RemoteExec {
  return { layout, surface, seq: 0, warned: new Set() };
}

function warnOnce(x: RemoteExec, out: string[], key: string, line: string): void {
  if (x.warned.has(key)) return;
  if (x.warned.size >= MAX_REMOTE_WARNED) {
    if (x.warned.has(MORE_KEY)) return;
    x.warned.add(MORE_KEY);
    out.push(`[remote] more remote problems: not shown (${MAX_REMOTE_WARNED} kept)`);
    return;
  }
  x.warned.add(key);
  out.push(line);
}

function writeProblem(s: RemoteSurface, id: string): string {
  if (s.pressable.has(id)) return 'a button: send it as a press';
  return s.reasons.get(id) ?? 'not in the remote layout';
}

function planPreset(
  x: RemoteExec,
  name: string | undefined,
  warnings: string[],
  accept: (t: RemoteTarget) => boolean = () => true,
): RemoteStep[] {
  if (name === undefined) {
    warnOnce(x, warnings, 'preset:', '[remote] preset.recall needs a name (dropped)');
    return [];
  }
  const preset = x.layout.presets.find((p) => p.name === name);
  if (!preset) {
    warnOnce(
      x,
      warnings,
      `preset:${name}`,
      `[remote] no preset "${name}" in the remote layout (dropped)`,
    );
    return [];
  }
  const values: { target: RemoteTarget; value: ParamValue }[] = [];
  const warn = (id: string, what: string) =>
    warnOnce(x, warnings, `preset:${name}:${id}`, `[remote] preset "${name}": ${what}`);
  for (const [id, v] of Object.entries(preset.values)) {
    const target = x.surface.writable.get(id);
    if (!target) {
      if (x.surface.pressable.has(id)) warn(id, `${id} is a button (not recalled)`);
      else if (x.surface.reasons.has(id)) warn(id, x.surface.reasons.get(id)!);
      else warn(id, `${id} is not in the remote layout`);
      continue;
    }
    const r = coerce(target.decl, v);
    if (!r.ok) warn(id, `${id}: ${r.error}`);
    else if (accept(target)) values.push({ target, value: r.value });
  }
  return [{ kind: 'preset', name, values }];
}

export function planRemoteInput(x: RemoteExec, m: RemoteInputMessage): RemotePlan {
  x.seq = m.seq;
  const warnings: string[] = [];
  if (m.rev !== x.surface.rev) return { stale: true, steps: [], warnings };
  const s = x.surface;
  const steps: RemoteStep[] = [];
  const maxWrites = s.writable.size + REMOTE_WRITES_MARGIN;
  if (m.writes.length > maxWrites)
    warnOnce(
      x,
      warnings,
      'cap:writes',
      `[remote] an input with ${m.writes.length} writes: only the first ${maxWrites} are read`,
    );
  if (m.press.length > MAX_REMOTE_PRESS_PER_INPUT)
    warnOnce(
      x,
      warnings,
      'cap:press',
      `[remote] an input with ${m.press.length} presses: only the first ${MAX_REMOTE_PRESS_PER_INPUT} are run`,
    );
  for (const w of m.writes.slice(0, maxWrites)) {
    const target = s.writable.get(w.id);
    if (!target) {
      warnOnce(
        x,
        warnings,
        `write:${w.id}`,
        `[remote] ${w.id}: ${writeProblem(s, w.id)} (write dropped)`,
      );
      continue;
    }
    if (typeof w.n !== 'number' || !Number.isFinite(w.n)) {
      warnOnce(
        x,
        warnings,
        `n:${w.id}`,
        `[remote] ${w.id}: n is not a finite number (write dropped)`,
      );
      continue;
    }
    steps.push({ kind: 'write', target, n: Math.min(1, Math.max(0, w.n)) });
  }
  for (const id of m.press.slice(0, MAX_REMOTE_PRESS_PER_INPUT)) {
    const target = s.pressable.get(id);
    if (target) steps.push({ kind: 'press', target });
    else
      warnOnce(
        x,
        warnings,
        `press:${id}`,
        `[remote] ${id}: not a button of the remote layout (press dropped)`,
      );
  }
  const a = m.action;
  if (a) {
    const op = TIMELINE_OPS[a.op];
    if (op) steps.push({ kind: 'timeline', op });
    else if (a.op === 'preset.recall') steps.push(...planPreset(x, a.name, warnings));
    else warnOnce(x, warnings, `op:${a.op}`, `[remote] unknown action op "${a.op}" (dropped)`);
  }
  return { stale: false, steps, warnings };
}

/**
 * F5-R1 (spec-1): the plan that recalls layout preset `name` (the Mac's Remote panel / API). Run
 * it with the `'live'` source: the Mac writes like the HUD, not like the phone. `accept` false = the
 * caller leaves that value out (and says so itself).
 */
export function planRemotePreset(
  x: RemoteExec,
  name: string,
  accept?: (t: RemoteTarget) => boolean,
): RemotePlan {
  const warnings: string[] = [];
  return { stale: false, steps: planPreset(x, name, warnings, accept), warnings };
}

export type RemoteRunHooks = {
  /** The trigger poll MIDI uses (play / restart / particles.reset edges). */
  poll: () => void;
  timeline: (op: RemoteTimelineOp) => void;
  /** A step that threw (the rest of the plan still runs). Default: console.warn. */
  warn?: (line: string) => void;
};

function press(t: RemoteTarget, poll: () => void, source: ParamWriteSource): void {
  // A trigger left true (params.set, a held MIDI button) would make this press no edge: off first.
  if (t.set.vals[t.param] === true) {
    setParamAny(t.set, t.param, false, false, source);
    poll();
  }
  try {
    setParamAny(t.set, t.param, true, false, source);
    poll();
  } finally {
    setParamAny(t.set, t.param, false, false, source);
    poll(); // the poll sees the off too, so the next press is an edge again
  }
}

/** Run a plan's steps in order (writes with `source`: the phone's `'remote'` by default). */
export function runRemotePlan(
  p: RemotePlan,
  hooks: RemoteRunHooks,
  source: ParamWriteSource = 'remote',
): void {
  const warn = hooks.warn ?? ((l: string) => console.warn(l));
  for (const step of p.steps) {
    try {
      switch (step.kind) {
        case 'write':
          setParamNormalized(step.target.set, step.target.param, step.n, source);
          break;
        case 'press':
          press(step.target, hooks.poll, source);
          break;
        case 'timeline':
          hooks.timeline(step.op);
          break;
        case 'preset':
          for (const v of step.values)
            setParamAny(v.target.set, v.target.param, v.value, false, source);
          break;
      }
    } catch (e) {
      warn(`[remote] ${step.kind} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
