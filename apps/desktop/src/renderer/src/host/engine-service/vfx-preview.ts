/**
 * G3-1b: the VFX stack panel's number drag, on the output (commands `vfx.preview` /
 * `vfx.previewEnd`, plan g3-vfx-stack-ui "プレビューの費用"). A preview writes the value to the
 * live param `vfx.<lane>.<module>.<param>` of every lane running the effect (a uniform write: no
 * rebuild). Before a lane's first write its live value is kept (the hold's base when a timeline
 * track holds it: the write then moves only the base, `setParamAny`). `previewEnd {restore}`
 * writes the kept values back (Esc, or the value let go equals the file's) or just forgets them
 * (the editor's apply that ended the drag finished).
 *
 * G-R1 F2 / F3: the kept values are per caller (`client`, one per editor window) and param, and
 * live until that caller's `previewEnd`: a finished change of the effect (another window's or
 * the AI's apply, an outside file change) does not forget them, and one window's `previewEnd`
 * never touches another window's drag.
 *
 * VI1c: an effect-wide preview shows what the new file value will do, so it skips the lanes whose
 * entity overrides the param. A preview with `lane` (the Inspector's row of one entity) writes
 * that lane only, overridden or not; its kept values are apart from the effect-wide ones. When a
 * param's default changed since its value was kept (the file or the override was edited, which
 * resets the param), restore goes to the new default instead of the outdated value.
 *
 * VI2: with `lane` and without `module` the param is the lane's own Throttle (the Inspector's
 * Throttle row). It is not part of the effect, so there is no effect-wide preview of it.
 */
import { laneParamsId, THROTTLE_PARAM } from '@render-riff/vfx';
import {
  liveParamValue,
  setParamAny,
  type ParamSet,
  type ParamValue,
  type ResolvedParam,
} from '@render-riff/params';

export type VfxPreviewDeps = {
  /** The lanes (entity ids) running effect `name` now ([]: none, or no stage-3 view). */
  lanesOf(name: string): readonly string[];
  /** A registry param by global id (null: unknown, or the stage-3 view is closed). */
  resolve(id: string): ResolvedParam | null;
  /** Lane `lane` has its own value for param `<module>.<param>` (not the effect file's). */
  overrides(lane: string, param: string): boolean;
};

type Kept = {
  client: string;
  /** The lane the preview was for alone (undefined: an effect-wide preview). */
  lane: string | undefined;
  /** Global param id. */
  id: string;
  /** The stack entry id and param name (`vfx.preview`'s `module` / `param`; no module: Throttle). */
  module: string | undefined;
  name: string;
  set: ParamSet;
  param: string;
  value: ParamValue;
  /** The param's default when `value` was kept. */
  base: ParamValue;
};

export type VfxPreview = {
  /** Effect name -> `keyOf` (caller, one lane or effect-wide, param) -> the live value before the first write. */
  readonly kept: Map<string, Map<string, Kept>>;
};

/** Who sent a preview (absent: one shared caller, as before G-R1), for which lane and param. */
export type VfxPreviewScope = { client?: string; lane?: string; module?: string; param?: string };

export function createVfxPreview(): VfxPreview {
  return { kept: new Map() };
}

const keyOf = (client: string, lane: string | undefined, id: string): string =>
  `${client}\n${lane === undefined ? 'effect' : 'lane'}\n${id}`;

/**
 * `vfx.preview`: write `value` to the lanes of effect `name` that take the file's value for the
 * param, or to lane `lane` alone. Returns the lanes written.
 */
export function previewVfx(
  p: VfxPreview,
  deps: VfxPreviewDeps,
  cmd: {
    name: string;
    module?: string;
    param: string;
    value: number;
    client?: string;
    lane?: string;
  },
): number {
  const client = cmd.client ?? '';
  if (cmd.module === undefined && (cmd.lane === undefined || cmd.param !== THROTTLE_PARAM))
    return 0;
  const param = cmd.module === undefined ? cmd.param : `${cmd.module}.${cmd.param}`;
  let n = 0;
  for (const lane of deps.lanesOf(cmd.name)) {
    if (cmd.lane === undefined ? deps.overrides(lane, param) : lane !== cmd.lane) continue;
    const id = `${laneParamsId(lane)}.${param}`;
    const r = deps.resolve(id);
    if (!r) continue;
    let kept = p.kept.get(cmd.name);
    const key = keyOf(client, cmd.lane, id);
    const before = kept?.get(key);
    const original = before && before.set === r.set ? before.value : liveParamValue(r.set, r.param);
    try {
      setParamAny(r.set, r.param, cmd.value);
    } catch {
      continue; // a value the param refuses (not a finite number): nothing written
    }
    if (!before || before.set !== r.set) {
      if (!kept) p.kept.set(cmd.name, (kept = new Map()));
      kept.set(key, {
        client,
        lane: cmd.lane,
        id,
        module: cmd.module,
        name: cmd.param,
        set: r.set,
        param: r.param,
        value: original,
        base: r.decl.default,
      });
    }
    n++;
  }
  return n;
}

/**
 * `vfx.previewEnd`: forget the kept values of effect `name` of caller `scope.client` (of param
 * `scope.module`.`scope.param` only, when given; `param` alone = the Throttle), of its previews of lane `scope.lane` or, without
 * one, of its effect-wide previews; `restore` first writes them back to the lanes
 * that still have the same param set. Returns the lanes restored.
 */
export function endVfxPreview(
  p: VfxPreview,
  deps: VfxPreviewDeps,
  name: string,
  restore: boolean,
  scope: VfxPreviewScope = {},
): number {
  const kept = p.kept.get(name);
  if (!kept) return 0;
  const client = scope.client ?? '';
  let n = 0;
  for (const [key, k] of [...kept]) {
    if (k.client !== client || k.lane !== scope.lane) continue;
    if ((scope.module !== undefined || scope.param !== undefined) && k.module !== scope.module)
      continue;
    if (scope.param !== undefined && k.name !== scope.param) continue;
    kept.delete(key);
    if (!restore) continue;
    const r = deps.resolve(k.id);
    if (!r || r.set !== k.set) continue; // the lane or its view went away
    setParamAny(k.set, k.param, r.decl.default === k.base ? k.value : r.decl.default);
    n++;
  }
  if (kept.size === 0) p.kept.delete(name);
  return n;
}
