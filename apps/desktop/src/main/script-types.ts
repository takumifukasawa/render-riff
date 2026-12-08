/**
 * SB04 (decision 0022 E): the type definitions a project's scripts are written against.
 * `writeProjectTypes` puts the `.d.ts` of the core (`render-riff`) and of the enabled modules
 * (`render-riff/<name>`) under `<project>/.render-riff/types/`, and makes `tsconfig.json` when the
 * project has none (an existing one is never touched), so VS Code resolves the imports. A module
 * that is off gets no `.d.ts`: importing it is "cannot find module" in the editor, as it is a
 * Play diagnostic when it runs.
 *
 * The `.d.ts` come from a bundle generated at build time from packages/scene's own sources
 * (`scripts/gen-script-types.mjs` -> `apps/desktop/resources/script-types/`, shipped as the
 * `script-types` resource), so they cannot drift from the API the scripts really get.
 * Plain Node, no Electron; plain data + functions.
 */
import { readFileSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** Where the types go, relative to the project root. */
export const TYPES_DIR = '.render-riff/types';

const CORE_MODULE_NAME = 'render-riff';
const PROJECT_MODULE_NAME = 'project';
const MODULE_PREFIX = 'render-riff/';

export const GITIGNORE_HINT =
  'scripts: .render-riff/ holds generated type definitions; add ".render-riff/" to .gitignore';

export type TypesWriteResult = {
  /** Absolute folder the types went into. */
  dir: string;
  /** Modules whose `.d.ts` were written (the core is always there). */
  modules: string[];
  /** Active modules the app has no types for (not written). */
  skipped: string[];
  /** Files under the types folder now (relative to it, sorted). */
  files: string[];
  /** `created` = a tsconfig.json was written now, `kept` = the project's own stays. */
  tsconfig: 'created' | 'kept';
};

export type WriteTypesOptions = {
  root: string;
  /** The generated bundle (`core/`, `modules/`). */
  sourceDir: string;
  /** Names of the enabled modules (any of `render-riff`, `project`, `render-riff/<name>`). */
  active: readonly string[];
};

/** The `tsconfig.json` a new project gets: strict, no emit, the loader's limits as errors. */
export function projectTsconfigText(): string {
  const config = {
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      lib: ['ES2022', 'DOM'],
      types: [],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      // scripts are served as .ts: `import './a.ts'` is fine, and enum / namespace / parameter
      // properties (not strippable) and type names imported as values are editor errors
      allowImportingTsExtensions: true,
      erasableSyntaxOnly: true,
      verbatimModuleSyntax: true,
      paths: {
        'render-riff': [`./${TYPES_DIR}/core/index.d.ts`],
        'render-riff/*': [`./${TYPES_DIR}/modules/*`],
      },
    },
    include: ['scripts/**/*.ts'],
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

/** The Console line to show when `.gitignore` does not ignore `.render-riff` (null = fine). */
export function gitignoreHint(root: string): string | null {
  let text = '';
  try {
    text = readFileSync(join(root, '.gitignore'), 'utf8');
  } catch {
    // no .gitignore: the hint applies
  }
  const ignored = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .some((l) => /^\/?\.render-riff(\/\*?)?$/.test(l));
  return ignored ? null : GITIGNORE_HINT;
}

async function listFiles(dir: string, base = dir): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const p = join(dir, e);
    if ((await stat(p)).isDirectory()) out.push(...(await listFiles(p, base)));
    else
      out.push(
        p
          .slice(base.length + 1)
          .split('\\')
          .join('/'),
      );
  }
  return out.sort();
}

/** The `.d.ts` files of the bundle that apply: the core and each active module that has one. */
async function bundleFiles(
  sourceDir: string,
  active: readonly string[],
): Promise<{ files: Map<string, string>; modules: string[]; skipped: string[] }> {
  const all = await listFiles(sourceDir);
  if (!all.some((f) => f === 'core/index.d.ts'))
    throw new Error(
      `script types: ${sourceDir} has no core/index.d.ts (the bundle is generated: npm run gen:script-types)`,
    );
  const files = new Map<string, string>();
  for (const f of all)
    if (f.startsWith('core/')) files.set(f, await readFile(join(sourceDir, f), 'utf8'));
  const modules: string[] = [];
  const skipped: string[] = [];
  const names = moduleSet(active);
  for (const name of names) {
    const rel = name.startsWith(MODULE_PREFIX)
      ? `modules/${name.slice(MODULE_PREFIX.length)}.d.ts`
      : null;
    if (rel !== null && all.includes(rel)) {
      files.set(rel, await readFile(join(sourceDir, rel), 'utf8'));
      modules.push(name);
    } else skipped.push(name);
  }
  return { files, modules, skipped };
}

/** The module names that decide which `.d.ts` exist (not the core / project): sorted, unique. */
const moduleSet = (names: readonly string[]): string[] =>
  [...new Set(names)].filter((n) => n !== CORE_MODULE_NAME && n !== PROJECT_MODULE_NAME).sort();

/**
 * RB01: files under the project's types folder, never following a symlink: a symlink (to a file
 * or a folder) is listed as an entry of its own, so the sweep removes the link, not its target.
 */
async function listOwnFiles(dir: string, base = dir): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory() && !e.isSymbolicLink()) out.push(...(await listOwnFiles(p, base)));
    else
      out.push(
        p
          .slice(base.length + 1)
          .split('\\')
          .join('/'),
      );
  }
  return out.sort();
}

const lstatOrNull = (p: string) => lstat(p).catch(() => null);

/**
 * RB01: `.render-riff` and `.render-riff/types` must be real folders (or absent). A symlink there
 * would send every write and delete outside the project: the call is refused (nothing written).
 */
async function checkTypesRoot(root: string): Promise<void> {
  for (const rel of [dirname(TYPES_DIR), TYPES_DIR]) {
    const st = await lstatOrNull(join(root, rel));
    if (st === null) continue;
    if (st.isSymbolicLink())
      throw new Error(
        `script types: ${rel} is a symlink; the type definitions are not written (make it a plain folder or delete it)`,
      );
    if (!st.isDirectory())
      throw new Error(`script types: ${rel} is not a folder; the type definitions are not written`);
  }
}

/**
 * RB01: makes `dir/<rel>`'s parent folders, inside `dir` only: a symlink or a file where a folder
 * should be is removed (the link itself) and a real folder made.
 */
async function mkdirOwn(dir: string, rel: string): Promise<void> {
  let d = dir;
  for (const part of rel.split('/').slice(0, -1)) {
    d = join(d, part);
    const st = await lstatOrNull(d);
    if (st?.isDirectory()) continue;
    if (st !== null) await unlink(d);
    await mkdir(d);
  }
}

/**
 * Writes the types folder (only the files that changed; stale ones go) and the tsconfig.
 * RB01: never writes or deletes through a symlink (see `listOwnFiles`, `checkTypesRoot`).
 */
export async function writeProjectTypes(o: WriteTypesOptions): Promise<TypesWriteResult> {
  const { files, modules, skipped } = await bundleFiles(o.sourceDir, o.active);
  await checkTypesRoot(o.root);
  const dir = join(o.root, TYPES_DIR);
  await mkdir(dir, { recursive: true });
  for (const [rel, text] of files) {
    await mkdirOwn(dir, rel);
    const p = join(dir, rel);
    const st = await lstatOrNull(p);
    if (st?.isFile() && (await readFile(p, 'utf8').catch(() => null)) === text) continue;
    if (st?.isDirectory())
      await rm(p, { recursive: true }); // rm does not follow links inside
    else if (st !== null) await unlink(p); // a file or a symlink: the entry itself goes
    // `wx`: a new entry (O_EXCL does not follow a symlink that appeared meanwhile)
    await writeFile(p, text, { flag: 'wx' });
  }
  for (const rel of await listOwnFiles(dir)) {
    if (files.has(rel)) continue;
    await unlink(join(dir, rel)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
    // drop the folder when that was its last file (a module folder, e.g. modules/@x)
    for (let d = dirname(join(dir, rel)); d !== dir; d = dirname(d))
      if (
        !(await rmdir(d).then(
          () => true,
          () => false,
        ))
      )
        break;
  }
  let tsconfig: 'created' | 'kept' = 'kept';
  try {
    // `wx`: created only when absent (never overwritten, whatever races with us; a symlink there,
    // even a dangling one, is EEXIST: never written through)
    await writeFile(join(o.root, 'tsconfig.json'), projectTsconfigText(), { flag: 'wx' });
    tsconfig = 'created';
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  return { dir, modules, skipped, files: await listOwnFiles(dir), tsconfig };
}

// --- the app's one writer (project open, module changes, `project.writeTypes`) -----------------

export type ProjectTypesDeps = {
  root: () => string;
  /** The generated bundle (dev: `apps/desktop/resources/script-types`; packaged: a resource). */
  sourceDir: () => string;
  /** The enabled modules before the output window has said (the app's always-on ones). */
  defaultActive: () => readonly string[];
  log: (line: string) => void;
  /** The folder writer (tests: a fake; default `writeProjectTypes`). */
  write?: (o: WriteTypesOptions) => Promise<TypesWriteResult>;
};

/** RB01: a write waiting for the one running (requests arriving meanwhile join it). */
type TypesRequest = { active: readonly string[]; done: Promise<ProjectTypesResult> };

export type ProjectTypes = {
  readonly deps: ProjectTypesDeps;
  /** The module set the folder was last written for (null: never). */
  active: string[] | null;
  /** The `.gitignore` hint was shown once already. */
  hinted: boolean;
  /** Lines for the editor's Console not delivered yet (`scripts:begin` carries them). */
  notes: string[];
  /** Write failures already put in `notes` (each message once). */
  noted: Set<string>;
  /**
   * RB01: the module set of the last write queued (null: none, or the last one failed). A sync
   * for this set does not queue another.
   */
  wanted: string[] | null;
  /** RB01: the write queued behind the running one (null: none). */
  waiting: TypesRequest | null;
  /** RB01: settles when every write queued so far has ended (the one queue of the writes). */
  tail: Promise<void>;
};

export type ProjectTypesResult = TypesWriteResult & {
  /** Set while `.gitignore` does not ignore `.render-riff` (the call does not touch it). */
  gitignoreHint: string | null;
};

export function createProjectTypes(deps: ProjectTypesDeps): ProjectTypes {
  return {
    deps,
    active: null,
    hinted: false,
    notes: [],
    noted: new Set(),
    wanted: null,
    waiting: null,
    tail: Promise.resolve(),
  };
}

const sameSet = (a: readonly string[] | null, b: readonly string[]): boolean =>
  a !== null && a.join('\n') === b.join('\n');

/** One write, run by the queue (`refreshProjectTypes`). */
async function writeTypesNow(
  p: ProjectTypes,
  active: readonly string[],
): Promise<ProjectTypesResult> {
  const root = p.deps.root();
  let r: TypesWriteResult;
  try {
    r = await (p.deps.write ?? writeProjectTypes)({
      root,
      sourceDir: p.deps.sourceDir(),
      active,
    });
  } catch (e) {
    // the editor's Console says it once (main's log has every failure)
    const line = `scripts: could not write the type definitions: ${e instanceof Error ? e.message : String(e)}`;
    if (!p.noted.has(line)) {
      p.noted.add(line);
      p.notes.push(line);
    }
    throw e;
  }
  p.active = moduleSet(active);
  if (r.skipped.length > 0)
    p.deps.log(`[scripts] no type definitions for module(s): ${r.skipped.join(', ')}`);
  const hint = gitignoreHint(root);
  if (hint !== null && !p.hinted) {
    p.hinted = true;
    p.notes.push(hint);
  }
  return { ...r, gitignoreHint: hint };
}

/**
 * Writes the project's types for `active` (default: the last set, else the app's always-on
 * modules). The first time `.gitignore` lacks `.render-riff` a Console line is queued (once).
 * RB01: every write goes through one queue (start-up, `scripts:begin`, `project.writeTypes`): two
 * never run at once, and the requests that arrive while one runs become one write, with the
 * latest module set (they all get its result).
 */
export function refreshProjectTypes(
  p: ProjectTypes,
  active?: readonly string[],
): Promise<ProjectTypesResult> {
  const w = p.waiting;
  if (w !== null) {
    if (active !== undefined) {
      w.active = active;
      p.wanted = moduleSet(active);
    }
    return w.done;
  }
  const set = active ?? p.wanted ?? p.active ?? p.deps.defaultActive();
  const req: TypesRequest = { active: set, done: Promise.resolve(null as never) };
  req.done = p.tail.then(() => {
    if (p.waiting === req) p.waiting = null; // runs now: later requests queue behind it
    return writeTypesNow(p, req.active);
  });
  p.waiting = req;
  p.wanted = moduleSet(set);
  p.tail = req.done.then(
    () => {},
    () => {
      // failed: the same set is tried again by the next sync (unless another write is queued)
      if (p.waiting === null) p.wanted = p.active;
    },
  );
  return req.done;
}

/**
 * The output window loaded scripts with `active` modules on: rewrite the types when that set
 * differs from the last one written or queued (a module was switched on / off). Never throws (a
 * failed write is logged; the load goes on).
 */
export async function syncProjectTypes(p: ProjectTypes, active: readonly string[]): Promise<void> {
  if (sameSet(p.wanted, moduleSet(active))) {
    await p.tail; // that write may still run: the load sees its files
    return;
  }
  try {
    await refreshProjectTypes(p, active);
  } catch (e) {
    p.deps.log(`[scripts] could not write the type definitions: ${String(e)}`);
  }
}

/** The queued Console lines (each is delivered once). */
export function takeTypesNotes(p: ProjectTypes): string[] {
  return p.notes.splice(0);
}

/**
 * `RENDER_RIFF_SMOKE`: writes the types of the always-on modules into a temp project from the
 * bundle this build ships. Null = as expected, else the problem.
 */
export async function smokeTypes(
  sourceDir: string,
  active: readonly string[],
): Promise<string | null> {
  const root = await mkdtemp(join(tmpdir(), 'rr-types-smoke-'));
  try {
    const r = await writeProjectTypes({ root, sourceDir, active });
    if (r.tsconfig !== 'created') return 'no tsconfig.json written';
    if (!r.files.includes('core/index.d.ts')) return 'core/index.d.ts missing';
    if (r.skipped.length > 0) return `no types for ${r.skipped.join(', ')}`;
    return null;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
