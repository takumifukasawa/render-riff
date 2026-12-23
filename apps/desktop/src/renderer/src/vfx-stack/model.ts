/**
 * VFX stack panel model (G3-2, docs/plans/completed/g3-vfx-stack-ui.md): pure functions from the
 * effect document + module descriptions to what the panel shows, and one function per UI
 * operation that returns the ops for ONE `vfx.apply` (= one undo step). No layout, no
 * placement, no I/O. Plain data + functions.
 *
 * This file imports nothing: the editor must not import `@render-riff/vfx` (x1-boundary C1 /
 * C2), so the shapes below are structural copies of the parts of `EffectDef` / `VfxModuleInfo` /
 * `VfxParamInfo` (`packages/vfx/src/effect-api.ts`, `schema.ts`) the panel reads. A real
 * `vfx.get` document and `vfx.blocks` modules are assignable to them.
 *
 * `enabled` (G3-0 adds it to `EffectModule`): typed here as optional; absent means on.
 */

// ---------------------------------------------------------------------------------- input shapes

export type StackStage = 'emitter' | 'initialize' | 'update' | 'render';
export const STACK_STAGES: readonly StackStage[] = ['emitter', 'initialize', 'update', 'render'];

export type StackParamBinding = { bind: string } | { expr: string };
export type StackParamValue = number | boolean | string | StackParamBinding;

export type StackModule = {
  id: string;
  module: string;
  params?: Record<string, StackParamValue>;
  /** G3-0. Absent = on. */
  enabled?: boolean;
  /** VX1, `Value` only: [min, max] of its param `value`. */
  range?: ValueRange;
};

/** VX1: a named value; it writes its param `value` to `local.<its id>`. */
export const VALUE_MODULE = 'Value';
export type ValueRange = readonly [min: number, max: number];

export type StackDoc = {
  [S in StackStage]: readonly StackModule[];
};

/** `VfxParamInfo` (a module's param declaration; the custom module's one comes from `vfx.get`). */
export type StackParamInfo = {
  name: string;
  type: 'float' | 'int' | 'bool' | 'enum';
  doc: string;
  unit?: string;
  default: number | boolean | string;
  min?: number;
  max?: number;
  options?: readonly string[];
  codegen?: true;
  /** VO1: one channel of a linear RGB colour (the module's params with this `name`). */
  color?: { name: string; channel: 'r' | 'g' | 'b' };
};

/** `VfxModuleInfo`; custom module files (`<name>.glsl`) are described the same way. */
export type StackModuleInfo = {
  module: string;
  stage: StackStage;
  doc: string;
  reads: readonly string[];
  writes: readonly string[];
  params: readonly StackParamInfo[];
  positionSource?: true;
  kills?: true;
};

// ---------------------------------------------------------------------------------- output shapes

/** Which operations a row offers (the UI leaves the rest out / disabled; the column stays). */
export type RowAllows = {
  toggle: boolean;
  remove: boolean;
  duplicate: boolean;
  moveUp: boolean;
  moveDown: boolean;
  /** Swap the module for another one of the stage (`set [stage, 0]`): single-module rows. */
  replace: boolean;
};

export type ParamMode = 'value' | 'bind' | 'expr';

export type ParamRowModel = {
  name: string;
  type: StackParamInfo['type'];
  doc: string;
  unit?: string;
  min?: number;
  max?: number;
  options?: readonly string[];
  color?: StackParamInfo['color'];
  codegen: boolean;
  default: number | boolean | string;
  mode: ParamMode;
  /** The literal shown (the file's value, else the default). Bound params: the default. */
  value: number | boolean | string;
  /** The file sets this param (it is in the module's `params`). */
  explicit: boolean;
  bind?: string;
  expr?: string;
  /** The mode button is offered: initialize / update, float / int, not codegen (G2b). */
  canBind: boolean;
};

export type ModuleRowModel = {
  stage: StackStage;
  index: number;
  id: string;
  module: string;
  enabled: boolean;
  /** The module is a project file (`<name>.glsl`). */
  custom: boolean;
  /** No description for `module` (e.g. a custom file not in `modules` yet). */
  unknown: boolean;
  doc: string;
  reads: readonly string[];
  writes: readonly string[];
  /** The module file has no `params` object yet: the first param write sets the whole object. */
  hasParamsObject: boolean;
  params: ParamRowModel[];
  /** VX1, a `Value` only: the name later modules read it by, and its range (null: none). */
  value?: { local: string; range: ValueRange | null };
  allows: RowAllows;
};

export type StageModel = {
  stage: StackStage;
  /** emitter / render: exactly one module, swapped instead of added / removed. */
  single: boolean;
  /** Initialize / update accept `[+]`. */
  canAdd: boolean;
  /** Smallest index an added / moved module can take (initialize: after the position source). */
  minIndex: number;
  rows: ModuleRowModel[];
};

export type StackModel = { stages: StageModel[] };

/** The ops for one `vfx.apply`, and the history label of that step. */
export type StackEdit = { label: string; ops: StackOp[] };
export type StackOp =
  | { op: 'set'; path: (string | number)[]; value: unknown }
  | { op: 'insert'; path: (string | number)[]; index?: number; value: unknown }
  | { op: 'remove'; path: (string | number)[] }
  /** G-R1 F7: a precondition (the value at `path` equals `value`; no `value`: absent). */
  | { op: 'test'; path: (string | number)[]; value?: unknown };

// ---------------------------------------------------------------------------------- the model

const isCustomRef = (module: string): boolean => module.endsWith('.glsl');

const infoMap = (modules: readonly StackModuleInfo[]): Map<string, StackModuleInfo> =>
  new Map(modules.map((m) => [m.module, m]));

/**
 * VX1: a `Value`'s description for the entry `m`. `vfx.blocks` describes `Value` with the
 * placeholder `<id>` and no range (both are the entry's), once per stage it can be in.
 */
function entryInfo(m: StackModule, info: StackModuleInfo | undefined): StackModuleInfo | undefined {
  if (!info || m.module !== VALUE_MODULE) return info;
  const named = (s: string) => s.replaceAll('<id>', m.id);
  const r = m.range;
  return {
    ...info,
    doc: info.doc.replace(" (<id> = this module's id)", '').replaceAll('<id>', m.id),
    writes: info.writes.map(named),
    params: info.params.map((p) => ({
      ...p,
      doc: named(p.doc),
      // as the engine: the default is the range's nearest value
      ...(r && typeof p.default === 'number'
        ? { min: r[0], max: r[1], default: Math.min(Math.max(p.default, r[0]), r[1]) }
        : {}),
    })),
  };
}

const isBinding = (v: unknown): v is StackParamBinding =>
  typeof v === 'object' &&
  v !== null &&
  (typeof (v as { bind?: unknown }).bind === 'string' ||
    typeof (v as { expr?: unknown }).expr === 'string');

function paramRow(stage: StackStage, m: StackModule, p: StackParamInfo): ParamRowModel {
  const stored = m.params?.[p.name];
  const explicit = m.params !== undefined && Object.prototype.hasOwnProperty.call(m.params, p.name);
  const canBind =
    (stage === 'initialize' || stage === 'update') &&
    !p.codegen &&
    (p.type === 'float' || p.type === 'int');
  let mode: ParamMode = 'value';
  let value: number | boolean | string = p.default;
  const row: ParamRowModel = {
    name: p.name,
    type: p.type,
    doc: p.doc,
    codegen: p.codegen === true,
    default: p.default,
    mode,
    value,
    explicit,
    canBind,
    ...(p.unit !== undefined ? { unit: p.unit } : {}),
    ...(p.min !== undefined ? { min: p.min } : {}),
    ...(p.max !== undefined ? { max: p.max } : {}),
    ...(p.options !== undefined ? { options: p.options } : {}),
    ...(p.color !== undefined ? { color: p.color } : {}),
  };
  if (isBinding(stored)) {
    if ('bind' in stored) {
      mode = 'bind';
      row.bind = stored.bind;
    } else {
      mode = 'expr';
      row.expr = stored.expr;
    }
    row.mode = mode;
  } else if (explicit && stored !== undefined) {
    value = stored;
    row.value = value;
  }
  return row;
}

/** What a row of `stage` at `index` of `list` can do (stage layout rules of the plan). */
function rowAllows(
  stage: StackStage,
  list: readonly StackModule[],
  index: number,
  info: StackModuleInfo | undefined,
  infos: ReadonlyMap<string, StackModuleInfo>,
): RowAllows {
  const none: RowAllows = {
    toggle: false,
    remove: false,
    duplicate: false,
    moveUp: false,
    moveDown: false,
    replace: false,
  };
  if (stage === 'emitter' || stage === 'render') return { ...none, replace: true };
  const first = isPositionSource(list[0], infos);
  if (stage === 'initialize' && index === 0 && first) return { ...none, replace: true };
  const lo = stage === 'initialize' && first ? 1 : 0;
  const move = { moveUp: index > lo, moveDown: index < list.length - 1 };
  // AgeAndKill (kills): exactly one is required, so no off / remove / duplicate; reorder only.
  if (info?.kills) return { ...none, ...move };
  return { ...none, ...move, toggle: true, remove: true, duplicate: true };
}

function isPositionSource(
  m: StackModule | undefined,
  infos: ReadonlyMap<string, StackModuleInfo>,
): boolean {
  return m !== undefined && infos.get(m.module)?.positionSource === true;
}

/** Document + module descriptions (built-in `vfx.blocks` plus the custom ones) -> the panel. */
export function buildStackModel(doc: StackDoc, modules: readonly StackModuleInfo[]): StackModel {
  const infos = infoMap(modules);
  const stages = STACK_STAGES.map((stage): StageModel => {
    const list = doc[stage];
    const single = stage === 'emitter' || stage === 'render';
    const first = stage === 'initialize' && isPositionSource(list[0], infos);
    const rows = list.map((m, index): ModuleRowModel => {
      const info = entryInfo(m, infos.get(m.module));
      return {
        stage,
        index,
        id: m.id,
        module: m.module,
        enabled: m.enabled !== false,
        custom: isCustomRef(m.module),
        unknown: info === undefined,
        doc: info?.doc ?? '',
        reads: info?.reads ?? [],
        writes: info?.writes ?? [],
        hasParamsObject: m.params !== undefined,
        params: (info?.params ?? []).map((p) => paramRow(stage, m, p)),
        ...(m.module === VALUE_MODULE
          ? { value: { local: `local.${m.id}`, range: m.range ?? null } }
          : {}),
        allows: rowAllows(stage, list, index, info, infos),
      };
    });
    return { stage, single, canAdd: !single, minIndex: first ? 1 : 0, rows };
  });
  return { stages };
}

// ---------------------------------------------------------------------------------- ids

const ID_MAX = 32;

/** A name valid as a module id (`[A-Za-z][A-Za-z0-9_]{0,31}`) from a module name / file name. */
export function idBase(module: string): string {
  let s = module.replace(/\.glsl$/, '').replace(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z]/.test(s)) s = `m${s}`;
  s = s.slice(0, ID_MAX);
  return s.length > 0 ? s : 'm';
}

/** Ids are unique across all four stacks. `ignore`: an id about to disappear (a swapped module). */
export function allIds(doc: StackDoc): Set<string> {
  const out = new Set<string>();
  for (const stage of STACK_STAGES) for (const m of doc[stage]) out.add(m.id);
  return out;
}

/** `base`, else `base2`, `base3` ... not used by any module of `doc` (nor in `ignore`). */
export function uniqueId(doc: StackDoc, base: string, ignore?: string): string {
  const used = allIds(doc);
  if (ignore !== undefined) used.delete(ignore);
  const root = idBase(base);
  if (!used.has(root)) return root;
  for (let n = 2; ; n++) {
    const suffix = String(n);
    const id = root.slice(0, ID_MAX - suffix.length) + suffix;
    if (!used.has(id)) return id;
  }
}

/** VX1: why `name` cannot be the id of a new module (null: it can). */
export function moduleIdProblem(name: string, doc: StackDoc): string | null {
  if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || name.length > ID_MAX)
    return `A letter, then letters, digits or _ (${ID_MAX} at most)`;
  return allIds(doc).has(name) ? `${name} is already a module of this effect` : null;
}

/** VX1: the range `Add range` gives a `Value`: 0 to 1, widened to hold its number. */
export function firstRange(value: unknown): ValueRange {
  const v = typeof value === 'number' ? value : 0;
  return [Math.min(0, v), Math.max(1, v)];
}

// ---------------------------------------------------------------------------------- operations

const find = (
  doc: StackDoc,
  stage: StackStage,
  id: string,
): { m: StackModule; index: number } | null => {
  const index = doc[stage].findIndex((m) => m.id === id);
  const m = doc[stage][index];
  return m === undefined ? null : { m, index };
};

const minIndexOf = (
  doc: StackDoc,
  stage: StackStage,
  infos: ReadonlyMap<string, StackModuleInfo>,
): number => (stage === 'initialize' && isPositionSource(doc.initialize[0], infos) ? 1 : 0);

/** A deep copy of a stack entry (ops values must not share the document's objects). */
const copyModule = (m: StackModule): StackModule => JSON.parse(JSON.stringify(m)) as StackModule;

/**
 * The operation factory: bound to the module descriptions (which say which module is a position
 * source / kills). Every method returns the ops of ONE apply, or null when the row does not
 * allow it / the module or index does not exist (the UI does not offer it).
 */
export type StackOps = {
  toggleEnabled(doc: StackDoc, stage: StackStage, id: string, enabled?: boolean): StackEdit | null;
  addModule(doc: StackDoc, stage: StackStage, module: string, index?: number): StackEdit | null;
  /**
   * VX1: a `Value` named `id` at the head of the stage, after the values already there: it can
   * read them, and every other module can read it.
   */
  addValue(doc: StackDoc, stage: StackStage, id: string): StackEdit | null;
  /** VX1: the range of a `Value` (null: remove it). */
  setRange(
    doc: StackDoc,
    stage: StackStage,
    id: string,
    range: ValueRange | null,
  ): StackEdit | null;
  removeModule(doc: StackDoc, stage: StackStage, id: string): StackEdit | null;
  /** Reorder = `remove` + `insert` in one apply (never a `set [stage]` of the whole array). */
  moveModule(doc: StackDoc, stage: StackStage, id: string, toIndex: number): StackEdit | null;
  moveUp(doc: StackDoc, stage: StackStage, id: string): StackEdit | null;
  moveDown(doc: StackDoc, stage: StackStage, id: string): StackEdit | null;
  duplicateModule(doc: StackDoc, stage: StackStage, id: string): StackEdit | null;
  setParam(
    doc: StackDoc,
    stage: StackStage,
    id: string,
    name: string,
    value: StackParamValue,
  ): StackEdit | null;
  /** VO1: several params of one module in one apply (`what`: the label's name for them). */
  setParams(
    doc: StackDoc,
    stage: StackStage,
    id: string,
    values: Readonly<Record<string, StackParamValue>>,
    what: string,
  ): StackEdit | null;
  setParamBind(
    doc: StackDoc,
    stage: StackStage,
    id: string,
    name: string,
    bind: string,
  ): StackEdit | null;
  setParamExpr(
    doc: StackDoc,
    stage: StackStage,
    id: string,
    name: string,
    expr: string,
  ): StackEdit | null;
  /** Emitter / render / the position source of initialize: swap the module at index 0 (or 0 of a single stage). */
  setSingleModule(doc: StackDoc, stage: StackStage, module: string): StackEdit | null;
};

export function createStackOps(modules: readonly StackModuleInfo[]): StackOps {
  const infos = infoMap(modules);

  const allowsOf = (doc: StackDoc, stage: StackStage, index: number): RowAllows => {
    const m = doc[stage][index]!;
    return rowAllows(stage, doc[stage], index, infos.get(m.module), infos);
  };

  const toggleEnabled: StackOps['toggleEnabled'] = (doc, stage, id, enabled) => {
    const f = find(doc, stage, id);
    if (!f || !allowsOf(doc, stage, f.index).toggle) return null;
    const next = enabled ?? f.m.enabled === false;
    return {
      label: `${next ? 'Enable' : 'Disable'} ${id}`,
      ops: [{ op: 'set', path: [stage, id, 'enabled'], value: next }],
    };
  };

  const addModule: StackOps['addModule'] = (doc, stage, module, index) => {
    if (stage === 'emitter' || stage === 'render') return null;
    const lo = minIndexOf(doc, stage, infos);
    // G3-7: without an index a new update module goes before the kills module (AgeAndKill), so it
    // runs on the particles before they are killed; elsewhere it is appended
    const kills = doc[stage].findIndex((m) => infos.get(m.module)?.kills === true);
    const end = kills < 0 ? doc[stage].length : kills;
    const at = Math.min(Math.max(index ?? end, lo), doc[stage].length);
    const id = uniqueId(doc, module);
    return {
      label: `Add ${id}`,
      ops: [{ op: 'insert', path: [stage], index: at, value: { id, module } }],
    };
  };

  const addValue: StackOps['addValue'] = (doc, stage, id) => {
    if (stage === 'emitter' || stage === 'render' || moduleIdProblem(id, doc) !== null) return null;
    let at = minIndexOf(doc, stage, infos);
    while (doc[stage][at]?.module === VALUE_MODULE) at++;
    return {
      label: `Add ${id}`,
      ops: [{ op: 'insert', path: [stage], index: at, value: { id, module: VALUE_MODULE } }],
    };
  };

  const setRange: StackOps['setRange'] = (doc, stage, id, range) => {
    const m = find(doc, stage, id)?.m;
    if (m?.module !== VALUE_MODULE) return null;
    const path = [stage, id, 'range'];
    if (range === null)
      return m.range === undefined
        ? null
        : { label: `Remove ${id}.range`, ops: [{ op: 'remove', path }] };
    return { label: `Set ${id}.range`, ops: [{ op: 'set', path, value: [...range] }] };
  };

  const removeModule: StackOps['removeModule'] = (doc, stage, id) => {
    const f = find(doc, stage, id);
    if (!f || !allowsOf(doc, stage, f.index).remove) return null;
    return { label: `Remove ${id}`, ops: [{ op: 'remove', path: [stage, id] }] };
  };

  const moveModule: StackOps['moveModule'] = (doc, stage, id, toIndex) => {
    const f = find(doc, stage, id);
    if (!f || !Number.isInteger(toIndex)) return null;
    const a = allowsOf(doc, stage, f.index);
    if (!a.moveUp && !a.moveDown) return null;
    const lo = minIndexOf(doc, stage, infos);
    const to = Math.min(Math.max(toIndex, lo), doc[stage].length - 1);
    if (to === f.index) return null;
    // `insert` index is a position in the array AFTER the remove: it is the final index.
    // G-R1 F7: the insert is the editor's copy, so the module must still be that copy.
    return {
      label: `Move ${id}`,
      ops: [
        { op: 'test', path: [stage, id], value: copyModule(f.m) },
        { op: 'remove', path: [stage, id] },
        { op: 'insert', path: [stage], index: to, value: copyModule(f.m) },
      ],
    };
  };

  const duplicateModule: StackOps['duplicateModule'] = (doc, stage, id) => {
    const f = find(doc, stage, id);
    if (!f || !allowsOf(doc, stage, f.index).duplicate) return null;
    const copy = copyModule(f.m);
    // VX1: a value's id is its name (gain -> gain2), not the module's
    copy.id = uniqueId(doc, f.m.module === VALUE_MODULE ? id : f.m.module);
    return {
      label: `Duplicate ${id}`,
      ops: [{ op: 'insert', path: [stage], index: f.index + 1, value: copy }],
    };
  };

  const setParams: StackOps['setParams'] = (doc, stage, id, values, what) => {
    const f = find(doc, stage, id);
    if (!f) return null;
    // doc-ops creates no intermediate keys: a module without `params` needs the whole object,
    // set only while it still has none (G-R1 F7: else another value set meanwhile is lost).
    const ops: StackOp[] =
      f.m.params === undefined
        ? [
            { op: 'test', path: [stage, id, 'params'] },
            { op: 'set', path: [stage, id, 'params'], value: { ...values } },
          ]
        : Object.entries(values).map(([name, value]) => ({
            op: 'set',
            path: [stage, id, 'params', name],
            value,
          }));
    return { label: `Set ${id}.${what}`, ops };
  };
  const setParam: StackOps['setParam'] = (doc, stage, id, name, value) =>
    setParams(doc, stage, id, { [name]: value }, name);

  return rememberEdits({
    toggleEnabled,
    addModule,
    addValue,
    setRange,
    removeModule,
    moveModule,
    moveUp: (doc, stage, id) => {
      const f = find(doc, stage, id);
      return f ? moveModule(doc, stage, id, f.index - 1) : null;
    },
    moveDown: (doc, stage, id) => {
      const f = find(doc, stage, id);
      return f ? moveModule(doc, stage, id, f.index + 1) : null;
    },
    duplicateModule,
    setParam,
    setParams,
    setParamBind: (doc, stage, id, name, bind) => setParam(doc, stage, id, name, { bind }),
    setParamExpr: (doc, stage, id, name, expr) => setParam(doc, stage, id, name, { expr }),
    setSingleModule: (doc, stage, module) => {
      const cur = doc[stage][0];
      if (!cur || !allowsOf(doc, stage, 0).replace) return null;
      if (cur.module === module) return null;
      const id = uniqueId(doc, module, cur.id);
      return {
        label: `Change ${stage} to ${module}`,
        ops: [{ op: 'set', path: [stage, 0], value: { id, module } }],
      };
    },
  });
}

/** How an edit was made: the same call for another document. */
const madeBy = new WeakMap<StackEdit, (ops: StackOps, doc: StackDoc) => StackEdit | null>();

/** Every edit an op returns can be made again (`remakeStackEdit`). */
function rememberEdits(ops: StackOps): StackOps {
  type Op = (doc: StackDoc, ...args: unknown[]) => StackEdit | null;
  const wrap =
    (name: keyof StackOps): Op =>
    (doc, ...args) => {
      const edit = (ops[name] as Op)(doc, ...args);
      if (edit) madeBy.set(edit, (o, d) => (o[name] as Op)(d, ...args));
      return edit;
    };
  return Object.fromEntries(
    (Object.keys(ops) as (keyof StackOps)[]).map((name) => [name, wrap(name)]),
  ) as unknown as StackOps;
}

/**
 * VX3b2: `edit` for the document as it is now. An edit that waited behind another one was made for
 * the document before that one: its ops can name what is no longer there, or test for what now is
 * (a module's first `params`). Null: it has nothing to act on any more.
 */
export function remakeStackEdit(edit: StackEdit, ops: StackOps, doc: StackDoc): StackEdit | null {
  const make = madeBy.get(edit);
  return make ? make(ops, doc) : edit;
}

// ---------------------------------------------------------------------------------- errors

/** Where an error text points (every shape of the plan's "エラーの見せ方"). */
export type LocatedVfxError = {
  stage?: StackStage;
  moduleId?: string;
  /** A param name (may contain dots: a vecN component). */
  param?: string;
  /** 1-based column inside an `{expr}` (UTF-16). */
  column?: number;
  /** A module file (`lift.glsl`) and its 1-based line. */
  file?: string;
  line?: number;
  /** `lane <id>: ...` (a failed rebuild). */
  lane?: string;
  /** The text without the location prefix. */
  message: string;
  /** The text as it came. */
  text: string;
};

const STAGE_RE = /^(emitter|initialize|update|render)(?:\[(\d+)\]|\.([A-Za-z][A-Za-z0-9_]*))?/;
const FILE_RE = /(?:^|[\s/])([A-Za-z0-9_.-]+\.glsl)(?::(\d+))?:\s?/;

const EFFECT_FILE_RE = /^[^\s:]*\.vfx\.json:\s?/;

/** An error as the panel shows it: without the effect file the output puts first (G3-7). */
export const effectErrorText = (text: string): string => text.replace(EFFECT_FILE_RE, '');

/**
 * Locate an error of `vfx.apply` / `vfx.check` / `vfx.get`. Shapes:
 * `<stage>.<id>.params.<param>: ...`, `<stage>.<id>.<param>[:<col>]: ...`, `<stage>.<id>: ...`
 * (also `<stage>.<id>: <file>.glsl:<line>: ...`), `<stage>[<i>]...: ...`, `<stage>: ...`,
 * `params: ...`, `<file>.glsl:<line>: ...`, `lane <id>: ...`, each maybe after the effect file
 * (`vfx/<name>.vfx.json: `). Anything else: only `message`.
 * `doc` resolves `<stage>[<i>]` to a module id and a file to its module entry.
 */
export function locateVfxError(text: string, doc: StackDoc | null): LocatedVfxError {
  // the output names the effect file first (`vfx/<name>.vfx.json: <error>`, G3-4b)
  const effectFile = EFFECT_FILE_RE.exec(text);
  if (effectFile) return { ...locateVfxError(text.slice(effectFile[0].length), doc), text };
  const out: LocatedVfxError = { message: text, text };

  const lane = /^lane ([^:\s]+):\s?(.*)$/s.exec(text);
  if (lane) return { ...out, lane: lane[1]!, message: lane[2]! };

  const sm = STAGE_RE.exec(text);
  if (sm) {
    const stage = sm[1] as StackStage;
    out.stage = stage;
    let rest = text.slice(sm[0].length);
    if (sm[2] !== undefined) {
      const m = doc?.[stage][Number(sm[2])];
      if (m) out.moduleId = m.id;
      // `[i].module: ...` / `[i]: ...`: skip to the colon
      const colon = rest.indexOf(':');
      out.message = colon < 0 ? rest : rest.slice(colon + 1).trimStart();
      return out;
    }
    if (sm[3] !== undefined) {
      out.moduleId = sm[3];
      const pm = /^\.([^:\s]+?)(?::(\d+))?:\s?/.exec(rest);
      if (pm) {
        const name = pm[1]!;
        out.param = name.startsWith('params.') ? name.slice('params.'.length) : name;
        if (pm[2] !== undefined) out.column = Number(pm[2]);
        out.message = rest.slice(pm[0].length);
        return out;
      }
      rest = rest.replace(/^:\s?/, '');
    } else {
      rest = rest.replace(/^:\s?/, '');
    }
    out.message = rest;
    const fm = FILE_RE.exec(rest);
    if (fm && sm[3] !== undefined) {
      out.file = fm[1]!;
      if (fm[2] !== undefined) out.line = Number(fm[2]);
    }
    return out;
  }

  const params = /^params:\s?(.*)$/s.exec(text);
  if (params) return { ...out, message: params[1]! };

  const fm = FILE_RE.exec(text);
  if (fm && fm.index === 0) {
    out.file = fm[1]!;
    if (fm[2] !== undefined) out.line = Number(fm[2]);
    out.message = text.slice(fm[0].length);
    if (doc)
      for (const stage of STACK_STAGES) {
        const m = doc[stage].find((x) => x.module === out.file);
        if (m) {
          out.stage = stage;
          out.moduleId = m.id;
          break;
        }
      }
  }
  return out;
}
