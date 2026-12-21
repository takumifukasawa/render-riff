/**
 * Thin app adapter for @render-riff/vfx: the lanes (G1d: one per scene entity), and the live `update`
 * editing wired to the app's compiler host (window.api.compiler -> utility WASM) through the
 * stage-1 apply controller (RevisionGate, Naga + WebGPU diagnostics back-mapped to GLSL). The
 * package only sees the injected `LiveUpdateFactory`.
 */
import type { SharedResourceRegistry } from '@render-riff/gpu-pass';
import {
  VfxLayer,
  type LiveUpdateFactory,
  type VfxLaneStats as PackageLaneStats,
  type VfxLaneInstance,
  createVfxLayer,
  BUILTIN_EFFECTS,
} from '@render-riff/vfx';
import { LEGACY_VFX_LANES } from '@render-riff/scene';
import type { CompileRequest, CompileResponse } from '../../../../shared/compiler-protocol';
import { VFX_UPDATE_FRAGMENT_ID } from '../../../../shared/compiler-protocol';
import type { EditorDiagnostic } from '../../editor/diagnostics';
import { createApplyController, type ApplyOutcome } from '../../live/apply-controller';

export type AppVfxLayer = VfxLayer<ApplyOutcome, EditorDiagnostic>;
export type VfxLaneStats = PackageLaneStats;

import { editorLaneEffects } from '../../../../shared/lane-config';

export { editorLaneEffects };

/** Per-lane apply controller over the compiler IPC (fragment id `update` = vfxUpdate template). */
export function compilerLiveUpdate(
  compile: (req: CompileRequest) => Promise<CompileResponse>,
  log?: Pick<Console, 'info' | 'warn'>,
  effectOf: (laneId: string) => string = (id) => id,
): LiveUpdateFactory<ApplyOutcome, EditorDiagnostic> {
  return (target, onDiagnostics) => {
    // G1d: the `update` source is the effect's (shared by every entity that runs it)
    const effect = effectOf(target.laneId);
    return createApplyController({
      compile,
      applyCompute: (wgsl, rev) => target.applyCompute(wgsl, rev),
      supersede: (rev) => target.supersede(rev),
      onDiagnostics,
      sketchPath: `vfx/${effect}`,
      displayPath: `sketches/vfx-${effect}/update.glsl`,
      fragmentId: VFX_UPDATE_FRAGMENT_ID,
      log,
    });
  };
}

export interface AppVfxLayerOptions {
  /**
   * G1d: the lanes (one per scene entity that runs an effect; `scene-lanes.ts`). Default: the
   * four built-in lanes the app runs before a scene arrives, lane id = effect id.
   */
  instances?: readonly VfxLaneInstance[];
  /** G1d: the effect a lane runs (its `update` file is the effect's); default the lane id. */
  effectOf?: (laneId: string) => string;
  /** Compiler IPC (window.api.compiler.compile); null = no live update (tests, no preload). */
  compile: ((req: CompileRequest) => Promise<CompileResponse>) | null;
  midiSlots?: () => ArrayLike<number>;
  initialThrottle?: readonly number[];
  /** Diagnostics of lane `laneId`'s `update` (full list of its current revision; empty clears). */
  onDiagnostics?: (laneId: string, list: readonly EditorDiagnostic[]) => void;
  log?: Pick<Console, 'info' | 'warn'>;
  /** The view's shared-buffer registry (T308: field blocks bind `field.*`). */
  shared?: SharedResourceRegistry;
  /** T414: deferred host: lit lanes (Voxels) draw into the G-buffer (`opaqueViewVfxLayer`). */
  deferred?: boolean;
}

export function createAppVfxLayer(o: AppVfxLayerOptions): AppVfxLayer {
  return createVfxLayer<ApplyOutcome, EditorDiagnostic>({
    instances:
      o.instances ??
      LEGACY_VFX_LANES.map((l) => ({ id: l.lane, def: BUILTIN_EFFECTS.get(l.lane)! })),
    shared: o.shared,
    liveUpdate: o.compile ? compilerLiveUpdate(o.compile, o.log, o.effectOf) : null,
    midiSlots: o.midiSlots,
    initialThrottle: o.initialThrottle,
    ...(o.onDiagnostics ? { onDiagnostics: o.onDiagnostics } : {}),
    log: o.log,
    deferred: o.deferred ?? false,
  });
}
