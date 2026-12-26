/**
 * The export methods of the external API (F6-8, plan f6-export): `export.check` answers the
 * report of exporting the open scene for the web player without writing anything; `export.run`
 * writes the folder and answers the same report. Answered by main (main/api/export-handlers.ts),
 * which first asks the editor window what only the windows know (`EXPORT_INTERNAL.gather`: the
 * open scene's name, the output's shader table and settings; `shared/export/report.ts`).
 */
import type { ApiMethodSpec } from './protocol';

/** Internal editor method behind `export.check` / `export.run`. */
export const EXPORT_INTERNAL = {
  /**
   * Params `{ open?: boolean, lease?: string }`: open = hold the Stage 3 view under `lease`,
   * opening it when closed and waiting for its compiles (F6-11, F6-R2).
   */
  gather: 'export.gather',
  /** Params `{ lease }`: gives the lease back; the view closes when no lease is left (F6-R2). */
  release: 'export.release',
} as const;

/** How long main waits for the editor's `export.gather` (it flushes the scene and asks the output). */
export const EXPORT_GATHER_TIMEOUT_MS = 90_000;

const lines = { type: 'array', items: { type: 'string' } } as const;
const placed = {
  type: 'array',
  items: {
    type: 'object',
    required: ['element', 'message'],
    properties: { element: { type: 'string' }, message: { type: 'string' } },
  },
} as const;
const files = {
  type: 'array',
  items: {
    type: 'object',
    required: ['element', 'path', 'message'],
    properties: {
      element: { type: 'string' },
      path: { type: 'string' },
      message: { type: 'string' },
    },
  },
} as const;

const REPORT_SCHEMA = {
  type: 'object',
  required: ['ok', 'profile', 'scene', 'problems', 'fit', 'warnings', 'notes', 'size', 'written'],
  properties: {
    ok: { type: 'boolean' },
    profile: { type: 'string' },
    scene: { type: 'string' },
    problems: {
      type: 'object',
      required: ['scene', 'missing', 'refused', 'shaders', 'scripts', 'player', 'folder'],
      properties: {
        scene: lines,
        missing: files,
        refused: files,
        shaders: placed,
        scripts: placed,
        player: lines,
        folder: { type: ['string', 'null'] },
      },
    },
    fit: {
      type: 'array',
      items: {
        type: 'object',
        required: ['element', 'degrade', 'message'],
        properties: {
          element: { type: 'string' },
          degrade: { enum: ['dropped', 'runs-without-input', 'unsupported'] },
          message: { type: 'string' },
        },
      },
    },
    warnings: lines,
    notes: lines,
    size: {
      type: 'object',
      required: ['files', 'bytes', 'playerBytes', 'audioBytes', 'textureBytes', 'dataBytes'],
      properties: {
        files: { type: 'number' },
        bytes: { type: 'number' },
        playerBytes: { type: 'number' },
        audioBytes: { type: 'number' },
        textureBytes: { type: 'number' },
        dataBytes: { type: 'number' },
      },
    },
    written: {
      type: ['object', 'null'],
      required: ['dir', 'files'],
      properties: { dir: { type: 'string' }, files: { type: 'number' } },
    },
  },
} as const;

const REPORT_TEXT =
  'The report: `ok` (nothing stops the export), `problems` (what stops it: an unreadable scene, files the scene references that are missing, secrets / absolute paths, a failed shader compile or a function whose file differs from what the output runs, scripts a browser cannot run, the folder), `fit` (what the webgpu-player target lacks for the scene, e.g. iPhone input: exported anyway and runs without it), `warnings` (sizes, audio formats, the sources become public) and `size`.';

export const EXPORT_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'export.check',
    target: 'main',
    traits: { access: 'read' },
    summary: `Dry run of exporting the open scene and its timelines as a static web player folder (WebGPU browsers): nothing is written. ${REPORT_TEXT} Save and apply edited shaders first: the export ships what the output runs.`,
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: REPORT_SCHEMA,
  },
  {
    name: 'export.run',
    target: 'main',
    // live: opens the Stage 3 view for its compiles when it is closed
    traits: { access: 'write', undo: 'none', effects: ['live', 'file'] },
    summary: `Export the open scene and its timelines as a static web player folder: index.html, the player's JS, the scene data, GLSL, the compiled shader table, scripts as JS, LUT and audio. \`dir\` is an absolute folder outside the project and the app data folder: missing, empty, or holding a previous export (only the files that export listed are replaced). A problem stops it before anything is written (\`ok\` false, \`written\` null). The folder must be served over http(s) to be opened. ${REPORT_TEXT}`,
    params: {
      type: 'object',
      required: ['dir'],
      properties: { dir: { type: 'string', description: 'Absolute path of the export folder.' } },
      additionalProperties: false,
    },
    result: REPORT_SCHEMA,
  },
];
