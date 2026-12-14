/**
 * CE6 (decision 0033 D13): the pure part of `timeline.setTangentMode` / `timeline.setInterpolation`:
 * key refs (the panel's selection, or the API's `{track, clip, curve, tick}`) to file positions,
 * and the ops of an interpolation switch. Plain data + functions; the commands (commands.ts) apply
 * the ops as one undo step.
 */
import type { CurveKeyRef, DocOp, Interpolation, TimelineAsset } from '@render-riff/timeline';
import { keyRefId, resolveKeyRef, type KeyRef } from './gesture-refs';

/** The refs that name a key now, as file positions; the others (and repeats) are `skipped`. */
export type ResolvedKeys = { refs: CurveKeyRef[]; skipped: number };

/** Selection refs (`KeyRef`, tick clip-relative) to `CurveKeyRef`; unknown keys are counted. */
export function curveKeyRefs(asset: TimelineAsset, keys: readonly KeyRef[]): ResolvedKeys {
  const refs: CurveKeyRef[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const k of keys) {
    const id = keyRefId(k);
    if (seen.has(id)) continue;
    seen.add(id);
    const r = resolveKeyRef(asset, k);
    if (!r) skipped++;
    else
      refs.push({
        trackId: k.trackId,
        clipId: k.clipId,
        curveIndex: r.curveIndex,
        keyIndex: r.keyIndex,
      });
  }
  return { refs, skipped };
}

/**
 * The API's `keys` (`[{track, clip, curve, tick}]`, `curve` = the curve id of a selection ref,
 * `tick` clip-relative) to `KeyRef`. Throws a message naming the first malformed entry.
 */
export function apiKeyRefs(keys: unknown): KeyRef[] {
  if (!Array.isArray(keys) || keys.length === 0)
    throw new Error('keys must be a non-empty list of {track, clip, curve, tick}');
  return keys.map((k: unknown, i) => {
    const o = (typeof k === 'object' && k !== null ? k : {}) as Record<string, unknown>;
    const { track, clip, curve, tick } = o;
    if (
      typeof track !== 'string' ||
      typeof clip !== 'string' ||
      typeof curve !== 'string' ||
      typeof tick !== 'number' ||
      !Number.isFinite(tick)
    )
      throw new Error(
        `keys[${i}] must be {track: string, clip: string, curve: string, tick: number}`,
      );
    return { trackId: track, clipId: clip, curve, tick };
  });
}

export type InterpolationChoice = { interpolation: Interpolation; ease?: unknown };
export type InterpolationOpsResult = { ops: DocOp[]; skipped: number };

/**
 * Set `interpolation` (and `ease`, present exactly with `ease`) on each key, i.e. on the segment
 * the key starts (0028 §3). Keys already so produce no ops. Non-number keys allow `constant` only:
 * any other choice skips them (counted).
 */
export function interpolationOps(
  asset: TimelineAsset,
  refs: readonly CurveKeyRef[],
  choice: InterpolationChoice,
): InterpolationOpsResult {
  const ops: DocOp[] = [];
  let skipped = 0;
  for (const r of refs) {
    const track = asset.tracks.find((t) => t.id === r.trackId);
    if (!track || (track.kind !== 'property' && track.kind !== 'param')) {
      skipped++;
      continue;
    }
    const key = track.clips.find((c) => c.id === r.clipId)?.curves[r.curveIndex]?.keys[r.keyIndex];
    if (!key || (typeof key.value !== 'number' && choice.interpolation !== 'constant')) {
      skipped++;
      continue;
    }
    const base = [
      'tracks',
      r.trackId,
      'clips',
      r.clipId,
      'curves',
      r.curveIndex,
      'keys',
      r.keyIndex,
    ];
    if (key.interpolation !== choice.interpolation)
      ops.push({ op: 'set', path: [...base, 'interpolation'], value: choice.interpolation });
    if (choice.interpolation === 'ease') {
      if (JSON.stringify(key.ease) !== JSON.stringify(choice.ease))
        ops.push({ op: 'set', path: [...base, 'ease'], value: choice.ease });
    } else if ('ease' in key) ops.push({ op: 'remove', path: [...base, 'ease'] });
  }
  return { ops, skipped };
}
