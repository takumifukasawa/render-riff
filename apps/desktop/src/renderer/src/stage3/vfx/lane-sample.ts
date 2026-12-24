/**
 * VX3b: `vfx.sample`, the value table of one lane (`packages/vfx` probe.ts). The first call for a
 * lane opens its probe; every call puts off the expiry of that lane, which closes the probe
 * `VFX_SAMPLE_EXPIRE_MS` after the last answer. Nobody has to close it, so a caller that vanished
 * (a hidden panel, a dropped link, a one-shot agent) leaves no cost behind.
 */
import {
  laneDefVfxLayer,
  laneIdsVfxLayer,
  laneProbeVfxLayer,
  laneRunningVfxLayer,
  probeStride,
  rebuildStateVfxLayer,
  setLaneProbeVfxLayer,
  statsVfxLayer,
  type LaneProbeResult,
  type ProbeRow,
} from '@render-riff/vfx';
import {
  VFX_SAMPLE_EXPIRE_MS,
  VFX_SAMPLE_WAIT_MS,
  type VfxSampleNumber,
  type VfxSampleResult,
  type VfxSampleRow,
} from '../../../../shared/api/methods-vfx';
import { createApiError, type ApiError } from '../../../../shared/api/protocol';
import type { SceneSystemsSource } from '../scene/scene-systems';
import { sceneVfxInstances } from './scene-lanes';
import type { AppVfxLayer } from './vfx-layer';

/** `reselect`: spread the rows over the particles alive now. `wait: false`: answer at once. */
export type LaneSampleRequest = { entity: string; reselect: boolean; wait: boolean };

const POLL_MS = 16;
/** A scene edit just answered may not have reached this window: how long an absent entity may lag. */
const SCENE_LAG_MS = 500;
/** No rows and a lane that stood still for this long: none will come, answer. */
const STOPPED_MS = 1000;

type Table = Extract<LaneProbeResult, { status: 'ok' }>;

type OpenProbe = {
  readonly layer: AppVfxLayer;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Rows read before the opening / reselect, and the stride asked then: not an answer to it. */
  old: { frame: number; revision: number | null; stride: number; want: number } | null;
};

export type LaneSampler = {
  readonly deps: {
    /** The running layer (null: Stage 3 is closed). */
    layer: () => AppVfxLayer | null;
    /** The scene this window renders (for the messages; null: none yet). */
    scene: () => SceneSystemsSource | null;
  };
  /** Per lane: the probe this sampler keeps open. */
  readonly open: Map<string, OpenProbe>;
};

export function createLaneSampler(deps: LaneSampler['deps']): LaneSampler {
  return { deps, open: new Map() };
}

/** JSON has no NaN / Infinity (they become null, which means "no value" here): they go as names. */
export const sampleNumber = (v: number): VfxSampleNumber =>
  Number.isFinite(v) ? v : (String(v) as VfxSampleNumber);

const numbers = <T extends readonly number[]>(v: T) =>
  v.map(sampleNumber) as { [K in keyof T]: VfxSampleNumber };

const sampleRow = (r: ProbeRow): VfxSampleRow => ({
  slot: r.slot,
  state: r.state,
  born: r.born,
  position: numbers(r.position),
  velocity: numbers(r.velocity),
  age: sampleNumber(r.age),
  lifetime: sampleNumber(r.lifetime),
  color: numbers(r.color),
  size: sampleNumber(r.size),
  random: sampleNumber(r.random),
  user: numbers(r.user),
  values: r.values.map((v) => (v === null ? null : sampleNumber(v))),
});

function closeProbe(self: LaneSampler, lane: string, p: OpenProbe): void {
  if (self.open.get(lane) !== p) return;
  self.open.delete(lane);
  // a layer that closed, or a lane that left it, took its probe along
  if (self.deps.layer() === p.layer && laneIdsVfxLayer(p.layer).includes(lane))
    setLaneProbeVfxLayer(p.layer, lane, false);
}

/** Open the lane's probe (or keep it open) and restart its expiry. */
function keepOpen(
  self: LaneSampler,
  layer: AppVfxLayer,
  lane: string,
  reselect: boolean,
): OpenProbe {
  let p = self.open.get(lane);
  if (p?.layer !== layer) {
    clearTimeout(p?.timer);
    p = { layer, timer: undefined, old: null };
    self.open.set(lane, p);
  }
  const mine = p;
  clearTimeout(mine.timer);
  mine.timer = setTimeout(() => closeProbe(self, lane, mine), VFX_SAMPLE_EXPIRE_MS);
  const opening = laneProbeVfxLayer(layer, lane).status === 'off';
  if (opening || reselect) {
    const s = statsVfxLayer(layer).find((x) => x.id === lane)!;
    const want = probeStride(s.alive, s.capacity);
    setLaneProbeVfxLayer(layer, lane, true, { stride: want });
    // the kernels of a probe closed just now, or the rows of the slots before
    const r = laneProbeVfxLayer(layer, lane);
    mine.old =
      r.status === 'ok' && (opening || r.stride !== want)
        ? { frame: r.frame, revision: r.revision, stride: r.stride, want }
        : null;
  }
  return mine;
}

/** The rows belong to the latest opening / reselect (a rebuilt lane starts with the new stride). */
function isNew(p: OpenProbe, r: Table): boolean {
  const o = p.old;
  if (!o) return true;
  if (r.revision !== o.revision) return true;
  return r.frame !== o.frame && (o.want === o.stride || r.stride !== o.stride);
}

function readLane(layer: AppVfxLayer, lane: string, p: OpenProbe): VfxSampleResult {
  const s = statsVfxLayer(layer).find((x) => x.id === lane)!;
  const base = {
    entity: lane,
    lane,
    effect: laneDefVfxLayer(layer, lane).id,
    running: laneRunningVfxLayer(layer, lane),
    revision: rebuildStateVfxLayer(layer, lane).revision,
    frame: null,
    alive: s.alive,
    capacity: s.capacity,
    stride: null,
    columns: [],
    rows: [],
  };
  const r = laneProbeVfxLayer(layer, lane);
  if (r.status === 'unsupported' || r.status === 'failed')
    return { ...base, status: r.status, reason: r.reason };
  if (r.status === 'ok' && isNew(p, r)) {
    p.old = null;
    return {
      ...base,
      status: 'ok',
      revision: r.revision,
      frame: r.frame,
      alive: r.alive,
      capacity: r.capacity,
      stride: r.stride,
      columns: r.columns.map((c) => ({ stage: c.stage, id: c.id })),
      rows: r.rows.map(sampleRow),
    };
  }
  // a lane that stands still waits for time, whether its kernels switched yet or not (without
  // frames they never do)
  return { ...base, status: r.status === 'preparing' && base.running ? 'preparing' : 'waiting' };
}

/** Why `entity` has no lane, and how long that may be on its way to change. */
function noLane(self: LaneSampler, entity: string): { error: ApiError; mayTakeMs: number } {
  const invalid = (message: string, mayTakeMs = SCENE_LAG_MS) => ({
    error: createApiError('invalid', message, { path: ['entity'] }),
    mayTakeMs,
  });
  const src = self.deps.scene();
  const layers = src && src.source !== 'none' ? [src.scene, src.runtime] : [];
  const inst = sceneVfxInstances(src).find((i) => i.id === entity);
  if (!inst)
    return layers.some((l) => l.entities.some((e) => e.id === entity))
      ? invalid(
          `entity "${entity}" has no particles component that names an effect: add one with scene.apply ({lane: <effect name>}; vfx.list shows the effects)`,
        )
      : invalid(
          `no entity "${entity}" in the scene: pass an entity id, not an effect name (vfx.list lanes = the entities running each effect; scene.get lists all)`,
        );
  if (!inst.enabled)
    return invalid(
      `the particles component of entity "${entity}" is switched off: set its enabled to true with scene.apply`,
    );
  if (!self.deps.layer())
    return {
      error: createApiError(
        'disabled',
        'Stage 3 is closed, so no particles run: open it (commands.run {id: "stage3.toggle"}, or Cmd/Ctrl+Shift+C) and call again',
        { reason: 'stage3Closed' },
      ),
      mayTakeMs: 0,
    };
  return invalid(
    `entity "${entity}" does not run its effect "${inst.effect}" yet: the file is still being read, or it does not validate (vfx.get {name: "${inst.effect}"} shows its problems)`,
    VFX_SAMPLE_WAIT_MS,
  );
}

/**
 * The value table of `entity`'s lane. With `wait` it answers once there are rows newer than the
 * opening (or the reselect), or when none can come: the effect cannot be probed, the lane stands
 * still, `VFX_SAMPLE_WAIT_MS` passed. Throws an ApiError when the entity runs no lane.
 */
export async function sampleLane(
  self: LaneSampler,
  req: LaneSampleRequest,
): Promise<VfxSampleResult> {
  const { entity, wait } = req;
  const start = Date.now();
  let reselect = req.reselect;
  let stoppedSince: number | null = null;
  for (;;) {
    const layer = self.deps.layer();
    const now = Date.now();
    if (layer && laneIdsVfxLayer(layer).includes(entity)) {
      const p = keepOpen(self, layer, entity, reselect);
      reselect = false;
      const r = readLane(layer, entity, p);
      if (!wait || r.status === 'ok' || r.status === 'unsupported' || r.status === 'failed')
        return r;
      stoppedSince = !r.running ? (stoppedSince ?? now) : null;
      if (stoppedSince !== null && now - stoppedSince >= STOPPED_MS) return r;
      if (now - start >= VFX_SAMPLE_WAIT_MS) return r;
    } else {
      const { error, mayTakeMs } = noLane(self, entity);
      if (!wait || now - start >= mayTakeMs) throw error;
    }
    await new Promise((next) => setTimeout(next, POLL_MS));
  }
}
