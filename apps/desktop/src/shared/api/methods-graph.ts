/**
 * The render graph method of the external API (F3-6, plan f3-render-graph-view.md "MCP /
 * コマンド"): `graph.get` answers what the Render Graph panel shows, as compact JSON. The editor
 * window answers it: it asks the output's `graph.describe` once per call (no polling, the panel
 * need not be open) and joins the last `hud.tick` timings. Pure TS.
 */
import type { ApiMethodSpec } from './protocol';

export type ApiGraphSize = { width: number; height: number };

/** Why a pass is (not) in a view's last frame; same words as the panel's per-view cell. */
export type ApiGraphPassState =
  'ran' | 'not-targeted' | 'queue-off' | 'exclude' | 'off' | 'failed' | 'not-run';

export type ApiGraphPass = {
  name: string;
  queue: string;
  reads: string[];
  writes: string[];
  enabled: boolean;
  failed: boolean;
  /** `compute` and / or `encode`. */
  phases: string[];
  /** One entry per view (or only the asked view). */
  views: Array<{
    view: string;
    state: ApiGraphPassState;
    /** Why not `ran`; null when it ran. */
    reason: string | null;
    /** Rolling mean of `<view>/<pass>` (ms); null when not running there / not measured. */
    gpuMs: number | null;
  }>;
  /** Rolling mean of `compute/<pass>` (ms, once per frame, not part of the per-view time). */
  computeGpuMs: number | null;
  error: { phase: string; message: string; count: number } | null;
  /** validateGraph warnings about this pass (e.g. reads before any pass writes it). */
  warnings: string[];
  /** Shader files / editable functions the pass runs; `files` = the project files defining it. */
  source: {
    shaders?: Array<{ language: string; path: string }>;
    functions?: string[];
    files?: string[];
  } | null;
  /** A pass of the project's `post/` folder: its place and whether it is in the graph; else null. */
  post: {
    point: string;
    priority: number;
    state: 'on' | 'off' | 'waiting' | 'failed';
    /** With `waiting` / `failed`: why. */
    reason?: string;
  } | null;
};

export type ApiGraphResource = {
  name: string;
  kind: 'texture' | 'buffer';
  /** `rgba16float` etc; null for a buffer. */
  format: string | null;
  /** Texture: `{scale}` of the view's render size or fixed `{width, height}`; buffer: `{bytes}`. */
  size: { scale: number } | { width: number; height: number } | { bytes: number };
  mips: number | 'full' | null;
  usage: string[];
  scope: 'view' | 'global';
  external: boolean;
  writers: string[];
  readers: string[];
  /** First write .. last read among the passes that run (a usage interval, not memory reuse). */
  span: { from: string; to: string } | null;
  /** Per view: allocated now; `size` = resolved pixels; `active` = drawn part under dynamic scaling. */
  views: Array<{ view: string; allocated: boolean; size: string | null; active: string | null }>;
};

export type ApiGraphView = {
  name: string;
  ranLastFrame: boolean;
  renderSize: ApiGraphSize;
  scale: number;
  /** Renders on every n-th host frame. */
  divisor: number;
  /** `not-applicable` for the Scene view: it is never dynamically scaled. */
  dynamic: 'on' | 'off' | 'not-applicable';
  /** Dynamic resolution only: the scale and the drawn rect now. */
  activeScale?: number;
  active?: { x: number; y: number; width: number; height: number };
  queues: string[] | null;
  exclude: string[];
};

export type GraphGetResult = {
  version: 1;
  /** The asked view; null = all views. */
  view: string | null;
  gpu: {
    /** `gpu` = timestamp-query times; `none` = not available; null = no `hud.tick` yet. */
    source: 'gpu' | 'none' | null;
    note: string;
  };
  /** Panic action in effect (`off` / `bypass` / `blackout`); bypass excludes the post passes. */
  panic: string | null;
  postFallback: boolean;
  views: ApiGraphView[];
  queues: string[];
  /** Passes in graph order (the graph is linear). */
  passes: ApiGraphPass[];
  resources: ApiGraphResource[];
  /** validateGraph errors / warnings that name no pass. */
  errors: string[];
  warnings: string[];
};

const SIZE = {
  type: 'object',
  required: ['width', 'height'],
  properties: { width: { type: 'number' }, height: { type: 'number' } },
};
const STRINGS = { type: 'array', items: { type: 'string' } };

export const GRAPH_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'graph.get',
    target: 'editor',
    traits: { access: 'read' },
    summary:
      "The output's render graph, as the Render Graph panel shows it: {version, view, gpu, panic, postFallback, views, queues, passes, resources, errors, warnings}. " +
      'passes (graph order; the graph is linear, no reordering): {name, queue, reads, writes, enabled, failed, phases, views: [{view, state, reason, gpuMs}], computeGpuMs, error, warnings, source, post}. state is ran, not-targeted (pass.views), queue-off, exclude (view exclude list; bypass panic excludes the post passes), off, failed or not-run (not in the last frame); reason says why when it did not run. ' +
      'source (null = not described): {shaders?: [{language, path}] (the shader files the pass runs), functions? (editable functions), files? (the project files that define it, e.g. post/<id>.post.json)}. post (null for a pass that is not of the post/ folder): post {point, priority, state, reason?}: point = where it runs (beforeBloom, afterTonemap, final), lower priority first within a point; state on (in the graph), off (its enabled), waiting (for its shader) or failed, reason with the last two. ' +
      'gpuMs is the 16-frame ROLLING MEAN of "<view>/<pass>" in ms (null when not running there, not measured or no timestamp-query: see gpu.source); computeGpuMs is "compute/<pass>" (once per frame, not part of the per-view time). No total is given: the sum over-counts on TBDR GPUs, so add nothing up. ' +
      'resources: {name, kind, format, size ({scale} of the view render size, {width, height} or {bytes}), mips, usage, scope, external, writers, readers, span {from, to} (pass names: first write .. last read among passes that run; a usage interval, not memory reuse, there is no aliasing), views: [{view, allocated, size, active}]}. Buffers only with includeBuffers. ' +
      'views: {name, ranLastFrame, renderSize, scale, divisor, dynamic (on / off / not-applicable), activeScale?, active? (drawn rect under dynamic resolution), queues, exclude}; the Scene view is never dynamically scaled (dynamic: not-applicable). ' +
      'errors / warnings are validateGraph strings that name no pass (per-pass ones are in passes[].warnings). Params: view (a view name: only its cells, spans and sizes), includeBuffers (default false). ' +
      'Asks the output once per call (no polling); fails with noOutput when the output is not running or has no GPU device yet. Typical use: why does a pass not show? Read its views[].state.',
    params: {
      type: 'object',
      properties: { view: { type: 'string' }, includeBuffers: { type: 'boolean' } },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: [
        'version',
        'view',
        'gpu',
        'views',
        'queues',
        'passes',
        'resources',
        'errors',
        'warnings',
      ],
      properties: {
        version: { type: 'integer' },
        view: { type: ['string', 'null'] },
        gpu: {
          type: 'object',
          required: ['source', 'note'],
          properties: { source: { type: ['string', 'null'] }, note: { type: 'string' } },
        },
        panic: { type: ['string', 'null'] },
        postFallback: { type: 'boolean' },
        views: {
          type: 'array',
          items: {
            type: 'object',
            required: [
              'name',
              'ranLastFrame',
              'renderSize',
              'scale',
              'divisor',
              'dynamic',
              'queues',
              'exclude',
            ],
            properties: {
              name: { type: 'string' },
              ranLastFrame: { type: 'boolean' },
              renderSize: SIZE,
              scale: { type: 'number' },
              divisor: { type: 'number' },
              dynamic: { type: 'string' },
              activeScale: { type: 'number' },
              active: { type: 'object' },
              queues: { type: ['array', 'null'], items: { type: 'string' } },
              exclude: STRINGS,
            },
          },
        },
        queues: STRINGS,
        passes: {
          type: 'array',
          items: {
            type: 'object',
            required: [
              'name',
              'queue',
              'reads',
              'writes',
              'enabled',
              'failed',
              'phases',
              'views',
              'computeGpuMs',
              'error',
              'warnings',
              'source',
              'post',
            ],
            properties: {
              name: { type: 'string' },
              queue: { type: 'string' },
              reads: STRINGS,
              writes: STRINGS,
              enabled: { type: 'boolean' },
              failed: { type: 'boolean' },
              phases: STRINGS,
              views: { type: 'array', items: { type: 'object' } },
              computeGpuMs: { type: ['number', 'null'] },
              error: { type: ['object', 'null'] },
              warnings: STRINGS,
              source: {
                type: ['object', 'null'],
                properties: {
                  shaders: {
                    type: 'array',
                    items: {
                      type: 'object',
                      required: ['language', 'path'],
                      properties: { language: { type: 'string' }, path: { type: 'string' } },
                    },
                  },
                  functions: STRINGS,
                  files: STRINGS,
                },
              },
              post: {
                type: ['object', 'null'],
                required: ['point', 'priority', 'state'],
                properties: {
                  point: { type: 'string' },
                  priority: { type: 'number' },
                  state: { enum: ['on', 'off', 'waiting', 'failed'] },
                  reason: { type: 'string' },
                },
              },
            },
          },
        },
        resources: { type: 'array', items: { type: 'object' } },
        errors: STRINGS,
        warnings: STRINGS,
      },
    },
  },
];
