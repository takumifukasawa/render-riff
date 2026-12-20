/**
 * Panic action (decision 0011 #15, T410): one param `panic.mode`, handled on the output side (the
 * render host), so a broken edit or a stuck post chain cannot prevent the operator from getting a
 * clean picture or black.
 *
 * - `off`      normal.
 * - `bypass`   skip the post chain and every user pass (`GraphPass.user`: grade slot, full passes)
 *              and draw the plain scene through encode (the post fallback blit, panic-driven).
 * - `blackout` every view's output ends black; simulation and the rest keep running underneath,
 *              so leaving blackout shows the live state at once (nothing to restart).
 *
 * The param is MIDI-bindable (`panic.mode`, default slot 11 in midi/targets.config.json: a
 * normalized value picks off / bypass / blackout in thirds) and the keys / protocol commands
 * (`panic.set`, `panic.toggle`) write the same ParamSet. Toggling a mode that is already active
 * returns to `off` (restore). The editor / output UI sends `panic.set` with the absolute mode it
 * shows the user (V02, ui/panic-request.ts); `panic.toggle` stays for callers without a view of
 * the state. Plain object + closures.
 */
import {
  defineParams,
  ParamSet,
  createParamSet,
  paramValues,
  setParamAny,
} from '@render-riff/params';

export const PANIC_MODES = ['off', 'bypass', 'blackout'] as const;
export type PanicMode = (typeof PANIC_MODES)[number];

export const PANIC_PARAMS = defineParams('panic', [
  {
    id: 'mode',
    label: 'panic',
    group: 'panic',
    type: 'enum',
    default: 'off',
    options: PANIC_MODES,
    midi: true,
    description:
      'off = normal, bypass = "Safe" in the UI (user code and post effects off: the plain scene), blackout = "Blackout" (black output).',
  },
]);

export interface PanicState {
  /** Register where MIDI bindings resolve (`panic.mode`). */
  readonly set: ParamSet<typeof PANIC_PARAMS.params>;
  mode(): PanicMode;
  setMode(m: PanicMode): void;
  /** `m` again -> back to `off`; otherwise switch to `m`. Returns the new mode. */
  toggle(m: Exclude<PanicMode, 'off'>): PanicMode;
}

export function isPanicMode(v: unknown): v is PanicMode {
  return (PANIC_MODES as readonly unknown[]).includes(v);
}

export function createPanic(): PanicState {
  const set = createParamSet(PANIC_PARAMS);
  const mode = (): PanicMode => paramValues(set).mode as PanicMode;
  return {
    set,
    mode,
    setMode(m) {
      if (!isPanicMode(m)) throw new Error(`unknown panic mode ${String(m)}`);
      setParamAny(set, 'mode', m);
    },
    toggle(m) {
      setParamAny(set, 'mode', mode() === m ? 'off' : m);
      return mode();
    },
  };
}
