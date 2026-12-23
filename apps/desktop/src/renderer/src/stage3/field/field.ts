/**
 * Thin app adapter for @render-riff/field (T308, decision 0009): the field pass + its debug pass
 * on the view's shared-buffer registry, the live `fieldUpdate` wired to the compiler host (fragment
 * id `fieldUpdate` = template `fieldUpdate`) through the stage-1 apply controller, keys and dev
 * flags. The package only sees the injected `FieldLiveUpdateFactory`.
 *
 * Keys (no text focus, no modifiers): G = recentre the box in front of the phone, H = cycle the
 * debug view (off / slice / boxes / both).
 *
 * Dev flags (shared/build-flags.ts):
 * - VITE_FIELD_DEBUG=slice|boxes|both[,<axis x|y|z>,<position 0..1>]: start in that debug view.
 * - VITE_FIELD_DEMO=1: the avoid demo (demo.ts): depth splat people only + the PointCloud-avoid
 *   lane at Throttle 1 (wall points fly toward the phone and swerve around the dense person).
 * - window.__renderRiffField (with the dev flags or the test hooks): { stats(), recenter(),
 *   set(id, v), apply(glsl), diagnostics(), readDensity() }.
 */
import {
  FieldDebugPass,
  FieldPass,
  FIELD_DEBUG_VIEWS,
  FIELD_SLICE_AXES,
  nextFieldDebugView,
  type FieldDebugView,
  type FieldLiveUpdateFactory,
  type FieldParams,
  createFieldDebugPass,
  disposeFieldDebugPass,
  createFieldPass,
  recenterFromPoseFieldPass,
  disposeFieldPass,
  statsFieldPass,
  applyUpdateFieldPass,
  diagnosticsFieldPass,
  readDensityFieldPass,
} from '@render-riff/field';
import type { SharedResourceRegistry } from '@render-riff/gpu-pass';
import type { ParamValue } from '@render-riff/params';
import type { CompileRequest, CompileResponse } from '../../../../shared/compiler-protocol';
import { FIELD_UPDATE_FRAGMENT_ID } from '../../../../shared/compiler-protocol';
import type { EditorDiagnostic } from '../../editor/diagnostics';
import { createApplyController, type ApplyOutcome } from '../../live/apply-controller';

export type AppFieldPass = FieldPass<ApplyOutcome, EditorDiagnostic>;

export const FIELD_DEMO = import.meta.env['VITE_FIELD_DEMO'] === '1';
const DEV_DEBUG = import.meta.env['VITE_FIELD_DEBUG'] as string | undefined;
const TEST_HOOKS =
  import.meta.env.VITE_RENDER_RIFF_TEST_HOOKS === '1' ||
  import.meta.env.VITE_RENDER_RIFF_SELFTEST === '1';
/**
 * R413 (review 4b A5): a build that can install the dev hook at all. Static (Vite replaces both
 * reads), so a production build drops the hook code; the dev flags only act under the dev server.
 */
const HOOK_BUILD = import.meta.env.DEV || TEST_HOOKS;

/** `slice|boxes|both[,axis,position]` -> initial debug params (null = not set / invalid). */
export function parseFieldDebugFlag(v: string | undefined): Partial<FieldParams> | null {
  if (!v) return null;
  const [view, axis, pos] = v.split(',');
  const out: Partial<FieldParams> = {};
  if (!FIELD_DEBUG_VIEWS.includes(view as FieldDebugView)) return null;
  out['debug.view'] = view as FieldDebugView;
  if (axis && (FIELD_SLICE_AXES as readonly string[]).includes(axis))
    out['debug.axis'] = axis as FieldParams['debug.axis'];
  const p = Number(pos);
  if (pos !== undefined && Number.isFinite(p) && p >= 0 && p <= 1) out['debug.position'] = p;
  return out;
}

export { fieldActionKey, type FieldAction } from './keys';
import type { FieldAction } from './keys';
import { applyParamValues, setParam, getParam, setParamAny } from '@render-riff/params';

/** Apply controller over the compiler IPC (fragment id `fieldUpdate`). */
export function compilerFieldUpdate(
  compile: (req: CompileRequest) => Promise<CompileResponse>,
  log?: Pick<Console, 'info' | 'warn'>,
): FieldLiveUpdateFactory<ApplyOutcome, EditorDiagnostic> {
  return (target, onDiagnostics) =>
    createApplyController({
      compile,
      applyCompute: (wgsl, rev) => target.applyCompute(wgsl, rev),
      supersede: (rev) => target.supersede(rev),
      onDiagnostics,
      sketchPath: `field/${target.id}`,
      displayPath: `sketches/field/fieldUpdate.glsl`,
      fragmentId: FIELD_UPDATE_FRAGMENT_ID,
      log,
    });
}

export interface AppFieldOptions {
  shared: SharedResourceRegistry;
  compile: ((req: CompileRequest) => Promise<CompileResponse>) | null;
  /** Latest phone camera-to-world (column-major), for recentring. */
  pose: () => ArrayLike<number> | null;
  midiSlots?: () => ArrayLike<number>;
  /** RX1: compile nothing until the saved `fieldUpdate` was read (`FieldPassOptions.holdUpdate`). */
  holdUpdate?: boolean;
  /** Diagnostics of the current `fieldUpdate` revision (full list; empty clears). */
  onDiagnostics?: (list: readonly EditorDiagnostic[]) => void;
  log?: Pick<Console, 'info' | 'warn'>;
}

export interface AppField {
  pass: AppFieldPass;
  debug: FieldDebugPass;
  act(a: FieldAction): void;
  dispose(): void;
}

export function createAppField(o: AppFieldOptions): AppField {
  const pass: AppFieldPass = createFieldPass<ApplyOutcome, EditorDiagnostic>({
    shared: o.shared,
    pose: o.pose,
    liveUpdate: o.compile ? compilerFieldUpdate(o.compile, o.log) : null,
    midiSlots: o.midiSlots,
    holdUpdate: o.holdUpdate ?? false,
    ...(o.onDiagnostics ? { onDiagnostics: o.onDiagnostics } : {}),
    log: o.log,
  });
  const dbg = parseFieldDebugFlag(DEV_DEBUG);
  if (dbg) applyParamValues(pass.params, dbg);
  // Demo: only people make the field dense (the wall is where the demo particles start).
  if (FIELD_DEMO) applyParamValues(pass.params, { 'depth.includeNonHuman': false });
  const debug = createFieldDebugPass(o.shared, pass.params);
  const act = (a: FieldAction) => {
    if (a === 'recenter') recenterFromPoseFieldPass(pass);
    else
      setParam(pass.params, 'debug.view', nextFieldDebugView(getParam(pass.params, 'debug.view')));
  };
  const unHook = installFieldDevHook(pass, Boolean(dbg) || FIELD_DEMO || TEST_HOOKS);
  return {
    pass,
    debug,
    act,
    dispose: () => {
      unHook();
      disposeFieldDebugPass(debug);
      disposeFieldPass(pass);
    },
  };
}

export interface FieldDevHook {
  stats(): ReturnType<typeof statsFieldPass>;
  recenter(): boolean;
  set(id: string, v: ParamValue): void;
  apply(glsl: string): ReturnType<typeof applyUpdateFieldPass>;
  diagnostics(): ReturnType<typeof diagnosticsFieldPass>;
  readDensity(): Promise<{ cells: number; nonZero: number; max: number; total: number } | null>;
}

declare global {
  interface Window {
    __renderRiffField?: FieldDevHook;
  }
}

function installFieldDevHook(pass: AppFieldPass, on: boolean): () => void {
  if (!HOOK_BUILD || !on) return () => {};
  window.__renderRiffField = {
    stats: () => statsFieldPass(pass),
    recenter: () => recenterFromPoseFieldPass(pass),
    set: (id, v) => setParamAny(pass.params, id, v),
    apply: (glsl) => applyUpdateFieldPass(pass, glsl),
    diagnostics: () => diagnosticsFieldPass(pass),
    readDensity: async () => {
      const d = await readDensityFieldPass(pass);
      if (!d) return null;
      let nonZero = 0;
      let max = 0;
      let total = 0;
      for (const v of d) {
        if (v > 0) nonZero++;
        if (v > max) max = v;
        total += v;
      }
      return { cells: d.length, nonZero, max: max / 256, total: total / 256 };
    },
  };
  return () => {
    delete window.__renderRiffField;
  };
}
