/**
 * G1c (plan f4-node-graph P6 / P7, decision 0043 #12): the output window's effect documents. Each
 * project effect file `vfx/<name>.vfx.json` is one JSON document with an undo history
 * (`@render-riff/doc-ops` via the timeline package). The `vfx.*` API edits it with generic ops;
 * every candidate is checked as the lanes load it (`checkEffectDoc`: file validation + codegen, no
 * GPU) before anything is written. A valid edit is written to the file and rebuilds the lanes of
 * every entity that runs the effect (`rebuild`, `rebuildLaneVfxLayer` per lane); an outside change
 * of a file (another editor, a sync tool: main's watcher) does the same. A file that does not
 * validate leaves the lanes as they are.
 */
import {
  BUILTIN_EFFECTS,
  EFFECT_FILE_SUFFIX,
  builtinEffectFile,
  VFX_EFFECTS_DIR,
  checkEffectDoc,
  danglingVfxBindings,
  effectFileName,
  effectIdOfFile,
  effectTemplate,
  type EffectDef,
  type VfxBinding,
} from '@render-riff/vfx';
import {
  applyCheckedDocOps,
  applyDoc,
  createDocHistory,
  takeoverDoc,
  undoDoc,
  type DocHistory,
  type DocOp,
} from '@render-riff/timeline';
import { createApiError } from '../../../../shared/api/protocol';
import type { SketchApi } from '../../../../shared/preload-api';

/** One lane's rebuild after an edit (`revision` = the lane's rebuild revision). */
export type VfxLaneRebuild =
  | { lane: string; revision: number; status: 'applied' | 'staged' }
  | { lane: string; revision: number; status: 'stale' }
  | { lane: string; revision: number; status: 'failed'; errors: string[] };

export type VfxDocsDeps = {
  sketch: Pick<SketchApi, 'load' | 'save' | 'list'>;
  /**
   * Run `def` on every lane of effect `effectId` (also the definition new lanes of it start
   * from); resolves once each lane runs it (or failed). [] = no lane runs it.
   */
  rebuild: (effectId: string, def: EffectDef) => Promise<VfxLaneRebuild[]>;
  /** The lane (entity) ids that run effect `effectId` in the scene now. */
  lanesOf: (effectId: string) => string[];
  /** The timeline / MIDI bindings of params (for dangling-binding warnings). */
  bindings: () => VfxBinding[];
  log: (level: 'info' | 'warn', msg: string) => void;
};

export type VfxDoc = {
  readonly name: string;
  /** The last valid document (null: the file never validated in this session). */
  history: DocHistory | null;
  /** The file's problems when it does not validate (else []). */
  problems: string[];
};

export type VfxDocs = {
  readonly deps: VfxDocsDeps;
  readonly files: Map<string, VfxDoc>;
  /** Grows with every change of a document or a file. */
  rev: number;
};

export function createVfxDocs(deps: VfxDocsDeps): VfxDocs {
  return { deps, files: new Map(), rev: 0 };
}

const fileOf = (name: string): string => effectFileName(name);

function docOf(self: VfxDocs, name: string): VfxDoc {
  let d = self.files.get(name);
  if (!d) {
    d = { name, history: null, problems: [] };
    self.files.set(name, d);
  }
  return d;
}

/**
 * Take the text of `vfx/<name>.vfx.json` into the document: a valid one becomes the document
 * (an outside change is one undo step, `takeoverDoc`); an invalid one is kept as problems.
 */
function takeText(self: VfxDocs, name: string, text: string): EffectDef | null {
  const d = docOf(self, name);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    d.problems = [`${VFX_EFFECTS_DIR}/${fileOf(name)}: not JSON: ${(e as Error).message}`];
    self.rev++;
    return null;
  }
  const r = checkEffectDoc(name, json);
  if (!r.ok) {
    d.problems = r.errors;
    self.rev++;
    return null;
  }
  d.problems = [];
  if (!d.history) d.history = createDocHistory({ doc: json });
  else takeoverDoc(d.history, json);
  self.rev++;
  return r.def;
}

/** Read every effect file of the project (`vfx/*.vfx.json`) not read yet. Returns the names. */
export async function loadVfxDocs(self: VfxDocs): Promise<string[]> {
  const files = await self.deps.sketch.list(VFX_EFFECTS_DIR);
  const names = files.map(effectIdOfFile).filter((n): n is string => n !== null);
  await Promise.all(names.filter((n) => !self.files.has(n)).map((n) => readVfxDoc(self, n)));
  return names;
}

/**
 * Read one effect file into its document (false: no such file). A built-in without a project
 * copy is copied now (G0d "first use": an edit makes the project's copy the effect).
 */
export async function readVfxDoc(self: VfxDocs, name: string): Promise<boolean> {
  let text: string;
  try {
    text = await self.deps.sketch.load(
      VFX_EFFECTS_DIR,
      fileOf(name),
      builtinEffectFile(name)?.text,
    );
  } catch {
    return false;
  }
  if (!self.files.get(name)?.history) takeText(self, name, text);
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
  /** Timeline / MIDI bindings that name a param the effect no longer has. */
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

/** The valid document of `name` (refused when unknown or never valid). */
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
  return d.history;
}

/**
 * Dry run (`vfx.check`): the ops on a copy of the document, checked as an apply checks them. Never
 * writes, never touches a lane.
 */
export function checkVfxOps(
  self: VfxDocs,
  name: string,
  ops: readonly DocOp[],
): { ok: boolean; errors: string[]; warnings: string[]; effect: unknown } {
  const h = editableVfxDoc(self, name);
  const pre = applyCheckedDocOps(h.doc, ops, null);
  if (!pre.ok) {
    const e = pre.error;
    const msg =
      e.reason === 'op'
        ? `op ${e.opIndex} does not apply at ${JSON.stringify(e.path)}: ${e.message}`
        : e.reason === 'busy'
          ? e.message
          : e.problems.map((p) => p.message).join('; ');
    return { ok: false, errors: [msg], warnings: [], effect: h.doc };
  }
  const r = checkEffectDoc(name, pre.doc);
  if (!r.ok) return { ok: false, errors: r.errors, warnings: [], effect: pre.doc };
  return {
    ok: true,
    errors: [],
    warnings: danglingVfxBindings(self.deps.lanesOf(name), r.def, self.deps.bindings()),
    effect: pre.doc,
  };
}

async function writeAndRebuild(
  self: VfxDocs,
  name: string,
  def: EffectDef,
  text: string,
): Promise<Omit<VfxApplyResult, 'opCount'>> {
  await self.deps.sketch.save(VFX_EFFECTS_DIR, text, fileOf(name));
  self.rev++;
  const warnings = danglingVfxBindings(self.deps.lanesOf(name), def, self.deps.bindings());
  for (const w of warnings) self.deps.log('warn', `[vfx] ${w}`);
  const done = settle(await self.deps.rebuild(name, def));
  if (done.status === 'failed')
    self.deps.log('warn', `[vfx] ${name}: ${done.errors.join('; ')} (the lanes keep running)`);
  return { ...done, warnings };
}

/**
 * `vfx.apply`: the ops as ONE undo step. An op that does not apply is refused (`invalid`);
 * a result that does not validate is answered `failed` / `validate` at once (nothing applied);
 * else the file is written and the lanes rebuilt, answered when they run it.
 */
export async function applyVfxOps(
  self: VfxDocs,
  name: string,
  ops: readonly DocOp[],
  label = 'API effect edit',
): Promise<VfxApplyResult> {
  const h = editableVfxDoc(self, name);
  const pre = applyCheckedDocOps(h.doc, ops, null);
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
  const r = checkEffectDoc(name, pre.doc);
  if (!r.ok) {
    self.deps.log('warn', `[vfx] ${label} was not applied to ${name}: ${r.errors.join('; ')}`);
    return {
      status: 'failed',
      stage: 'validate',
      revision: null,
      lanes: [],
      errors: r.errors,
      warnings: [],
      opCount: 0,
    };
  }
  const applied = applyDoc(h, ops, label);
  if (!applied.ok) throw refused('the ops do not apply', ['ops']);
  const done = await writeAndRebuild(self, name, r.def, r.text);
  return { ...done, opCount: applied.ops.length };
}

/** Undo the newest edit of `name` (written and rebuilt as an edit). Null: nothing to undo. */
export async function undoVfxDoc(
  self: VfxDocs,
  name: string,
): Promise<Omit<VfxApplyResult, 'opCount'> | null> {
  const h = editableVfxDoc(self, name);
  if (!undoDoc(h)) return null;
  const r = checkEffectDoc(name, h.doc);
  if (!r.ok) throw new Error(`undo left an invalid effect: ${r.errors.join('; ')}`);
  return writeAndRebuild(self, name, r.def, r.text);
}

/**
 * `vfx.create`: a new file `vfx/<name>.vfx.json`, a copy of built-in `from` (default
 * `pointcloud`) under the new id. An existing file is refused.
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
  if (self.files.has(name) || BUILTIN_EFFECTS.has(name))
    throw refused(`effect "${name}" already exists (vfx.apply edits it)`, ['name']);
  let def: EffectDef;
  try {
    def = effectTemplate(name, from);
  } catch (e) {
    throw refused((e as Error).message, ['from']);
  }
  const r = checkEffectDoc(name, def);
  if (!r.ok) throw new Error(r.errors.join('; '));
  await self.deps.sketch.save(VFX_EFFECTS_DIR, r.text, fileOf(name));
  // read it back through the load: main watches a file from its first load by this window
  takeText(self, name, await self.deps.sketch.load(VFX_EFFECTS_DIR, fileOf(name)));
  // a scene entity may already name it: its lane starts from this definition
  await self.deps.rebuild(name, r.def);
  return { name, effect: self.files.get(name)!.history!.doc };
}

/**
 * An effect file changed outside this window (main's watcher; the window's own saves are not
 * reported). A valid file becomes the document and rebuilds the lanes; an invalid one is a
 * warning and the lanes keep running.
 */
export async function vfxFileChanged(
  self: VfxDocs,
  file: string,
  text: string,
): Promise<VfxLaneRebuild[] | null> {
  const name = effectIdOfFile(file);
  if (name === null) return null;
  const def = takeText(self, name, text);
  if (!def) {
    self.deps.log(
      'warn',
      `[vfx] ${self.files.get(name)!.problems.join('\n')}\n(the lanes of ${name} keep running)`,
    );
    return null;
  }
  const rebuilt = await self.deps.rebuild(name, def);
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
