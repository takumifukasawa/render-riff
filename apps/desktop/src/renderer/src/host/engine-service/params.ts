/**
 * TS05b: the engine service's param commands: `param.set` (host post params, panic, the stage-3
 * view's params, or a closed view's Lighting / Shadow / SDF value kept in `paramState`), `param.drag`,
 * `grade.lut` + `setLut` (the grade LUT loader; the entry's Post Process Volume sync, restart and
 * session resume call `setLut` too) and `render.resolution`.
 */
import type { SketchApi } from '../../../../shared/preload-api';
import {
  LAST_GOOD_LUT_ID,
  LAST_GOOD_RESOLUTION_ID,
  type LastGoodParam,
} from '../../../../shared/last-good';
import { type ParamDecl, type ParamValue, coerce, setParamAny } from '@render-riff/params';
import { LIGHTING_PARAMS } from '../../stage3/scene/lighting-params';
import { SHADOW_PARAMS } from '../../stage3/scene/shadow-params';
import { SDF_PARAMS } from '../../stage3/scene/sdf-params';
import {
  setDynamicResolutionRenderHost,
  setRenderResolutionRenderHost,
  type RenderHost,
} from '../render-host';
import { DYNAMIC_RESOLUTION_PARAM } from '../render-resolution';
import { dragFileParams } from '../file-param-sets';
import { loadGradeLut } from '../user-passes';
import type { EngineContext } from './context';

/**
 * R413 (review 4b F1): stage-3 params the editor sets while the view is closed (the Inspector's
 * Lighting / Shadow / SDF sections): checked against their declaration, kept in `paramState` and
 * applied when the view opens (and saved in last-good meanwhile).
 */
const CLOSED_VIEW_PARAMS: ReadonlyMap<string, ParamDecl> = new Map(
  [LIGHTING_PARAMS, SHADOW_PARAMS, SDF_PARAMS].flatMap((schema) =>
    schema.params.map((p): [string, ParamDecl] => [`${schema.id}.${p.id}`, p]),
  ),
);

export type ParamsDeps = {
  host: RenderHost;
  sketch: SketchApi | undefined;
  /** Keep the value of a param that a project file declares later. False = there is none. */
  keepEarly?: (id: string, value: ParamValue) => boolean;
};

export type ParamsFeature = {
  /** Load the grade LUT at `path` ('' = none) into `ctx.lut`. */
  setLut(path: string): Promise<void>;
};

export function createParams(ctx: EngineContext, deps: ParamsDeps): ParamsFeature {
  const { endpoint } = ctx;
  endpoint.onCommand('param.set', ({ id, value }) => {
    ctx.userParams.add(id);
    // T419a: dynamic resolution (Game view / output window), off by default
    if (id === DYNAMIC_RESOLUTION_PARAM) {
      setDynamicResolutionRenderHost(deps.host, value === true);
      return;
    }
    // host post params (`bloom.*`, `tonemap.*`, T407) exist without the stage-3 view
    if (deps.host.post.set(id, value)) return;
    if (deps.keepEarly?.(id, value)) {
      ctx.paramState[id] = value as LastGoodParam;
      return;
    }
    if (id.startsWith('panic.')) {
      setParamAny(deps.host.panic.set, id.slice('panic.'.length), value);
      return;
    }
    if (ctx.runtime) {
      if (!ctx.runtime.setParam(id, value)) console.warn(`[engine] param.set: no param ${id}`);
      return;
    }
    // R413 (review 4b F1): the view is closed: a Lighting / Shadow / SDF value waits for it
    const decl = CLOSED_VIEW_PARAMS.get(id);
    if (!decl) {
      console.warn(`[engine] param.set: ${id} needs the stage-3 view (closed)`);
      return;
    }
    const c = coerce(decl, value);
    if (!c.ok) {
      console.warn(`[engine] param.set: ${id}: ${c.error}`);
      return;
    }
    ctx.paramState[id] = (Array.isArray(c.value) ? [...c.value] : c.value) as LastGoodParam;
  });

  endpoint.onCommand('param.drag', ({ ids, on }) => dragFileParams(deps.host.post.files, ids, on));
  // an editor that reloads in mid-drag never ends it
  endpoint.onConnect(() => deps.host.post.files.dragged.clear());

  const setLut = (path: string) =>
    loadGradeLut(deps.host, deps.sketch, path).then((status) => {
      if (!status) return; // a newer request answers
      ctx.lut = status;
      if (status.error) console.warn(`[post] grade.lut: ${status.error}`);
    });
  endpoint.onCommand('grade.lut', ({ path }) => {
    ctx.userParams.add(LAST_GOOD_LUT_ID);
    void setLut(path);
  });

  // --- render resolution (all views) ---------------------------------------------------------
  endpoint.onCommand('render.resolution', ({ preset }) => {
    ctx.userParams.add(LAST_GOOD_RESOLUTION_ID);
    setRenderResolutionRenderHost(deps.host, preset);
  });

  return { setLut };
}
