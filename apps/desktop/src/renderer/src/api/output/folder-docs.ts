/**
 * G5P4: the documents of a project folder that holds one JSON file per item, as the external API
 * edits them: `post/<name>.post.json`, `materials/<id>.material.json` (what both share about their
 * shaders is shader-docs.ts). What a folder holds is data (`FolderDocFamily`), what a save does to
 * the running output is `FolderDocsDeps`; nothing here knows posts.
 *
 * - The file on disk is the document. Every call reads it first; a text this module did not write
 *   is one undo step "Changed outside the app", as for effects.
 * - The edits of one document run one at a time. A save goes through `sketch.replace` with the text
 *   that was read, so an outside edit in between is a refusal (`busy`, `data.reason: 'conflict'`)
 *   and never lost.
 * - `subscribeFolderDocs` hears of every change of a document: a finished save (`get` then has its
 *   `build`), a change made outside the app, seen by a call or by the folder watch
 *   (`followFolderFile`), a file that is gone. The first read of a document is not a change.
 * - After a save the output is told (`saved`): the folder watch does not report the app's own
 *   writes. The answer then waits for `settle`, outside the queue.
 *
 * Undo is one history per document of this window (`@render-riff/doc-ops`). Plain data + functions.
 */
import {
  applyCheckedDocOps,
  applyDoc,
  canRedoDoc,
  canUndoDoc,
  createDocHistory,
  jsonEqual,
  mapDocHistory,
  redoDoc,
  renameInDocHistory,
  takeoverDoc,
  undoDoc,
  type DocEditError,
  type DocHistory,
  type DocHistoryMap,
  type DocOp,
} from '@render-riff/timeline';
import { createApiError } from '../../../../shared/api/protocol';
import type { SketchApi } from '../../../../shared/preload-api';

/** What the files of a folder are. `T` = a parsed file. */
export type FolderDocFamily<T> = {
  /** The method prefix (`post`) and the word for one item (`post pass`) in messages. */
  readonly api: string;
  readonly what: string;
  /** The project folder. */
  readonly folder: string;
  /** File name of an item (throws on a name that cannot be one), and back (null: another file). */
  readonly fileOf: (name: string) => string;
  readonly nameOf: (file: string) => string | null;
  readonly parse: (
    file: string,
    text: string,
  ) => { ok: true; file: T } | { ok: false; error: string };
  readonly serialize: (file: T) => string;
  /** Most items the output runs (`create` refuses more). */
  readonly maxFiles?: number;
  /** Most files of the folder the app follows, shaders included (`create` refuses more). */
  readonly maxFolderFiles?: number;
};

/** What became of a saved document in the output. */
export type FolderDocBuild = {
  /** applied: it runs; staged: not taken in yet; stored: written, not used; failed: see `errors`. */
  status: 'applied' | 'staged' | 'stored' | 'failed';
  /** The revision of what was compiled for it (null: nothing yet). */
  revision: number | null;
  errors: string[];
  warnings: string[];
};

export type FolderDocCheck = { errors: string[]; warnings: string[] };

/** Files written together with a new document (its shader): file name -> text. */
export type FolderDocCompanions = ReadonlyMap<string, string>;

export type FolderDocsDeps<T> = {
  sketch: Pick<SketchApi, 'list' | 'load' | 'replace'>;
  /**
   * What `parse` cannot see (the shader, the values against its declaration). `before` = the
   * document the edit starts from. Must not touch the output.
   */
  check: (next: T, before: T | null, companions: FolderDocCompanions) => Promise<FolderDocCheck>;
  /** A file of the folder was written by this module: the output takes it in. */
  saved: (file: string, text: string) => void;
  /** Resolves when the output runs the saved document (or will not). */
  settle: (name: string, file: T) => Promise<FolderDocBuild>;
};

export type FolderDoc<T> = {
  readonly name: string;
  /** The text last read or written. */
  text: string;
  /** The file, parsed (null: it is not valid now, see `problem`). */
  file: T | null;
  problem: string | null;
  /** The last valid document and its steps (null: never valid in this session). */
  history: DocHistory | null;
  /** M4U: `history` before the last outside change: that may be a rename (`renameInFolderDocs`). */
  before?: DocHistory;
  /** The last save's outcome in this session. */
  build: FolderDocBuild | null;
};

/** M3b: document `name` changed; `rev` = the counter of the folder's documents. */
export type FolderDocChange = { name: string; rev: number };

export type FolderDocs<T> = {
  readonly family: FolderDocFamily<T>;
  readonly deps: FolderDocsDeps<T>;
  readonly docs: Map<string, FolderDoc<T>>;
  /** Documents whose file went, newest last: a rename says later which one it was (`renameFolderDoc`). */
  readonly gone: Map<string, FolderDoc<T>>;
  /** Grows with every change of a document or a file seen. */
  rev: number;
  readonly queues: Map<string, Promise<void>>;
  readonly listeners: Set<(c: FolderDocChange) => void>;
  /** The text of each document the listeners were last told of (null: gone). */
  readonly told: Map<string, string | null>;
};

export type FolderDocStep = {
  status: FolderDocBuild['status'];
  /** Where a `failed` failed: validate = nothing was written; build = the file holds the edit. */
  stage?: 'validate' | 'build';
  revision: number | null;
  errors: string[];
  warnings: string[];
};
export type FolderDocApplied = FolderDocStep & { opCount: number };

export function createFolderDocs<T>(
  family: FolderDocFamily<T>,
  deps: FolderDocsDeps<T>,
): FolderDocs<T> {
  return {
    family,
    deps,
    docs: new Map(),
    gone: new Map(),
    rev: 0,
    queues: new Map(),
    listeners: new Set(),
    told: new Map(),
  };
}

/** M3b: called once per change of a document. Returns unsubscribe. */
export function subscribeFolderDocs<T>(
  self: FolderDocs<T>,
  fn: (c: FolderDocChange) => void,
): () => void {
  self.listeners.add(fn);
  return () => void self.listeners.delete(fn);
}

function tell<T>(self: FolderDocs<T>, name: string): void {
  for (const fn of [...self.listeners]) {
    try {
      fn({ name, rev: self.rev });
    } catch (e) {
      console.warn(`[${self.family.api}] a change listener of ${name} threw: ${errorText(e)}`);
    }
  }
}

/** At most this many of `gone` are kept. */
const MAX_GONE = 8;

/** The file of document `name` is gone. False: it was not known. */
function dropDoc<T>(self: FolderDocs<T>, name: string): boolean {
  const { docs, gone } = self;
  const d = docs.get(name);
  if (!d) return false;
  docs.delete(name);
  gone.delete(name);
  if (d.history) gone.set(name, d);
  if (gone.size > MAX_GONE) gone.delete(gone.keys().next().value!);
  self.rev++;
  tellText(self, name);
  return true;
}

/** The text of document `name` is another one than the listeners know. */
function tellText<T>(self: FolderDocs<T>, name: string): void {
  self.told.set(name, self.docs.get(name)?.text ?? null);
  tell(self, name);
}

type Any = FolderDocs<unknown>;

/** A refusal: nothing was written (`invalid` + `data.path`). */
const refused = (message: string, path: (string | number)[], data: Record<string, unknown> = {}) =>
  createApiError('invalid', message, { path, ...data });

const pathOf = (self: { family: { folder: string } }, file: string) =>
  `${self.family.folder}/${file}`;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The refusal of an edit whose file is not the one it was made from (`now`: its text, null = gone). */
export function docConflict(
  { api, folder }: { api: string; folder: string },
  file: string,
  now: string | null,
) {
  const what = now === null ? 'was deleted' : 'changed';
  return createApiError(
    'busy',
    `${folder}/${file} ${what} outside the app during this call: nothing was written over it; read it again (${api}.get) and repeat the edit`,
    { reason: 'conflict', path: ['name'] },
  );
}

/** Run `fn` after the earlier calls on document `name` ended. */
function serial<T, R>(self: FolderDocs<T>, name: string, fn: () => Promise<R>): Promise<R> {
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

/** The text of `file` now, or null when the folder has no such file. */
export async function readFolderFile(
  sketch: Pick<SketchApi, 'list' | 'load'>,
  folder: string,
  file: string,
): Promise<string | null> {
  try {
    return await sketch.load(folder, file);
  } catch (e) {
    if ((await sketch.list(folder)).includes(file)) throw e;
    return null;
  }
}

/**
 * Bring document `name` up to the file (null: no such file). A file that cannot be read (too large,
 * a link out of the project) is a document with a `problem`; the one known before is kept for when
 * it can. Runs inside the queue.
 */
async function refresh<T>(self: FolderDocs<T>, name: string): Promise<FolderDoc<T> | null> {
  const { family, deps, docs } = self;
  const file = family.fileOf(name);
  let text: string | null;
  try {
    text = await readFolderFile(deps.sketch, family.folder, file);
  } catch (e) {
    const problem = `${pathOf(self, file)}: cannot read: ${errorText(e)}`;
    return { name, text: '', file: null, problem, history: null, build: null };
  }
  let d = docs.get(name);
  if (text === null) {
    dropDoc(self, name);
    return null;
  }
  if (d?.text === text) return d;
  const known = d !== undefined;
  if (!d)
    docs.set(name, (d = { name, text, file: null, problem: null, history: null, build: null }));
  d.text = text;
  self.rev++;
  const r = family.parse(file, text);
  if (r.ok) {
    d.file = r.file;
    d.problem = null;
    if (d.history) {
      d.before = copyOf(d.history);
      takeoverDoc(d.history, r.file);
    } else d.history = createDocHistory({ doc: r.file });
  } else {
    d.file = null;
    d.problem = r.error;
  }
  if (known) tellText(self, name);
  return d;
}

const copyOf = (h: DocHistory): DocHistory => ({ ...h, undo: [...h.undo], redo: [...h.redo] });

/** A name that can be a file's, else `invalid`. */
function checkName(self: Any, name: string): void {
  try {
    self.family.fileOf(name);
  } catch (e) {
    throw refused((e as Error).message, ['name']);
  }
}

/** Every document of the folder as its file is now, by name. */
export async function listFolderDocs<T>(self: FolderDocs<T>): Promise<FolderDoc<T>[]> {
  const files = await self.deps.sketch.list(self.family.folder);
  const names = files.map(self.family.nameOf).filter((n): n is string => n !== null);
  for (const name of [...self.docs.keys()]) if (!names.includes(name)) dropDoc(self, name);
  const docs = await Promise.all(names.sort().map((n) => serial(self, n, () => refresh(self, n))));
  return docs.filter((d) => d !== null);
}

/**
 * M4R: the file of document `from` is that of `to` now, with `id: to` in it (a Rename in the Project
 * panel). The steps go on under the new name. The folder watch may have told both sides already.
 * False: no steps were known.
 */
export async function renameFolderDoc<T>(
  self: FolderDocs<T>,
  from: string,
  to: string,
): Promise<boolean> {
  const { docs, gone } = self;
  if (from === to) return false;
  // what was asked before under the old name ends first
  return serial(self, from, () =>
    serial(self, to, async () => {
      const old = docs.get(from) ?? gone.get(from);
      dropDoc(self, from);
      gone.delete(from);
      const { history } = old ?? {};
      if (!old || !history) return false;
      renameInDocHistory(history, 'id', from, to);
      const build = docs.get(to)?.build ?? old.build;
      docs.set(to, { name: to, text: '', file: null, problem: null, history, build });
      await refresh(self, to);
      return true;
    }),
  );
}

/**
 * M4U: something every document may name was renamed, and main wrote the new name into the files: it
 * is in the undo and redo steps too. The folder watch may have told a file already; that outside
 * change was the rename, so it is no step, and the redo it dropped is back. False: no steps known.
 */
export async function renameInFolderDocs<T>(
  self: FolderDocs<T>,
  map: DocHistoryMap,
): Promise<boolean> {
  for (const d of self.gone.values()) if (d.history) mapDocHistory(d.history, map);
  const known = [...self.docs.keys()].map((name) =>
    serial(self, name, async () => {
      const d = self.docs.get(name);
      if (!d?.history) return false;
      const { history, before } = d;
      const told =
        before !== undefined &&
        history.mergeTakeover &&
        jsonEqual(map.doc(before.doc), history.doc);
      if (told) d.history = before;
      delete d.before;
      mapDocHistory(d.history, map);
      await refresh(self, name);
      return true;
    }),
  );
  return (await Promise.all(known)).includes(true);
}

/**
 * M3b: `file` of the folder was changed, created or deleted outside the app (the folder watch). A
 * document: it is read now, and its listeners are told unless a call saw the change first. Another
 * file (GLSL): every document that names it (`shaderOf`) changed.
 */
export async function followFolderFile<T>(
  self: FolderDocs<T>,
  file: string,
  shaderOf: (doc: T) => string | undefined,
): Promise<void> {
  const name = self.family.nameOf(file);
  if (name === null) {
    for (const d of await listFolderDocs(self))
      if (d.file !== null && shaderOf(d.file) === file) touchFolderDoc(self, d.name);
    return;
  }
  await serial(self, name, async () => {
    const d = await refresh(self, name);
    if (self.told.get(name) !== (d?.text ?? null)) tellText(self, name);
  });
}

/** M3b: what `get` says of document `name` changed although its file did not (its shader). */
export function touchFolderDoc<T>(self: FolderDocs<T>, name: string): void {
  self.rev++;
  tell(self, name);
}

/** Document `name` as its file is now; refused when there is no such file. */
export async function getFolderDoc<T>(self: FolderDocs<T>, name: string): Promise<FolderDoc<T>> {
  checkName(self as Any, name);
  const d = await serial(self, name, () => refresh(self, name));
  return d ?? unknownDoc(self as Any, name);
}

async function unknownDoc(self: Any, name: string): Promise<never> {
  const { api, what, folder, fileOf, nameOf } = self.family;
  const names = (await self.deps.sketch.list(folder)).map(nameOf).filter((n) => n !== null);
  throw refused(
    `no ${what} "${name}" (${folder}/${fileOf(name)}); ${api}.list shows ${names.join(', ') || 'none'}; ${api}.create makes one`,
    ['name'],
  );
}

/** What `get` says about the steps of a document. */
export function folderDocSteps(d: FolderDoc<unknown>): {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  redoLabel?: string;
} {
  const h = d.file === null ? null : d.history;
  const canUndo = h !== null && canUndoDoc(h);
  const canRedo = h !== null && canRedoDoc(h);
  return {
    canUndo,
    canRedo,
    ...(canUndo ? { undoLabel: h.undo.at(-1)!.label } : {}),
    ...(canRedo ? { redoLabel: h.redo.at(-1)!.label } : {}),
  };
}

type Editable<T> = FolderDoc<T> & { file: T; history: DocHistory };

async function editable<T>(self: FolderDocs<T>, name: string): Promise<Editable<T>> {
  const d = await refresh(self, name);
  if (!d) return unknownDoc(self as Any, name);
  if (d.file === null || !d.history)
    throw refused(`${d.problem}; correct the file itself first`, ['name'], {
      problems: [d.problem],
    });
  return d as Editable<T>;
}

type Checked<T> = { ok: true; file: T; warnings: string[] } | { ok: false; errors: string[] };

async function checkDoc<T>(
  self: FolderDocs<T>,
  name: string,
  doc: unknown,
  before: T | null,
  companions: (next: T) => FolderDocCompanions = () => new Map(),
): Promise<Checked<T>> {
  const r = self.family.parse(self.family.fileOf(name), JSON.stringify(doc));
  if (!r.ok) return { ok: false, errors: [r.error] };
  const { errors, warnings } = await self.deps.check(r.file, before, companions(r.file));
  return errors.length > 0 ? { ok: false, errors } : { ok: true, file: r.file, warnings };
}

const notValid = (errors: string[]): FolderDocStep => ({
  status: 'failed',
  stage: 'validate',
  revision: null,
  errors,
  warnings: [],
});

const opMessage = (e: DocEditError): string =>
  e.reason === 'op'
    ? `op ${e.opIndex} does not apply at ${JSON.stringify(e.path)}: ${e.message}`
    : e.reason === 'busy'
      ? e.message
      : e.problems.map((p) => p.message).join('; ');

/** `<api>.check`: `ops` on a copy of the document. Writes nothing, tells the output nothing. */
export async function checkFolderDoc<T>(
  self: FolderDocs<T>,
  name: string,
  ops: readonly DocOp[],
  /** Texts to check the result with instead of the files on disk. */
  companions?: (next: T) => FolderDocCompanions,
): Promise<{ ok: boolean; errors: string[]; warnings: string[] }> {
  checkName(self as Any, name);
  return serial(self, name, async () => {
    const d = await editable(self, name);
    const pre = applyCheckedDocOps(d.history.doc, ops, null);
    if (!pre.ok) return { ok: false, errors: [opMessage(pre.error)], warnings: [] };
    const c = await checkDoc(self, name, pre.doc, d.file, companions);
    return c.ok
      ? { ok: true, errors: [], warnings: c.warnings }
      : { ok: false, errors: c.errors, warnings: [] };
  });
}

/** Write a checked document over the text it was made from; `commit` moves the history. */
async function save<T>(
  self: FolderDocs<T>,
  d: Editable<T>,
  file: T,
  commit: () => void,
): Promise<void> {
  const { family, deps } = self;
  const name = family.fileOf(d.name);
  const text = family.serialize(file);
  const r = await deps.sketch.replace(family.folder, name, text, d.text);
  if (!r.ok) throw docConflict(self.family, name, r.current);
  commit();
  d.text = text;
  d.file = file;
  self.rev++;
  deps.saved(name, text);
}

/**
 * Wait for the output (outside the queue) and keep the outcome while the document is the same. When
 * the file has another text by then, what the output says may be about that one: the answer says so
 * instead (`stored`).
 */
async function outcome<T>(
  self: FolderDocs<T>,
  d: FolderDoc<T>,
  file: T,
  text: string,
  warnings: string[],
): Promise<FolderDocStep> {
  let b = await self.deps.settle(d.name, file);
  const { folder, fileOf, api } = self.family;
  const now = await readFolderFile(self.deps.sketch, folder, fileOf(d.name)).catch(() => text);
  if (now === text) d.build = b;
  else {
    const what = now === null ? 'was deleted' : 'was changed again';
    const later = `${pathOf(self, fileOf(d.name))} ${what} after this edit was written: the output follows the later state (${api}.get)`;
    b = { status: 'stored', revision: b.revision, errors: [], warnings: [later] };
  }
  return {
    status: b.status,
    ...(b.status === 'failed' ? { stage: 'build' as const } : {}),
    revision: b.revision,
    errors: b.errors,
    warnings: [...new Set([...warnings, ...b.warnings])],
  };
}

/** `wrote` false: the ops changed nothing. */
type Saved<T> = { d: FolderDoc<T>; file: T; text: string; warnings: string[]; wrote: boolean };
async function finish<T>(self: FolderDocs<T>, s: Saved<T>): Promise<FolderDocStep> {
  try {
    return await outcome(self, s.d, s.file, s.text, s.warnings);
  } finally {
    if (s.wrote) tellText(self, s.d.name);
  }
}

/**
 * `<api>.apply`: the ops as ONE undo step. An op that does not apply is refused (`invalid`); a
 * result that does not check is `failed` / `validate`; else the file is written and the answer
 * comes once the output runs it. Ops that change nothing (`test` only) write nothing.
 */
export async function applyFolderDoc<T>(
  self: FolderDocs<T>,
  name: string,
  ops: readonly DocOp[],
  label: string = `API ${self.family.what} edit`,
): Promise<FolderDocApplied> {
  checkName(self as Any, name);
  const r = await serial(self, name, async (): Promise<string[] | (Saved<T> & { n: number })> => {
    const d = await editable(self, name);
    const pre = applyCheckedDocOps(d.history.doc, ops, null);
    if (!pre.ok) {
      const e = pre.error;
      if (e.reason === 'op')
        throw refused(opMessage(e), ['ops', e.opIndex], { opPath: [...e.path], detail: e.message });
      throw refused(opMessage(e), ['ops']);
    }
    const c = await checkDoc(self, name, pre.doc, d.file);
    if (!c.ok) return c.errors;
    if (pre.ops.length > 0)
      await save(self, d, c.file, () => {
        const done = applyDoc(d.history, ops, label);
        if (!done.ok) throw new Error(`${name}: the checked ops no longer apply`);
      });
    const n = pre.ops.length;
    return { d, file: c.file, text: d.text, warnings: c.warnings, wrote: n > 0, n };
  });
  if (Array.isArray(r)) return { ...notValid(r), opCount: 0 };
  return { ...(await finish(self, r)), opCount: r.n };
}

/**
 * `<api>.undo` / `.redo`: the newest step of the document's history, checked, written and answered
 * like an apply; a step whose result does not check now leaves the history where it is.
 */
export async function stepFolderDoc<T>(
  self: FolderDocs<T>,
  name: string,
  dir: 'undo' | 'redo',
): Promise<FolderDocStep> {
  checkName(self as Any, name);
  const r = await serial(self, name, async (): Promise<string[] | Saved<T>> => {
    const d = await editable(self, name);
    const h = d.history;
    const step = dir === 'undo' ? h.undo.at(-1) : h.redo.at(-1);
    if (!step)
      throw refused(
        `nothing to ${dir} in ${self.family.what} "${name}" (${self.family.api}.get can${dir === 'undo' ? 'Undo' : 'Redo'} is false)`,
        ['name'],
      );
    const pre = applyCheckedDocOps(h.doc, dir === 'undo' ? step.inverse : step.ops, null, true);
    if (!pre.ok) throw new Error(`${name}: the ${dir} step does not apply`);
    const c = await checkDoc(self, name, pre.doc, d.file);
    if (!c.ok) return c.errors;
    await save(self, d, c.file, () => void (dir === 'undo' ? undoDoc(h) : redoDoc(h)));
    return { d, file: c.file, text: d.text, warnings: c.warnings, wrote: true };
  });
  return Array.isArray(r) ? notValid(r) : finish(self, r);
}

/**
 * `<api>.create`: a new file from `doc`, with its `companions` written before it. Everything is
 * checked first; no existing file is ever written over (refused, also one that appears meanwhile).
 * A companion that is there with the same text is used as it is, so a `create` that failed between
 * its files can be repeated.
 */
export async function createFolderDoc<T>(
  self: FolderDocs<T>,
  name: string,
  doc: unknown,
  companions: FolderDocCompanions = new Map(),
): Promise<FolderDocStep & { file: T }> {
  const { family, deps } = self;
  checkName(self as Any, name);
  const file = family.fileOf(name);
  const taken = (f: string, path: string) =>
    refused(`${pathOf(self, f)} already exists; nothing was written over it`, [path]);
  const r = await serial(self, name, async (): Promise<Saved<T>> => {
    // names are compared as the disks of macOS and Windows do
    const names = await deps.sketch.list(family.folder);
    const have = names.map((f) => f.toLowerCase());
    if (have.includes(file.toLowerCase())) throw taken(file, 'name');
    const count = have.filter((f) => family.nameOf(f) !== null).length;
    if (family.maxFiles !== undefined && count >= family.maxFiles)
      throw refused(
        `${family.folder}/ has ${count} ${family.what} files, the most that run is ${family.maxFiles}; delete one first`,
        ['name'],
      );
    let more = 1 + companions.size;
    for (const [f, text] of companions) {
      if (!have.includes(f.toLowerCase())) continue;
      const same = names.includes(f) && (await deps.sketch.load(family.folder, f)) === text;
      if (!same) throw taken(f, 'glsl');
      more--;
    }
    if (family.maxFolderFiles !== undefined && have.length + more > family.maxFolderFiles)
      throw refused(
        `${family.folder}/ has ${have.length} files, the most that are followed is ${family.maxFolderFiles}; delete some first`,
        ['name'],
      );
    const c = await checkDoc(self, name, doc, null, () => companions);
    if (!c.ok) throw refused(c.errors.join('; '), [], { problems: c.errors });
    for (const [f, text] of companions) {
      const w = await deps.sketch.replace(family.folder, f, text, null);
      if (!w.ok && w.current !== text) throw taken(f, 'glsl');
      deps.saved(f, text);
    }
    const text = family.serialize(c.file);
    const w = await deps.sketch.replace(family.folder, file, text, null);
    if (!w.ok) throw taken(file, 'name');
    const d: FolderDoc<T> = {
      name,
      text,
      file: c.file,
      problem: null,
      history: createDocHistory({ doc: c.file }),
      build: null,
    };
    self.docs.set(name, d);
    self.rev++;
    deps.saved(file, text);
    return { d, file: c.file, text, warnings: c.warnings, wrote: true };
  });
  return { ...(await finish(self, r)), file: r.file };
}
