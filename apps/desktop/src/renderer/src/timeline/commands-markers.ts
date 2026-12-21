/**
 * CA7 (decision 0037 §5, §8): the event track and marker commands (palette, `commands.run`, the
 * keys in commands/keymap.ts). Registered by `timelineEditCommands` (commands.ts); plain data +
 * functions; the edits are marker-edit.ts's, each applied as ONE undo step.
 *
 * - `timeline.addEventTrack` {binding?, name?}: the binding's event track (the editor: the picked
 *   entity row's binding). One per binding.
 * - `timeline.addMarker` {track?, tick?, event?, arg?, name?} (K on an event row): a marker on the
 *   track (the editor: the picked event row) at `tick` (default: the playhead at the edit snap: display frame, quarter beat in Beats mode). `event`
 *   defaults to the name last used on the track, else its last marker's, else the first declared.
 *   In the editor without `tick` / `event`: paused, the marker popover opens on it; playing, nothing
 *   opens and the focus stays in the panel (§5.4, U4), so K K K drops three markers.
 * - `timeline.editMarker` (Enter): open the popover on the one selected marker (editor only).
 * - `timeline.copyMarkers` (Mod+C) {track?, markers?, name?} / `timeline.pasteMarkers` (Mod+V)
 *   {track?, tick?, name?}: the clipboard is plain data local to the registry (never the system
 *   clipboard); paste keeps the spacing, the first marker at the tick (default: the playhead).
 *   They come before the clip commands on the same keys and are enabled only with markers to act on.
 *
 * Answers: `{ok: true, track, file, markers: [ids]}` / `{ok: false, reason, message}` (a refusal,
 * also shown in the panel). Markers never fire on seek or scrub (0037 §6.6).
 */
import { createApiError } from '../../../shared/api/protocol';
import type { Command, CommandSource } from '../commands/registry';
import {
  MAX_MARKER_ARG_BYTES,
  ticksPerFrame,
  utf8ByteLength,
  type DocOp,
} from '@render-riff/timeline';
import type { MarkerPanelContext, TimelinePanelHandle } from './commands-panel';
import { editTimelineDoc, timelineDoc, type TimelineDocs } from './docs';
import { addTrackFromChoice } from './edit-tracks';
import type { KeyRef } from './gesture-refs';
import {
  addMarkerOps,
  copyMarkers,
  eventTrackOf,
  isMarkerRef,
  markerRef,
  nextMarkerName,
  pasteMarkersOps,
  type MarkerClipboard,
} from './marker-edit';
import { EVENTS_CHOICE } from './track-menus';
import { snapTargetFor } from './time-unit';
import { snapEditTick } from './view-model-time';

export type MarkerClipboardStore = {
  get(): MarkerClipboard | null;
  set(c: MarkerClipboard): void;
  clear(): void;
};

export function createMarkerClipboardStore(): MarkerClipboardStore {
  let held: MarkerClipboard | null = null;
  return { get: () => held, set: (c) => void (held = c), clear: () => void (held = null) };
}

/** The editor window's marker clipboard. */
export const editorMarkerClipboard: MarkerClipboardStore = createMarkerClipboardStore();

export type MarkerCommandDeps = {
  docs(): TimelineDocs | null;
  panel(): TimelinePanelHandle | null;
  focused(): boolean;
  clipboard: MarkerClipboardStore;
  /** KC2: a copy succeeded (the other kinds' clipboards are cleared: one "last copied kind"). */
  onCopy?(): void;
};

export type MarkerAnswer =
  | { ok: true; track: string; file: string; markers: string[] }
  | { ok: false; reason: string; message: string };

const FOCUS_REASON = 'Focus the Timeline panel';
const READ_ONLY = 'This timeline is read-only here (its document is not loaded for editing)';
const NO_EVENT_ROW = 'Select an event row (+ on an entity row › Events adds one)';

const NAME_PROP = {
  type: 'string',
  minLength: 1,
  description: 'The timeline file (default: the one the panel shows).',
} as const;
const TRACK_PROP = {
  type: 'string',
  minLength: 1,
  description: 'The event track (default: the picked event row).',
} as const;
const TICK_PROP = {
  type: 'number',
  minimum: 0,
  description:
    'Absolute tick, used as given (default: the playhead snapped to the edit snap: the display frame, a quarter beat in Beats mode). A marker may sit after the duration: it is kept but never fires.',
} as const;

const args = (properties: Record<string, unknown>, check?: (a: unknown) => string | null) =>
  ({
    schema: { type: 'object', properties, additionalProperties: false },
    optional: true,
    ...(check ? { check } : {}),
  }) as const;

const argCheck = (a: unknown): string | null => {
  const o = (a ?? {}) as { arg?: unknown; event?: unknown };
  if (o.event !== undefined && (typeof o.event !== 'string' || o.event.trim() === ''))
    return 'event must be a non-empty name';
  if (o.arg === undefined) return null;
  const bytes = utf8ByteLength(JSON.stringify(o.arg) ?? '');
  return bytes > MAX_MARKER_ARG_BYTES
    ? `arg is ${bytes} bytes of JSON (at most ${MAX_MARKER_ARG_BYTES})`
    : null;
};

type Args = {
  binding?: string;
  track?: string;
  tick?: number;
  event?: string;
  arg?: unknown;
  markers?: string[];
  name?: string;
};

type Ctx = { file: string; ctx: MarkerPanelContext | undefined; docs: TimelineDocs };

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

/** The file and the panel context (the panel's only for its own file). */
function target(deps: MarkerCommandDeps, id: string, a: Args): Ctx {
  const panel = deps.panel();
  const ctx = a.name === undefined || a.name === panel?.timeline() ? panel?.markers : undefined;
  const docs = deps.docs();
  if (!docs) throw createApiError('noEditor', 'the scene is not loaded yet; nothing was edited');
  const file = a.name ?? panel?.timeline() ?? null;
  if (!file)
    throw createApiError('disabled', `${id}: no Timeline panel shows a timeline: pass {name}`, {
      reason: 'noTarget',
    });
  if (!timelineDoc(docs, file))
    throw createApiError('invalid', `${id}: no timeline "${file}"`, { path: ['args', 'name'] });
  if (ctx && !ctx.editable())
    throw createApiError('disabled', READ_ONLY, { reason: 'panelUnavailable' });
  return { file, ctx, docs };
}

export type MarkerKind = 'addEventTrack' | 'addMarker' | 'editMarker' | 'copy' | 'paste';

/** Run one marker command; throws an ApiError for a bad call, answers a refusal as data. */
export function execMarkerCommand(
  deps: MarkerCommandDeps,
  kind: MarkerKind,
  raw: unknown,
  source?: CommandSource,
): MarkerAnswer {
  const a = (raw ?? {}) as Args;
  const id = SPECS[kind].id;
  const { file, ctx, docs } = target(deps, id, a);
  const asset = timelineDoc(docs, file)!;
  const tpf = ticksPerFrame(asset.tickResolution, asset.displayRate) ?? 1;
  const refuse = (reason: string, message: string): MarkerAnswer => {
    ctx?.hint(message);
    return { ok: false, reason, message };
  };
  /** null when applied; a busy drag / Record drag answers a refusal (data + hint), not an error. */
  const apply = (ops: DocOp[], label: string): MarkerAnswer | null => {
    if (ops.length === 0) return null;
    const e = editTimelineDoc(docs, file, ops, label);
    if (e.ok) return null;
    if (e.error.reason === 'busy') return refuse('busy', e.error.message);
    throw applyError(id, file, e);
  };
  const tickOf = (): number | null =>
    a.tick !== undefined
      ? a.tick
      : ctx
        ? snapEditTick(ctx.playhead(), snapTargetFor(asset, tpf))
        : null;
  const done = (track: string, refs: readonly KeyRef[]): MarkerAnswer => ({
    ok: true,
    track,
    file,
    markers: refs.map((r) => r.clipId),
  });

  switch (kind) {
    case 'addEventTrack': {
      const binding = a.binding ?? ctx?.binding() ?? null;
      if (binding === null)
        return refuse('no-binding', ctx ? 'Select an entity row' : 'pass {binding}');
      const r = addTrackFromChoice(asset, EVENTS_CHOICE, {
        binding,
        entity: null,
        playheadTick: 0,
        tpf,
      });
      if ('problem' in r) return refuse('taken', r.problem);
      const busy = apply(r.ops, 'Add event track');
      if (busy) return busy;
      return done(r.trackId, []);
    }
    case 'addMarker': {
      const track = a.track ?? ctx?.trackId() ?? null;
      if (track === null) return refuse('no-track', ctx ? NO_EVENT_ROW : 'pass {track}');
      const tick = tickOf();
      if (tick === null)
        throw createApiError('invalid', `${id}: tick is required without a Timeline panel`, {
          path: ['args', 'tick'],
        });
      const t = eventTrackOf(asset, track);
      const event =
        a.event ?? nextMarkerName(t, ctx?.choices(track) ?? [], ctx?.recent(track) ?? null);
      const r = addMarkerOps(asset, track, tick, event, a.arg);
      if (!r.ok) return refuse(r.reason, r.message);
      const busy = apply(r.ops, 'Add marker');
      if (busy) return busy;
      ctx?.remember(track, event);
      ctx?.select(r.refs);
      // §5.3 / §5.4: the editor's K opens the popover while paused only
      const fromKey = source !== 'api' && a.tick === undefined && a.event === undefined;
      if (ctx && fromKey && !ctx.playing()) ctx.edit(r.refs[0]!);
      return done(track, r.refs);
    }
    case 'editMarker': {
      const sel = ctx?.selected() ?? [];
      if (!ctx || sel.length !== 1) return refuse('no-marker', 'Select one marker');
      ctx.edit(sel[0]!);
      return done(sel[0]!.trackId, sel);
    }
    case 'copy': {
      let refs: readonly KeyRef[];
      if (a.markers !== undefined) {
        const t = a.track === undefined ? undefined : eventTrackOf(asset, a.track);
        if (!t) return refuse('no-track', 'pass {track} (an event track) with {markers}');
        refs = t.markers.filter((m) => a.markers!.includes(m.id)).map((m) => markerRef(t.id, m));
      } else refs = ctx?.selected() ?? [];
      const board = copyMarkers(asset, refs);
      if (!board) return refuse('no-marker', ctx ? 'Select markers to copy' : 'pass {markers}');
      deps.clipboard.set(board);
      deps.onCopy?.();
      return done(refs[0]!.trackId, refs);
    }
    case 'paste': {
      const track = a.track ?? ctx?.trackId() ?? null;
      if (track === null) return refuse('no-track', ctx ? NO_EVENT_ROW : 'pass {track}');
      const tick = tickOf();
      if (tick === null)
        throw createApiError('invalid', `${id}: tick is required without a Timeline panel`, {
          path: ['args', 'tick'],
        });
      const r = pasteMarkersOps(asset, track, deps.clipboard.get(), tick);
      if (!r.ok) return refuse(r.reason, r.message);
      const busy = apply(r.ops, 'Paste markers');
      if (busy) return busy;
      ctx?.select(r.refs);
      return done(track, r.refs);
    }
  }
}

const SPECS: Record<MarkerKind, { id: string; title: string; args: ReturnType<typeof args> }> = {
  addEventTrack: {
    id: 'timeline.addEventTrack',
    title: "Timeline: Add the entity's event track",
    args: args({
      binding: {
        type: 'string',
        minLength: 1,
        description: 'The binding (entity name; default: the picked entity row).',
      },
      name: NAME_PROP,
    }),
  },
  addMarker: {
    id: 'timeline.addMarker',
    title: 'Timeline: Add a marker at the playhead',
    args: args(
      {
        track: TRACK_PROP,
        tick: TICK_PROP,
        event: {
          type: 'string',
          minLength: 1,
          description:
            "The event (handler) name: every enabled component of the bound entity whose events declare it is called when the marker is passed in Play (never on seek or scrub). Default: the track's last name, else the first declared.",
        },
        arg: { description: 'Plain JSON (at most 4 KB), cloned per call.' },
        name: NAME_PROP,
      },
      argCheck,
    ),
  },
  editMarker: {
    id: 'timeline.editMarker',
    title: 'Timeline: Edit the selected marker (name, arg)',
    args: args({}),
  },
  copy: {
    id: 'timeline.copyMarkers',
    title: 'Timeline: Copy the selected markers',
    args: args({
      track: TRACK_PROP,
      markers: {
        type: 'array',
        items: { type: 'string', minLength: 1 },
        description: 'Marker ids on {track} (default: the selected markers).',
      },
      name: NAME_PROP,
    }),
  },
  paste: {
    id: 'timeline.pasteMarkers',
    title: 'Timeline: Paste markers at the playhead',
    args: args({ track: TRACK_PROP, tick: TICK_PROP, name: NAME_PROP }),
  },
};

/** The marker commands over `deps`. */
export function markerCommands(deps: MarkerCommandDeps): Command[] {
  const ctx = () => deps.panel()?.markers;
  const focused = () => deps.focused() && ctx() !== undefined;
  // the keys (K, Enter, Mod+C, Mod+V) are shared with key / clip commands: enabled only when there
  // is a marker thing to act on, else the next row on the key runs
  const enabled: Record<MarkerKind, (a?: unknown, s?: CommandSource) => boolean> = {
    addEventTrack: (_a, s) => s === 'api' || focused(),
    addMarker: (_a, s) => s === 'api' || (focused() && ctx()!.trackId() !== null),
    editMarker: (_a, s) => s !== 'api' && focused() && ctx()!.selected().length === 1,
    copy: (_a, s) => s === 'api' || (focused() && ctx()!.selected().some(isMarkerRef)),
    paste: (_a, s) =>
      s === 'api' || (focused() && deps.clipboard.get() !== null && ctx()!.trackId() !== null),
  };
  return (Object.keys(SPECS) as MarkerKind[]).map(
    (kind) =>
      ({
        id: SPECS[kind].id,
        title: SPECS[kind].title,
        run: (a?: unknown, source?: CommandSource) => execMarkerCommand(deps, kind, a, source),
        enabled: enabled[kind],
        disabledReason: FOCUS_REASON,
        args: SPECS[kind].args,
      }) satisfies Command,
  );
}
