/**
 * G3-1b: the VFX stack panel's number drag, on the output (commands `vfx.preview` /
 * `vfx.previewEnd`, plan g3-vfx-stack-ui "プレビューの費用"). A preview writes the value to the
 * live param `vfx.<lane>.<module>.<param>` of every lane running the effect (a uniform write: no
 * rebuild). Before a lane's first write its live value is kept (the hold's base when a timeline
 * track holds it: the write then moves only the base, `setParamAny`). `previewEnd {restore}`
 * writes the kept values back (Esc, or the value let go equals the file's) or just forgets them;
 * a finished change of the effect (`vfx.changed`: an apply made the value every lane's live value)
 * forgets them too (`dropVfxPreview`).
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

type Kept = { set: ParamSet; param: string; value: ParamValue };

export type VfxPreview = {
  /** Effect name -> global param id -> the live value before the first preview write. */
  readonly kept: Map<string, Map<string, Kept>>;
};

export function createVfxPreview(): VfxPreview {
  return { kept: new Map() };
}

/** `vfx.preview`: write `value` to every lane of effect `name`. Returns the lanes written. */
export function previewVfx(
  p: VfxPreview,
  deps: VfxPreviewDeps,
  cmd: { name: string; module: string; param: string; value: number },
): number {
  let n = 0;
  for (const lane of deps.lanesOf(cmd.name)) {
    const id = `${laneParamsId(lane)}.${cmd.module}.${cmd.param}`;
    const r = deps.resolve(id);
    if (!r) continue;
    let kept = p.kept.get(cmd.name);
    const before = kept?.get(id);
    const original = before && before.set === r.set ? before.value : liveParamValue(r.set, r.param);
    try {
      setParamAny(r.set, r.param, cmd.value);
    } catch {
      continue; // a value the param refuses (not a finite number): nothing written
    }
    if (!before || before.set !== r.set) {
      if (!kept) p.kept.set(cmd.name, (kept = new Map()));
      kept.set(id, { set: r.set, param: r.param, value: original });
    }
    n++;
  }
  return n;
}

/**
 * `vfx.previewEnd`: forget the kept values of effect `name`; `restore` first writes them back to
 * the lanes that still have the same param set. Returns the lanes restored.
 */
export function endVfxPreview(
  p: VfxPreview,
  deps: VfxPreviewDeps,
  name: string,
  restore: boolean,
): number {
  const kept = p.kept.get(name);
  p.kept.delete(name);
  if (!kept || !restore) return 0;
  let n = 0;
  for (const [id, k] of kept) {
    const r = deps.resolve(id);
    if (!r || r.set !== k.set) continue; // the lane or its view went away
    setParamAny(k.set, k.param, k.value);
    n++;
  }
  return n;
}

/** A finished change of effect `name` (`vfx.changed`): the kept values no longer apply. */
export function dropVfxPreview(p: VfxPreview, name: string): void {
  p.kept.delete(name);
}
