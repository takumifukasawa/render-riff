/**
 * The field's adjustable values (@render-riff/params), registry namespace `field`. The
 * declarations + defaults live in the catalogue (`@render-riff/features` field.ts, X1-5); this
 * file builds the param set.
 */
import { ParamSet, type ParamValues, createParamSet } from '@render-riff/params';
import { FIELD_DEBUG_VIEWS, FIELD_PARAMS, type FieldDebugView } from '@render-riff/features';

export { FIELD_DEBUG_VIEWS, FIELD_PARAMS, FIELD_SLICE_AXES } from '@render-riff/features';
export type { FieldDebugView } from '@render-riff/features';

export type FieldParams = ParamValues<typeof FIELD_PARAMS.params>;
export type FieldParamSet = ParamSet<typeof FIELD_PARAMS.params>;

export function createFieldParams(initial?: Partial<FieldParams>): FieldParamSet {
  return createParamSet(FIELD_PARAMS, initial);
}

export function nextFieldDebugView(v: FieldDebugView): FieldDebugView {
  return FIELD_DEBUG_VIEWS[(FIELD_DEBUG_VIEWS.indexOf(v) + 1) % FIELD_DEBUG_VIEWS.length]!;
}
