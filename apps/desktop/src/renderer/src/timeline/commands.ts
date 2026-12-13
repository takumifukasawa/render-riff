/**
 * EDITOR window (TB5, decision 0029 §7): the timeline edit commands, every key action of the panel
 * as a command (palette, `commands.run`, keys in commands/keymap.ts):
 *
 * - `timeline.undo` / `timeline.redo` {name?} (Mod+Z / Mod+Shift+Z): the file's own history (never the
 *   scene's). The file: `name`, else the panel's, else the only one with something to undo / redo.
 * - `timeline.addKey` (K), `timeline.deleteSelection` (Delete / Backspace), `timeline.frameAll` (F):
 *   through the panel hook (commands-panel.ts); "no Timeline panel" while none is mounted.
 * - `timeline.stepFrame` {delta?} (Left / Right, default +1), `timeline.goToStart` / `goToEnd`
 *   (Home / End), `timeline.playPause` (Space): the director's transport (as `timeline.seek` /
 *   `play` / `pause`), the panel's director or the main one.
 *
 * - `timeline.toggleRecord` {on?} (decision 0031 D17; no default key): Record mode on / off (flips
 *   without `on`). Needs no focus: the palette and the API run it. Turning on needs a timeline
 *   shown in the panel and played by a director; an answer {on, file}.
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
  redoTimelineDoc,
  timelineDoc,
  undoTimelineDoc,
  type TimelineDocs,
} from './docs';
import { getTimelineDocs } from './docs-boot';
import { getTimelinePanel, timelineFocused, type TimelinePanelHandle } from './commands-panel';
import { getAppRecordState } from './record-state';
import { recordUnavailable, toggleRecord } from './record-ui';

export type TimelineEditDeps = {
  docs(): TimelineDocs | null;
  transport(): TimelineTransport;
  panel(): TimelinePanelHandle | null;
  /** The timeline keys act (focus in the panel). */
  focused(): boolean;
  /** Record mode: toggle (returns the state after it and why it could not turn on) and why not now. */
  record?: {
    toggle(on: boolean | undefined): { on: boolean; file: string | null; refusal: string | null };
    unavailable(): string | null;
    isOn(): boolean;
  };
};

const FOCUS_REASON = 'Focus the Timeline panel';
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
      id: 'timeline.frameAll',
      title: 'Timeline: Zoom to fit the whole timeline',
      run: () => needPanel().frameAll(),
      enabled: panelEnabled,
      disabledReason: FOCUS_REASON,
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
      record: {
        toggle: (on) => toggleRecord(on),
        unavailable: () => recordUnavailable(),
        isOn: () => getAppRecordState().on,
      },
    }),
  );
}
