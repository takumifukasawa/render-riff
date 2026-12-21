/**
 * The stage-3 VFX layer exists only while the stage-3 view is open, but the editor can edit a
 * lane's `update` any time. This module is the seam: `Stage3View` publishes its layer here; the
 * editable-function registry applies through it. Edits made while no layer is running are kept
 * and handed to the next layer as soon as it is published (`VfxLayer.applyUpdate` stores the
 * source and the lane applies it when its GPU attaches).
 */
import type { ApplyOutcome } from '../../live/apply-controller';
import { isFailedApplyStatus } from '../../live/apply-metrics';
import type { AppVfxLayer } from './vfx-layer';
import {
  BUILTIN_EFFECTS,
  lanesOfEffectVfxLayer,
  updateSourceVfxLayer,
  applyUpdateVfxLayer,
  rebuildLaneVfxLayer,
  rebuildStateVfxLayer,
  type EffectDef,
} from '@render-riff/vfx';
import type { VfxLaneRebuild } from './vfx-docs';
import { effectDiffersFromBuiltin } from './lane-effects';

// G1d: lanes are scene entities (lane id = entity id); the editor's `update` text and the effect
// file are per EFFECT and go to every lane that runs it. The maps below are keyed by effect id.
let layer: AppVfxLayer | null = null;
/** Latest text per effect applied or queued from the editor. */
const sources = new Map<string, string>();
/** R401: per lane, the last text whose apply went live. */
const good = new Map<string, string>();
/** Lanes whose newest `sources` text is known to have failed. */
const failed = new Set<string>();
/** G0d: per effect, the definition read from the project's `vfx/<id>.vfx.json`. */
const effects = new Map<string, EffectDef>();
const effectListeners = new Set<(effectId: string) => void>();

/**
 * Run lane `laneId` on the project's effect file when it differs from the built-in the lane was
 * built from (an untouched copy needs nothing). The lane keeps its `update` source.
 */
function applyEffectToLane(target: AppVfxLayer, laneId: string, def: EffectDef): void {
  if (!effectDiffersFromBuiltin(def)) return;
  const next = { ...def, userUpdate: { source: updateSourceVfxLayer(target, laneId) } };
  void rebuildLaneVfxLayer(target, laneId, next).then((r) => {
    if (r.status === 'failed')
      console.warn(
        `[vfx] vfx/${def.id}.vfx.json (lane ${laneId}): ${r.errors.join('; ')} (the lane keeps running)`,
      );
  });
}

function applyEffect(target: AppVfxLayer, effectId: string, def: EffectDef): void {
  for (const id of lanesOfEffectVfxLayer(target, effectId)) applyEffectToLane(target, id, def);
}

/** G0d: effect `effectId`'s file, read when the view opens (applied to its running lanes). */
export function seedLaneEffect(effectId: string, def: EffectDef): void {
  effects.set(effectId, def);
  if (layer) applyEffect(layer, effectId, def);
  for (const f of effectListeners) f(effectId);
}

/**
 * G1d: the definition a new lane of effect `effectId` is built from: the built-in (a project
 * copy that differs is applied by a rebuild, `laneAddedVfx`), else the project's effect file once
 * read; null = not read yet (or not readable).
 */
export function effectDefForLane(effectId: string): EffectDef | null {
  return BUILTIN_EFFECTS.get(effectId) ?? effects.get(effectId) ?? null;
}

/** G1d: called with an effect id each time an effect file is read (a lane may wait for it). */
export function onLaneEffectSeeded(f: (effectId: string) => void): () => void {
  effectListeners.add(f);
  return () => effectListeners.delete(f);
}

/**
 * G1d: lane `laneId` (effect `effectId`) was added to the running layer: hand it the project's
 * effect file and the effect's `update` text, as a new layer's lanes get them.
 */
export function laneAddedVfx(laneId: string, effectId: string): void {
  if (!layer) return;
  const def = effects.get(effectId);
  if (def && BUILTIN_EFFECTS.has(effectId)) applyEffectToLane(layer, laneId, def);
  const latest = sources.get(effectId);
  if (latest === undefined) return;
  const text = startText(effectId, latest);
  if (updateSourceVfxLayer(layer, laneId) !== text)
    void track(effectId, text, applyUpdateVfxLayer(layer, laneId, text));
}

/** G1c: the lanes (entity ids) of the running layer that run effect `effectId` ([]: no layer). */
export function effectLaneIds(effectId: string): string[] {
  return layer ? lanesOfEffectVfxLayer(layer, effectId) : [];
}

/** Resolves true once lane `id` runs `revision` (false: timed out, or the lane went away). */
function whenLaneLive(
  target: AppVfxLayer,
  id: string,
  revision: number,
  ms: number,
): Promise<boolean> {
  const until = Date.now() + ms;
  return new Promise((resolve) => {
    const poll = () => {
      let live: number | null;
      try {
        live = rebuildStateVfxLayer(target, id).revision;
      } catch {
        return resolve(false); // the lane left the layer
      }
      if (live !== null && live >= revision) return resolve(true);
      if (Date.now() > until) return resolve(false);
      setTimeout(poll, 16);
    };
    poll();
  });
}

/**
 * G1c: effect `effectId` changed (its file, or a `vfx.*` edit): `def` is from now on the
 * definition its lanes run; every running lane of it is rebuilt (`rebuildLaneVfxLayer`, keeping
 * the lane's `update` source) whatever the built-in holds. Resolves per lane once it runs the
 * new definition (`applied`), or after `waitMs` while it is still waiting for a frame (`staged`).
 */
export async function rebuildEffectLanes(
  effectId: string,
  def: EffectDef,
  waitMs = 5000,
): Promise<VfxLaneRebuild[]> {
  effects.set(effectId, def);
  for (const f of effectListeners) f(effectId); // a scene lane may wait for this effect
  if (!layer) return [];
  const target = layer;
  return Promise.all(
    lanesOfEffectVfxLayer(target, effectId).map(async (id): Promise<VfxLaneRebuild> => {
      const next = { ...def, userUpdate: { source: updateSourceVfxLayer(target, id) } };
      const r = await rebuildLaneVfxLayer(target, id, next);
      if (r.status === 'failed')
        return { lane: id, revision: r.revision, status: 'failed', errors: r.errors };
      if (r.status === 'stale') return { lane: id, revision: r.revision, status: 'stale' };
      if (r.status === 'applied') return { lane: id, revision: r.revision, status: 'applied' };
      const live = await whenLaneLive(target, id, r.revision, waitMs);
      return { lane: id, revision: r.revision, status: live ? 'applied' : 'staged' };
    }),
  );
}

/** Record the outcome of applying `text` to lane `id` (ignored once a newer text replaced it). */
async function track(
  id: string,
  text: string,
  run: Promise<ApplyOutcome | null>,
): Promise<ApplyOutcome | null> {
  const o = await run;
  if (o && o.status === 'applied') good.set(id, text);
  if (o && sources.get(id) === text) {
    if (isFailedApplyStatus(o.status)) failed.add(id);
    else failed.delete(id);
  }
  return o;
}

/** The text a new layer starts lane `id` from: the newest, or the last good one if it failed. */
function startText(id: string, latest: string): string {
  return failed.has(id) ? (good.get(id) ?? latest) : latest;
}

/**
 * Publish (or retract with null) the running layer. Known sources are handed to it, except where
 * the layer's source is already identical. A lane whose newest source is known to have failed
 * gets its last good one instead (a new layer, e.g. after a device restore, has no previous
 * pipeline to keep drawing).
 */
export function setActiveVfxLayer(next: AppVfxLayer | null): void {
  layer = next;
  if (!next) return;
  for (const [id, def] of effects) applyEffect(next, id, def);
  for (const [effectId, latest] of sources) {
    const text = startText(effectId, latest);
    for (const id of lanesOfEffectVfxLayer(next, effectId))
      if (updateSourceVfxLayer(next, id) !== text)
        void track(effectId, text, applyUpdateVfxLayer(next, id, text));
  }
}

/**
 * A lane's saved source (read from its file when the view opens). Applied unless an edit was
 * already applied or queued from the editor this session (that one is newer).
 */
export function seedLaneSource(effectId: string, text: string): void {
  if (sources.has(effectId)) return;
  sources.set(effectId, text);
  if (!layer) return;
  for (const id of lanesOfEffectVfxLayer(layer, effectId))
    if (updateSourceVfxLayer(layer, id) !== text)
      void track(effectId, text, applyUpdateVfxLayer(layer, id, text));
}

/**
 * Apply `glsl` as effect `effectId`'s `update` on every lane that runs it. Resolves with the
 * first lane's outcome (a failure on any lane wins); null when no lane runs it (the text is
 * queued for the next layer / lane).
 */
export async function applyLaneUpdate(
  effectId: string,
  glsl: string,
): Promise<ApplyOutcome | null> {
  sources.set(effectId, glsl);
  failed.delete(effectId);
  const ids = layer ? lanesOfEffectVfxLayer(layer, effectId) : [];
  if (!layer || ids.length === 0) return null;
  const target = layer;
  const outs = await Promise.all(
    ids.map((id) => track(effectId, glsl, applyUpdateVfxLayer(target, id, glsl))),
  );
  return outs.find((o) => o && isFailedApplyStatus(o.status)) ?? outs[0] ?? null;
}

/** Test seam: forget everything. */
export function resetActiveVfxLayer(): void {
  layer = null;
  sources.clear();
  good.clear();
  failed.clear();
  effects.clear();
  effectListeners.clear();
}
