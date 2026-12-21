/**
 * EDITOR window (TB5, decision 0029 §7): the timeline edit commands, every key action of the panel
 * as a command (palette, `commands.run`, keys in commands/keymap.ts):
 *
 * - `timeline.undo` / `timeline.redo` {name?} (Mod+Z / Mod+Shift+Z): the file's own history (never the
 *   scene's). The file: `name`, else the panel's, else the only one with something to undo / redo.
 * - `timeline.addKey` (K), `timeline.deleteSelection` (Delete / Backspace), `timeline.frameAll` (F):
 *   through the panel hook (commands-panel.ts); "no Timeline panel" while none is mounted.
 * - `timeline.addTrack` / `timeline.addTrackToRow` (decision 0036 §9; no default key): open the
 *   toolbar `+ Track` picker / the selected row's picker, through the panel hook.
 * - `timeline.stepFrame` {delta?} (Left / Right, default +1), `timeline.goToStart` / `goToEnd`
 *   (Home / End), `timeline.playPause` (Space): the director's transport (as `timeline.seek` /
 *   `play` / `pause`), the panel's director or the main one.
 *
 * - `timeline.toggleRecord` {on?} (decision 0031 D17; no default key): Record mode on / off (flips
 *   without `on`). Needs no focus: the palette and the API run it. Turning on needs a timeline
 *   shown in the panel and played by a director; an answer {on, file}.
 * - `timeline.keyField` {entity, path, director?, frame?, value?} / `timeline.removeFieldKey`
 *   {entity, path, director?, frame?} (decision 0032 D13): what an Inspector key marker click does,
 *   for the API (source `api` only). The target: `director` (its timeline), else the click target
 *   (Record's pinned one, else the panel's); `director` is required when no panel shows a
 *   timeline. No seek: the tick is `frame` or the director's current key frame. `value` keys as is
 *   (an existing key's value is replaced). One timeline undo step, never a scene write; the answer
 *   {seq, file, director, tick, frame, action, keys}.
 *
 * - `timeline.setTangentMode` {mode, keys?, name?, director?} / `timeline.setInterpolation`
 *   {interpolation, ease?, keys?, name?, director?} (decision 0033 D13): the keys' tangent mode /
 *   segment interpolation as ONE undo step; answer {seq, file, keys, skipped}. The editor acts on
 *   the panel's key selection; from the API `keys` ([{track, clip, curve, tick}], tick
 *   clip-relative) is required, and `name` / `director` when no panel shows a file.
 * - `timeline.goToKey` {delta} (Mod+[ / Mod+]), `timeline.toggleCurves`, `timeline.frameSelection`
 *   (F in Curves), `timeline.frameAllCurves` (A in Curves): through the panel hook; the view
 *   commands are enabled for the API while a panel is registered. `timeline.tangentMenu` (T, CE5c)
 *   opens the key menu for the selected keys (the panel hook; needs a key selection).
 *
 * - `timeline.splitClip|addClip|duplicateClip|copyClip|pasteClip|trimClipStart|trimClipEnd`
 *   (CL2, decision 0035; clip-commands.ts): the clip operations as one undo step each.
 *
 * Keys and the palette need the Timeline panel focused; the external API (source `api`) has no
 * focus and runs them when they have something to act on.
 */
import {
  TIMELINE_DIRECTOR_PARAM_SCHEMA,
  type TimelineDirectorParam,
} from '../../../shared/api/methods-timeline';
import { createApiError } from '../../../shared/api/protocol';
import {
  registerCommands,
  type Command,
  type CommandRegistry,
  type CommandSource,
} from '../commands/registry';
import { clientTransport } from '../commands/timeline-commands';
import { getEngineClient } from '../host/engine-client';
import { playTimeline, seekTimeline, type TimelineTransport } from '../api/timeline-transport';
import {
  canRedoTimelineDoc,
  canUndoTimelineDoc,
  editTimelineDoc,
  redoTimelineDoc,
  timelineDoc,
  undoTimelineDoc,
  type TimelineDocs,
} from './docs';
import { getTimelineDocs } from './docs-boot';
import { getTimelinePanel, timelineFocused, type TimelinePanelHandle } from './commands-panel';
import {
  apiKeyRefs,
  curveKeyRefs,
  interpolationOps,
  type InterpolationOpsResult,
} from './tangent-commands';
import {
  clipCommands,
  createClipClipboardStore,
  editorClipClipboard,
  type ClipClipboardStore,
} from './clip-commands';
import { audioCommands } from './commands-audio';
import { tempoCommands } from './commands-tempo';
import { clipTimeCommands } from './commands-clip-time';
import { easingCommands } from './commands-easing';
import {
  createMarkerClipboardStore,
  editorMarkerClipboard,
  markerCommands,
  type MarkerClipboardStore,
} from './commands-markers';
import {
  createKeyClipboardStore,
  editorKeyClipboard,
  keyClipCommands,
  type KeyClipboardStore,
} from './commands-keyclip';
import { getAppRecordState } from './record-state';
import { recordUnavailable, toggleRecord } from './record-ui';
import {
  getAppRecorder,
  keyFieldAt,
  targetOf,
  type KeyTarget,
  type Recorder,
} from './record-session';
import { editorTimelineEditing } from '../api/editor/timeline';
import { getEditorScene } from '../scene/scene-boot';
import type { EditorScene } from '../scene/scene-store';
import { TIMELINE_DIRECTOR_COMPONENT } from '@render-riff/scene';
import {
  tangentModeOps,
  type DocOp,
  type Interpolation,
  type TangentAction,
  type TimelineAsset,
} from '@render-riff/timeline';

export type TimelineEditDeps = {
  docs(): TimelineDocs | null;
  transport(): TimelineTransport;
  panel(): TimelinePanelHandle | null;
  /** The timeline keys act (focus in the panel). */
  focused(): boolean;
  /** CL2: the clip clipboard (default: one per registration). */
  clipboard?: ClipClipboardStore;
  /** CA7: the marker clipboard (default: one per registration). */
  markerClipboard?: MarkerClipboardStore;
  /** KC2: the key clipboard (default: one per registration). */
  keyClipboard?: KeyClipboardStore;
  /** Record mode: toggle (returns the state after it and why it could not turn on) and why not now. */
  record?: {
    toggle(on: boolean | undefined): { on: boolean; file: string | null; refusal: string | null };
    unavailable(): string | null;
    isOn(): boolean;
  };
  /** 0032 D13: `timeline.keyField` / `removeFieldKey` (absent: not registered). */
  keys?: {
    recorder(): Recorder | null;
    store(): EditorScene | null;
    /** The seq of the batch sent to the output (after the edit). */
    seq(): number;
    /** The answer can carry a seq (checked before anything applies; absent: always). */
    ready?(): boolean;
  };
};

const FOCUS_REASON = 'Focus the Timeline panel';
const NO_PICKER = 'the Timeline panel has no track picker';
const NO_PANEL = 'no Timeline panel (open the Timeline panel)';

const nameArg = (args: unknown): string | undefined => {
  const n = (args as { name?: unknown } | null | undefined)?.name;
  return typeof n === 'string' && n !== '' ? n : undefined;
};

const NAME_ARGS = {
  schema: {
    type: 'object',
    properties: { name: { type: 'string', minLength: 1 } },
    additionalProperties: false,
  },
  optional: true,
} as const;

const DIRECTOR_ONLY = {
  schema: {
    type: 'object',
    properties: { director: TIMELINE_DIRECTOR_PARAM_SCHEMA },
    additionalProperties: false,
  },
  optional: true,
} as const;

const STEP_ARGS = {
  schema: {
    type: 'object',
    properties: {
      delta: { type: 'integer', description: 'Display frames (default 1; negative goes back).' },
      director: TIMELINE_DIRECTOR_PARAM_SCHEMA,
    },
    additionalProperties: false,
  },
  optional: true,
  check: (a: unknown) => {
    const d = (a as { delta?: unknown } | null | undefined)?.delta;
    return d === undefined || (typeof d === 'number' && Number.isInteger(d) && d !== 0)
      ? null
      : 'delta must be a non-zero whole number of frames';
  },
} as const;

const KEYS_SCHEMA = {
  type: 'array',
  minItems: 1,
  items: {
    type: 'object',
    required: ['track', 'clip', 'curve', 'tick'],
    properties: {
      track: { type: 'string', minLength: 1 },
      clip: { type: 'string', minLength: 1 },
      curve: {
        type: 'string',
        description:
          'The curve id: "<property>:<channel>" (e.g. "transform.t:0"), "<component>/<property>:<channel>", or ":<channel>" for a param curve. The channel is empty for a single-value curve in all three forms (e.g. "light/intensity:", "opacity:", ":").',
      },
      tick: { type: 'number', description: 'Key tick, relative to the clip start (as stored).' },
    },
    additionalProperties: false,
  },
  description:
    'The keys to edit. Required from the API; the editor defaults to the key selection of the Timeline panel.',
} as const;

const TARGET_PROPS = {
  keys: KEYS_SCHEMA,
  name: {
    type: 'string',
    minLength: 1,
    description: 'The timeline file (default: the one the panel shows; required without a panel).',
  },
  director: TIMELINE_DIRECTOR_PARAM_SCHEMA,
} as const;

const TANGENT_MODES = ['auto', 'user', 'break', 'flat'] as const;
const INTERPOLATIONS = ['constant', 'linear', 'cubic', 'ease'] as const;

const SET_TANGENT_MODE_ARGS = {
  schema: {
    type: 'object',
    required: ['mode'],
    properties: {
      mode: {
        enum: [...TANGENT_MODES],
        description:
          'auto: slope from neighbours; user: one slope (value per second) for both sides; break: separate in / out slopes; flat: user with slope 0 (break: both sides 0). The curve keeps its shape when switching (auto -> user stores the resolved slope). Non-number keys are skipped.',
      },
      ...TARGET_PROPS,
    },
    additionalProperties: false,
  },
  check: (a: unknown) =>
    TANGENT_MODES.includes((a as { mode?: never } | null)?.mode as never)
      ? null
      : `mode must be one of ${TANGENT_MODES.join(', ')}`,
} as const;

const SET_INTERPOLATION_ARGS = {
  schema: {
    type: 'object',
    required: ['interpolation'],
    properties: {
      interpolation: {
        enum: [...INTERPOLATIONS],
        description:
          "The segment starting at each key (a key's interpolation decides the segment to the next key). Non-number keys allow constant only (others are skipped).",
      },
      ease: {
        type: ['string', 'object'],
        description:
          'The easing: a named easing such as "cubicInOut" or custom:<name> of the file\'s easings (see timeline.createEasing); required with ease only.',
      },
      ...TARGET_PROPS,
    },
    additionalProperties: false,
  },
  check: (a: unknown) => {
    const o = (a ?? {}) as { interpolation?: unknown; ease?: unknown };
    if (!INTERPOLATIONS.includes(o.interpolation as never))
      return `interpolation must be one of ${INTERPOLATIONS.join(', ')}`;
    if (o.interpolation === 'ease' && o.ease === undefined)
      return 'ease is required with interpolation ease';
    if (o.interpolation !== 'ease' && o.ease !== undefined)
      return 'ease only with interpolation ease';
    return null;
  },
} as const;

const GO_TO_KEY_ARGS = {
  schema: {
    type: 'object',
    required: ['delta'],
    properties: {
      delta: {
        type: 'integer',
        description: 'Keys to move the playhead: -1 the previous key, +1 the next.',
      },
    },
    additionalProperties: false,
  },
  check: (a: unknown) => {
    const d = (a as { delta?: unknown } | null | undefined)?.delta;
    return typeof d === 'number' && Number.isInteger(d) && d !== 0
      ? null
      : 'delta must be a non-zero whole number of keys';
  },
} as const;

const CURVES_ONLY = 'Show the Curves view (Timeline: Toggle Curves)';
const NO_CURVES = 'the Timeline panel has no Curves view yet';
const NO_MENU = 'the Timeline panel has no key menu';
const NO_KEYS = 'select keys (or pass {keys}) in the Timeline panel';

const NO_KEY_TARGET =
  'no Timeline panel shows a timeline: pass {director} (the timeline director to key into)';
const KEY_FIELD_REASON =
  'For the external API (commands.run); in the editor click the key marker of an Inspector row';

type KeyFieldArgs = {
  entity: string;
  path: (string | number)[];
  director?: TimelineDirectorParam;
  frame?: number;
  value?: number | number[];
};

/** The args of `timeline.keyField` (with `value`) / `timeline.removeFieldKey`. */
const keyFieldArgs = (withValue: boolean) =>
  ({
    schema: {
      type: 'object',
      required: ['entity', 'path'],
      properties: {
        entity: { type: 'string', minLength: 1, description: 'The entity id.' },
        path: {
          type: 'array',
          minItems: 1,
          items: { type: ['string', 'integer'] },
          description:
            'The field as in scene.apply, e.g. ["transform", "t"] or ["components", "<id>", "data", "<prop>"] (a channel: [..., 0]).',
        },
        director: TIMELINE_DIRECTOR_PARAM_SCHEMA,
        frame: {
          type: 'integer',
          minimum: 0,
          description: "Display frame (default: the director's current key frame; no seek).",
        },
        ...(withValue
          ? {
              value: {
                type: ['number', 'array'],
                items: { type: 'number' },
                description:
                  'The key value as is (a number, or a tuple for a tuple field); default: the curve value at the tick, else the value shown.',
              },
            }
          : {}),
      },
      additionalProperties: false,
    },
  }) as const;

/** The timeline file a director plays (`invalid` + `data.path` when it does not exist / plays none). */
function directorFile(store: EditorScene, d: TimelineDirectorParam, id: string): string {
  const c = store.doc.scene.entities
    .find((e) => e.id === d.entity)
    ?.components.find((x) => x.id === d.component && x.type === TIMELINE_DIRECTOR_COMPONENT);
  if (!c)
    throw createApiError('invalid', `${id}: no timeline director ${d.entity}/${d.component}`, {
      path: ['args', 'director'],
    });
  const file = (c.data as { timeline?: unknown } | undefined)?.timeline;
  if (typeof file !== 'string' || file === '')
    throw createApiError('invalid', `${id}: the director plays no timeline`, {
      path: ['args', 'director'],
    });
  if (d.timeline !== undefined && d.timeline !== file)
    throw createApiError('invalid', `${id}: the director plays "${file}", not "${d.timeline}"`, {
      path: ['args', 'director', 'timeline'],
    });
  return file;
}

/** The timeline edit commands over `deps` (resolved per run). */
export function timelineEditCommands(deps: TimelineEditDeps): Command[] {
  /** The file undo / redo act on, or null (none / several). */
  const historyTarget = (args: unknown, can: typeof canUndoTimelineDoc): string | null => {
    const docs = deps.docs();
    if (!docs) return null;
    const name = nameArg(args) ?? deps.panel()?.timeline() ?? undefined;
    if (name !== undefined) return can(docs, name) ? name : null;
    const all = [...docs.files.keys()].filter((n) => can(docs, n));
    return all.length === 1 ? all[0]! : null;
  };
  const historyEnabled =
    (can: typeof canUndoTimelineDoc) => (args?: unknown, source?: CommandSource) =>
      (source === 'api' || deps.focused()) && historyTarget(args, can) !== null;
  const history =
    (can: typeof canUndoTimelineDoc, step: typeof undoTimelineDoc) => (args?: unknown) => {
      const name = historyTarget(args, can);
      if (name === null) return { done: false };
      step(deps.docs()!, name);
      return { done: true, name };
    };

  const needPanel = (): TimelinePanelHandle => {
    const p = deps.panel();
    if (!p) throw createApiError('disabled', NO_PANEL, { reason: 'noPanel' });
    return p;
  };
  const panelEnabled = (_a?: unknown, source?: CommandSource) => source === 'api' || deps.focused();

  const directorArg = (args: unknown): TimelineDirectorParam | undefined =>
    (args as { director?: TimelineDirectorParam } | null | undefined)?.director;
  const directorOf = (args: unknown): TimelineDirectorParam | undefined =>
    directorArg(args) ?? deps.panel()?.director?.();
  const withDirector = <T extends object>(base: T, args: unknown) => {
    const director = directorOf(args);
    return director ? { ...base, director } : base;
  };
  /** The panel's transport when a panel is registered and the call names no director. */
  const panelTransport = (args: unknown) =>
    directorArg(args) ? undefined : deps.panel()?.transport;
  const transportEnabled = (_a?: unknown, source?: CommandSource) =>
    source === 'api' || deps.focused();

  const recordArgs = {
    schema: {
      type: 'object',
      properties: {
        on: { type: 'boolean', description: 'true: on, false: off (omit: flip it).' },
      },
      additionalProperties: false,
    },
    optional: true,
  } as const;
  const record = deps.record;
  const keys = deps.keys;
  const clipboard = deps.clipboard ?? createClipClipboardStore();
  const markerClipboard = deps.markerClipboard ?? createMarkerClipboardStore();
  const keyClipboard = deps.keyClipboard ?? createKeyClipboardStore();
  // KC2: one "last copied kind": a copy of any kind clears the other two clipboards
  const onCopy = {
    clip: () => (markerClipboard.clear(), keyClipboard.clear()),
    marker: () => (clipboard.clear(), keyClipboard.clear()),
    key: () => (clipboard.clear(), markerClipboard.clear()),
  };

  /** `timeline.keyField` / `removeFieldKey` (0032 D13). */
  const keyFieldRun = (action: 'add' | 'remove') => (args?: unknown) => {
    const k = keys!;
    const id = action === 'add' ? 'timeline.keyField' : 'timeline.removeFieldKey';
    const a = args as KeyFieldArgs;
    const rec = k.recorder();
    const store = k.store();
    if (!rec || !store || (k.ready && !k.ready()))
      throw createApiError('noEditor', 'the scene is not loaded yet; nothing was keyed');
    let target: KeyTarget | null;
    if (a.director) {
      const file = directorFile(store, a.director, id);
      target = {
        file,
        director: { entity: a.director.entity, component: a.director.component },
        record: false,
      };
    } else target = targetOf(rec);
    if (!target)
      throw createApiError('disabled', `${id}: ${NO_KEY_TARGET}`, { reason: 'noTarget' });
    const r = keyFieldAt(
      rec,
      {
        store,
        entity: a.entity,
        row: { kind: 'path', path: a.path },
        action,
        label: `${a.entity} ${a.path.join('.')}`,
        shown: null,
      },
      {
        target,
        source: 'api',
        ...(a.frame !== undefined ? { frame: a.frame } : {}),
        ...(action === 'add' && a.value !== undefined ? { value: a.value } : {}),
      },
    );
    if (!r.ok) throw createApiError(r.kind, `${id}: ${r.problem}`, { reason: r.reason });
    return {
      seq: k.seq(),
      file: r.file,
      director: r.director,
      tick: r.tick,
      frame: r.frame,
      action: r.action,
      keys: r.keys,
      ...(r.note ? { note: r.note } : {}),
    };
  };
  const apiOnly = (_a?: unknown, source?: CommandSource) => source === 'api';

  /** The panel's own view commands: enabled for the API while a panel is registered. */
  const viewEnabled = (_a?: unknown, source?: CommandSource) =>
    source === 'api' ? deps.panel() !== null : deps.focused();
  const curvesEnabled = (a?: unknown, source?: CommandSource) =>
    viewEnabled(a, source) && deps.panel()?.curvesShown?.() === true;
  const viewCall = <K extends 'toggleCurves' | 'frameSelection' | 'frameAllCurves'>(name: K) => {
    const p = needPanel();
    const f = p[name];
    if (!f) throw createApiError('disabled', NO_CURVES, { reason: 'noCurves' });
    return f.call(p);
  };

  /** AT4: the panel's track pickers (a panel without them: not available). */
  const pickerCall = (name: 'addTrack' | 'addTrackToRow') => {
    const p = needPanel();
    const f = p[name];
    if (!f) throw createApiError('disabled', NO_PICKER, { reason: 'noPicker' });
    return f.call(p);
  };

  /** `setTangentMode` / `setInterpolation`: the target file, the keys, the ops as one step. */
  const keyEdit =
    (
      id: string,
      label: (a: Record<string, unknown>) => string,
      build: (
        asset: TimelineAsset,
        refs: ReturnType<typeof curveKeyRefs>['refs'],
        a: Record<string, unknown>,
      ) => { ops: DocOp[]; skipped: number },
    ) =>
    (args?: unknown, source?: CommandSource) => {
      const k = keys!;
      const a = (args ?? {}) as Record<string, unknown>;
      const docs = deps.docs();
      if (!docs || (k.ready && !k.ready()))
        throw createApiError('noEditor', 'the scene is not loaded yet; nothing was edited');
      let file: string | null | undefined = nameArg(a);
      if (file === undefined && a['director']) {
        const store = k.store();
        if (!store)
          throw createApiError('noEditor', 'the scene is not loaded yet; nothing was edited');
        file = directorFile(store, a['director'] as TimelineDirectorParam, id);
      }
      file ??= deps.panel()?.timeline();
      if (!file)
        throw createApiError('disabled', `${id}: ${NO_KEY_TARGET.replace('key into', 'edit')}`, {
          reason: 'noTarget',
        });
      const asset = timelineDoc(docs, file);
      if (!asset)
        throw createApiError('invalid', `${id}: no timeline "${file}"`, { path: ['args', 'name'] });
      let keyRefs;
      if (a['keys'] !== undefined || source === 'api') {
        try {
          keyRefs = apiKeyRefs(a['keys']);
        } catch (e) {
          throw createApiError('invalid', `${id}: ${(e as Error).message}`, {
            path: ['args', 'keys'],
          });
        }
      } else keyRefs = deps.panel()?.selectedKeys?.() ?? [];
      const resolved = curveKeyRefs(asset, keyRefs);
      const r = build(asset, resolved.refs, a);
      const skipped = resolved.skipped + r.skipped;
      if (r.ops.length > 0) {
        const e = editTimelineDoc(docs, file, r.ops, label(a));
        if (!e.ok) {
          const m = e.error;
          if (m.reason === 'busy')
            throw createApiError('busy', `${id}: timeline "${file}": ${m.message}`, {
              reason: m.message,
            });
          throw createApiError(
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
      }
      return { seq: k.seq(), file, keys: resolved.refs.length - r.skipped, skipped };
    };
  const keyEditEnabled = (a?: unknown, source?: CommandSource) =>
    source === 'api' ||
    (deps.focused() &&
      ((a as { keys?: unknown } | null | undefined)?.keys !== undefined ||
        (deps.panel()?.selectedKeys?.().length ?? 0) > 0));

  return [
    ...(record
      ? [
          {
            id: 'timeline.toggleRecord',
            title:
              'Timeline: Record mode on / off (edits in the Inspector / Scene view become keys)',
            run: (args?: unknown) => {
              const on = (args as { on?: unknown } | null | undefined)?.on;
              const r = record.toggle(typeof on === 'boolean' ? on : undefined);
              if (r.refusal)
                throw createApiError('disabled', r.refusal, { reason: 'recordUnavailable' });
              return { on: r.on, file: r.file };
            },
            enabled: (args?: unknown) =>
              (args as { on?: unknown } | null | undefined)?.on === false ||
              record.unavailable() === null,
            disabledReason:
              'Record needs a timeline shown in the Timeline panel and played by a director',
            args: recordArgs,
            checked: () => record.isOn(),
          } satisfies Command,
        ]
      : []),
    ...(keys
      ? [
          {
            id: 'timeline.keyField',
            title: 'Timeline: Key an entity field at the playhead or a frame (API)',
            run: keyFieldRun('add'),
            enabled: apiOnly,
            disabledReason: KEY_FIELD_REASON,
            args: keyFieldArgs(true),
          } satisfies Command,
          {
            id: 'timeline.removeFieldKey',
            title: "Timeline: Remove an entity field's key at the playhead or a frame (API)",
            run: keyFieldRun('remove'),
            enabled: apiOnly,
            disabledReason: KEY_FIELD_REASON,
            args: keyFieldArgs(false),
            effects: ['destructive'],
          } satisfies Command,
        ]
      : []),
    {
      id: 'timeline.undo',
      title: 'Timeline: Undo',
      run: history(canUndoTimelineDoc, undoTimelineDoc),
      enabled: historyEnabled(canUndoTimelineDoc),
      disabledReason: `${FOCUS_REASON}; nothing to undo (several timelines: pass {name})`,
      args: NAME_ARGS,
    },
    {
      id: 'timeline.redo',
      title: 'Timeline: Redo',
      run: history(canRedoTimelineDoc, redoTimelineDoc),
      enabled: historyEnabled(canRedoTimelineDoc),
      disabledReason: `${FOCUS_REASON}; nothing to redo (several timelines: pass {name})`,
      args: NAME_ARGS,
    },
    {
      id: 'timeline.addKey',
      title: 'Timeline: Add key at the playhead',
      run: () => needPanel().addKey(),
      enabled: panelEnabled,
      disabledReason: FOCUS_REASON,
    },
    {
      id: 'timeline.deleteSelection',
      title: 'Timeline: Delete the selected keys / clips',
      run: () => needPanel().deleteSelection(),
      enabled: panelEnabled,
      disabledReason: FOCUS_REASON,
      effects: ['destructive'],
    },
    {
      id: 'timeline.addTrack',
      title: 'Timeline: Add track…',
      run: () => pickerCall('addTrack'),
      enabled: viewEnabled,
      disabledReason: FOCUS_REASON,
    },
    {
      id: 'timeline.addTrackToRow',
      title: 'Timeline: Add track to the selected row…',
      run: () => pickerCall('addTrackToRow'),
      enabled: viewEnabled,
      disabledReason: FOCUS_REASON,
    },
    {
      id: 'timeline.frameAll',
      title: 'Timeline: Zoom to fit the whole timeline',
      run: () => needPanel().frameAll(),
      enabled: panelEnabled,
      disabledReason: FOCUS_REASON,
    },
    ...(keys
      ? [
          {
            id: 'timeline.setTangentMode',
            title:
              'Timeline: Set the tangent mode of the selected keys (auto / user / break / flat)',
            run: keyEdit(
              'timeline.setTangentMode',
              (a) => `Tangent mode ${String(a['mode'])}`,
              (asset, refs, a) => tangentModeOps(asset, refs, a['mode'] as TangentAction),
            ),
            enabled: keyEditEnabled,
            disabledReason: `${FOCUS_REASON}; ${NO_KEYS}`,
            args: SET_TANGENT_MODE_ARGS,
          } satisfies Command,
          {
            id: 'timeline.setInterpolation',
            title:
              'Timeline: Set the interpolation of the selected keys (constant / linear / cubic / ease)',
            run: keyEdit(
              'timeline.setInterpolation',
              (a) => `Interpolation ${String(a['interpolation'])}`,
              (asset, refs, a): InterpolationOpsResult =>
                interpolationOps(asset, refs, {
                  interpolation: a['interpolation'] as Interpolation,
                  ease: a['ease'],
                }),
            ),
            enabled: keyEditEnabled,
            disabledReason: `${FOCUS_REASON}; ${NO_KEYS}`,
            args: SET_INTERPOLATION_ARGS,
          } satisfies Command,
        ]
      : []),
    ...clipCommands({
      docs: deps.docs,
      panel: deps.panel,
      focused: deps.focused,
      clipboard,
      onCopy: onCopy.clip,
    }),
    ...clipTimeCommands({ docs: deps.docs, panel: deps.panel, focused: deps.focused }),
    ...easingCommands({ docs: deps.docs, panel: deps.panel, focused: deps.focused }),
    ...tempoCommands({ docs: deps.docs, panel: deps.panel }),
    ...audioCommands({ docs: deps.docs, panel: deps.panel }),
    ...markerCommands({
      docs: deps.docs,
      panel: deps.panel,
      focused: deps.focused,
      clipboard: markerClipboard,
      onCopy: onCopy.marker,
    }),
    ...keyClipCommands({
      docs: deps.docs,
      panel: deps.panel,
      focused: deps.focused,
      clipboard: keyClipboard,
      onCopy: onCopy.key,
    }),
    {
      id: 'timeline.goToKey',
      title: 'Timeline: Go to the previous / next key (delta -1 / +1)',
      run: (args) => {
        const delta = (args as { delta: number }).delta;
        const p = needPanel();
        if (!p.goToKey) throw createApiError('disabled', NO_CURVES, { reason: 'noCurves' });
        return p.goToKey(delta);
      },
      enabled: viewEnabled,
      disabledReason: FOCUS_REASON,
      args: GO_TO_KEY_ARGS,
    },
    {
      id: 'timeline.tangentMenu',
      title: 'Timeline: Open the tangent / interpolation menu for the selected keys',
      run: () => {
        const p = needPanel();
        if (!p.tangentMenu) throw createApiError('disabled', NO_MENU, { reason: 'noMenu' });
        return p.tangentMenu();
      },
      enabled: (_a, source) =>
        (source === 'api' ? deps.panel() !== null : deps.focused()) &&
        (deps.panel()?.selectedKeys?.().length ?? 0) > 0,
      disabledReason: `${FOCUS_REASON}; ${NO_KEYS}`,
    },
    {
      id: 'timeline.toggleCurves',
      title: 'Timeline: Toggle Dope Sheet / Curves',
      run: () => viewCall('toggleCurves'),
      enabled: viewEnabled,
      disabledReason: FOCUS_REASON,
    },
    {
      id: 'timeline.frameSelection',
      title: 'Timeline: Zoom to the selected keys (Curves view)',
      run: () => viewCall('frameSelection'),
      enabled: curvesEnabled,
      disabledReason: `${FOCUS_REASON}; ${CURVES_ONLY}`,
    },
    {
      id: 'timeline.frameAllCurves',
      title: 'Timeline: Zoom to every shown curve (Curves view)',
      run: () => viewCall('frameAllCurves'),
      enabled: curvesEnabled,
      disabledReason: `${FOCUS_REASON}; ${CURVES_ONLY}`,
    },
    {
      id: 'timeline.stepFrame',
      title: 'Timeline: Step the playhead by frames (default +1)',
      run: async (args) => {
        const delta = (args as { delta?: number } | null | undefined)?.delta ?? 1;
        const pt = panelTransport(args);
        if (pt) return pt.step(delta);
        const t = deps.transport();
        const director = directorOf(args);
        const s = await t.state(director);
        const frame = Math.max(0, Math.round(s.frame) + delta);
        return seekTimeline(t, withDirector({ frame }, args));
      },
      enabled: transportEnabled,
      disabledReason: FOCUS_REASON,
      args: STEP_ARGS,
    },
    {
      id: 'timeline.goToStart',
      title: 'Timeline: Go to the start',
      run: (args) => {
        const pt = panelTransport(args);
        if (pt) return pt.goToStart();
        return seekTimeline(deps.transport(), withDirector({ tick: 0 }, args));
      },
      enabled: transportEnabled,
      disabledReason: FOCUS_REASON,
      args: DIRECTOR_ONLY,
    },
    {
      id: 'timeline.goToEnd',
      title: 'Timeline: Go to the end',
      run: async (args) => {
        const pt = panelTransport(args);
        if (pt) return pt.goToEnd();
        const t = deps.transport();
        const s = await t.state(directorOf(args));
        const file = s.director?.timeline;
        const docs = deps.docs();
        const doc = file !== undefined && docs ? timelineDoc(docs, file) : null;
        if (!s.director)
          throw createApiError(
            'disabled',
            'the scene has no timeline director (add a Timeline Director component)',
            { reason: 'noDirector' },
          );
        if (!doc)
          throw createApiError('invalid', `the director's timeline "${file}" is not loaded`, {
            path: ['director'],
          });
        return seekTimeline(t, withDirector({ tick: doc.duration }, args));
      },
      enabled: transportEnabled,
      disabledReason: FOCUS_REASON,
      args: DIRECTOR_ONLY,
    },
    {
      id: 'timeline.playPause',
      title: "Timeline: Play / pause the director's clock",
      run: async (args) => {
        const pt = panelTransport(args);
        if (pt) return pt.playPause();
        const t = deps.transport();
        const s = await t.state(directorOf(args));
        return playTimeline(t, !s.playing, withDirector({}, args));
      },
      enabled: transportEnabled,
      disabledReason: FOCUS_REASON,
      args: DIRECTOR_ONLY,
    },
  ];
}

/** Editor window: the commands over the page's documents, the panel hook and the engine client. */
export function registerTimelineEditCommands(reg: CommandRegistry): () => void {
  return registerCommands(
    reg,
    timelineEditCommands({
      docs: getTimelineDocs,
      transport: () => clientTransport(getEngineClient()),
      panel: getTimelinePanel,
      focused: () => timelineFocused(),
      clipboard: editorClipClipboard,
      markerClipboard: editorMarkerClipboard,
      keyClipboard: editorKeyClipboard,
      record: {
        toggle: (on) => toggleRecord(on),
        unavailable: () => recordUnavailable(),
        isOn: () => getAppRecordState().on,
      },
      keys: {
        recorder: getAppRecorder,
        store: () => getEditorScene()?.store ?? null,
        seq: () => editorTimelineEditing.seq(),
        ready: () => editorTimelineEditing.ready?.() ?? true,
      },
    }),
  );
}
