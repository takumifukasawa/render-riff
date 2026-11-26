/**
 * Thin app adapter for @render-riff/vfx: the lane config file of the app, and the live `update`
 * editing wired to the app's compiler host (window.api.compiler -> utility WASM) through the
 * stage-1 apply controller (RevisionGate, Naga + WebGPU diagnostics back-mapped to GLSL). The
 * package only sees the injected `LiveUpdateFactory`.
 */
import type { SharedResourceRegistry } from '@render-riff/gpu-pass';
import {
  BUILTIN_EFFECTS,
  parseLaneConfig,
  type EffectDef,
  VfxLayer,
  type LaneConfig,
  type LiveUpdateFactory,
  type VfxLaneStats as PackageLaneStats,
} from '@render-riff/vfx';
import type { CompileRequest, CompileResponse } from '../../../../shared/compiler-protocol';
import { VFX_UPDATE_FRAGMENT_ID } from '../../../../shared/compiler-protocol';
import type { EditorDiagnostic } from '../../editor/diagnostics';
import { createApplyController, type ApplyOutcome } from '../../live/apply-controller';
import laneConfigJson from './lanes.config.json';

export type AppVfxLayer = VfxLayer<ApplyOutcome, EditorDiagnostic>;
export type VfxLaneStats = PackageLaneStats;

/** The checked-in lane config (lanes.config.json); invalid = error (fix the file). */
export function appLaneConfig(json: unknown = laneConfigJson): LaneConfig {
  const r = parseLaneConfig(json);
  if (!r.ok) throw new Error(`stage3/vfx/lanes.config.json: ${r.errors.join('; ')}`);
  return r.config;
}

/** Per-lane apply controller over the compiler IPC (fragment id `update` = vfxUpdate template). */
export function compilerLiveUpdate(
  compile: (req: CompileRequest) => Promise<CompileResponse>,
  log?: Pick<Console, 'info' | 'warn'>,
): LiveUpdateFactory<ApplyOutcome, EditorDiagnostic> {
  return (target, onDiagnostics) =>
    createApplyController({
      compile,
      applyCompute: (wgsl, rev) => target.applyCompute(wgsl, rev),
      supersede: (rev) => target.supersede(rev),
      onDiagnostics,
      sketchPath: `vfx/${target.laneId}`,
      displayPath: `vfx/${target.laneId}/update.glsl`,
      fragmentId: VFX_UPDATE_FRAGMENT_ID,
      log,
    });
}

export interface AppVfxLayerOptions {
  /** Compiler IPC (window.api.compiler.compile); null = no live update (tests, no preload). */
  compile: ((req: CompileRequest) => Promise<CompileResponse>) | null;
  midiSlots?: () => ArrayLike<number>;
  initialThrottle?: readonly number[];
  log?: Pick<Console, 'info' | 'warn'>;
  /** The view's shared-buffer registry (T308: field blocks bind `field.*`). */
  shared?: SharedResourceRegistry;
  /** Dev: extra lanes appended to the config file's (e.g. the field avoid demo). */
  extraEffects?: readonly EffectDef[];
}

export function createAppVfxLayer(o: AppVfxLayerOptions): AppVfxLayer {
  const base = appLaneConfig();
  const extra = o.extraEffects ?? [];
  return new VfxLayer<ApplyOutcome, EditorDiagnostic>({
    config: {
      ...base,
      lanes: [...base.lanes, ...extra.map((e) => ({ effect: e.id, params: {} }))],
    },
    effects: extra.length
      ? new Map([...BUILTIN_EFFECTS, ...extra.map((e) => [e.id, e] as const)])
      : undefined,
    shared: o.shared,
    liveUpdate: o.compile ? compilerLiveUpdate(o.compile, o.log) : null,
    midiSlots: o.midiSlots,
    initialThrottle: o.initialThrottle,
    log: o.log,
  });
}
