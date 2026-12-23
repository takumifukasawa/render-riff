/**
 * VX1 (docs/plans/active/vfx-expressions.md): the built-in module `Value` (initialize / update).
 * It writes its float param `value` to `local.<its own stack id>`, for the `{expr}` / `{bind}`
 * params and the modules after it in the same stage. A number is an ordinary live param
 * (`vfx.<entity>.<id>.value`); the stack entry's optional `range: [min, max]` is that param's range
 * (without one it has none, so it is no MIDI target).
 *
 * Not in `BLOCKS`: a BlockDef has one stage and fixed output names, so it is made per stack entry
 * (as a custom module's is). The WGSL is the same for every entry: the field is always `value`
 * (`OutputPort.field`), so an id that is a WGSL keyword (`loop`, `target`) works.
 */
import type { BlockDef, VfxStage } from './blocks';

export const VALUE_MODULE = 'Value';
export const VALUE_STAGES = ['initialize', 'update'] as const satisfies readonly VfxStage[];

export type ValueRange = readonly [min: number, max: number];

/** Can `Value` be in `stage`? */
export const isValueStage = (stage: VfxStage): boolean =>
  (VALUE_STAGES as readonly VfxStage[]).includes(stage);

/** A stack entry's `range` as written (undefined = none), or null when it is not a range. */
export function parseValueRange(v: unknown): ValueRange | undefined | null {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length !== 2) return null;
  const [min, max] = v as unknown[];
  if (typeof min !== 'number' || typeof max !== 'number') return null;
  return Number.isFinite(min) && Number.isFinite(max) && min < max ? [min, max] : null;
}

/** The BlockDef of the `Value` entry `id` in `stage`. The default is 0, or the range's nearest. */
export function valueBlock(id: string, stage: VfxStage, range?: ValueRange): BlockDef {
  return {
    id: VALUE_MODULE,
    stage,
    doc:
      "A named value: writes its param `value` to the float local.<id> (<id> = this module's id), " +
      'which later modules of the same stage read in {"expr"} / {"bind"}. A number is a live param; ' +
      'the entry\'s optional "range": [min, max] gives it a range (needed for MIDI).',
    reads: [],
    writes: [`local.${id}`],
    inputs: [],
    outputs: [{ name: id, type: 'float', field: 'value' }],
    params: [
      {
        name: 'value',
        doc: `The value of local.${id}.`,
        type: 'float',
        default: range ? Math.min(Math.max(0, range[0]), range[1]) : 0,
        ...(range ? { min: range[0], max: range[1] } : {}),
      },
    ],
    wgsl: /* wgsl */ `
struct Out_Value { value: f32 };
fn blk_Value(pt: ptr<function, Particle>, ctx: ptr<function, Ctx>, value: f32) -> Out_Value {
  return Out_Value(value);
}
`,
  };
}
