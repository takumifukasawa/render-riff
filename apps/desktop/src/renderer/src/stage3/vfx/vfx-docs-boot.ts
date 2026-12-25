/**
 * G1c: the output window's effect documents (`vfx-docs.ts`) wired to the app: the sketch file API
 * (read / write / list `vfx/`), the running stage-3 lanes (`active-layer.ts`; FX-FP: the
 * Engine's lane for `freeParticles`, `host/free-particles-effect.ts`), the MIDI targets
 * and timeline param tracks (for dangling-binding warnings), and main's file watcher (an effect
 * file changed outside the app rebuilds the lanes that run it).
 */
import { FREE_PARTICLES_EFFECT_ID, VFX_EFFECTS_DIR, type VfxBinding } from '@render-riff/vfx';
import type { TimelineFileEntry } from '../../../../shared/timeline-files';
import type { SketchApi } from '../../../../shared/preload-api';
import { freeEffectLanes, rebuildActiveFreeEffect } from '../../host/free-particles-effect';
import type { SceneSystemsSource } from '../scene/scene-systems';
import {
  activeVfxLayer,
  effectLaneIds,
  rebuildEffectLanes,
  whenEffectLanesLive,
} from './active-layer';
import { createLaneSampler, sampleLane } from './lane-sample';
import { effectModulesLoader } from './module-files';
import { sceneVfxInstances } from './scene-lanes';
import { outputAppliedModules } from './applied-modules';
import { createVfxDocs, vfxFileChanged, type VfxDocs } from './vfx-docs';

let docs: VfxDocs | null = null;

/** The bindings of params: MIDI slots and the param tracks of the timeline files. */
export function vfxBindingsOf(
  midi: readonly (string | null)[],
  timelines: Iterable<TimelineFileEntry>,
): VfxBinding[] {
  const out: VfxBinding[] = [];
  midi.forEach((id, slot) => {
    if (id !== null) out.push({ source: `MIDI slot ${slot + 1}`, id, midi: true });
  });
  for (const f of timelines) {
    if (f.status !== 'ok') continue;
    for (const t of f.timeline.tracks)
      if (t.kind === 'param') out.push({ source: `timeline ${f.name} track ${t.id}`, id: t.param });
  }
  return out;
}

/** Create the output window's documents (once) and follow outside changes of effect files. */
export function bootVfxDocs(
  sketch: SketchApi | undefined,
  timelines: () => Iterable<TimelineFileEntry>,
  /** What each MIDI slot drives now (midi/targets-store.ts). */
  midiTargets: () => readonly (string | null)[],
  /** VX3b: the scene this window renders (`vfx.sample` and the edit warnings read its entities). */
  scene: () => SceneSystemsSource | null,
): VfxDocs | null {
  if (docs || !sketch) return docs;
  const sampler = createLaneSampler({ layer: activeVfxLayer, scene });
  const self = createVfxDocs({
    sketch,
    // FX-FP / FU2: the free particles go to the Engine's lane first, then to their stage-3 lanes
    // (host/free-particles-effect.ts)
    rebuild: (id, def, modules) =>
      id === FREE_PARTICLES_EFFECT_ID
        ? rebuildActiveFreeEffect(def, modules)
        : rebuildEffectLanes(id, def, modules),
    whenLive: (lanes) => whenEffectLanesLive(lanes),
    loadModules: effectModulesLoader(sketch.load.bind(sketch)),
    applied: outputAppliedModules,
    lanesOf: (id) => (id === FREE_PARTICLES_EFFECT_ID ? freeEffectLanes() : effectLaneIds(id)),
    entitiesOf: (id) => {
      const src = scene();
      return src && src.source !== 'none'
        ? sceneVfxInstances(src).filter((i) => i.effect === id)
        : [];
    },
    sample: (req) => sampleLane(sampler, req),
    bindings: () => vfxBindingsOf(midiTargets(), timelines()),
    log: (level, msg) => (level === 'warn' ? console.warn(msg) : console.info(msg)),
  });
  sketch.onExternalChange((c) => {
    if (c.name === VFX_EFFECTS_DIR && c.file) void vfxFileChanged(self, c.file, c.text);
  });
  docs = self;
  return docs;
}

export function getVfxDocs(): VfxDocs | null {
  return docs;
}
