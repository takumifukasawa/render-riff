/**
 * KC2 (plan f2-timeline.md "Slice KC"): key copy / paste / duplicate as commands (palette,
 * `commands.run`, the keys in commands/keymap.ts). Registered by `timelineEditCommands`
 * (commands.ts); plain data + functions; the pure operations are key-clipboard.ts's, each applied
 * as ONE undo step.
 *
 * - `timeline.copyKeys` (Mod+C) {name?, track?, keys?: [{clip, curve, tick}]}: the selected keys
 *   (the editor) or the listed keys of `track` (`tick` is clip-relative, `curve` a curve id as
 *   timeline.get shows it). Keys of one track only.
 * - `timeline.pasteKeys` (Mod+V) {name?, track?, tick?}: the earliest key lands on `tick` (default:
 *   the playhead at the edit snap) in the clip under it on the track (default: the picked row, the
 *   selected clip's track, the copied keys' track).
 * - `timeline.duplicateKeys` (Mod+D) {name?, track?, keys?}: copies and pastes in one step, one
 *   display frame after the latest key; the clipboard is untouched.
 *
 * The clipboard is local to the registry (never the system clipboard). Copying keys, clips or
 * markers clears the other two stores: Mod+V pastes the last copied kind only.
 *
 * Answers: `{ok: true, file, track, clip?, keys: [{clip, curve, tick}]}` / `{ok: false, reason,
 * message}` (a refusal, also shown in the panel). Playing is allowed; a busy drag refuses.
 */
import { createApiError } from '../../../shared/api/protocol';
import type { Command, CommandSource } from '../commands/registry';
import { ticksPerFrame, type DocOp } from '@render-riff/timeline';
import type { KeyPanelContext, TimelinePanelHandle } from './commands-panel';
import { editTimelineDoc, timelineDoc, type TimelineDocs } from './docs';
import { findClipTrack, resolveKeyRef, type KeyRef } from './gesture-refs';
import {
  copyKeys,
  duplicateKeysOps,
  pasteKeysOps,
  type KeyClipboard,
  type KeyPasteResult,
} from './key-clipboard';
import { isMarkerRef } from './marker-edit';
import { snapTargetFor } from './time-unit';
import { snapEditTick } from './view-model-time';

export type KeyClipboardStore = {
  get(): KeyClipboard | null;
  set(c: KeyClipboard): void;
  clear(): void;
};

export function createKeyClipboardStore(): KeyClipboardStore {
  let held: KeyClipboard | null = null;
  return { get: () => held, set: (c) => void (held = c), clear: () => void (held = null) };
}

/** The editor window's key clipboard. */
export const editorKeyClipboard: KeyClipboardStore = createKeyClipboardStore();

export type KeyClipCommandDeps = {
  docs(): TimelineDocs | null;
  panel(): TimelinePanelHandle | null;
  focused(): boolean;
  clipboard: KeyClipboardStore;
  /** A copy succeeded: clear the clip / marker clipboards (one "last copied kind"). */
  onCopy?(): void;
};

export type KeyClipAnswer =
  | {
      ok: true;
      file: string;
      track: string;
      clip?: string;
      keys: { clip: string; curve: string; tick: number }[];
    }
  | { ok: false; reason: string; message: string };

export type KeyClipKind = 'copy' | 'paste' | 'duplicate';

const FOCUS_REASON = 'Focus the Timeline panel';
const READ_ONLY = 'This timeline is read-only here (its document is not loaded for editing)';
const NO_KEYS = 'Select keys first';

type Args = {
  name?: string;
  track?: string;
  tick?: number;
  keys?: { clip: string; curve: string; tick: number }[];
};

const NAME_PROP = {
  type: 'string',
  minLength: 1,
  description: 'The timeline file (default: the one the panel shows).',
} as const;
const TRACK_PROP = {
  type: 'string',
  minLength: 1,
  description:
    "The track (copy / duplicate: the track of {keys}; paste: the target, default the picked row, the selected clip's track, else the copied keys' track).",
} as const;
const KEYS_PROP = {
  type: 'array',
  description:
    'Keys of {track} to act on (default: the selected keys): {clip, curve (curve id as timeline.get shows it), tick (relative to the clip start; for a clip with speed or loop the clip-local tick u, not a timeline tick)}.',
  items: {
    type: 'object',
    properties: {
      clip: { type: 'string', minLength: 1 },
      curve: { type: 'string', minLength: 1 },
      tick: { type: 'number' },
    },
    required: ['clip', 'curve', 'tick'],
    additionalProperties: false,
  },
} as const;

const args = (properties: Record<string, unknown>) =>
  ({
    schema: { type: 'object', properties, additionalProperties: false },
    optional: true,
  }) as const;

const SPECS: Record<KeyClipKind, { id: string; title: string; args: ReturnType<typeof args> }> = {
  copy: {
    id: 'timeline.copyKeys',
    title: 'Timeline: Copy the selected keys',
    args: args({ track: TRACK_PROP, keys: KEYS_PROP, name: NAME_PROP }),
  },
  paste: {
    id: 'timeline.pasteKeys',
    title: 'Timeline: Paste keys at the playhead',
    args: args({
      track: TRACK_PROP,
      tick: {
        type: 'number',
        description:
          'Absolute tick of the earliest key, an integer >= 0, used as given (default: the playhead at the edit snap). Otherwise refused with invalid-tick.',
      },
      name: NAME_PROP,
    }),
  },
  duplicate: {
    id: 'timeline.duplicateKeys',
    title: 'Timeline: Duplicate the selected keys after the last one',
    args: args({ track: TRACK_PROP, keys: KEYS_PROP, name: NAME_PROP }),
  },
};

function applyError(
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

const keyAnswer = (refs: readonly KeyRef[]) =>
  refs.map((r) => ({ clip: r.clipId, curve: r.curve, tick: r.tick }));

/** Run one key command; throws an ApiError for a bad call, answers a refusal as data. */
export function execKeyClipCommand(
  deps: KeyClipCommandDeps,
  kind: KeyClipKind,
  raw: unknown,
): KeyClipAnswer {
  const a = (raw ?? {}) as Args;
  const id = SPECS[kind].id;
  const panel = deps.panel();
  const ctx: KeyPanelContext | undefined =
    a.name === undefined || a.name === panel?.timeline() ? panel?.keys : undefined;
  const docs = deps.docs();
  if (!docs) throw createApiError('noEditor', 'the scene is not loaded yet; nothing was edited');
  const file = a.name ?? panel?.timeline() ?? null;
  if (!file)
    throw createApiError('disabled', `${id}: no Timeline panel shows a timeline: pass {name}`, {
      reason: 'noTarget',
    });
  const asset = timelineDoc(docs, file);
  if (!asset)
    throw createApiError('invalid', `${id}: no timeline "${file}"`, { path: ['args', 'name'] });
  if (ctx && !ctx.editable())
    throw createApiError('disabled', READ_ONLY, { reason: 'panelUnavailable' });

  const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate) ?? 1;
  const refuse = (reason: string, message: string): KeyClipAnswer => {
    ctx?.hint(message);
    return { ok: false, reason, message };
  };
  const apply = (ops: DocOp[], label: string): KeyClipAnswer | null => {
    if (ops.length === 0) return null;
    const e = editTimelineDoc(docs, file, ops, label);
    if (e.ok) return null;
    // a drag / Record drag in progress is a refusal (data + panel hint), not a thrown error
    if (e.error.reason === 'busy') return refuse('busy', e.error.message);
    throw applyError(id, file, e);
  };
  const refsOf = (): { refs: readonly KeyRef[] } | { answer: KeyClipAnswer } => {
    if (a.keys !== undefined) {
      const trackId = a.track;
      if (trackId === undefined)
        return {
          answer: refuse('no-track', 'pass {track} (the track of the listed keys) with {keys}'),
        };
      return {
        refs: a.keys.map((k) => ({ trackId, clipId: k.clip, curve: k.curve, tick: k.tick })),
      };
    }
    const sel = (ctx?.selected() ?? []).filter((r) => !isMarkerRef(r));
    return sel.length > 0
      ? { refs: sel }
      : { answer: refuse('empty-clipboard', ctx ? NO_KEYS : 'pass {track, keys}') };
  };
  const placed = (r: KeyPasteResult, label: string): KeyClipAnswer => {
    if (!r.ok) return refuse(r.reason, r.message);
    const busy = apply(r.ops, label);
    if (busy) return busy;
    ctx?.select(r.keys);
    return { ok: true, file, track: r.clip.trackId, clip: r.clip.clipId, keys: keyAnswer(r.keys) };
  };

  switch (kind) {
    case 'copy': {
      const got = refsOf();
      if ('answer' in got) return got.answer;
      const refs = got.refs;
      const r = copyKeys(asset, refs);
      if (!r.ok) return refuse(r.reason, r.message);
      deps.clipboard.set(r.clipboard);
      deps.onCopy?.();
      return {
        ok: true,
        file,
        track: r.clipboard.source.trackId,
        keys: keyAnswer(r.refs),
      };
    }
    case 'paste': {
      const board = deps.clipboard.get();
      if (!board) return refuse('empty-clipboard', 'Nothing copied: copy keys first');
      const source = findClipTrack(asset, board.source.trackId) ? board.source.trackId : null;
      const track = a.track ?? ctx?.trackId() ?? source;
      if (track === null)
        return refuse(
          'no-track',
          ctx ? 'Click a track row (the name on the left), then paste' : 'pass {track}',
        );
      if (a.tick !== undefined && !(Number.isInteger(a.tick) && a.tick >= 0))
        return refuse('invalid-tick', `tick must be an integer >= 0 (got ${String(a.tick)})`);
      const tick =
        a.tick !== undefined
          ? a.tick
          : ctx
            ? snapEditTick(ctx.playhead(), snapTargetFor(asset, tpf))
            : null;
      if (tick === null)
        throw createApiError('invalid', `${id}: tick is required without a Timeline panel`, {
          path: ['args', 'tick'],
        });
      return placed(pasteKeysOps(asset, board, track, tick, tpf), 'Paste keys');
    }
    case 'duplicate': {
      const got = refsOf();
      if ('answer' in got) return got.answer;
      return placed(duplicateKeysOps(asset, got.refs, tpf), 'Duplicate keys');
    }
  }
}

/** The key copy / paste / duplicate commands over `deps`. */
export function keyClipCommands(deps: KeyClipCommandDeps): Command[] {
  const ctx = () => deps.panel()?.keys;
  const focused = () => deps.focused() && ctx() !== undefined;
  // Mod+C / Mod+V / Mod+D are shared with the clip commands (always enabled while focused): these
  // rows come first and are enabled only with something to act on, else the next row runs
  const hasKeys = () => {
    const docs = deps.docs();
    const file = deps.panel()?.timeline();
    const asset = docs && file ? timelineDoc(docs, file) : null;
    return (
      !!asset &&
      ctx()!
        .selected()
        .some((r) => !isMarkerRef(r) && resolveKeyRef(asset, r) !== undefined)
    );
  };
  const enabled: Record<KeyClipKind, (a?: unknown, s?: CommandSource) => boolean> = {
    copy: (_a, s) => s === 'api' || (focused() && hasKeys()),
    paste: (_a, s) => s === 'api' || (focused() && deps.clipboard.get() !== null),
    duplicate: (_a, s) => s === 'api' || (focused() && hasKeys()),
  };
  return (Object.keys(SPECS) as KeyClipKind[]).map(
    (kind) =>
      ({
        id: SPECS[kind].id,
        title: SPECS[kind].title,
        run: (a?: unknown) => execKeyClipCommand(deps, kind, a),
        enabled: enabled[kind],
        disabledReason: FOCUS_REASON,
        args: SPECS[kind].args,
      }) satisfies Command,
  );
}
