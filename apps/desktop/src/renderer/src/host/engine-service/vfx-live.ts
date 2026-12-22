/**
 * G3-7: `vfx.live` on the output (plan g3-vfx-stack-ui "エンティティごとの値とエフェクトファイル",
 * Q-G33 (a)). Each lane (entity) running effect `name` has its param set `vfx.<lane>` in the
 * stage-3 view's registry; the reply carries its module params' declarations and live values (the
 * value under any timeline hold: what writing the live value to the file keeps). VI2: the values a
 * timeline holds are added as `held`, and the lane's throttle (not a module param) as `throttle`.
 */
import { laneParamsId, THROTTLE_PARAM } from '@render-riff/vfx';
import { heldParam, liveParamValue, type ParamSet, type ParamValue } from '@render-riff/params';
import type { VfxLiveLane, VfxLiveReply, VfxLiveThrottle } from '../protocol';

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
    const held: Record<string, ParamValue> = {};
    for (const d of decls) {
      values[d.id] = liveParamValue(set, d.id);
      if (heldParam(set, d.id)) held[d.id] = set.vals[d.id]!;
    }
    const throttle = throttleOf(set);
    lanes[lane] = {
      decls: [...decls],
      values,
      ...(Object.keys(held).length > 0 ? { held } : {}),
      ...(throttle ? { throttle } : {}),
    };
  }
  return { lanes };
}

function throttleOf(set: ParamSet): VfxLiveThrottle | null {
  const d = set.schema.get(THROTTLE_PARAM);
  if (d?.type !== 'float') return null;
  return {
    value: liveParamValue(set, THROTTLE_PARAM) as number,
    default: d.default,
    ...(heldParam(set, THROTTLE_PARAM) ? { held: set.vals[THROTTLE_PARAM] as number } : {}),
  };
}
