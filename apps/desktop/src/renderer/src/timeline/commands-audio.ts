/**
 * F2 slice C (decision 0037 §2 / §8): the audio commands (palette, `commands.run`, MCP, keys in
 * commands/keymap.ts). Registered by `timelineEditCommands` (commands.ts); plain data + functions.
 *
 * - `timeline.setAudio {file | null, name?}`: the timeline's audio file (a project path under
 *   `audio/`, e.g. `audio/track.wav`; `null` removes it). Replacing keeps `offset` and `volume`.
 *   wav / flac / ogg are recommended: mp3 / m4a (AAC) add an encoder delay of tens of ms.
 * - `timeline.setAudioOffset {tick, name?}`: the timeline tick where the audio's second 0 plays
 *   (a whole tick; negative skips an intro). Needs audio.
 * - `timeline.setAudioVolume {volume, name?}`: 0..1 (default 1), saved in the file. Needs audio.
 * - `timeline.toggleMute {muted?, name?}`: Mute of the director the Timeline panel uses for the
 *   timeline it shows (`name` other than that, or no director: `no-director`), per editor
 *   session (not in the file; `timeline.state` shows it as `audio.muted`). No `muted` toggles.
 *
 * `name` picks the timeline file (default: the panel's). Answer `{ok: true, file, audio, ...}` or
 * `{ok: false, reason, message}` for a refusal; a bad value is an `invalid` ApiError (the document
 * check says which). Every edit is one undo step.
 */
import { createApiError } from '../../../shared/api/protocol';
import { AUDIO_FORMAT_ADVICE, isAudioPath } from '../../../shared/audio-files';
import type { TimelineAudio } from '@render-riff/timeline';
import type { Command, CommandSource } from '../commands/registry';
import type { TimelinePanelHandle } from './commands-panel';
import { editTimelineDoc, timelineDoc, type TimelineDocs } from './docs';
import { audioStatusOf, sendAudioMute, type AudioDirector } from './audio-mute';
import { audioOffsetOps, audioVolumeOps, setAudioOps } from './audio-ops';

export type AudioCommandDeps = {
  docs(): TimelineDocs | null;
  panel(): TimelinePanelHandle | null;
  /** The engine side of Mute (tests pass fakes; default: the page's engine client). */
  mute?: {
    get(director?: AudioDirector): boolean;
    send(muted: boolean, director?: AudioDirector): void;
  };
};

export type AudioAnswer =
  | { ok: true; file: string; audio: TimelineAudio | null; muted?: boolean }
  | { ok: false; reason: string; message: string };

type AudioKind = 'set' | 'offset' | 'volume' | 'mute';

const NAME_PROP = {
  type: 'string',
  minLength: 1,
  description: 'The timeline file (default: the one the Timeline panel shows).',
} as const;

const ARGS: Record<AudioKind, Command['args']> = {
  set: {
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: {
          type: ['string', 'null'],
          description: `A project path under audio/ (e.g. audio/track.wav), null removes the audio. ${AUDIO_FORMAT_ADVICE}.`,
        },
        name: NAME_PROP,
      },
      additionalProperties: false,
    },
  },
  offset: {
    schema: {
      type: 'object',
      required: ['tick'],
      properties: {
        tick: {
          type: 'integer',
          description:
            'The timeline tick where the audio second 0 plays (whole tick; negative skips an intro).',
        },
        name: NAME_PROP,
      },
      additionalProperties: false,
    },
  },
  volume: {
    schema: {
      type: 'object',
      required: ['volume'],
      properties: {
        volume: { type: 'number', minimum: 0, maximum: 1, description: 'Volume 0..1 (default 1).' },
        name: NAME_PROP,
      },
      additionalProperties: false,
    },
  },
  mute: {
    schema: {
      type: 'object',
      properties: {
        muted: { type: 'boolean', description: 'Mute (true) / unmute (false); absent toggles.' },
        name: NAME_PROP,
      },
      additionalProperties: false,
    },
    optional: true,
  },
};

const SPECS: Record<AudioKind, { id: string; title: string; label: string }> = {
  set: { id: 'timeline.setAudio', title: 'Timeline: Set the audio file', label: 'Set audio' },
  offset: {
    id: 'timeline.setAudioOffset',
    title: 'Timeline: Set the audio offset (tick)',
    label: 'Audio offset',
  },
  volume: {
    id: 'timeline.setAudioVolume',
    title: 'Timeline: Set the audio volume',
    label: 'Audio volume',
  },
  mute: { id: 'timeline.toggleMute', title: 'Timeline: Mute / unmute the audio', label: 'Mute' },
};

type AudioArgs = {
  file?: string | null;
  tick?: number;
  volume?: number;
  muted?: boolean;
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
      : `${id}: the audio would not be valid: ${m.problems
          .slice(0, 3)
          .map((x) => `${x.path}: ${x.message}`)
          .join('; ')}`,
    { path: ['args'] },
  );
}

const defaultMute: NonNullable<AudioCommandDeps['mute']> = {
  get: (d) => audioStatusOf(d)?.muted === true,
  send: sendAudioMute,
};

/** Run one audio command; throws an ApiError for a bad call, answers a refusal as data. */
export function execAudioCommand(
  deps: AudioCommandDeps,
  kind: AudioKind,
  args: unknown,
): AudioAnswer {
  const spec = SPECS[kind];
  const a = (args ?? {}) as AudioArgs;
  const docs = deps.docs();
  if (!docs) throw createApiError('noEditor', 'the scene is not loaded yet; nothing was edited');
  const panel = deps.panel();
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
  const cur = (): TimelineAudio | null => (timelineDoc(docs, file) ?? asset).audio ?? null;
  const refuse = (reason: string, message: string): AudioAnswer => {
    panel?.clips?.hint(message);
    return { ok: false, reason, message };
  };
  const edit = (ops: ReturnType<typeof setAudioOps>): AudioAnswer => {
    if (ops.length > 0) {
      const e = editTimelineDoc(docs, file, ops, spec.label);
      if (!e.ok) throw applyError(spec.id, file, e);
    }
    return { ok: true, file, audio: cur() };
  };

  if (kind === 'mute') {
    if (!asset.audio) return refuse('no-audio', 'This timeline has no audio (timeline.setAudio)');
    // the panel's Mute button rule: only the director the panel uses for the timeline it shows
    const director = panel?.timeline() === file ? panel.director?.() : undefined;
    if (!director) return refuse('no-director', 'No director plays this timeline: nothing to mute');
    const dir: AudioDirector = { entity: director.entity, component: director.component };
    const mute = deps.mute ?? defaultMute;
    const muted = typeof a.muted === 'boolean' ? a.muted : !mute.get(dir);
    mute.send(muted, dir);
    return { ok: true, file, audio: asset.audio, muted };
  }
  if (kind === 'set') {
    if (a.file === undefined || (a.file !== null && typeof a.file !== 'string'))
      throw createApiError('invalid', `${spec.id}: file must be a path under audio/ or null`, {
        path: ['args', 'file'],
      });
    if (a.file !== null && !isAudioPath(a.file))
      throw createApiError(
        'invalid',
        `${spec.id}: file must be a path under audio/ with a wav / flac / ogg / mp3 / m4a name (e.g. audio/track.wav)`,
        { path: ['args', 'file'] },
      );
    return edit(setAudioOps(asset, a.file));
  }
  if (!asset.audio) return refuse('no-audio', 'This timeline has no audio (timeline.setAudio)');
  if (kind === 'offset') {
    if (typeof a.tick !== 'number' || !Number.isInteger(a.tick))
      throw createApiError('invalid', `${spec.id}: tick must be a whole number`, {
        path: ['args', 'tick'],
      });
    return edit(audioOffsetOps(asset, a.tick));
  }
  if (typeof a.volume !== 'number' || !(a.volume >= 0 && a.volume <= 1))
    throw createApiError('invalid', `${spec.id}: volume must be a number in 0..1`, {
      path: ['args', 'volume'],
    });
  return edit(audioVolumeOps(asset, a.volume));
}

/** The audio commands over `deps`. */
export function audioCommands(deps: AudioCommandDeps): Command[] {
  const enabled = (_a?: unknown, source?: CommandSource) =>
    source === 'api' || deps.panel()?.timeline() != null;
  const reason = 'Open a timeline in the Timeline panel';
  return (Object.keys(SPECS) as AudioKind[]).map(
    (kind) =>
      ({
        id: SPECS[kind].id,
        title: SPECS[kind].title,
        run: (args?: unknown) => execAudioCommand(deps, kind, args),
        enabled,
        disabledReason: reason,
        args: ARGS[kind],
      }) satisfies Command,
  );
}
