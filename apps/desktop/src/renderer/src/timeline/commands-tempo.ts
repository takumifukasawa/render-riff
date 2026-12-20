/**
 * F2 slice C (decision 0037 §4 / §8): the tempo commands (palette, `commands.run`, MCP, keys in
 * commands/keymap.ts). Registered by `timelineEditCommands` (commands.ts); plain data + functions.
 *
 * - `timeline.setTempo {bpm, beatsPerBar?, offset?, name?}`: set the timeline's tempo (`bpm: null`
 *   or no args at all removes it). `bpm` 20..999 (decimals allowed), `beatsPerBar` a whole number
 *   1..32 (default 4; beats per bar, not a time-signature denominator), `offset` the tick of bar 1
 *   beat 1 (default 0, negative allowed). Beat n lies at `round(offset + n * 60 / bpm *
 *   tickResolution)` for any whole n, so the grid continues before the offset (bars 0, -1, ...).
 *   A call with `bpm` only keeps the other fields of an existing tempo.
 * - `timeline.tempoAtPlayhead {tick?, name?}`: bar 1 beat 1 on the tick (default the playhead, as an
 *   off-frame tick if it is one). Needs a tempo.
 * - `timeline.setTimeUnit {unit: 'frames' | 'beats' | 'toggle', name?}`: the ruler unit and the
 *   editing snap (an editor setting, not in the file). Beats needs a tempo on the timeline.
 *
 * `name` picks the timeline file (default: the panel's). Answer `{ok: true, file, ...}` or `{ok:
 * false, reason, message}` for a refusal; a bad value is an `invalid` ApiError (the document check
 * says which). Every edit is one undo step.
 */
import { createApiError } from '../../../shared/api/protocol';
import type { Command, CommandSource } from '../commands/registry';
import {
  MAX_BEATS_PER_BAR,
  MAX_TEMPO_BPM,
  MIN_TEMPO_BPM,
  type TimelineTempo,
} from '@render-riff/timeline';
import type { TimelinePanelHandle } from './commands-panel';
import { editTimelineDoc, timelineDoc, type TimelineDocs } from './docs';
import { beatOneAtOps, setTempoOps } from './tempo-ops';
import { getTimeUnit, setTimeUnit, type TimeUnit } from './time-unit';

export type TempoCommandDeps = {
  docs(): TimelineDocs | null;
  panel(): TimelinePanelHandle | null;
};

export type TempoAnswer =
  | { ok: true; file: string; tempo: TimelineTempo | null; unit: TimeUnit }
  | { ok: false; reason: string; message: string };

type TempoKind = 'set' | 'atPlayhead' | 'unit';

const NAME_PROP = {
  type: 'string',
  minLength: 1,
  description: 'The timeline file (default: the one the Timeline panel shows).',
} as const;

const SET_ARGS = {
  schema: {
    type: 'object',
    properties: {
      bpm: {
        type: ['number', 'null'],
        minimum: MIN_TEMPO_BPM,
        maximum: MAX_TEMPO_BPM,
        description: `Beats per minute, ${MIN_TEMPO_BPM}..${MAX_TEMPO_BPM}, decimals allowed. null removes the tempo.`,
      },
      beatsPerBar: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_BEATS_PER_BAR,
        description: 'Beats per bar (default 4): a count, not a time-signature denominator.',
      },
      offset: {
        type: 'integer',
        description:
          'Tick of bar 1 beat 1 (default 0, negative allowed). Beat n = round(offset + n * 60 / bpm * tickResolution), also for n < 0.',
      },
      name: NAME_PROP,
    },
    additionalProperties: false,
  },
  optional: true,
} as const;

const AT_PLAYHEAD_ARGS = {
  schema: {
    type: 'object',
    properties: {
      tick: {
        type: 'integer',
        description: 'Tick of bar 1 beat 1 (default: the playhead).',
      },
      name: NAME_PROP,
    },
    additionalProperties: false,
  },
  optional: true,
} as const;

const UNIT_ARGS = {
  schema: {
    type: 'object',
    required: ['unit'],
    properties: {
      unit: {
        enum: ['frames', 'beats', 'toggle'],
        description:
          'The ruler unit and the editing snap: frames (display frames) or beats (bars and beats; snap to a quarter beat). Beats needs a tempo.',
      },
      name: NAME_PROP,
    },
    additionalProperties: false,
  },
  check: (a: unknown) => {
    const u = (a as { unit?: unknown } | null)?.unit;
    return u === 'frames' || u === 'beats' || u === 'toggle'
      ? null
      : 'unit must be frames, beats or toggle';
  },
} as const;

const SPECS: Record<TempoKind, { id: string; title: string; label: string }> = {
  set: { id: 'timeline.setTempo', title: 'Timeline: Set the tempo (BPM)', label: 'Set tempo' },
  atPlayhead: {
    id: 'timeline.tempoAtPlayhead',
    title: 'Timeline: Bar 1 beat 1 at the playhead',
    label: 'Beat 1 at playhead',
  },
  unit: {
    id: 'timeline.setTimeUnit',
    title: 'Timeline: Ruler and snap in frames / beats',
    label: 'Time unit',
  },
};

type TempoArgs = {
  bpm?: number | null;
  beatsPerBar?: number;
  offset?: number;
  tick?: number;
  unit?: string;
  name?: string;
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
      : `${id}: the tempo would not be valid: ${m.problems
          .slice(0, 3)
          .map((x) => `${x.path}: ${x.message}`)
          .join('; ')}`,
    { path: ['args'] },
  );
}

/** Run one tempo command; throws an ApiError for a bad call, answers a refusal as data. */
export function execTempoCommand(
  deps: TempoCommandDeps,
  kind: TempoKind,
  args: unknown,
): TempoAnswer {
  const spec = SPECS[kind];
  const a = (args ?? {}) as TempoArgs;
  const docs = deps.docs();
  if (!docs) throw createApiError('noEditor', 'the scene is not loaded yet; nothing was edited');
  const panel = deps.panel();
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
  const done = (): TempoAnswer => {
    const cur = timelineDoc(docs, file) ?? asset;
    return { ok: true, file, tempo: cur.tempo ?? null, unit: getTimeUnit() };
  };
  const refuse = (reason: string, message: string): TempoAnswer => {
    panel?.clips?.hint(message);
    return { ok: false, reason, message };
  };
  const edit = (ops: ReturnType<typeof setTempoOps>): TempoAnswer => {
    if (ops.length > 0) {
      const e = editTimelineDoc(docs, file, ops, spec.label);
      if (!e.ok) throw applyError(spec.id, file, e);
    }
    return done();
  };

  if (kind === 'unit') {
    const want = a.unit === 'toggle' ? (getTimeUnit() === 'beats' ? 'frames' : 'beats') : a.unit;
    if (want === 'beats' && !asset.tempo)
      return refuse('no-tempo', 'Set a tempo to use beats (timeline.setTempo)');
    setTimeUnit(want as TimeUnit);
    return done();
  }
  if (kind === 'atPlayhead') {
    if (!asset.tempo) return refuse('no-tempo', 'Set a tempo first (timeline.setTempo)');
    const tick = a.tick ?? panel?.clips?.playhead();
    if (tick === undefined)
      throw createApiError('invalid', `${spec.id}: tick is required without a Timeline panel`, {
        path: ['args', 'tick'],
      });
    return edit(beatOneAtOps(asset, tick));
  }
  // setTempo: `bpm: null` (or no args) removes the tempo
  if (args === null || args === undefined || a.bpm === null) {
    const r = edit(setTempoOps(asset, null));
    setTimeUnit('frames');
    return r;
  }
  const bpm = a.bpm ?? asset.tempo?.bpm;
  if (bpm === undefined) return refuse('no-bpm', 'pass {bpm}: this timeline has no tempo yet');
  const next: TimelineTempo = {
    ...(asset.tempo ?? {}),
    bpm,
    ...(a.beatsPerBar !== undefined ? { beatsPerBar: a.beatsPerBar } : {}),
    ...(a.offset !== undefined ? { offset: a.offset } : {}),
  };
  return edit(setTempoOps(asset, next));
}

/** The tempo commands over `deps`. */
export function tempoCommands(deps: TempoCommandDeps): Command[] {
  const enabled = (_a?: unknown, source?: CommandSource) =>
    source === 'api' || deps.panel()?.timeline() != null;
  const reason = 'Open a timeline in the Timeline panel';
  return (Object.keys(SPECS) as TempoKind[]).map(
    (kind) =>
      ({
        id: SPECS[kind].id,
        title: SPECS[kind].title,
        run: (args?: unknown) => execTempoCommand(deps, kind, args),
        enabled,
        disabledReason: reason,
        args: kind === 'set' ? SET_ARGS : kind === 'atPlayhead' ? AT_PLAYHEAD_ARGS : UNIT_ARGS,
      }) satisfies Command,
  );
}
