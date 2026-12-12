/**
 * The output window's `scene.get {layer: 'runtime'}` (AI03, decision 0021 C): the runtime layer
 * (entities behaviours created) of the scene mirror this window renders. `seq` is the last
 * editor revision the mirror applied.
 */
import type { SceneGetResult } from '../../../../shared/api/methods-document';
import { createApiError } from '../../../../shared/api/protocol';
import { afterSeqState } from '../../../../shared/api/seq';
import type { Scene } from '@render-riff/scene';
import type { SceneMirror } from '../../scene/scene-mirror';

/** `afterSeq` belongs to an older editor session than the document the output shows (R703, C2). */
export function staleSeqError(after: number, applied: number | null) {
  return createApiError(
    'invalid',
    `afterSeq ${after} is from before the editor reloaded (the output shows a newer document, seq ${applied ?? 'none'}); take a fresh seq from scene.apply or scene.get`,
    { path: ['afterSeq'], reason: 'staleSeq', afterSeq: after, appliedSeq: applied },
  );
}

export function sceneGetRuntime(mirror: SceneMirror | null, playing: boolean): SceneGetResult {
  if (!mirror) throw createApiError('noOutput', 'the output has no scene mirror yet');
  return {
    layer: 'runtime',
    seq: mirror.seq,
    name: mirror.name,
    scene: mirror.runtime,
    playing,
  };
}

/**
 * `scene.get {layer: 'live'}` (SA08, decision 0022 E): the effective scene the output renders
 * (authored + the scripts' override patch, `scripts.view(mirror)`); the authored scene while Edit
 * (empty patch). Behaviour-created entities stay on layer `runtime`.
 */
export function sceneGetLive(
  mirror: SceneMirror | null,
  playing: boolean,
  effective: (m: SceneMirror) => Scene,
): SceneGetResult {
  if (!mirror) throw createApiError('noOutput', 'the output has no scene mirror yet');
  return {
    layer: 'live',
    seq: mirror.seq,
    name: mirror.name,
    scene: effective(mirror),
    playing,
  };
}

export type SceneGetWaitDeps = {
  mirror: () => SceneMirror | null;
  playing: () => boolean;
  /** The effective scene of a mirror (live layer; default: the mirror's authored scene). */
  effective?: (m: SceneMirror) => Scene;
  /**
   * TL13 (live layer): the effective scene of this mirror already carries the scripts' / timeline's
   * values (a frame evaluated its revision). A read with `afterSeq` waits for it.
   */
  settled?: (m: SceneMirror) => boolean;
  /** Poll step (ms) and clock, injectable for tests. */
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

/**
 * `scene.get {layer: 'runtime', afterSeq?, waitMs?}` (R703, S1; 0021 B "reads accept afterSeq"):
 * waits until the mirror applied `afterSeq` (the same rule as `capture`), then reads. `stale`
 * rejects at once (`invalid`, reason `staleSeq`); no revision within `waitMs` -> `timeout`.
 */
export function sceneGetRuntimeAfter(
  d: SceneGetWaitDeps,
  params: unknown,
): Promise<SceneGetResult> {
  return sceneGetAfter(d, params, 'runtime');
}

/** `scene.get {layer: 'live', afterSeq?, waitMs?}`: the same wait as the runtime layer (SA08). */
export function sceneGetLiveAfter(d: SceneGetWaitDeps, params: unknown): Promise<SceneGetResult> {
  return sceneGetAfter(d, params, 'live');
}

async function sceneGetAfter(
  d: SceneGetWaitDeps,
  params: unknown,
  layer: 'runtime' | 'live',
): Promise<SceneGetResult> {
  const read = () =>
    layer === 'live'
      ? sceneGetLive(d.mirror(), d.playing(), d.effective ?? ((m) => m.scene))
      : sceneGetRuntime(d.mirror(), d.playing());
  const p = (params ?? {}) as { afterSeq?: unknown; waitMs?: unknown };
  const after = typeof p.afterSeq === 'number' ? p.afterSeq : undefined;
  if (after === undefined) return read();
  const waitMs = typeof p.waitMs === 'number' && p.waitMs > 0 ? p.waitMs : 8_000;
  const sleep = d.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = d.now ?? Date.now;
  const end = now() + waitMs;
  for (;;) {
    const seen = appliedSceneSeq(d.mirror());
    const st = afterSeqState(after, seen);
    if (st === 'stale') throw staleSeqError(after, seen);
    if (st === 'ready' && (layer !== 'live' || !d.settled || d.settled(d.mirror()!))) return read();
    if (now() >= end)
      throw createApiError(
        'timeout',
        `the output did not apply scene revision ${after} within ${waitMs} ms (applied: ${seen ?? 'none'})`,
        { afterSeq: after, appliedSeq: seen },
      );
    await sleep(d.pollMs ?? 20);
  }
}

/** The scene revision the mirror applied last (null: no editor snapshot yet). */
export const appliedSceneSeq = (mirror: SceneMirror | null): number | null => mirror?.seq ?? null;
