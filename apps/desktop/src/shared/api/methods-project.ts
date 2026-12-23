/**
 * The project methods of the external API (SB04, decision 0022 E): `project.writeTypes` rewrites
 * `<project>/.render-riff/types/` (the `.d.ts` of the core and the enabled modules) and creates
 * `tsconfig.json` when the project has none. Answered by main; the app also does it on project
 * open and when the set of enabled modules changes.
 */
import {
  AUDIO_DIR,
  AUDIO_EXTENSIONS,
  AUDIO_FORMAT_ADVICE,
  type AudioFileEntry,
} from '../audio-files';
import type { ApiMethodSpec } from './protocol';

export type ProjectWriteTypesResult = {
  /** Absolute folder the types are in. */
  dir: string;
  /** Modules with a `.d.ts` now (the core is always there). */
  modules: string[];
  /** Enabled modules the app has no types for. */
  skipped: string[];
  /** Files under `dir` (relative, sorted). */
  files: string[];
  /** `created` = a tsconfig.json was written now; `kept` = the project's own stays untouched. */
  tsconfig: 'created' | 'kept';
  /** Set while `.gitignore` does not ignore `.render-riff` (the app never edits it). */
  gitignoreHint: string | null;
};

/** CA2 (decision 0037 §2.1): `project.listAudio`. */
export type ProjectListAudioResult = {
  /** The project folder the files are in (`audio`). */
  dir: string;
  /** Listed formats (lower-case extensions). */
  formats: string[];
  files: AudioFileEntry[];
  /** A cap (file count / depth) cut the listing short. */
  truncated: boolean;
};

/** The audio formats `project.listAudio` lists, as the result carries them. */
export const LISTED_AUDIO_FORMATS: readonly string[] = AUDIO_EXTENSIONS;

export const PROJECT_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'project.writeTypes',
    target: 'main',
    traits: { access: 'write', undo: 'none', effects: ['file'] },
    summary:
      "Rewrite <project>/.render-riff/types/ (type definitions of 'render-riff' and the enabled 'render-riff/<module>'; a module that is off gets none) and create tsconfig.json when the project has none (an existing one is never touched). Run it after writing scripts that import a module the editor reports as not found.",
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: ['dir', 'modules', 'skipped', 'files', 'tsconfig', 'gitignoreHint'],
      properties: {
        dir: { type: 'string' },
        modules: { type: 'array', items: { type: 'string' } },
        skipped: { type: 'array', items: { type: 'string' } },
        files: { type: 'array', items: { type: 'string' } },
        tsconfig: { enum: ['created', 'kept'] },
        gitignoreHint: { type: ['string', 'null'] },
      },
    },
  },
  {
    name: 'project.listAudio',
    target: 'main',
    traits: { access: 'read' },
    summary: `List the audio files in <project>/audio/ (wav, flac, ogg, mp3, m4a; sub-folders too): each file is the project-relative path under ${AUDIO_DIR}/ (what a timeline's audio.file holds), its size in bytes and its modification time. Put a file there (copy it in or drop it on the Project panel) and it is listed within a moment. ${AUDIO_FORMAT_ADVICE}.`,
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: ['dir', 'formats', 'files', 'truncated'],
      properties: {
        dir: { type: 'string' },
        formats: { type: 'array', items: { type: 'string' } },
        files: {
          type: 'array',
          items: {
            type: 'object',
            required: ['file', 'name', 'bytes', 'mtimeMs'],
            properties: {
              file: { type: 'string' },
              name: { type: 'string' },
              bytes: { type: 'number' },
              mtimeMs: { type: 'number' },
            },
          },
        },
        truncated: { type: 'boolean' },
      },
    },
  },
];
