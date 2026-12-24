/**
 * P401 (decision 0015 addendum Q68): the **Post Process Volume** actor (`postProcess`, core,
 * infinite extent only). Its data holds the Post (bloom, tonemap, exposure) and Grade (recolor,
 * blackout, vignette, chromatic aberration, LUT, user values) settings that were global params
 * before scene version 4, and (FP1) the full fragment pass's (`fullpass.*`). Pure: no params package, no GPU.
 *
 * Data: nested by the param id's dot path (`bloom.intensity` -> `data.bloom.intensity`,
 * `grade.recolor.amount` -> `data.grade.recolor.amount`), plus `enabled` (absent = on) and the LUT
 * file `data.grade.lut.path` (not a param: the `grade.lut` command loads it). A field is
 * `Animatable`: a literal (the authored value) or `{ param: <its own param id> }` (the field has
 * no authored value: the live param is the only value, as before P401). An absent field is the
 * default.
 *
 * **Live vs authored (the param-ref rule)**: the params `bloom.*`, `tonemap.*`, `grade.*`,
 * `fullpass.*` stay the output's live values (MIDI, the command palette's `param.set`, the test hooks move them;
 * never an undo step, never written into the scene). The output pushes the winning volume's
 * authored values into those params only when an authored value CHANGES (an inspector edit, undo /
 * redo, a scene load) or the winning volume changes (`stepPostVolumeSync`); a live move then stays
 * until the next authored change of that field. Saving the scene never reads the params, so a show
 * never rewrites the saved scene.
 *
 * **Which volume**: the first enabled, registered `postProcess` actor in hierarchy order wins
 * (no blending yet, no bounded volumes); none = the neutral post (`NEUTRAL_POST_VALUES`: bloom
 * off, the rest at the defaults, no LUT).
 */
import { isPlainObject } from './checks';
import { buildIndex, componentEnabled, traverse } from './hierarchy';
import { primaryData, roleOf } from './role';
import { registerAddPreset, registerComponentType, type SceneRegistry } from './registry';
import type { Entity, JsonObject, Scene } from './types';

export const POST_PROCESS_ACTOR = 'postProcess';
/** The default scene's volume (also the Add preset's reserved id). */
export const POST_PROCESS_ENTITY_ID = 'post-process';
export const POST_PROCESS_LABEL = 'Post Process Volume';
/** The LUT file field (`grade.lut.path`; the last-good params use the same id). */
export const POST_LUT_PATH_ID = 'grade.lut.path';
/** Longest LUT path kept in a volume. */
export const MAX_POST_LUT_PATH = 512;

/** A post value as the params store it. */
export type PostValue = boolean | number | string | number[];

export type PostFieldKind = 'bool' | 'float' | 'int' | 'enum' | 'color';
export type PostFieldDef = {
  /** The global param id the field authors (`bloom.intensity`). */
  id: string;
  kind: PostFieldKind;
  default: PostValue;
  /** `enum` options. */
  options?: readonly string[];
};

const f = (id: string, value: number): PostFieldDef => ({ id, kind: 'float', default: value });
const b = (id: string, value: boolean): PostFieldDef => ({ id, kind: 'bool', default: value });
const e = (id: string, value: string, options: readonly string[]): PostFieldDef => ({
  id,
  kind: 'enum',
  default: value,
  options,
});
const c = (id: string, value: number[]): PostFieldDef => ({ id, kind: 'color', default: value });

/** Tonemap curves (= render-graph `TONEMAP_MODES`; an app test keeps both lists equal). */
export const POST_TONEMAP_MODES = ['aces', 'narkowicz', 'neutral', 'none'] as const;

/** The full pass's placement and blend (= features `FULL_PASS_MODES` / `FULL_PASS_BLENDS`; tested equal). */
export const POST_FULL_PASS_MODES = ['scene', 'post'] as const;
export const POST_FULL_PASS_BLENDS = ['replace', 'add'] as const;

/**
 * Every authored field in inspector order. Ids, kinds, defaults and enum options equal the host
 * post param declarations (apps/desktop host/post-params.ts; a test there keeps them equal).
 */
export const POST_PROCESS_FIELDS: readonly PostFieldDef[] = [
  b('bloom.enabled', true),
  f('bloom.threshold', 1),
  f('bloom.knee', 0.5),
  f('bloom.intensity', 1),
  f('bloom.spread', 0.7),
  c('bloom.tint', [1, 1, 1]),
  { id: 'bloom.levels', kind: 'int', default: 7 },
  e('tonemap.mode', 'aces', POST_TONEMAP_MODES),
  f('tonemap.exposure', 0),
  b('grade.recolor.enabled', false),
  f('grade.recolor.amount', 1),
  c('grade.recolor.dark', [0.02, 0.02, 0.08]),
  c('grade.recolor.mid', [0.6, 0.15, 0.35]),
  c('grade.recolor.light', [1, 0.9, 0.6]),
  f('grade.blackout', 0),
  f('grade.vignette.intensity', 0),
  f('grade.vignette.smoothness', 0.6),
  f('grade.ca.amount', 0),
  f('grade.ca.radial', 1),
  f('grade.lut.strength', 0),
  f('grade.user0', 0),
  f('grade.user1', 0),
  f('grade.user2', 0),
  f('grade.user3', 0),
  b('fullpass.enabled', false),
  e('fullpass.mode', 'scene', POST_FULL_PASS_MODES),
  e('fullpass.blend', 'replace', POST_FULL_PASS_BLENDS),
  f('fullpass.scale', 1),
  f('fullpass.p0', 0),
  f('fullpass.p1', 0),
  f('fullpass.p2', 0),
  f('fullpass.p3', 0),
  f('fullpass.p4', 0),
  f('fullpass.p5', 0),
  f('fullpass.p6', 0),
  f('fullpass.p7', 0),
  b('aa.fxaa', false),
];

const FIELD_BY_ID: ReadonlyMap<string, PostFieldDef> = new Map(
  POST_PROCESS_FIELDS.map((x) => [x.id, x]),
);

export function postFieldDef(id: string): PostFieldDef | undefined {
  return FIELD_BY_ID.get(id);
}

/** The data path of a field id inside the volume's data (`grade.lut.path` -> grade / lut / path). */
export const postFieldPath = (id: string): string[] => id.split('.');

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** A literal of the field's kind. */
export function isPostFieldValue(def: PostFieldDef, v: unknown): v is PostValue {
  switch (def.kind) {
    case 'bool':
      return typeof v === 'boolean';
    case 'float':
      return typeof v === 'number' && Number.isFinite(v);
    case 'int':
      return typeof v === 'number' && Number.isInteger(v);
    case 'enum':
      return typeof v === 'string' && (def.options ?? []).includes(v);
    case 'color':
      return (
        Array.isArray(v) &&
        v.length === 3 &&
        v.every((x) => typeof x === 'number' && Number.isFinite(x))
      );
  }
}

/** `{ param: id }` naming the field's own param. */
export function isOwnParamRef(id: string, v: unknown): v is { param: string } {
  return isPlainObject(v) && Object.keys(v).length === 1 && v['param'] === id;
}

/** The raw value at `id`'s path in `data` (undefined when absent). */
export function postFieldRaw(data: JsonObject, id: string): unknown {
  let cur: unknown = data;
  for (const k of postFieldPath(id)) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[k];
  }
  return cur;
}

function setPath(data: JsonObject, path: readonly string[], value: unknown): void {
  let cur: Record<string, unknown> = data;
  for (const k of path.slice(0, -1)) {
    if (!isPlainObject(cur[k])) cur[k] = {};
    cur = cur[k] as Record<string, unknown>;
  }
  cur[path[path.length - 1]!] = value;
}

/**
 * The data of a volume holding `values` (by param id; a missing or ill-typed value = the field's
 * default; `grade.lut.path` = the LUT file). Used for a new volume (no values: the defaults) and by
 * the v3 -> v4 migration (the last-good params: the values the app had).
 */
export function postProcessData(values: Readonly<Record<string, unknown>> = {}): JsonObject {
  const data: JsonObject = { enabled: true };
  for (const def of POST_PROCESS_FIELDS) {
    const v = values[def.id];
    setPath(data, postFieldPath(def.id), clone(isPostFieldValue(def, v) ? v : def.default));
  }
  const lut = values[POST_LUT_PATH_ID];
  setPath(
    data,
    postFieldPath(POST_LUT_PATH_ID),
    typeof lut === 'string' && lut.length <= MAX_POST_LUT_PATH ? lut : '',
  );
  return data;
}

/** Why `data` is not a volume's (registry `validate`), or null. Absent fields = defaults. */
export function postProcessProblem(data: JsonObject): string | null {
  if ('enabled' in data && typeof data['enabled'] !== 'boolean') return 'enabled must be a boolean';
  for (const def of POST_PROCESS_FIELDS) {
    const v = postFieldRaw(data, def.id);
    if (v === undefined || isPostFieldValue(def, v) || isOwnParamRef(def.id, v)) continue;
    const want =
      def.kind === 'enum'
        ? `one of ${(def.options ?? []).join(', ')}`
        : def.kind === 'color'
          ? '3 finite numbers'
          : def.kind === 'int'
            ? 'an integer'
            : def.kind === 'bool'
              ? 'a boolean'
              : 'a finite number';
    return `${def.id} must be ${want} or {param: "${def.id}"}`;
  }
  const lut = postFieldRaw(data, POST_LUT_PATH_ID);
  if (lut !== undefined && (typeof lut !== 'string' || lut.length > MAX_POST_LUT_PATH))
    return `${POST_LUT_PATH_ID} must be a string up to ${MAX_POST_LUT_PATH} chars`;
  return null;
}

/** Registers the Post Process Volume type and its Add preset (Effects group). */
export function registerPostProcessType(r: SceneRegistry): void {
  registerComponentType(r, {
    primary: true,
    addable: true,
    id: POST_PROCESS_ACTOR,
    label: POST_PROCESS_LABEL,
    icon: 'post-process',
    owner: 'core',
    // X1 (0030 §2): the volume's values feed the post chain; tone mapping is its always-on stage
    feature: 'post.tonemap',
    defaultData: () => postProcessData(),
    validate: (d) => postProcessProblem(d),
  });
  registerAddPreset(r, {
    owner: 'core',
    id: 'post-process-volume',
    label: POST_PROCESS_LABEL,
    group: 'Effects',
    component: POST_PROCESS_ACTOR,
    defaultId: POST_PROCESS_ENTITY_ID,
  });
}

/** The scene's volumes (registered `postProcess` actors) in hierarchy order. */
export function postVolumes(scene: Scene, r: SceneRegistry): Entity[] {
  if (!r.components.has(POST_PROCESS_ACTOR)) return [];
  return traverse(buildIndex(scene)).filter((e) => {
    const role = roleOf(e, r);
    return role.kind === 'primary' && role.type === POST_PROCESS_ACTOR;
  });
}

/** The winning volume: the first enabled one in hierarchy order, or null (neutral post). */
export function winningPostVolume(scene: Scene, r: SceneRegistry): Entity | null {
  return postVolumes(scene, r).find((e) => componentEnabled(primaryData(e))) ?? null;
}

/** No volume: bloom off, the rest at the defaults, no LUT. */
export const NEUTRAL_POST_VALUES: Readonly<Record<string, PostValue>> = Object.freeze({
  ...Object.fromEntries(POST_PROCESS_FIELDS.map((d) => [d.id, d.default])),
  'bloom.enabled': false,
});

export type PostVolumeValues = {
  /** Authored values by param id (fields that reference their param are not in it). */
  values: Record<string, PostValue>;
  /** Fields that are `{ param }` refs: the live param is their only value. */
  live: string[];
  /** The LUT file ('' = none). */
  lutPath: string;
};

/** What `volume` authors (null = the neutral post). */
export function postVolumeValues(volume: Entity | null): PostVolumeValues {
  if (!volume) return { values: clone({ ...NEUTRAL_POST_VALUES }), live: [], lutPath: '' };
  const data = primaryData(volume) ?? {};
  const values: Record<string, PostValue> = {};
  const live: string[] = [];
  for (const def of POST_PROCESS_FIELDS) {
    const v = postFieldRaw(data, def.id);
    if (isOwnParamRef(def.id, v)) live.push(def.id);
    else values[def.id] = clone(isPostFieldValue(def, v) ? v : def.default);
  }
  const lut = postFieldRaw(data, POST_LUT_PATH_ID);
  return { values, live, lutPath: typeof lut === 'string' ? lut : '' };
}

/**
 * The output's push state: what it last wrote into the live params from the scene. `winner`
 * undefined = no scene seen yet (the params hold their defaults); null = the neutral post.
 */
export type PostVolumeSync = {
  winner: string | null | undefined;
  applied: Map<string, PostValue>;
  lutPath: string;
  /**
   * RB02: fields whose authored value is `{ param }` that a script writes now (the effective
   * scene has a literal): the live param just before the first write, given back when the
   * writer goes (Stop / Restart / destroy / remove).
   */
  scriptSaved: Map<string, PostValue>;
};

export function createPostVolumeSync(): PostVolumeSync {
  return {
    winner: undefined,
    applied: new Map(POST_PROCESS_FIELDS.map((d) => [d.id, clone(d.default)])),
    lutPath: '',
    scriptSaved: new Map(),
  };
}

/**
 * RB02: what `stepPostVolumeSync` needs to give a `{ param }` field its live value back after a
 * script wrote it: the authored scene (`scene` is then the effective one) and the live params.
 */
export type PostVolumeSyncOptions = {
  authored: Scene;
  live: (id: string) => PostValue | undefined;
};

export type PostVolumePush = {
  /** Params to set (param id, authored value). */
  set: [string, PostValue][];
  /** The LUT file to load ('' clears), or null to leave it. */
  lut: string | null;
};

const same = (a: PostValue | undefined, b: PostValue): boolean =>
  Array.isArray(a) && Array.isArray(b)
    ? a.length === b.length && a.every((x, i) => x === b[i])
    : a === b;

/**
 * The param writes for `scene` (pure apart from updating `s`). The first scene: the values that
 * differ from the params' defaults. Another winning volume (or none): all of its values and the
 * LUT. The same volume: only the fields whose authored value changed since the last push, so a
 * live MIDI / palette move of any other field stays. A `{ param }` field is never pushed.
 *
 * RB02 (decision 0022 C): with `opts`, `scene` is the effective scene (script writes applied). A
 * script write over a field authored as `{ param }` is pushed like any value; the live param
 * before its first write is kept and pushed back once the field is `{ param }` again (the writer
 * went), as Stop gives back any other written value. An authored edit (literal -> `{ param }`)
 * still pushes nothing (P401). The field becoming a literal some other way (Keep after Stop
 * bakes it, another winner authors it) forgets the kept value (the literal is pushed as above).
 */
export function stepPostVolumeSync(
  s: PostVolumeSync,
  scene: Scene,
  r: SceneRegistry,
  opts?: PostVolumeSyncOptions,
): PostVolumePush {
  const volume = winningPostVolume(scene, r);
  const winner = volume?.id ?? null;
  const { values, live, lutPath } = postVolumeValues(volume);
  const all = s.winner !== undefined && s.winner !== winner;
  const authoredVolume =
    opts && volume ? (opts.authored.entities.find((e) => e.id === volume.id) ?? null) : null;
  const authoredRef = (id: string): boolean =>
    authoredVolume !== null &&
    isOwnParamRef(id, postFieldRaw(primaryData(authoredVolume) ?? {}, id));
  const set: [string, PostValue][] = [];
  // RB02: a field the writer left (`{ param }` again in the effective scene): its value back
  for (const [id, before] of [...s.scriptSaved]) {
    if (id in values && !all && authoredRef(id)) continue; // still written
    s.scriptSaved.delete(id);
    if (live.includes(id)) set.push([id, before]);
  }
  for (const [id, v] of Object.entries(values)) {
    if (opts && !s.scriptSaved.has(id) && authoredRef(id)) {
      // RB02: a script's first write over a `{ param }` field: keep the live value it replaces
      const before = opts.live(id);
      if (before !== undefined) s.scriptSaved.set(id, clone(before));
    }
    if (all || !same(s.applied.get(id), v)) set.push([id, v]);
    s.applied.set(id, v);
  }
  // a ref field: forget its last push, so turning it back into a literal pushes it
  for (const id of live) s.applied.delete(id);
  const lut = all || lutPath !== s.lutPath ? lutPath : null;
  s.winner = winner;
  s.lutPath = lutPath;
  return { set, lut };
}
