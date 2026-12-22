/**
 * G3-7: `vfx.live` on the output (plan g3-vfx-stack-ui "エンティティごとの値とエフェクトファイル",
 * Q-G33 (a)). Each lane (entity) running effect `name` has its param set `vfx.<lane>` in the
 * stage-3 view's registry; the reply carries its module params' declarations and live values (the
 * value under any timeline hold: what writing the live value to the file keeps). The lane's
 * throttle is not a module param and is left out.
 */
import { laneParamsId, THROTTLE_PARAM } from '@render-riff/vfx';
import { liveParamValue, type ParamSet, type ParamValue } from '@render-riff/params';
import type { VfxLiveLane, VfxLiveReply } from '../protocol';

export type VfxLiveDeps = {
  /** The lanes (entity ids) running effect `name` now ([]: none, or no stage-3 view). */
  lanesOf(name: string): readonly string[];
  /** A registry param set by namespace (undefined: unknown, or the stage-3 view is closed). */
  paramSet(namespace: string): ParamSet | undefined;
};

export function vfxLiveValues(deps: VfxLiveDeps, name: string): VfxLiveReply {
  const lanes: Record<string, VfxLiveLane> = {};
  for (const lane of deps.lanesOf(name)) {
    const set = deps.paramSet(laneParamsId(lane));
    if (!set) continue;
    const decls = set.schema.params.filter((d) => d.id !== THROTTLE_PARAM);
    const values: Record<string, ParamValue> = {};
    for (const d of decls) values[d.id] = liveParamValue(set, d.id);
    lanes[lane] = { decls: [...decls], values };
  }
  return { lanes };
}
