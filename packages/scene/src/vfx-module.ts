/**
 * SC04b (decision 0022 C: "actions that data cannot express are module functions"; D: the
 * always-on `render-riff/vfx`): what scripts import from `render-riff/vfx`.
 *
 *   import { burst } from 'render-riff/vfx';
 *   burst(self.props.sparks, 200);              // a ref(Entity) prop: its first VFX component
 *   burst(ctx.getComponent(e, 'particles'), 50); // a VFX component view
 *
 * `burst(vfx, n)` spawns n particles on the VFX lane of a VFX component (type `particles`, the
 * Particles entity's primary component; its `lane` names the effect file, and the entity runs
 * its own lane of it, lane id = entity id, G1d) on the lane's
 * next simulated step, whatever its Throttle (an explicit count, as Unity's
 * `ParticleSystem.Emit`); a sleeping lane wakes for at least a second. `vfx` is an entity (a view
 * from a `ref(Entity)` prop / `findEntity` / `self.entity`, or its id: its first VFX component) or
 * a component view (`ctx.getComponent(e, 'particles')`). `particles` is not a script component,
 * so there is no `ref(<definition>)` for it: pick the entity.
 *
 * Only in Play on the output (the runner's context, `setVfxContext`). Everything that cannot
 * burst is a no-op with one Console warning per target and reason until the next Play / Restart
 * (`resetVfxOutput`), never a throw that turns the script off: not in Play, no target (an unset
 * ref), no VFX component on the entity, a disabled one (stored or script-written `enabled`), a
 * component of another type, the free particles (a fixed cloud: no spawning), and (the output
 * side) a lane the output does not run. A count that is not an integer >= 0 throws (a bug in the
 * call, as `render-riff/midi` refuses a channel out of range).
 *
 * The requests collect per lane in a `VfxOutput` (the app-wide `vfxOutput`, like `midiFeed`);
 * the output takes them after the scripts' frame (`takeVfxBursts`) and hands them to its VFX
 * layer before the frame simulates, so a burst shows the same frame. Plain data + functions.
 */
import { scriptWarn } from './script-warn';
import { FREE_PARTICLES_LANE } from './defaults';
import type { ScriptContext, UntypedComponentView } from './script';

export const VFX_MODULE = 'render-riff/vfx';
/** The VFX component's type id (a Particles entity's primary component; `data.lane`). */
export const VFX_COMPONENT = 'particles';

/**
 * A VFX target as scripts hold one: an entity (view or id; its first VFX component) or a component
 * view (`ctx.getComponent(e, 'particles')`). null (an unset ref prop) warns and does nothing.
 */
export type VfxTarget = string | { readonly id: string };

/** What a script imports from `render-riff/vfx`. */
export type VfxScriptApi = {
  /**
   * n particles (an integer >= 0) on the VFX lane of `vfx` this frame, whatever its Throttle.
   * Not in Play, no / a disabled / a non-VFX component: nothing (one Console warning).
   */
  readonly burst: (vfx: VfxTarget | null | undefined, n: number) => void;
};

export type VfxOutput = {
  /** The playing runner's context on the output; null / absent: not in Play there. */
  context: (() => ScriptContext | null) | null;
  /** Particles requested since the last take, by lane id (insertion order = first request). */
  readonly requests: Map<string, number>;
  /** Warnings already given (`<reason>:<target>`), until `resetVfxOutput`. */
  readonly warned: Set<string>;
  readonly warn: (message: string) => void;
};

export function createVfxOutput(warn: (message: string) => void = scriptWarn): VfxOutput {
  return { context: null, requests: new Map(), warned: new Set(), warn };
}

/** The app-wide output the built-in `render-riff/vfx` writes into (the output window drains it). */
export const vfxOutput: VfxOutput = createVfxOutput();

/** The output's script wiring: where `burst` finds the playing runner (null: nowhere). */
export function setVfxContext(out: VfxOutput, context: (() => ScriptContext | null) | null): void {
  out.context = context;
}

/** Play / Restart: pending requests dropped, every warning may be given again. */
export function resetVfxOutput(out: VfxOutput): void {
  out.requests.clear();
  out.warned.clear();
}

/** The requests since the last take, `[lane, n]` in first-request order (and forgets them). */
export function takeVfxBursts(out: VfxOutput): [string, number][] {
  const list = [...out.requests];
  out.requests.clear();
  return list;
}

/** RC01: distinct warning keys kept per run (a script picks them: `burst('e' + frame, 1)`). */
export const VFX_WARN_KEY_LIMIT = 50;

/** One warning per `key` until `resetVfxOutput`; past `VFX_WARN_KEY_LIMIT` keys, none (bounded). */
export function warnVfxOnce(out: VfxOutput, key: string, message: string): void {
  if (out.warned.has(key) || out.warned.size >= VFX_WARN_KEY_LIMIT) return;
  out.warned.add(key);
  out.warn(`render-riff/vfx: ${message}`);
}

const isComponentView = (v: object): v is UntypedComponentView =>
  typeof (v as { type?: unknown }).type === 'string' &&
  typeof (v as { entity?: unknown }).entity === 'object' &&
  (v as { entity?: unknown }).entity !== null;

/** The VFX component `target` names this frame, or a warning (key + text) why there is none. */
function resolveTarget(
  ctx: ScriptContext,
  target: VfxTarget | null | undefined,
): UntypedComponentView | { key: string; message: string } {
  if (target === null || target === undefined)
    return { key: 'none', message: 'burst: no VFX given (an unset ref?); ignored' };
  if (typeof target === 'object' && isComponentView(target)) {
    const where = `"${target.entity.name}" / ${target.type} ${target.id}`;
    if (target.type !== VFX_COMPONENT)
      return {
        key: `type:${target.entity.id}/${target.id}`,
        message: `burst: ${where} is not a VFX component (${VFX_COMPONENT}); ignored`,
      };
    const now = ctx.getComponents(target.entity, VFX_COMPONENT).find((c) => c.id === target.id);
    return (
      now ?? {
        key: `missing:${target.entity.id}/${target.id}`,
        message: `burst: ${where} no longer exists; ignored`,
      }
    );
  }
  if (typeof target !== 'string' && typeof (target as { id?: unknown }).id !== 'string')
    throw new TypeError('render-riff/vfx: burst needs an entity, an entity id or a VFX component');
  const id = typeof target === 'string' ? target : target.id;
  const c = ctx.getComponent(target, VFX_COMPONENT);
  if (c) return c;
  const name = ctx.scene.entities.find((e) => e.id === id)?.name ?? id;
  return {
    key: `missing:${id}`,
    message: `burst: "${name}" has no VFX component (${VFX_COMPONENT}); ignored`,
  };
}

/** `burst(vfx, n)` over `out` (see the file comment). */
export function burstVfx(out: VfxOutput, target: VfxTarget | null | undefined, n: number): void {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0)
    throw new RangeError(`render-riff/vfx: burst count must be an integer >= 0 (got ${n})`);
  const ctx = out.context?.() ?? null;
  if (!ctx) {
    warnVfxOnce(out, 'play', 'burst works only in Play on the output; ignored');
    return;
  }
  const c = resolveTarget(ctx, target);
  if ('key' in c) {
    warnVfxOnce(out, c.key, c.message);
    return;
  }
  const where = `"${c.entity.name}" / ${c.type} ${c.id}`;
  const at = `${c.entity.id}/${c.id}`;
  if (c.props['enabled'] === false) {
    warnVfxOnce(out, `disabled:${at}`, `burst: ${where} is disabled; ignored`);
    return;
  }
  const lane = c.props['lane'];
  if (typeof lane !== 'string' || lane === '') {
    warnVfxOnce(out, `lane:${at}`, `burst: ${where} names no VFX lane; ignored`);
    return;
  }
  if (lane === FREE_PARTICLES_LANE) {
    warnVfxOnce(
      out,
      `free:${at}`,
      `burst: ${where} is the free particles (a fixed cloud, nothing spawns); ignored`,
    );
    return;
  }
  if (n === 0) return;
  // G1d: every entity that runs an effect has its own lane, lane id = entity id
  const id = c.entity.id;
  out.requests.set(id, (out.requests.get(id) ?? 0) + n);
}

/** The script API over `out` (what `render-riff/vfx` exports). */
export function vfxScriptApi(out: VfxOutput): VfxScriptApi {
  return { burst: (vfx, n) => burstVfx(out, vfx, n) };
}
