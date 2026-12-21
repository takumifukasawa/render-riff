/**
 * CL2 (decision 0035 §4 / §5): the clip commands, the pure operations of clip-edit.ts as commands
 * (palette, `commands.run`, the keys in commands/keymap.ts). Registered by `timelineEditCommands`
 * (commands.ts); plain data + functions.
 *
 * - `timeline.splitClip` (Mod+Shift+D), `timeline.duplicateClip` (Mod+D), `timeline.trimClipStart` /
 *   `trimClipEnd` (Alt+[ / Alt+]): act on a clip. The editor: the panel's selected clip, else the
 *   clip under the playhead on the picked track. API: `{track, clip}`, or `{track}` (the clip under
 *   the tick).
 * - `timeline.addClip`: a clip in the gap at the tick on the track (the picked track in the editor).
 * - `timeline.copyClip` (Mod+C) / `timeline.pasteClip` (Mod+V): the clipboard is plain data local to
 *   the registry (the panel), never the system clipboard. Paste: on the track, at the tick.
 *
 * Args (all optional in the editor, which reads the panel): `{track?, clip?, tick?, name?}`. `tick`
 * is absolute and used as given; without it the playhead snapped to the display frame. The API needs
 * `track` (and `tick`) when no panel is registered; `name` picks the file (default: the panel's).
 *
 * Answer: `{ok: true, clipId, track, file}` (the new clip for split / add / duplicate / paste, the
 * clip itself for trims / copy), or `{ok: false, reason, message}` for a refusal (clip-edit.ts
 * reason codes, plus `no-clip` / `no-track` when nothing is selected and `empty-clipboard`); the
 * message is also shown in the panel's problem slot. Every applied operation is one undo step.
 */
import { createApiError } from '../../../shared/api/protocol';
import type { Command, CommandSource } from '../commands/registry';
import { ticksPerFrame, type TimelineAsset } from '@render-riff/timeline';
import {
  addClipInGap,
  copyClip,
  duplicateClip,
  pasteClip,
  splitClip,
  trimClipEnd,
  trimClipStart,
  type ClipClipboard,
  type ClipEditResult,
} from './clip-edit';
import type { ClipPanelContext, TimelinePanelHandle } from './commands-panel';
import { editTimelineDoc, timelineDoc, type TimelineDocs } from './docs';
import { findClipTrack, type ClipRef, type GestureClip } from './gesture-refs';
import { snapTargetFor } from './time-unit';
import { snapEditTick } from './view-model-time';

/** The panel-local clipboard (plain JSON). */
export type ClipClipboardStore = {
  get(): ClipClipboard | null;
  set(c: ClipClipboard): void;
  clear(): void;
};

export function createClipClipboardStore(): ClipClipboardStore {
  let held: ClipClipboard | null = null;
  return { get: () => held, set: (c) => void (held = c), clear: () => void (held = null) };
}

/** The editor window's clipboard: the commands and the panel's gap menu (Paste) share it. */
export const editorClipClipboard: ClipClipboardStore = createClipClipboardStore();

export type ClipCommandDeps = {
  docs(): TimelineDocs | null;
  panel(): TimelinePanelHandle | null;
  /** The timeline keys act (focus in the panel). */
  focused(): boolean;
  clipboard: ClipClipboardStore;
  /** KC2: a copy succeeded (the other kinds' clipboards are cleared: one "last copied kind"). */
  onCopy?(): void;
};

export type ClipAnswer =
  | { ok: true; clipId: string; track: string; file: string }
  | { ok: false; reason: string; message: string };

type ClipKind = 'split' | 'add' | 'duplicate' | 'copy' | 'paste' | 'trimStart' | 'trimEnd';

/** Shown after a split whose cut fell inside an `ease` segment (0035 amendment). */
export const RESHAPED_EASE = 'The eased segment at the cut was re-shaped';
const FOCUS_REASON = 'Focus the Timeline panel';
const READ_ONLY = 'This timeline is read-only here (its document is not loaded for editing)';

const CLIP_ARGS = {
  schema: {
    type: 'object',
    properties: {
      track: {
        type: 'string',
        minLength: 1,
        description: 'The track (default: the selected clip, else the picked track row).',
      },
      clip: {
        type: 'string',
        minLength: 1,
        description:
          'The clip (default: the selected clip, else the clip under the tick on the track).',
      },
      tick: {
        type: 'number',
        minimum: 0,
        description:
          'Absolute tick, used as given (default: the playhead, snapped to the display frame).',
      },
      name: {
        type: 'string',
        minLength: 1,
        description: 'The timeline file (default: the one the panel shows).',
      },
    },
    additionalProperties: false,
  },
  optional: true,
} as const;

export type ClipArgs = { track?: string; clip?: string; tick?: number; name?: string };

const SPECS: Record<
  ClipKind,
  { id: string; title: string; label: string; needsClip: boolean; selects: boolean }
> = {
  split: {
    id: 'timeline.splitClip',
    title: 'Timeline: Split the clip at the playhead',
    label: 'Split clip',
    needsClip: true,
    selects: true,
  },
  add: {
    id: 'timeline.addClip',
    title: 'Timeline: Add a clip in the gap at the playhead',
    label: 'Add clip',
    needsClip: false,
    selects: true,
  },
  duplicate: {
    id: 'timeline.duplicateClip',
    title: 'Timeline: Duplicate the clip after itself',
    label: 'Duplicate clip',
    needsClip: true,
    selects: true,
  },
  copy: {
    id: 'timeline.copyClip',
    title: 'Timeline: Copy the clip',
    label: 'Copy clip',
    needsClip: true,
    selects: false,
  },
  paste: {
    id: 'timeline.pasteClip',
    title: 'Timeline: Paste the copied clip at the playhead',
    label: 'Paste clip',
    needsClip: false,
    selects: true,
  },
  trimStart: {
    id: 'timeline.trimClipStart',
    title: "Timeline: Trim the clip's start to the playhead",
    label: 'Trim clip start',
    needsClip: true,
    selects: false,
  },
  trimEnd: {
    id: 'timeline.trimClipEnd',
    title: "Timeline: Trim the clip's end to the playhead",
    label: 'Trim clip end',
    needsClip: true,
    selects: false,
  },
};

const contains = (c: GestureClip, tick: number) => tick >= c.start && tick < c.start + c.duration;

/** The clip an operation acts on, or null (nothing selected / nothing under the tick / unknown id). */
export function targetClip(
  asset: TimelineAsset,
  a: ClipArgs,
  ctx: ClipPanelContext | undefined,
  tick: number,
): ClipRef | null {
  if (a.track !== undefined && a.clip !== undefined) return { trackId: a.track, clipId: a.clip };
  if (a.clip !== undefined) {
    // `clip` alone: ids are unique per file, so the track is found by searching (M2)
    for (const t of asset.tracks) {
      const clips = (t as { clips?: GestureClip[] }).clips;
      if (clips?.some((c) => c.id === a.clip)) return { trackId: t.id, clipId: a.clip };
    }
    return null;
  }
  if (a.track === undefined) {
    const sel = ctx?.selectedClips() ?? [];
    const under = sel.find((r) => {
      const t = findClipTrack(asset, r.trackId);
      const c = (t?.clips as GestureClip[] | undefined)?.find((x) => x.id === r.clipId);
      return c !== undefined && contains(c, tick);
    });
    const ref = under ?? sel[0];
    if (ref) return ref;
  }
  const trackId = a.track ?? ctx?.trackId() ?? null;
  const track = trackId === null ? undefined : findClipTrack(asset, trackId);
  const clip = (track?.clips as GestureClip[] | undefined)?.find((c) => contains(c, tick));
  return track && clip ? { trackId: track.id, clipId: clip.id } : null;
}

/** What the user picked last in the panel (a track row or a clip). */
export type LastPick = 'row' | 'clip';

/**
 * The picked row as the clip commands see it: the most recent pick wins, so a clip picked after
 * the row hides the row (its track is the target through the selection).
 */
export function pickedRowTrack(
  row: string | null,
  clipsSelected: boolean,
  last: LastPick,
): string | null {
  return clipsSelected && last === 'clip' ? null : row;
}

/**
 * The track an add / paste goes to: `track`, else the picked row (`ctx.trackId()`: null once a clip was
 * picked after the row, see `pickedRowTrack`), else the selected clip's, else (paste only) the track
 * the clipboard clip came from, if it is still in the timeline (CP1).
 */
function targetTrack(
  a: ClipArgs,
  ctx: ClipPanelContext | undefined,
  asset: TimelineAsset,
  board: ClipClipboard | null,
): string | null {
  const source = board && findClipTrack(asset, board.trackId) ? board.trackId : null;
  return a.track ?? ctx?.trackId() ?? ctx?.selectedClips()[0]?.trackId ?? source;
}

export function applyError(
  id: string,
  file: string,
  e: ReturnType<typeof editTimelineDoc> & { ok: false },
) {
  const m = e.error;
  if (m.reason === 'busy')
    return createApiError('busy', `${id}: timeline "${file}": ${m.message}`, { reason: m.message });
  return createApiError(
    'invalid',
    m.reason === 'op'
      ? `${id}: op ${m.opIndex} does not apply: ${m.message}`
      : `${id}: the timeline would not be valid: ${m.problems
          .slice(0, 3)
          .map((x) => `${x.path}: ${x.message}`)
          .join('; ')}`,
    { path: ['args'] },
  );
}

/** Run one clip command; throws an ApiError for a bad call, answers a refusal as data. */
export function execClipCommand(deps: ClipCommandDeps, kind: ClipKind, args: unknown): ClipAnswer {
  const spec = SPECS[kind];
  const a = (args ?? {}) as ClipArgs;
  const panel = deps.panel();
  // The panel's selection / playhead / hints belong to the panel's timeline only (M2).
  const ctx = a.name === undefined || a.name === panel?.timeline() ? panel?.clips : undefined;
  const docs = deps.docs();
  if (!docs) throw createApiError('noEditor', 'the scene is not loaded yet; nothing was edited');
  const file = a.name ?? panel?.timeline() ?? null;
  if (!file)
    throw createApiError(
      'disabled',
      `${spec.id}: no Timeline panel shows a timeline: pass {name}`,
      { reason: 'noTarget' },
    );
  const asset = timelineDoc(docs, file);
  if (!asset)
    throw createApiError('invalid', `${spec.id}: no timeline "${file}"`, {
      path: ['args', 'name'],
    });
  if (ctx && !ctx.editable())
    throw createApiError('disabled', READ_ONLY, { reason: 'panelUnavailable' });
  const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate) ?? 1;
  let tick: number;
  if (a.tick !== undefined) tick = a.tick;
  else if (ctx) tick = snapEditTick(ctx.playhead(), snapTargetFor(asset, tpf));
  else
    throw createApiError(
      'invalid',
      `${spec.id}: tick is required without a Timeline panel for this timeline`,
      {
        path: ['args', 'tick'],
      },
    );

  const refuse = (reason: string, message: string): ClipAnswer => {
    ctx?.hint(message);
    return { ok: false, reason, message };
  };
  const done = (ref: ClipRef): ClipAnswer => ({
    ok: true,
    clipId: ref.clipId,
    track: ref.trackId,
    file,
  });
  const fromEdit = (r: ClipEditResult): ClipAnswer => {
    if (!r.ok) return refuse(r.reason, r.message);
    if (r.ops.length > 0) {
      const e = editTimelineDoc(docs, file, r.ops, spec.label);
      if (!e.ok) {
        // a drag / Record drag in progress: a refusal (data + panel hint), not a thrown error
        if (e.error.reason === 'busy') return refuse('busy', e.error.message);
        throw applyError(spec.id, file, e);
      }
    }
    if (spec.selects) ctx?.select(r.clip);
    if (r.reshapedEase) ctx?.hint(RESHAPED_EASE);
    return done(r.clip);
  };

  if (spec.needsClip) {
    if (!ctx && a.clip === undefined && a.track === undefined)
      return refuse('no-clip', 'pass {clip} (or {track} and a tick on a clip of it)');
    const ref = targetClip(asset, a, ctx, tick);
    if (!ref)
      return refuse(
        'no-clip',
        ctx
          ? 'select a clip, or put the playhead on a clip of the selected track'
          : 'no such clip (or no clip of {track} at the tick)',
      );
    switch (kind) {
      case 'copy': {
        const r = copyClip(asset, ref);
        if (!r.ok) return refuse(r.reason, r.message);
        deps.clipboard.set(r.clipboard);
        deps.onCopy?.();
        return done(ref);
      }
      case 'split':
        return fromEdit(splitClip(asset, tpf, ref, tick));
      case 'duplicate':
        return fromEdit(duplicateClip(asset, ref));
      case 'trimStart':
      case 'trimEnd': {
        return fromEdit(
          (kind === 'trimStart' ? trimClipStart : trimClipEnd)(asset, tpf, ref, tick),
        );
      }
    }
  }
  const board = deps.clipboard.get();
  const trackId = targetTrack(a, ctx, asset, kind === 'paste' ? board : null);
  if (trackId === null)
    return refuse(
      'no-track',
      ctx
        ? `click a track row (the name on the left), then ${kind === 'paste' ? 'paste' : 'add'}`
        : 'pass {track}',
    );
  if (kind === 'add') return fromEdit(addClipInGap(asset, tpf, trackId, tick));
  if (!board) return refuse('empty-clipboard', 'nothing copied: copy a clip first');
  return fromEdit(pasteClip(asset, trackId, board, tick));
}

/** The clip commands over `deps`. */
export function clipCommands(deps: ClipCommandDeps): Command[] {
  const enabled = (_a?: unknown, source?: CommandSource) =>
    source === 'api' || (deps.focused() && deps.panel()?.clips !== undefined);
  return (Object.keys(SPECS) as ClipKind[]).map(
    (kind) =>
      ({
        id: SPECS[kind].id,
        title: SPECS[kind].title,
        run: (args?: unknown) => execClipCommand(deps, kind, args),
        enabled,
        disabledReason: FOCUS_REASON,
        args: CLIP_ARGS,
      }) satisfies Command,
  );
}
