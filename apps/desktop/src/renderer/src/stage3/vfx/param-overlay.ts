// The VFX HUD's view of the lane params (T403, CS03): the engine's 4 Hz `hud.tick` values, with
// this HUD's own `param.set` writes laid over them until a tick carries them.
//
// A tick the output sent before it handled a write still carries the old value. Dropping the
// writes on every new tick (the old behaviour) made the slider jump back for one tick, and a
// key press in that tick stepped from the stale value: five Shift+ArrowLeft from 1 could end at
// 0.6 (hud.spec "toggle a lane", flaky under load). A write therefore stays until a tick shows
// it, or shows a value none of these writes set (another writer, e.g. MIDI: last writer wins),
// or PENDING_MAX_TICKS ticks pass.
import type { ParamValue } from '@render-riff/params';

/** Ticks (4 Hz) a write stays over values that do not carry it: 2 s. */
export const PENDING_MAX_TICKS = 8;

type Pending = {
  value: ParamValue;
  /** The tick value when the first of these writes was made, and every value written since. */
  seen: ParamValue[];
  ticks: number;
};

export type ParamOverlay = {
  /** The last tick's values (the identity marks a new tick). */
  base: Record<string, ParamValue>;
  pending: Map<string, Pending>;
};

const same = (a: ParamValue | undefined, b: ParamValue | undefined): boolean =>
  typeof a === 'number' && typeof b === 'number'
    ? Math.abs(a - b) <= 1e-6
    : Array.isArray(a) && Array.isArray(b)
      ? a.length === b.length && a.every((x, i) => same(x, b[i]))
      : a === b;

export function createParamOverlay(values: Record<string, ParamValue>): ParamOverlay {
  return { base: values, pending: new Map() };
}

export function readParamOverlay(o: ParamOverlay, id: string): ParamValue | undefined {
  const p = o.pending.get(id);
  return p ? p.value : o.base[id];
}

export function writeParamOverlay(o: ParamOverlay, id: string, value: ParamValue): ParamOverlay {
  const pending = new Map(o.pending);
  const prev = pending.get(id);
  pending.set(id, {
    value,
    seen: prev ? [...prev.seen, prev.value] : o.base[id] === undefined ? [] : [o.base[id]!],
    ticks: 0,
  });
  return { base: o.base, pending };
}

/** A new tick: keep the writes it does not carry yet (see the file comment). */
export function tickParamOverlay(
  o: ParamOverlay,
  values: Record<string, ParamValue>,
): ParamOverlay {
  const pending = new Map<string, Pending>();
  for (const [id, p] of o.pending) {
    const v = values[id];
    if (same(v, p.value)) continue; // the engine has it
    if (!p.seen.some((s) => same(s, v))) continue; // another writer after ours
    if (p.ticks + 1 >= PENDING_MAX_TICKS) continue;
    pending.set(id, { ...p, ticks: p.ticks + 1 });
  }
  return { base: values, pending };
}
