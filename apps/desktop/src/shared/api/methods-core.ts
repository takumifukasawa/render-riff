/**
 * The core methods of the external API (AI01, decision 0021 C): `rr.hello` and `rr.status`, both
 * answered by main. `rr.status` asks each window for its part through the internal methods below
 * (not in the public catalogue: a client calling them gets `unknownMethod`).
 */
import type { ApiMethodSpec } from './protocol';

export type ApiHelloParams = { token: string };

export type ApiHelloResult = {
  app: { name: 'render-riff'; version: string; mode: 'dev' | 'packaged' };
  apiVersion: number;
  /** Every public method: `hash` changes when its params / result schema change. */
  methods: { name: string; hash: string }[];
};

export type ApiWindowState = 'up' | 'down';

/** The editor window's part of `rr.status`. */
export type EditorStatusPart = {
  /** The open scene's name (null until the scene is loaded). */
  scene: string | null;
  /** The editor's Play state (it owns Play: P404). */
  playing: boolean;
  /** Error lines in the editor's Console (bounded window of 500 lines). */
  errors: number;
};

/** The output window's part of `rr.status`. */
export type OutputStatusPart = {
  engine: { state: string; message?: string };
  /** The Play state the output runs in (mirrored from the editor). */
  playing: boolean;
  panic: string;
  /**
   * AI03: the last scene revision (the editor's `seq`, `scene.apply`'s result) the output applied
   * to the scene it renders; null before the editor's first snapshot.
   */
  sceneSeq: number | null;
};

/** `rr.status` (read-only). A field from a window that is down is null. */
export type ApiStatus = {
  app: { version: string; mode: 'dev' | 'packaged' };
  project: { root: string; name: string };
  scene: { name: string } | null;
  engine: { state: string; message?: string } | null;
  playing: boolean | null;
  errors: number | null;
  panic: string | null;
  windows: { editor: ApiWindowState; output: ApiWindowState };
};

/** Internal window methods behind `rr.status` (main -> window only). */
export const API_INTERNAL = {
  editorStatus: 'rr.status.editor',
  outputStatus: 'rr.status.output',
} as const;

const NULLABLE_STRING = { type: ['string', 'null'] } as const;

export const CORE_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'rr.hello',
    target: 'main',
    traits: { access: 'read' },
    summary: 'Authenticate with the token of the discovery file; lists the methods.',
    params: {
      type: 'object',
      required: ['token'],
      properties: { token: { type: 'string' } },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['app', 'apiVersion', 'methods'],
      properties: {
        app: {
          type: 'object',
          properties: {
            name: { const: 'render-riff' },
            version: { type: 'string' },
            mode: { enum: ['dev', 'packaged'] },
          },
        },
        apiVersion: { type: 'integer' },
        methods: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'hash'],
            properties: { name: { type: 'string' }, hash: { type: 'string' } },
          },
        },
      },
    },
  },
  {
    name: 'rr.status',
    target: 'main',
    traits: { access: 'read' },
    summary:
      'App / project / scene, engine status, playing, Console error count, panic state (read-only).',
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: ['app', 'project', 'scene', 'engine', 'playing', 'errors', 'panic', 'windows'],
      properties: {
        app: {
          type: 'object',
          properties: { version: { type: 'string' }, mode: { enum: ['dev', 'packaged'] } },
        },
        project: {
          type: 'object',
          properties: { root: { type: 'string' }, name: { type: 'string' } },
        },
        scene: {
          type: ['object', 'null'],
          properties: { name: { type: 'string' } },
        },
        engine: {
          type: ['object', 'null'],
          properties: { state: { type: 'string' }, message: { type: 'string' } },
        },
        playing: { type: ['boolean', 'null'] },
        errors: { type: ['integer', 'null'] },
        panic: { ...NULLABLE_STRING, enum: ['off', 'bypass', 'blackout', null] },
        windows: {
          type: 'object',
          properties: {
            editor: { enum: ['up', 'down'] },
            output: { enum: ['up', 'down'] },
          },
        },
      },
    },
  },
];
