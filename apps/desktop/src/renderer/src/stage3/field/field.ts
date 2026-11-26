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
  import.meta.env['VITE_RENDER_RIFF_TEST_HOOKS'] === '1' ||
  import.meta.env['VITE_RENDER_RIFF_SELFTEST'] === '1';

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

export type FieldAction = 'recenter' | 'cycleDebug';

type KeyLike = Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>;

/** G / H without modifiers and outside text fields (same rule as C / B, view/input.ts). */
export function fieldActionKey(e: KeyLike, editable: boolean): FieldAction | null {
  if (editable || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  switch (e.key.toLowerCase()) {
    case 'g':
      return 'recenter';
    case 'h':
      return 'cycleDebug';
    default:
      return null;
  }
}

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
  const pass: AppFieldPass = new FieldPass<ApplyOutcome, EditorDiagnostic>({
    shared: o.shared,
    pose: o.pose,
    liveUpdate: o.compile ? compilerFieldUpdate(o.compile, o.log) : null,
    midiSlots: o.midiSlots,
    ...(o.onDiagnostics ? { onDiagnostics: o.onDiagnostics } : {}),
    log: o.log,
  });
  const dbg = parseFieldDebugFlag(DEV_DEBUG);
  if (dbg) pass.params.applyValues(dbg);
  // Demo: only people make the field dense (the wall is where the demo particles start).
  if (FIELD_DEMO) pass.params.applyValues({ 'depth.includeNonHuman': false });
  const debug = new FieldDebugPass(o.shared, pass.params);
  const act = (a: FieldAction) => {
    if (a === 'recenter') pass.recenterFromPose();
    else pass.params.set('debug.view', nextFieldDebugView(pass.params.get('debug.view')));
  };
  const unHook = installFieldDevHook(pass, Boolean(dbg) || FIELD_DEMO || TEST_HOOKS);
  return {
    pass,
    debug,
    act,
    dispose: () => {
      unHook();
      debug.dispose();
      pass.dispose();
    },
  };
}

export interface FieldDevHook {
  stats(): ReturnType<AppFieldPass['stats']>;
  recenter(): boolean;
  set(id: string, v: ParamValue): void;
  apply(glsl: string): ReturnType<AppFieldPass['applyUpdate']>;
  diagnostics(): ReturnType<AppFieldPass['diagnostics']>;
  readDensity(): Promise<{ cells: number; nonZero: number; max: number; total: number } | null>;
}

declare global {
  interface Window {
    __renderRiffField?: FieldDevHook;
  }
}

function installFieldDevHook(pass: AppFieldPass, on: boolean): () => void {
  if (!on) return () => {};
  window.__renderRiffField = {
    stats: () => pass.stats(),
    recenter: () => pass.recenterFromPose(),
    set: (id, v) => pass.params.setAny(id, v),
    apply: (glsl) => pass.applyUpdate(glsl),
    diagnostics: () => pass.diagnostics(),
    readDensity: async () => {
      const d = await pass.readDensity();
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
