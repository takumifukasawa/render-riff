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
 */
import { laneParamsId } from '@render-riff/vfx';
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
};

type Kept = {
  client: string;
  /** The stack entry id and param name (`vfx.preview`'s `module` / `param`). */
  module: string;
  name: string;
  set: ParamSet;
  param: string;
  value: ParamValue;
};

export type VfxPreview = {
  /** Effect name -> `<client>\n<global param id>` -> the live value before the first write. */
  readonly kept: Map<string, Map<string, Kept>>;
};

/** Who sent a preview (absent: one shared caller, as before G-R1). */
export type VfxPreviewScope = { client?: string; module?: string; param?: string };

export function createVfxPreview(): VfxPreview {
  return { kept: new Map() };
}

const keyOf = (client: string, id: string): string => `${client}\n${id}`;

/** `vfx.preview`: write `value` to every lane of effect `name`. Returns the lanes written. */
export function previewVfx(
  p: VfxPreview,
  deps: VfxPreviewDeps,
  cmd: { name: string; module: string; param: string; value: number; client?: string },
): number {
  const client = cmd.client ?? '';
  let n = 0;
  for (const lane of deps.lanesOf(cmd.name)) {
    const id = `${laneParamsId(lane)}.${cmd.module}.${cmd.param}`;
    const r = deps.resolve(id);
    if (!r) continue;
    let kept = p.kept.get(cmd.name);
    const before = kept?.get(keyOf(client, id));
    const original = before && before.set === r.set ? before.value : liveParamValue(r.set, r.param);
    try {
      setParamAny(r.set, r.param, cmd.value);
    } catch {
      continue; // a value the param refuses (not a finite number): nothing written
    }
    if (!before || before.set !== r.set) {
      if (!kept) p.kept.set(cmd.name, (kept = new Map()));
      kept.set(keyOf(client, id), {
        client,
        module: cmd.module,
        name: cmd.param,
        set: r.set,
        param: r.param,
        value: original,
      });
    }
    n++;
  }
  return n;
}

/**
 * `vfx.previewEnd`: forget the kept values of effect `name` of caller `scope.client` (of param
 * `scope.module`.`scope.param` only, when given); `restore` first writes them back to the lanes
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
    if (k.client !== client) continue;
    if (scope.module !== undefined && k.module !== scope.module) continue;
    if (scope.param !== undefined && k.name !== scope.param) continue;
    kept.delete(key);
    if (!restore) continue;
    const r = deps.resolve(key.slice(key.indexOf('\n') + 1));
    if (!r || r.set !== k.set) continue; // the lane or its view went away
    setParamAny(k.set, k.param, k.value);
    n++;
  }
  if (kept.size === 0) p.kept.delete(name);
  return n;
}
