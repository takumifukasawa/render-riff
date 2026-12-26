/**
 * The document methods of the external API (AI03, decision 0021 C / I): scene reads / writes,
 * the selection, the Console and the GLSL diagnostics. Op and scene types come from
 * `@render-riff/scene` only: no renderer / host type appears in these schemas.
 *
 * Routing: `scene.get` is answered by main, which asks the window that owns the layer
 * (`authored`: the editor's document; `runtime`: the output's scene mirror) through the internal
 * methods below (not in the catalogue: a client calling them gets `unknownMethod`). The rest go
 * to the editor.
 */
import type { Scene, SceneOp } from '@render-riff/scene';
import type { ApiMethodSpec } from './protocol';

export type SceneGetParams = { layer: 'authored' | 'runtime' | 'live' };

export type SceneGetResult = {
  layer: 'authored' | 'runtime' | 'live';
  /** The scene revision this document is at (see `SceneApplyResult.seq`); null before any. */
  seq: number | null;
  name: string | null;
  /** Authored: the saved scene (while playing: the authored one under the Play override). */
  scene: Scene;
  playing: boolean;
};

export type SceneApplyParams = { ops: SceneOp[]; label?: string };

export type SceneApplyResult = {
  /**
   * The scene revision after this edit: the `seq` of the batch the editor sends to the output
   * (`sceneDoc.ops`); the output reports the last one it applied (`rr.status`-side `sceneSeq`).
   */
  seq: number;
  /** Play is on: the edit is a temporary override, discarded on Stop (P404). */
  discardedOnStop: boolean;
};

export type SceneKeepParams = { id: string; path: (string | number)[]; keep?: boolean };

export type SceneKeepResult = {
  /** Every value now marked "Keep after Stop" (entity id + scene path). */
  keeps: { id: string; path: (string | number)[] }[];
};

export type SelectionGetResult = { items: { kind: string; id: string }[] };

export type ConsoleReadParams = { after?: number; level?: 'info' | 'warn' | 'error' };

export type ConsoleReadLine = {
  id: number;
  /** ms since epoch. */
  time: number;
  level: 'info' | 'warn' | 'error';
  source: string;
  message: string;
};

export type ConsoleReadResult = {
  lines: ConsoleReadLine[];
  /** Pass this as `after` next time (the newest id in the log, also when `level` hid it). */
  next: number;
  /** Lines the 500-line window already dropped between `after` and the oldest one kept. */
  dropped: number;
  /** AF1: `after` is from before an editor reload: `lines` starts at the reload. */
  reloaded?: true;
};

export type GlslDiagnostic = {
  /** The editable function (`free-particles.acceleration`, `vfx.pointcloud.update`, ...). */
  function: string;
  /** The compiler's label of the file, e.g. `sketches/default/acceleration.glsl` (not a real path: see `path`). */
  file: string;
  /** R704: the absolute path of that file (open it, edit it); `file` is the label only. */
  path: string;
  /** 1-based; null when the compiler gave no position in the user's code. */
  line: number | null;
  col: number | null;
  message: string;
  /** The compiler stage; `Script` for a script exception (RV02, decision 0022 E). */
  stage: string;
  /**
   * RV02, stage `Script`: the component type whose instance threw (`function` names it too; a
   * system's exception has `<module> system` there and no `componentType`).
   */
  componentType?: string;
};

export type DiagnosticsGetResult = { diagnostics: GlslDiagnostic[] };

/** Internal window methods behind `scene.get` and the Console log of external calls. */
export const DOCUMENT_INTERNAL = {
  sceneGetAuthored: 'scene.get.authored',
  sceneGetRuntime: 'scene.get.runtime',
  sceneGetLive: 'scene.get.live',
  apiLog: 'api.log',
} as const;

/** The Console line `api.log` writes for one external call. */
export type ApiLogParams = { method: string; outcome: string; ok: boolean };

const SCENE_SCHEMA = {
  type: 'object',
  description:
    'A scene document (packages/scene: version + entities). Entity components are a list [{id, type, data}] (ids unique within the entity). Scene version 8: an entity has no actor (since 6); its role (Mesh, Light, Camera, ...) is its primary component (the first of a primary type; at most one), its kind is data.kind, and any component may carry data.enabled (absent = on). A particles component runs one VFX lane per entity: data.lane names the effect file vfx/<lane>.vfx.json (or free-particles = effect freeParticles); its live params are vfx.<entity id>.throttle and vfx.<entity id>.<module id>.<param> (since 8). Saved values of one entity (e.g. its colour) over the effect file: data.params {"<module id>": {"<param>": value}} and data.throttle (0..1), the defaults of those live params; a set creates no parent object, so set the first missing one (components.<id>.data.params as a whole when it is absent). A mesh component (data.kind cube, sphere or plane) names its material in data.material (materials/<name>.material.json, see material.list; absent = the default material); its own data.params {"<param>": value} (roughness, metallic, emissive, emissiveIntensity, the params material.get lists) and data.color [r, g, b] win over the material. An sdf component (data.map, data.size) takes the same data.material, data.params and data.color, but without data.material it has no material (not the default one). The scene checks only the shape of data.params (a number, numbers or a boolean each): a value the material does not take is ignored with a Console warning.',
  required: ['version', 'entities'],
  properties: { version: { type: 'integer' }, entities: { type: 'array' } },
} as const;

const OP_SCHEMA = {
  oneOf: [
    {
      type: 'object',
      required: ['op', 'id', 'path'],
      properties: {
        op: { const: 'set' },
        id: { type: 'string' },
        path: {
          type: 'array',
          minItems: 1,
          items: { type: ['string', 'integer'] },
          description:
            'Keys from the entity root. A string key into an array picks the item whose id is that string (components: ["components", "<component id from scene.get>", "data", "<field>"]; the role\'s data too, e.g. a light\'s intensity, or a mesh\'s or SDF object\'s material: ["components", "<id>", "data", "material"] + "<name>"); an integer is an index. A path starting "actor" is refused (scene version 6: use components.<id>.data...; the role is the primary component). data.kind cannot be set alone: set the whole data to switch the kind. ["transform","r"] is the rotation in Euler degrees [x, y, z], order YXZ (roll around Z, then pitch around X, then yaw around Y; +x looks up, +y turns left, +z rolls counter-clockwise seen from behind; scene version 7), kept as given (720 stays 720), each |v| <= 1e6; a quaternion (4 numbers) is refused.',
        },
        value: {
          description:
            'JSON; absent deletes the key. ["components", "<new id>"] + {id, type, data} adds a component; absent removes it.',
        },
      },
      additionalProperties: false,
    },
    {
      type: 'object',
      required: ['op', 'entities'],
      properties: {
        op: { const: 'add' },
        entities: { type: 'array', minItems: 1, items: { type: 'object' } },
        at: { type: 'array', items: { type: 'integer' } },
      },
      additionalProperties: false,
    },
    {
      type: 'object',
      required: ['op', 'id'],
      properties: { op: { const: 'remove' }, id: { type: 'string' } },
      additionalProperties: false,
    },
    {
      type: 'object',
      required: ['op', 'id', 'parent'],
      properties: {
        op: { const: 'reparent' },
        id: { type: 'string' },
        parent: { type: ['string', 'null'] },
        index: { type: 'integer' },
      },
      additionalProperties: false,
    },
  ],
} as const;

const LEVEL = { enum: ['info', 'warn', 'error'] } as const;

export const DOCUMENT_API_METHODS: readonly ApiMethodSpec[] = [
  {
    name: 'scene.get',
    target: 'main',
    traits: { access: 'read' },
    summary:
      'The scene: layer authored (the editor document), runtime (the runtime layer: entities that are not saved with the scene, from the output) or live (the effective entities the output renders: authored + the script override patch, so a script-driven transform / component data value shows its current value; equals authored in Edit). runtime and live accept afterSeq: wait until the output applied that revision (scene.apply seq), as capture does; an afterSeq from before an editor reload fails at once (invalid, data.reason staleSeq); never reached: timeout.',
    params: {
      type: 'object',
      required: ['layer'],
      properties: {
        layer: { enum: ['authored', 'runtime', 'live'] },
        afterSeq: { type: 'integer', minimum: 0, description: 'runtime and live only.' },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['layer', 'seq', 'name', 'scene', 'playing'],
      properties: {
        layer: { enum: ['authored', 'runtime', 'live'] },
        seq: { type: ['integer', 'null'] },
        name: { type: ['string', 'null'] },
        scene: SCENE_SCHEMA,
        playing: { type: 'boolean' },
      },
    },
  },
  {
    name: 'scene.apply',
    target: 'editor',
    traits: { access: 'write', undo: 'app', effects: ['live'] },
    summary:
      'Apply scene ops as ONE undo step (same validation as the inspector); refused with busy (a drag is open), invalid (+ data.path; also for a key the op does not take) or a cap. A set that changes nothing is no undo step (seq stays). A set of a field the timeline holds (Play / Edit Preview) is refused (data.refusal timeline-driven, data.command timeline.keyField + data.commandArgs, data.hint timeline.apply): the API never records keys; key the field with commands.run timeline.keyField {entity, path, value?}, or edit the timeline with timeline.apply. Returns the scene revision seq.',
    params: {
      type: 'object',
      required: ['ops'],
      properties: {
        ops: { type: 'array', minItems: 1, items: OP_SCHEMA },
        label: { type: 'string', description: 'The undo step name.' },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['seq', 'discardedOnStop'],
      properties: { seq: { type: 'integer' }, discardedOnStop: { type: 'boolean' } },
    },
  },
  {
    name: 'scene.keep',
    target: 'editor',
    // a mark; Stop writes the marked values as one undo step
    traits: { access: 'write', undo: 'app', effects: [] },
    summary:
      'Play only: mark (default) or unmark (keep: false) a value to be written to the authored scene when Play stops, as one undo step "Keep after Stop"; other Play edits are dropped as always. A script-driven value is kept at its value at Stop. id + path as a scene.apply set op (e.g. ["transform","t"], ["components","<component id>","data","color"], ["components","<component id>","data"]). invalid (+ data.path) when not playing (keep: false too) or the value to mark does not exist. Returns every mark held.',
    params: {
      type: 'object',
      required: ['id', 'path'],
      properties: {
        id: { type: 'string', minLength: 1 },
        path: { type: 'array', minItems: 1, items: { type: ['string', 'integer'] } },
        keep: { type: 'boolean', description: 'false unmarks (default true).' },
      },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['keeps'],
      properties: {
        keeps: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'path'],
            properties: {
              id: { type: 'string' },
              path: { type: 'array', items: { type: ['string', 'integer'] } },
            },
          },
        },
      },
    },
  },
  {
    name: 'selection.get',
    target: 'editor',
    traits: { access: 'read' },
    summary:
      'The editor selection (kind + id, in selection order); an entity that is gone is left out.',
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: ['items'],
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            required: ['kind', 'id'],
            properties: { kind: { type: 'string' }, id: { type: 'string' } },
          },
        },
      },
    },
  },
  {
    name: 'console.read',
    target: 'editor',
    traits: { access: 'read' },
    summary:
      'Console lines newer than the cursor `after` (a line id), at least `level`; `dropped` counts lines that fell out of the 500-line window. reloaded: true = the cursor is from before an editor reload: every line since the reload is returned, and lines written between the cursor and the reload are lost (not in dropped, their number is unknown). Omit after (or 0) to read from the start.',
    params: {
      type: 'object',
      properties: { after: { type: 'integer', minimum: 0 }, level: LEVEL },
      additionalProperties: false,
    },
    result: {
      type: 'object',
      required: ['lines', 'next', 'dropped'],
      properties: {
        lines: {
          type: 'array',
          items: {
            type: 'object',
            required: ['id', 'time', 'level', 'source', 'message'],
            properties: {
              id: { type: 'integer' },
              time: { type: 'number' },
              level: LEVEL,
              source: { type: 'string' },
              message: { type: 'string' },
            },
          },
        },
        next: { type: 'integer' },
        dropped: { type: 'integer' },
        reloaded: {
          const: true,
          description: 'Only when `after` is from before an editor reload.',
        },
      },
    },
  },
  {
    name: 'diagnostics.get',
    target: 'editor',
    traits: { access: 'read' },
    summary:
      'Structured GLSL errors per editable function (function, file, path, line, col, message, stage), then the script exceptions of the current run (stage Script: componentType, message, file / line when known, else empty file / null line).',
    params: { type: 'object', properties: {}, additionalProperties: false },
    result: {
      type: 'object',
      required: ['diagnostics'],
      properties: {
        diagnostics: {
          type: 'array',
          items: {
            type: 'object',
            required: ['function', 'file', 'path', 'line', 'col', 'message', 'stage'],
            properties: {
              function: { type: 'string' },
              file: { type: 'string' },
              path: { type: 'string' },
              line: { type: ['integer', 'null'] },
              col: { type: ['integer', 'null'] },
              message: { type: 'string' },
              stage: { type: 'string' },
              componentType: { type: 'string' },
            },
          },
        },
      },
    },
  },
];
