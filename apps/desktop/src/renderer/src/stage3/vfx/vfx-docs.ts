/**
 * G1c (plan f4-node-graph P6 / P7, decision 0043 #12): the output window's effect documents. Each
 * project effect file `vfx/<name>.vfx.json` is one JSON document with an undo history
 * (`@render-riff/doc-ops` via the timeline package). The `vfx.*` API edits it with generic ops;
 * every candidate is checked as the lanes load it (`checkEffectDoc`: file validation + codegen, no
 * GPU) before anything is written. A valid edit is written to the file and rebuilds the lanes of
 * every entity that runs the effect (`rebuild`, `rebuildLaneVfxLayer` per lane); an outside change
 * of a file (another editor, a sync tool: main's watcher) does the same. A file that does not
 * validate leaves the lanes as they are.
 *
 * G3-1a (plan g3-vfx-stack-ui "編集の流れと undo"): the edits of one effect (apply / undo / redo /
 * create, an outside change of its file, a module file recheck) run one at a time, from the check
 * to the answer of the rebuild, so the file always holds the document. Each finished change bumps
 * `rev` and notifies the subscribers once with the effect's name (`subscribeVfxDocs`); the last
 * rebuild result of a document is kept (`VfxDoc.build`).
 *
 * MS1: an edit is saved with a compare (`sketch.replace`) against the text last read or written
 * (`VfxDoc.text`). When the file has another one, nothing is written: that text is taken over as an
 * outside change and the edit is refused, as for materials and post passes (`docConflict`).
 */
import {
  EFFECT_FILE_SUFFIX,
  PROJECT_SEEDED_EFFECT_IDS,
  effectSeedFile,
  VFX_EFFECTS_DIR,
  checkEffectDoc,
  customModuleBlock,
  customModuleRefs,
  danglingVfxBindings,
  effectFileName,
  effectIdOfFile,
  effectTemplate,
  midiLostByEdit,
  overridesLostByEdit,
  readOldFreeRender,
  resolveEffect,
  validateEffect,
  vfxBlocksInfo,
  type CustomModules,
  type EffectDef,
  type VfxBinding,
  type VfxEffectEntity,
  type VfxModuleInfo,
  type VfxStage,
} from '@render-riff/vfx';
import {
  applyCheckedDocOps,
  applyDoc,
  canRedoDoc,
  canUndoDoc,
  createDocHistory,
  redoDoc,
  takeoverDoc,
  undoDoc,
  type DocHistory,
  type DocOp,
} from '@render-riff/timeline';
import type { VfxSampleResult } from '../../../../shared/api/methods-vfx';
import { createApiError } from '../../../../shared/api/protocol';
import { docConflict } from '../../api/output/folder-docs';
import type { LaneSampleRequest } from './lane-sample';
import type { SketchApi, SketchReplaceResult } from '../../../../shared/preload-api';
import { keepAppliedModule, type AppliedModules } from './applied-modules';
import { effectUsesModuleFile, type EffectModulesLoader } from './module-files';

/** One lane's rebuild after an edit (`revision` = the lane's rebuild revision). */
export type VfxLaneRebuild =
  | { lane: string; revision: number; status: 'applied' | 'staged' }
  | { lane: string; revision: number; status: 'stale' }
  | { lane: string; revision: number; status: 'failed'; errors: string[] };

export type VfxDocsDeps = {
  sketch: Pick<SketchApi, 'load' | 'save' | 'replace' | 'list'>;
  /**
   * Run `def` on every lane of effect `effectId` (also the definition new lanes of it start
   * from); resolves once each lane runs it (or failed). [] = no lane runs it.
   */
  rebuild: (effectId: string, def: EffectDef, modules: CustomModules) => Promise<VfxLaneRebuild[]>;
  /**
   * G-R1 F6: the `staged` lanes of a rebuild once they run it (`applied`) or the wait ended
   * (`staged`). Called outside the effect's edit queue. Absent: `staged` is final.
   */
  whenLive?: (lanes: VfxLaneRebuild[]) => Promise<VfxLaneRebuild[]>;
  /**
   * G2a: read + compile the custom module files `vfx/<name>.glsl` a document names (absent: an
   * effect with module files does not validate).
   */
  loadModules?: EffectModulesLoader;
  /** VS1: the applied, not saved module texts `loadModules` reads (absent: an apply is not kept). */
  applied?: AppliedModules;
  /** The lane (entity) ids that run effect `effectId` in the scene now. */
  lanesOf: (effectId: string) => string[];
  /**
   * The scene entities whose component names the effect, with the values saved there (also without
   * a running lane). Absent: only the running lanes are looked at.
   */
  entitiesOf?: (effectId: string) => readonly VfxEffectEntity[];
  /** VX3b: the value table of an entity's lane (`vfx.sample`, lane-sample.ts). Reads only. */
  sample?: (req: LaneSampleRequest) => Promise<VfxSampleResult>;
  /** The timeline / MIDI bindings of params (for the warnings of an edit). */
  bindings: () => VfxBinding[];
  log: (level: 'info' | 'warn', msg: string) => void;
};

/** The last rebuild of a document's lanes (an edit, an outside change, a module recheck). */
export type VfxDocBuild = {
  /** As `VfxApplyResult.status` (`stored`: no lane runs the effect). */
  status: 'applied' | 'staged' | 'stored' | 'failed';
  /** The newest lane revision (null: no lane). */
  revision: number | null;
  /** `lane <id>: ...` per failed lane. */
  errors: string[];
};

/** A finished change of effect `name` (`rev` = `VfxDocs.rev` after it). */
export type VfxDocChange = { name: string; rev: number };

export type VfxDoc = {
  readonly name: string;
  /** MS1: the file's text as last read or written, valid or not (null: not read). */
  text: string | null;
  /** The last valid document (null: the file never validated in this session). */
  history: DocHistory | null;
  /** The file's problems, or those of a module file it names (else []). */
  problems: string[];
  /** DA2: `text` is no valid effect, so `history` is not what the file holds: no edit until it is. */
  invalid?: boolean;
  /** G2a: the compiled custom module files of the document (by stack entry id). */
  modules: CustomModules;
  /** G3-1a: the last rebuild of the lanes in this session (null: none yet). */
  build: VfxDocBuild | null;
};

export type VfxDocs = {
  readonly deps: VfxDocsDeps;
  readonly files: Map<string, VfxDoc>;
  /** Grows with every change of a document or a file. */
  rev: number;
  /** G3-1a: the tail of each effect's edit queue (by name; absent: idle). */
  readonly queues: Map<string, Promise<void>>;
  readonly listeners: Set<(c: VfxDocChange) => void>;
};

export function createVfxDocs(deps: VfxDocsDeps): VfxDocs {
  return { deps, files: new Map(), rev: 0, queues: new Map(), listeners: new Set() };
}

/** Called once per finished change of an effect document / file. Returns unsubscribe. */
export function subscribeVfxDocs(self: VfxDocs, fn: (c: VfxDocChange) => void): () => void {
  self.listeners.add(fn);
  return () => {
    self.listeners.delete(fn);
  };
}

function changed(self: VfxDocs, name: string): void {
  self.rev++;
  const c = { name, rev: self.rev };
  for (const fn of [...self.listeners]) {
    try {
      fn(c);
    } catch (e) {
      self.deps.log('warn', `[vfx] a change listener of ${name} threw: ${(e as Error).message}`);
    }
  }
}

/**
 * Run `fn` after every earlier edit of effect `name` settled (its result or error is the
 * caller's). Never nest: `fn` must not wait for another edit of the same effect.
 */
function serial<T>(self: VfxDocs, name: string, fn: () => Promise<T>): Promise<T> {
  const run = (self.queues.get(name) ?? Promise.resolve()).then(fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  self.queues.set(name, tail);
  void tail.then(() => {
    if (self.queues.get(name) === tail) self.queues.delete(name);
  });
  return run;
}

const fileOf = (name: string): string => effectFileName(name);

function docOf(self: VfxDocs, name: string): VfxDoc {
  let d = self.files.get(name);
  if (!d) {
    d = { name, text: null, history: null, problems: [], modules: new Map(), build: null };
    self.files.set(name, d);
  }
  return d;
}

/** Check `doc` as effect `name` with its module files read and compiled now (G2a). */
async function checkWithModules(
  self: VfxDocs,
  name: string,
  doc: unknown,
  override?: ModuleOverride,
): Promise<
  | { ok: true; def: EffectDef; text: string; modules: CustomModules }
  | { ok: false; errors: string[] }
> {
  const m = self.deps.loadModules
    ? await self.deps.loadModules(doc, override)
    : { modules: new Map(), errors: [] };
  const r = checkEffectDoc(name, doc, m.modules);
  if (!r.ok) return { ok: false, errors: [...m.errors, ...r.errors] };
  return { ...r, modules: m.modules };
}

/**
 * VS1: the warning of a valid document that needs an applied module text: it does not load with the
 * module files as they are saved (it sets a param only the applied text declares).
 */
async function unsavedModuleWarnings(self: VfxDocs, name: string, doc: unknown): Promise<string[]> {
  const { applied, loadModules } = self.deps;
  const files = [...new Set(customModuleRefs(doc).map((r) => r.path))].filter((f) =>
    applied?.has(f),
  );
  if (!loadModules || files.length === 0) return [];
  const saved = await loadModules(doc, undefined, true);
  const r = checkEffectDoc(name, doc, saved.modules);
  if (r.ok) return [];
  const which = files.map((f) => `${VFX_EFFECTS_DIR}/${f}`).join(', ');
  return [
    `${which} is applied but not saved: until it is saved, this effect does not load after a restart (${[...saved.errors, ...r.errors][0]})`,
  ];
}

/**
 * Take the text of `vfx/<name>.vfx.json` into the document: a valid one becomes the document
 * (an outside change is one undo step, `takeoverDoc`); an invalid one is kept as problems. The
 * caller reports the change (`changed`).
 */
async function takeText(
  self: VfxDocs,
  name: string,
  text: string,
): Promise<{ def: EffectDef; modules: CustomModules } | null> {
  const d = docOf(self, name);
  d.text = text;
  d.invalid = true;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    d.problems = [`${VFX_EFFECTS_DIR}/${fileOf(name)}: not JSON: ${(e as Error).message}`];
    return null;
  }
  const r = await checkWithModules(self, name, json);
  if (!r.ok) {
    d.problems = r.errors;
    return null;
  }
  d.invalid = false;
  d.problems = [];
  d.modules = r.modules;
  if (!d.history) d.history = createDocHistory({ doc: json });
  else takeoverDoc(d.history, json);
  return { def: r.def, modules: r.modules };
}

/**
 * FU2: the document as `vfx.get` and the VFX panel show it: a `freeParticles` file with the
 * formerly shipped render stack is shown as its lanes run it (`readOldFreeRender`). The history
 * and the file keep the old text until the first edit.
 */
export const shownVfxDoc = (h: DocHistory): unknown => readOldFreeRender(h.doc);

/**
 * `ops` (written against the shown document) as one edit of the document: the resulting document,
 * and the ops that make it. FU2: the first edit of a document shown upgraded writes the upgrade
 * with it (`upgrade` = the ops put in front), so undo gives the file's earlier text back; ops that
 * change nothing (only `test`) do not.
 */
function editOf(h: DocHistory, ops: readonly DocOp[]) {
  const shown = shownVfxDoc(h);
  const pre = applyCheckedDocOps(shown, ops, null);
  if (!pre.ok || shown === h.doc) return { pre, ops, upgrade: 0 };
  if (pre.ops.length === 0) return { pre: { ...pre, doc: h.doc }, ops: [], upgrade: 0 };
  const { render } = shown as { render: unknown };
  return {
    pre,
    ops: [{ op: 'set', path: ['render'], value: render } as DocOp, ...ops],
    upgrade: 1,
  };
}

/** The names of the project's effect files now. */
async function effectNamesOnDisk(self: VfxDocs): Promise<string[]> {
  const files = await self.deps.sketch.list(VFX_EFFECTS_DIR);
  return files.map(effectIdOfFile).filter((n): n is string => n !== null);
}

/** VS1: a built-in's file is read by the built-in's name, so its letter case may differ. */
const hasFile = (names: readonly string[], name: string): boolean =>
  names.includes(name) ||
  (PROJECT_SEEDED_EFFECT_IDS.includes(name) &&
    names.some((n) => n.toLowerCase() === name.toLowerCase()));

/**
 * VS1: drop each document whose file is gone (deleted or renamed). Its lanes keep running. Asked
 * again inside the effect's queue: an edit under way may have created the file since `names`.
 */
async function dropDeletedDocs(self: VfxDocs, names: readonly string[]): Promise<void> {
  await Promise.all(
    [...self.files.keys()]
      .filter((n) => !hasFile(names, n))
      .map((n) =>
        serial(self, n, async () => {
          if (!self.files.has(n) || hasFile(await effectNamesOnDisk(self), n)) return;
          await takeOutside(self, n, null);
        }),
      ),
  );
}

/**
 * Read every effect file of the project (`vfx/*.vfx.json`) not read yet, and drop the documents
 * whose file is gone. Returns the names.
 */
export async function loadVfxDocs(self: VfxDocs): Promise<string[]> {
  const names = await effectNamesOnDisk(self);
  await dropDeletedDocs(self, names);
  await Promise.all(names.filter((n) => !self.files.has(n)).map((n) => readVfxDoc(self, n)));
  return names;
}

/**
 * Read one effect file into its document (false: no such file). A built-in (or, FX-FP, the free
 * particles `freeParticles`) without a project copy is copied now (G0d "first use": an edit makes
 * the project's copy the effect).
 */
export function readVfxDoc(self: VfxDocs, name: string): Promise<boolean> {
  // G-R1 F8: queued with the effect's edits (two reads at once take the file in once)
  return serial(self, name, () => readVfxDocNow(self, name));
}

async function readVfxDocNow(self: VfxDocs, name: string): Promise<boolean> {
  if (self.files.get(name)?.history) return true;
  let text: string;
  try {
    text = await self.deps.sketch.load(VFX_EFFECTS_DIR, fileOf(name), effectSeedFile(name)?.text);
  } catch {
    return false;
  }
  if (!self.files.get(name)?.history) {
    await takeText(self, name, text);
    changed(self, name);
  }
  return true;
}

export type VfxApplyResult = {
  /**
   * `applied`: every lane runs the edit; `staged`: built, not swapped in yet; `stored`: written, no
   * lane runs the effect; `failed`: nothing changed on screen (`errors`; `stage: 'validate'` =
   * nothing was applied either, `build` = the file holds the edit, the lanes keep the previous one).
   */
  status: 'applied' | 'staged' | 'stored' | 'failed';
  stage?: 'validate' | 'build';
  /** The newest lane revision of the edit (null: no lane). */
  revision: number | null;
  lanes: VfxLaneRebuild[];
  errors: string[];
  /** What the edit disconnects outside the effect file (`editWarnings`). */
  warnings: string[];
  opCount: number;
};

/** Lanes' rebuilds -> the answer's status / revision / errors. */
function settle(
  rebuilt: VfxLaneRebuild[],
): Pick<VfxApplyResult, 'status' | 'stage' | 'revision' | 'errors' | 'lanes'> {
  const errors = rebuilt.flatMap((r) =>
    r.status === 'failed' ? r.errors.map((e) => `lane ${r.lane}: ${e}`) : [],
  );
  const revision = rebuilt.length ? Math.max(...rebuilt.map((r) => r.revision)) : null;
  if (errors.length > 0)
    return { status: 'failed', stage: 'build', revision, errors, lanes: rebuilt };
  if (rebuilt.length === 0) return { status: 'stored', revision, errors, lanes: rebuilt };
  const staged = rebuilt.some((r) => r.status !== 'applied');
  return { status: staged ? 'staged' : 'applied', revision, errors, lanes: rebuilt };
}

/** The refusal of an edit that cannot apply at all: API `invalid` + `data.path`. */
const refused = (message: string, path: (string | number)[], data: Record<string, unknown> = {}) =>
  createApiError('invalid', message, { path, ...data });

/**
 * The valid document of `name` (refused when unknown, never valid, or while its file is not valid:
 * an edit would write the document over what somebody is changing there). A broken module file
 * alone does not refuse it: the edit may be the one that takes the module out.
 */
export function editableVfxDoc(self: VfxDocs, name: string): DocHistory {
  const d = self.files.get(name);
  if (!d)
    throw refused(
      `no effect "${name}" (${VFX_EFFECTS_DIR}/${name}${EFFECT_FILE_SUFFIX}); vfx.list shows ${[...self.files.keys()].join(', ') || 'none'}; vfx.create makes one`,
      ['name'],
    );
  if (!d.history)
    throw refused(
      `effect "${name}" has no valid version to edit: ${d.problems.slice(0, 3).join('; ')}; fix the file`,
      ['name'],
      { problems: d.problems.slice(0, 5) },
    );
  if (d.invalid)
    throw refused(`${d.problems.slice(0, 3).join('; ')}; correct the file itself first`, ['name'], {
      problems: d.problems.slice(0, 5),
    });
  return d.history;
}

/**
 * What an edit of `name` to `def` disconnects outside the file: timeline / MIDI bindings that name a
 * param it does not have, MIDI slots on a param that lost its range (`bindings`), and the values
 * entities saved that no longer fit (`overrides`). The last two only when this edit causes it.
 * Call it before the history moves.
 */
function editWarnings(
  self: VfxDocs,
  name: string,
  def: EffectDef,
  modules: CustomModules,
): { bindings: string[]; overrides: string[] } {
  const { deps } = self;
  const d = docOf(self, name);
  const was = d.history ? validateEffect(shownVfxDoc(d.history), undefined, d.modules) : null;
  const before = was?.ok ? was.effect : null;
  const after = resolveEffect(def, modules);
  const entities = deps.entitiesOf?.(name) ?? [];
  const lanes = [...new Set([...deps.lanesOf(name), ...entities.map((e) => e.id)])];
  const bindings = deps.bindings();
  return {
    bindings: [
      ...danglingVfxBindings(lanes, def, bindings, modules),
      ...midiLostByEdit(lanes, before, after, bindings),
    ],
    overrides: overridesLostByEdit(entities, before, after),
  };
}

/**
 * Dry run (`vfx.check`): the ops on a copy of the document, checked as an apply checks them. Never
 * writes, never touches a lane.
 */
export async function checkVfxOps(
  self: VfxDocs,
  name: string,
  ops: readonly DocOp[],
): Promise<{ ok: boolean; errors: string[]; warnings: string[]; effect: unknown }> {
  const h = editableVfxDoc(self, name);
  const { pre } = editOf(h, ops);
  if (!pre.ok) {
    const e = pre.error;
    const msg =
      e.reason === 'op'
        ? `op ${e.opIndex} does not apply at ${JSON.stringify(e.path)}: ${e.message}`
        : e.reason === 'busy'
          ? e.message
          : e.problems.map((p) => p.message).join('; ');
    return { ok: false, errors: [msg], warnings: [], effect: shownVfxDoc(h) };
  }
  const r = await checkWithModules(self, name, pre.doc);
  if (!r.ok) return { ok: false, errors: r.errors, warnings: [], effect: pre.doc };
  const w = editWarnings(self, name, r.def, r.modules);
  const unsaved = await unsavedModuleWarnings(self, name, pre.doc);
  return {
    ok: true,
    errors: [],
    warnings: [...w.bindings, ...w.overrides, ...unsaved],
    effect: pre.doc,
  };
}

const buildOf = (done: ReturnType<typeof settle>): VfxDocBuild => ({
  status: done.status,
  revision: done.revision,
  errors: done.errors,
});

/**
 * G-R1 F6: wait (outside the edit queue) for the `staged` lanes of build `build` of `name`, then
 * (queued again) record the result and report the change, unless a newer build replaced it.
 * Resolves with the lanes as they ended.
 */
async function followBuild(
  self: VfxDocs,
  name: string,
  build: VfxDocBuild | null,
  lanes: VfxLaneRebuild[],
): Promise<VfxLaneRebuild[]> {
  const wait = self.deps.whenLive;
  if (!wait || !lanes.some((l) => l.status === 'staged')) return lanes;
  let ended: VfxLaneRebuild[];
  try {
    ended = await wait(lanes);
  } catch {
    return lanes; // the view closed: staged stays the answer
  }
  const done = settle(ended);
  if (done.status === 'staged') return ended; // nothing new to record
  await serial(self, name, async () => {
    const d = self.files.get(name);
    if (!d || d.build !== build) return;
    d.build = buildOf(done);
    changed(self, name);
  });
  return ended;
}

/** An edit's answer once its staged lanes swapped in (or the wait ended). */
async function liveAnswer<T extends Omit<VfxApplyResult, 'opCount'>>(
  self: VfxDocs,
  name: string,
  first: { result: T; build: VfxDocBuild | null },
): Promise<T> {
  const lanes = await followBuild(self, name, first.build, first.result.lanes);
  if (lanes === first.result.lanes) return first.result;
  return { ...first.result, ...settle(lanes) };
}

/**
 * Write the checked document, then move the history (`commit`; G-R1 F1: a save that fails leaves
 * the history as the file is, and rejects), rebuild its lanes, keep the build, report the change
 * once.
 */
async function writeAndRebuild(
  self: VfxDocs,
  name: string,
  def: EffectDef,
  text: string,
  modules: CustomModules,
  commit: () => void,
): Promise<{ result: Omit<VfxApplyResult, 'opCount'>; build: VfxDocBuild }> {
  const file = fileOf(name);
  const unsaved = await unsavedModuleWarnings(self, name, JSON.parse(text));
  let saved: SketchReplaceResult;
  try {
    saved = await self.deps.sketch.replace(VFX_EFFECTS_DIR, file, text, docOf(self, name).text);
  } catch (e) {
    self.deps.log(
      'warn',
      `[vfx] ${name}: the edit was not saved (${(e as Error).message}); the file, the history and the lanes keep the previous version`,
    );
    throw e;
  }
  if (!saved.ok) {
    await takeOutside(self, name, saved.current);
    throw docConflict({ api: 'vfx', folder: VFX_EFFECTS_DIR }, file, saved.current);
  }
  const lost = editWarnings(self, name, def, modules);
  commit();
  const d = docOf(self, name);
  d.text = text;
  d.modules = modules;
  d.problems = []; // G-R1 F4: the file now holds a valid document
  // a dropped override gets its Console line from the lane it belongs to (`warnDroppedOverrides`)
  for (const w of lost.bindings) self.deps.log('warn', `[vfx] ${w}`);
  const done = settle(await self.deps.rebuild(name, def, modules));
  if (done.status === 'failed')
    self.deps.log('warn', `[vfx] ${name}: ${done.errors.join('; ')} (the lanes keep running)`);
  d.build = buildOf(done);
  changed(self, name);
  return {
    result: { ...done, warnings: [...lost.bindings, ...lost.overrides, ...unsaved] },
    build: d.build,
  };
}

/** The answer of an edit whose result does not validate (nothing applied). */
const notValid = (errors: string[]): Omit<VfxApplyResult, 'opCount'> => ({
  status: 'failed',
  stage: 'validate',
  revision: null,
  lanes: [],
  errors,
  warnings: [],
});

/**
 * `vfx.apply`: the ops as ONE undo step. An op that does not apply is refused (`invalid`);
 * a result that does not validate is answered `failed` / `validate` at once (nothing applied);
 * else the file is written and the lanes rebuilt, answered when they run it. Runs after the
 * effect's earlier edits (G3-1a).
 */
export async function applyVfxOps(
  self: VfxDocs,
  name: string,
  ops: readonly DocOp[],
  label = 'API effect edit',
): Promise<VfxApplyResult> {
  const first = await serial(self, name, async () => {
    const h = editableVfxDoc(self, name);
    const { pre, ops: editOps, upgrade } = editOf(h, ops);
    if (!pre.ok) {
      const e = pre.error;
      if (e.reason === 'op')
        throw refused(
          `op ${e.opIndex} does not apply at ${JSON.stringify(e.path)}: ${e.message}`,
          ['ops', e.opIndex],
          { opPath: [...e.path], detail: e.message },
        );
      throw refused(e.reason === 'busy' ? e.message : 'the ops do not apply', ['ops']);
    }
    const r = await checkWithModules(self, name, pre.doc);
    if (!r.ok) {
      self.deps.log('warn', `[vfx] ${label} was not applied to ${name}: ${r.errors.join('; ')}`);
      return { result: { ...notValid(r.errors), opCount: 0 }, build: null };
    }
    let opCount = 0;
    const done = await writeAndRebuild(self, name, r.def, r.text, r.modules, () => {
      const applied = applyDoc(h, editOps, label);
      // pre.doc applied above on the same document: this cannot refuse
      if (!applied.ok) throw new Error(`effect ${name}: the checked ops no longer apply`);
      opCount = applied.ops.length - upgrade;
    });
    return { result: { ...done.result, opCount }, build: done.build };
  });
  return liveAnswer(self, name, first);
}

/**
 * Undo / redo the newest step of `name` (written and rebuilt as an edit). The step's result is
 * checked before the history moves: one that does not validate now (a module file it names broke)
 * is answered `failed` / `validate` and the history stays. Null: nothing to undo / redo.
 */
async function stepVfxDoc(
  self: VfxDocs,
  name: string,
  dir: 'undo' | 'redo',
): Promise<Omit<VfxApplyResult, 'opCount'> | null> {
  const first = await serial(self, name, async () => {
    const h = editableVfxDoc(self, name);
    const step = dir === 'undo' ? h.undo.at(-1) : h.redo.at(-1);
    if (!step || !(dir === 'undo' ? canUndoDoc(h) : canRedoDoc(h))) return null;
    const pre = applyCheckedDocOps(h.doc, dir === 'undo' ? step.inverse : step.ops, null, true);
    if (!pre.ok) throw new Error(`effect ${name}: the ${dir} step does not apply`);
    const r = await checkWithModules(self, name, pre.doc);
    if (!r.ok) {
      self.deps.log('warn', `[vfx] ${dir} of "${step.label}" on ${name}: ${r.errors.join('; ')}`);
      return { result: notValid(r.errors), build: null };
    }
    return writeAndRebuild(self, name, r.def, r.text, r.modules, () => {
      if (dir === 'undo') undoDoc(h);
      else redoDoc(h);
    });
  });
  return first && liveAnswer(self, name, first);
}

/** Undo the newest edit of `name`. Null: nothing to undo. */
export const undoVfxDoc = (self: VfxDocs, name: string) => stepVfxDoc(self, name, 'undo');

/** Redo the newest undone edit of `name`. Null: nothing to redo. */
export const redoVfxDoc = (self: VfxDocs, name: string) => stepVfxDoc(self, name, 'redo');

/**
 * `vfx.create`: a new file `vfx/<name>.vfx.json`, a copy of `from` (default `pointcloud`) under
 * the new id: a project effect (its valid document, module files included) or a built-in. An
 * existing file is refused, also one whose name differs only in case: macOS and Windows have one
 * file for both (as `createFolderDoc` compares).
 */
export async function createVfxDoc(
  self: VfxDocs,
  name: string,
  from?: string,
): Promise<{ name: string; effect: unknown }> {
  try {
    fileOf(name);
  } catch (e) {
    throw refused(`${(e as Error).message} (vfx/<name>.vfx.json)`, ['name']);
  }
  await loadVfxDocs(self);
  return serial(self, name, async () => {
    const exists = (has: string) =>
      refused(`effect "${has}" already exists (vfx.apply edits it)`, ['name']);
    const onDisk = (await self.deps.sketch.list(VFX_EFFECTS_DIR)).map(effectIdOfFile);
    const has = [...self.files.keys(), ...PROJECT_SEEDED_EFFECT_IDS, ...onDisk].find(
      (n) => n?.toLowerCase() === name.toLowerCase(),
    );
    if (has) throw exists(has);
    const src = from !== undefined ? self.files.get(from) : undefined;
    let def: unknown;
    if (src) {
      if (!src.history)
        throw refused(
          `effect "${from}" has no valid version to copy: ${src.problems.slice(0, 3).join('; ')}`,
          ['from'],
        );
      def = {
        ...(structuredClone(shownVfxDoc(src.history)) as Record<string, unknown>),
        id: name,
        name,
      };
    } else {
      try {
        def = effectTemplate(name, from);
      } catch {
        throw refused(
          `no effect "${from}" to copy (project: ${[...self.files.keys()].join(', ') || 'none'}; built-in: ${PROJECT_SEEDED_EFFECT_IDS.join(', ')})`,
          ['from'],
        );
      }
    }
    const r = await checkWithModules(self, name, def);
    if (!r.ok) throw new Error(r.errors.join('; '));
    const saved = await self.deps.sketch.replace(VFX_EFFECTS_DIR, fileOf(name), r.text, null);
    if (!saved.ok) throw exists(name); // it appeared since the list
    // read it back through the load: main watches a file from its first load by this window
    await takeText(self, name, await self.deps.sketch.load(VFX_EFFECTS_DIR, fileOf(name)));
    // a scene entity may already name it: its lane starts from this definition
    const d = docOf(self, name);
    const lanes = await self.deps.rebuild(name, r.def, r.modules);
    d.build = buildOf(settle(lanes));
    void followBuild(self, name, d.build, lanes);
    changed(self, name);
    return { name, effect: d.history!.doc };
  });
}

/**
 * Rebuild effect `name` on `def` (kept as the document's build); failed lanes are warnings (they
 * keep running).
 */
async function rebuildAfterChange(
  self: VfxDocs,
  name: string,
  file: string,
  def: EffectDef,
  modules: CustomModules,
): Promise<VfxLaneRebuild[]> {
  const rebuilt = await self.deps.rebuild(name, def, modules);
  const d = docOf(self, name);
  d.build = buildOf(settle(rebuilt));
  void followBuild(self, name, d.build, rebuilt); // G-R1 F6: after this change's queue turn
  const failed = rebuilt.filter((r) => r.status === 'failed');
  for (const f of failed)
    self.deps.log(
      'warn',
      `[vfx] ${VFX_EFFECTS_DIR}/${file} (lane ${f.lane}): ${f.status === 'failed' ? f.errors.join('; ') : ''} (the lane keeps running)`,
    );
  if (rebuilt.length > 0 && failed.length === 0)
    self.deps.log(
      'info',
      `[vfx] ${VFX_EFFECTS_DIR}/${file} changed: ${rebuilt.length} lane(s) rebuilt`,
    );
  return rebuilt;
}

/**
 * MS1: `text` is what effect `name`'s file holds after a change this module did not make (null: the
 * file is gone, and so is the document). Runs inside the effect's queue; reports the change. Null:
 * no valid effect, the lanes keep running.
 */
async function takeOutside(
  self: VfxDocs,
  name: string,
  text: string | null,
): Promise<VfxLaneRebuild[] | null> {
  if (text === null) {
    self.files.delete(name);
    changed(self, name);
    return null;
  }
  const taken = await takeText(self, name, text);
  if (!taken) {
    self.deps.log(
      'warn',
      `[vfx] ${self.files.get(name)!.problems.join('\n')}\n(the lanes of ${name} keep running)`,
    );
    changed(self, name);
    return null;
  }
  const rebuilt = await rebuildAfterChange(self, name, fileOf(name), taken.def, taken.modules);
  changed(self, name);
  return rebuilt;
}

/** A module file's text that replaces the saved one while checking (an editor apply, G2a-2). */
export type ModuleOverride = { file: string; text: string };

/** The text of effect `name`'s file now (null: it cannot be read). */
const fileTextOf = (self: VfxDocs, name: string): Promise<string | null> =>
  self.deps.sketch.load(VFX_EFFECTS_DIR, fileOf(name)).catch(() => null);

/** Effect `name`'s file as it is now and its JSON (null: no such file, or not JSON). */
async function fileDocOf(
  self: VfxDocs,
  name: string,
): Promise<{ text: string; doc: unknown } | null> {
  try {
    const text = await self.deps.sketch.load(VFX_EFFECTS_DIR, fileOf(name));
    return { text, doc: JSON.parse(text) };
  } catch {
    return null;
  }
}

/**
 * Check every effect whose document names module file `file` again (with `override` as the file's
 * text when given) and rebuild its lanes. A module that does not compile is a warning with the
 * module file's line (`d.problems`) and the lanes keep running. `errors` = every problem found.
 * RX1: an effect that never validated in this session (its module file was already broken when it
 * was first read) is checked from its file, so the problem is reported and a fixed module makes it
 * the document. DA2: so is one whose file became invalid outside (it may be this module's fault).
 */
async function recheckModuleUsers(
  self: VfxDocs,
  file: string,
  override?: ModuleOverride,
  /** VS1: called inside the effect's queue once an effect runs the module. */
  onTaken?: () => void,
): Promise<{ users: number; rebuilt: VfxLaneRebuild[]; errors: string[] }> {
  await loadVfxDocs(self); // the effects that name it may not have been read by the API yet
  const out: VfxLaneRebuild[] = [];
  const errors: string[] = [];
  let users = 0;
  for (const d of [...self.files.values()]) {
    const unread = d.history && !d.invalid ? null : await fileDocOf(self, d.name);
    if (!effectUsesModuleFile(unread?.doc ?? d.history?.doc, file)) continue;
    users++;
    await serial(self, d.name, async () => {
      const taken = !d.history || d.invalid ? unread : null;
      const doc = taken?.doc ?? d.history?.doc; // the document after the effect's earlier edits
      const fileProblems = d.invalid && !taken ? d.problems : null; // not this module's
      const r = await checkWithModules(self, d.name, doc, override);
      if (!r.ok) {
        d.problems = fileProblems ?? r.errors;
        errors.push(...r.errors);
        self.deps.log(
          'warn',
          `[vfx] ${r.errors.join('\n')}\n(the lanes of ${d.name} keep running)`,
        );
        changed(self, d.name);
        return;
      }
      d.problems = fileProblems ?? [];
      d.modules = r.modules;
      if (taken) {
        if (d.history) takeoverDoc(d.history, taken.doc);
        else d.history = createDocHistory({ doc: taken.doc });
        d.text = taken.text;
        d.invalid = false;
      }
      const rebuilt = await rebuildAfterChange(self, d.name, file, r.def, r.modules);
      for (const f of rebuilt) if (f.status === 'failed') errors.push(...f.errors);
      out.push(...rebuilt);
      if (rebuilt.every((f) => f.status !== 'failed')) onTaken?.();
      changed(self, d.name);
    });
  }
  return { users, rebuilt: out, errors };
}

/** G2a: custom module file `vfx/<file>.glsl` changed on disk: its effects are rebuilt. */
async function moduleFileChanged(self: VfxDocs, file: string): Promise<VfxLaneRebuild[]> {
  return (await recheckModuleUsers(self, file)).rebuilt;
}

/**
 * G2a-2: the editor applied `text` to module file `vfx/<file>` (its `vfxModule.<name>` function;
 * not saved): every effect naming the file is checked with that text and its lanes rebuilt.
 * `errors` = the compile / validation / pipeline problems (module errors start with
 * `<file>:<line>:`); `users` = 0 when no effect names the file. VS1: a text an effect runs stays in
 * use for every later check and rebuild until the file changes (applied-modules.ts).
 */
export async function applyModuleText(
  self: VfxDocs,
  file: string,
  text: string,
): Promise<{ users: number; rebuilt: VfxLaneRebuild[]; errors: string[] }> {
  const { applied, sketch } = self.deps;
  const base = await sketch.load(VFX_EFFECTS_DIR, file).catch(() => null);
  const keep = (): void => {
    if (applied) keepAppliedModule(applied, file, { text, base });
  };
  const r = await recheckModuleUsers(self, file, { file, text }, keep);
  if (r.users === 0) keep(); // an effect that names it later runs it
  return r;
}

/**
 * An effect file (or a custom module file, G2a) changed outside this window (main's watcher; the
 * window's own saves are not reported). A valid file becomes the document and rebuilds the lanes;
 * an invalid one is a warning and the lanes keep running.
 */
export async function vfxFileChanged(
  self: VfxDocs,
  file: string,
  text: string,
): Promise<VfxLaneRebuild[] | null> {
  if (file.endsWith('.glsl')) return moduleFileChanged(self, file);
  const name = effectIdOfFile(file);
  if (name === null) return null;
  const known = self.files.get(name)?.text;
  return serial(self, name, async () => {
    // MS1: an edit that was under way wrote the file since the report: what it holds now counts
    const now =
      self.files.get(name)?.text === known ? text : ((await fileTextOf(self, name)) ?? text);
    if (self.files.get(name)?.text === now) return []; // taken over already
    return takeOutside(self, name, now);
  });
}

/** G2a-2: the custom module files (names in `vfx/`) the valid effect documents name, sorted. */
export function vfxDocsModuleFiles(self: VfxDocs | null): string[] {
  const out = new Set<string>();
  for (const d of self?.files.values() ?? [])
    if (d.history) for (const r of customModuleRefs(d.history.doc)) out.add(r.path);
  return [...out].sort();
}

/** G-R2: the custom module files (names in `vfx/`) effect `name` names, sorted ([] = none / unknown). */
export function vfxDocModuleFilesOf(self: VfxDocs | null, name: string): string[] {
  const d = self?.files.get(name);
  return d?.history ? [...new Set(customModuleRefs(d.history.doc).map((r) => r.path))].sort() : [];
}

/**
 * G3-1a: the custom module files a document names, described as `vfx.blocks` describes a
 * built-in (`module` = the file name as the stack entry names it; one entry per file, from its
 * first use). From the last compiled version; a file that does not compile is left out (its
 * errors are in `problems`).
 */
export function vfxDocModuleInfos(d: VfxDoc): VfxModuleInfo[] {
  const out = new Map<string, VfxModuleInfo>();
  for (const ref of d.history ? customModuleRefs(d.history.doc) : []) {
    const m = d.modules.get(ref.id);
    if (out.has(ref.path) || !m) continue;
    const b = customModuleBlock(ref.id, ref.stage as VfxStage, m);
    if (!b.ok) continue;
    const info = vfxBlocksInfo(new Map([[ref.path, { ...b.block, id: ref.path }]])).modules[0];
    if (info) out.set(ref.path, info);
  }
  return [...out.values()];
}
