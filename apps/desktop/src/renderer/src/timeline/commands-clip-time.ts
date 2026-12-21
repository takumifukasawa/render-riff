/**
 * LS3 (f2-w2 draft, slice LS): the clip speed / loop commands (palette, `commands.run`, MCP).
 * Registered by `timelineEditCommands` (commands.ts); plain data + functions.
 *
 * - `timeline.setClipSpeed {track?, clip?, speed, name?}`: speed 0.01..100, at most 3 decimals (1
 *   removes the field). The content stays and the clip length follows (`duration·old / new`,
 *   Q-LS7 a); refused as `overlap` when the longer clip would reach the next clip.
 * - `timeline.setClipLoop {track?, clip?, ticks?, name?}`: the loop length in clip-local ticks
 *   (`null` turns the loop off; absent: the last key tick, at least one frame, Q-LS5 a). The clip
 *   length stays; the loop fills it.
 *
 * The clip: `{track, clip}`, `{clip}` alone (ids are unique in a file), else the panel's selected
 * clip. Curve clips only (`not-curve-clip` for activation clips, Q-LS6 a). Answer `{ok: true, file,
 * track, clipId, speed, loop: ticks | null, duration}` or `{ok: false, reason, message}` (also shown
 * in the panel's problem slot). Every applied change is one undo step.
 */
import { createApiError } from '../../../shared/api/protocol';
import type { Command, CommandSource } from '../commands/registry';
import { ticksPerFrame } from '@render-riff/timeline';
import { applyError, targetClip } from './clip-commands';
import { setClipLoop, setClipSpeed, type ClipEditResult } from './clip-edit';
import type { TimelinePanelHandle } from './commands-panel';
import { editTimelineDoc, timelineDoc, type TimelineDocs } from './docs';
import { findClip } from './gesture-refs';

export type ClipTimeCommandDeps = {
  docs(): TimelineDocs | null;
  panel(): TimelinePanelHandle | null;
  /** The timeline keys act (focus in the panel). */
  focused(): boolean;
};

export type ClipTimeAnswer =
  | {
      ok: true;
      file: string;
      track: string;
      clipId: string;
      speed: number;
      loop: number | null;
      duration: number;
    }
  | { ok: false; reason: string; message: string };

type Kind = 'speed' | 'loop';

const CLIP_PROPS = {
  track: { type: 'string', minLength: 1, description: 'The track (default: the selected clip).' },
  clip: {
    type: 'string',
    minLength: 1,
    description:
      'The clip id (default: the selected clip; unique in the file, so track is optional).',
  },
  name: {
    type: 'string',
    minLength: 1,
    description: 'The timeline file (default: the one the Timeline panel shows).',
  },
} as const;

const SPECS: Record<Kind, { id: string; title: string; label: string; args: Command['args'] }> = {
  speed: {
    id: 'timeline.setClipSpeed',
    title: "Timeline: Set the clip's speed (the length follows the content)",
    label: 'Clip speed',
    args: {
      schema: {
        type: 'object',
        required: ['speed'],
        properties: {
          ...CLIP_PROPS,
          speed: {
            type: 'number',
            minimum: 0.01,
            maximum: 100,
            description:
              'Playback speed of the clip content, 0.01..100 with at most 3 decimals (1 = normal). The clip length becomes duration * old / new; refused (overlap) when it would reach the next clip.',
          },
        },
        additionalProperties: false,
      },
    },
  },
  loop: {
    id: 'timeline.setClipLoop',
    title: "Timeline: Set the clip's loop length (null: no loop)",
    label: 'Clip loop',
    args: {
      schema: {
        type: 'object',
        properties: {
          ...CLIP_PROPS,
          ticks: {
            type: ['integer', 'null'],
            minimum: 1,
            description:
              'Loop length in clip-local ticks (> 0); null turns the loop off; absent: the last key tick (at least one frame). The clip length stays: the loop fills it.',
          },
        },
        additionalProperties: false,
      },
      optional: true,
    },
  },
};

type Args = { track?: string; clip?: string; name?: string; speed?: number; ticks?: number | null };

/** Run one speed / loop command; throws an ApiError for a bad call, answers a refusal as data. */
export function execClipTimeCommand(
  deps: ClipTimeCommandDeps,
  kind: Kind,
  args: unknown,
): ClipTimeAnswer {
  const spec = SPECS[kind];
  const a = (args ?? {}) as Args;
  const panel = deps.panel();
  const ctx = a.name === undefined || a.name === panel?.timeline() ? panel?.clips : undefined;
  const docs = deps.docs();
  if (!docs) throw createApiError('noEditor', 'the scene is not loaded yet; nothing was edited');
  const file = a.name ?? panel?.timeline() ?? null;
  if (!file)
    throw createApiError(
      'disabled',
      `${spec.id}: no Timeline panel shows a timeline: pass {name}`,
      {
        reason: 'noTarget',
      },
    );
  const asset = timelineDoc(docs, file);
  if (!asset)
    throw createApiError('invalid', `${spec.id}: no timeline "${file}"`, {
      path: ['args', 'name'],
    });
  if (ctx && !ctx.editable())
    throw createApiError(
      'disabled',
      'This timeline is read-only here (its document is not loaded for editing)',
      { reason: 'panelUnavailable' },
    );
  const refuse = (reason: string, message: string): ClipTimeAnswer => {
    ctx?.hint(message);
    return { ok: false, reason, message };
  };
  const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate) ?? 1;
  const ref = !ctx && a.clip === undefined ? null : targetClip(asset, a, ctx, ctx?.playhead() ?? 0);
  if (!ref) return refuse('no-clip', ctx ? 'select a clip first' : 'pass {clip} (and {track})');
  const r: ClipEditResult =
    kind === 'speed'
      ? setClipSpeed(asset, tpf, ref, a.speed as number)
      : setClipLoop(asset, tpf, ref, a.ticks);
  if (!r.ok) return refuse(r.reason, r.message);
  if (r.ops.length > 0) {
    const e = editTimelineDoc(docs, file, r.ops, spec.label);
    if (!e.ok) {
      if (e.error.reason === 'busy') return refuse('busy', e.error.message);
      throw applyError(spec.id, file, e);
    }
  }
  const clip = findClip(timelineDoc(docs, file)!, r.clip)!.clip;
  return {
    ok: true,
    file,
    track: r.clip.trackId,
    clipId: r.clip.clipId,
    speed: clip.speed ?? 1,
    loop: clip.loop?.ticks ?? null,
    duration: clip.duration,
  };
}

/** The clip speed / loop commands over `deps`. */
export function clipTimeCommands(deps: ClipTimeCommandDeps): Command[] {
  const enabled = (_a?: unknown, source?: CommandSource) =>
    source === 'api' || (deps.focused() && deps.panel()?.clips !== undefined);
  return (Object.keys(SPECS) as Kind[]).map(
    (kind) =>
      ({
        id: SPECS[kind].id,
        title: SPECS[kind].title,
        run: (args?: unknown) => execClipTimeCommand(deps, kind, args),
        enabled,
        disabledReason: 'Focus the Timeline panel',
        args: SPECS[kind].args,
      }) satisfies Command,
  );
}
