/**
 * The params that change the live output like a command with the `output` effect (panic, Play
 * Standalone), and what the external API may not do with them (decision 0021 G, S1c). The one list
 * for `params.set`, `remote.preset`, `timeline.apply` and the commands that edit a timeline.
 *
 * Always decided on the declared / canonical id, so a second id (alias) does not get around it.
 * People (UI, MIDI, the phone, the Remote panel) keep every one of them. Plain data + functions.
 */
import { jsonEqual } from '@render-riff/timeline';
import { API_REFUSED_OUTPUT } from '../../../shared/api/methods-commands';
import { createApiError } from '../../../shared/api/protocol';

/** Declared ids. A new param of that kind goes here. */
const OUTPUT_PARAMS: ReadonlySet<string> = new Set(['panic.mode', 'play.standalone']);

export const isOutputParamId = (canonicalId: string): boolean => OUTPUT_PARAMS.has(canonicalId);

/** The same for a resolved param: by the id it is declared under, not the one asked for. */
export const isOutputParam = (r: { set: { readonly id: string }; param: string }): boolean =>
  isOutputParamId(`${r.set.id}.${r.param}`);

/** The refusal (`disabled`, as for an `output` command); `what` = who / what was refused. */
export const outputRefusal = (what: string, data: Record<string, unknown> = {}) =>
  createApiError('disabled', `${what}: ${API_REFUSED_OUTPUT}`, {
    reason: API_REFUSED_OUTPUT,
    ...data,
  });

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const CUSTOM = 'custom:';

/** The custom easings a track's keys and clip eases name. */
function customEasingsOf(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) for (const v of node) customEasingsOf(v, out);
  else if (isRecord(node))
    for (const [k, v] of Object.entries(node))
      if (k === 'ease' && typeof v === 'string' && v.startsWith(CUSTOM))
        out.add(v.slice(CUSTOM.length));
      else customEasingsOf(v, out);
}

/** What decides the values of the output params in `doc`: their tracks in order, with the custom easings they use. */
function outputTracks(doc: unknown, canonical: (id: string) => string): unknown[] {
  if (!isRecord(doc) || !Array.isArray(doc['tracks'])) return [];
  const easings = isRecord(doc['easings']) ? doc['easings'] : {};
  return doc['tracks'].flatMap((t: unknown) => {
    if (!isRecord(t) || t['kind'] !== 'param' || typeof t['param'] !== 'string') return [];
    if (!isOutputParamId(canonical(t['param']))) return [];
    const names = new Set<string>();
    customEasingsOf(t['clips'], names);
    return [{ track: t, easings: [...names].map((n) => easings[n] ?? null) }];
  });
}

/**
 * Does the edit `before` -> `after` of a timeline add, remove or change a track on an output param?
 * Reads the two documents, not the ops. The timeline's own length and time base do not count.
 */
export const outputTracksChanged = (
  before: unknown,
  after: unknown,
  canonical: (id: string) => string = (id) => id,
): boolean => !jsonEqual(outputTracks(before, canonical), outputTracks(after, canonical));
