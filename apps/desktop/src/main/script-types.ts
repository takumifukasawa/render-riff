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

/** Writes the types folder (only the files that changed; stale ones go) and the tsconfig. */
export async function writeProjectTypes(o: WriteTypesOptions): Promise<TypesWriteResult> {
  const { files, modules, skipped } = await bundleFiles(o.sourceDir, o.active);
  const dir = join(o.root, TYPES_DIR);
  for (const [rel, text] of files) {
    const p = join(dir, rel);
    const have = await readFile(p, 'utf8').catch(() => null);
    if (have === text) continue;
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, text);
  }
  for (const rel of await listFiles(dir)) {
    if (files.has(rel)) continue;
    await unlink(join(dir, rel));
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
    // `wx`: created only when absent (never overwritten, whatever races with us)
    await writeFile(join(o.root, 'tsconfig.json'), projectTsconfigText(), { flag: 'wx' });
    tsconfig = 'created';
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
  }
  return { dir, modules, skipped, files: await listFiles(dir), tsconfig };
}

// --- the app's one writer (project open, module changes, `project.writeTypes`) -----------------

export type ProjectTypesDeps = {
  root: () => string;
  /** The generated bundle (dev: `apps/desktop/resources/script-types`; packaged: a resource). */
  sourceDir: () => string;
  /** The enabled modules before the output window has said (the app's always-on ones). */
  defaultActive: () => readonly string[];
  log: (line: string) => void;
};

export type ProjectTypes = {
  readonly deps: ProjectTypesDeps;
  /** The module set the folder was last written for (null: never). */
  active: string[] | null;
  /** The `.gitignore` hint was shown once already. */
  hinted: boolean;
  /** Lines for the editor's Console not delivered yet (`scripts:begin` carries them). */
  notes: string[];
};

export type ProjectTypesResult = TypesWriteResult & {
  /** Set while `.gitignore` does not ignore `.render-riff` (the call does not touch it). */
  gitignoreHint: string | null;
};

export function createProjectTypes(deps: ProjectTypesDeps): ProjectTypes {
  return { deps, active: null, hinted: false, notes: [] };
}

/**
 * Writes the project's types for `active` (default: the last set, else the app's always-on
 * modules). The first time `.gitignore` lacks `.render-riff` a Console line is queued (once).
 */
export async function refreshProjectTypes(
  p: ProjectTypes,
  active: readonly string[] = p.active ?? p.deps.defaultActive(),
): Promise<ProjectTypesResult> {
  const root = p.deps.root();
  const r = await writeProjectTypes({ root, sourceDir: p.deps.sourceDir(), active });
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
 * The output window loaded scripts with `active` modules on: rewrite the types when that set
 * changed since the last write (a module was switched on / off). Never throws (a failed write is
 * logged; the load goes on).
 */
export async function syncProjectTypes(p: ProjectTypes, active: readonly string[]): Promise<void> {
  const next = moduleSet(active);
  if (p.active !== null && next.join('\n') === p.active.join('\n')) return;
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
