import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import ts from 'typescript';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createProjectTypes,
  refreshProjectTypes,
  syncProjectTypes,
  takeTypesNotes,
  smokeTypes,
  GITIGNORE_HINT,
  gitignoreHint,
  projectTsconfigText,
  TYPES_DIR,
  writeProjectTypes,
  type TypesWriteResult,
  type WriteTypesOptions,
} from './script-types';

// the committed bundle (scripts/gen-script-types.mjs; a test there checks it is up to date)
const sourceDir = join(import.meta.dirname, '..', '..', 'resources', 'script-types');

let root = '';
const put = (rel: string, text: string) => {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};
const read = (rel: string) => readFileSync(join(root, rel), 'utf8');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rr-types-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const write = (active: string[] = ['render-riff/vfx']) =>
  writeProjectTypes({ root, sourceDir, active });

describe('writeProjectTypes', () => {
  it('writes the core types and the active modules only, and makes a tsconfig', async () => {
    const r = await write();
    expect(r.tsconfig).toBe('created');
    expect(existsSync(join(root, TYPES_DIR, 'core', 'index.d.ts'))).toBe(true);
    expect(existsSync(join(root, TYPES_DIR, 'modules', 'vfx.d.ts'))).toBe(true);
    expect(r.modules).toEqual(['render-riff/vfx']);
    const cfg = JSON.parse(read('tsconfig.json'));
    expect(cfg.compilerOptions.paths['render-riff']).toEqual([`./${TYPES_DIR}/core/index.d.ts`]);
    expect(cfg.compilerOptions.paths['render-riff/*']).toEqual([`./${TYPES_DIR}/modules/*`]);
    expect(cfg.compilerOptions.noEmit).toBe(true);
    expect(cfg.compilerOptions.strict).toBe(true);
  });

  it('never overwrites an existing tsconfig.json', async () => {
    put('tsconfig.json', '{ "mine": true }\n');
    const r = await write();
    expect(r.tsconfig).toBe('kept');
    expect(read('tsconfig.json')).toBe('{ "mine": true }\n');
  });

  it('removes the types of a module that went off, and ones the app no longer writes', async () => {
    await write(['render-riff/vfx']);
    put(`${TYPES_DIR}/modules/old.d.ts`, 'export {};\n');
    const r = await write([]);
    expect(r.modules).toEqual([]);
    expect(existsSync(join(root, TYPES_DIR, 'modules', 'vfx.d.ts'))).toBe(false);
    expect(existsSync(join(root, TYPES_DIR, 'modules', 'old.d.ts'))).toBe(false);
    expect(existsSync(join(root, TYPES_DIR, 'core', 'index.d.ts'))).toBe(true);
  });

  it('leaves unchanged files alone (their mtime stays: the editor does not re-check)', async () => {
    await write();
    const file = join(root, TYPES_DIR, 'core', 'index.d.ts');
    const before = readFileSync(file, 'utf8');
    writeFileSync(file, before);
    const t = new Date('2020-01-01T00:00:00Z');
    (await import('node:fs')).utimesSync(file, t, t);
    await write();
    expect((await import('node:fs')).statSync(file).mtime.getTime()).toBe(t.getTime());
  });

  it('skips an active module it has no types for and says so', async () => {
    const r = await write(['render-riff/vfx', '@someone/foo', 'render-riff/nothing-here']);
    expect(r.modules).toEqual(['render-riff/vfx']);
    expect(r.skipped).toEqual(['@someone/foo', 'render-riff/nothing-here']);
  });

  it('ignores the core and the project module names', async () => {
    const r = await write(['render-riff', 'project', 'render-riff/vfx']);
    expect(r.modules).toEqual(['render-riff/vfx']);
    expect(r.skipped).toEqual([]);
  });

  it('says what the folder lacks when the bundle is missing', async () => {
    await expect(
      writeProjectTypes({ root, sourceDir: join(root, 'nope'), active: [] }),
    ).rejects.toThrow(/script types/);
  });
});

// RB01 (review B authz 1): `.render-riff` comes with the project (git carries symlinks); the
// writer must never write or delete through a symlink, and nothing outside the project changes
describe('writeProjectTypes and symlinks (RB01)', () => {
  let outside = '';
  beforeEach(() => {
    outside = mkdtempSync(join(tmpdir(), 'rr-types-outside-'));
    writeFileSync(join(outside, 'keep.txt'), 'mine\n');
  });
  afterEach(() => rmSync(outside, { recursive: true, force: true }));
  const outsideFiles = () => readdirSync(outside).sort();

  it('a symlinked folder inside types/ goes (the link only); its target is untouched', async () => {
    mkdirSync(join(root, TYPES_DIR), { recursive: true });
    symlinkSync(outside, join(root, TYPES_DIR, 'x'));
    const r = await write();
    expect(outsideFiles()).toEqual(['keep.txt']);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('mine\n');
    expect(existsSync(join(root, TYPES_DIR, 'x'))).toBe(false);
    expect(r.files).not.toContain('x');
  });

  it('a symlinked core/ or .d.ts is replaced by a real folder / file, never written through', async () => {
    mkdirSync(join(root, TYPES_DIR, 'modules'), { recursive: true });
    symlinkSync(outside, join(root, TYPES_DIR, 'core'));
    symlinkSync(join(outside, 'keep.txt'), join(root, TYPES_DIR, 'modules', 'vfx.d.ts'));
    const r = await write(['render-riff/vfx']);
    expect(outsideFiles()).toEqual(['keep.txt']);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('mine\n');
    expect(lstatSync(join(root, TYPES_DIR, 'core')).isDirectory()).toBe(true);
    expect(lstatSync(join(root, TYPES_DIR, 'core', 'index.d.ts')).isFile()).toBe(true);
    expect(lstatSync(join(root, TYPES_DIR, 'modules', 'vfx.d.ts')).isFile()).toBe(true);
    expect(r.files).toContain('core/index.d.ts');
  });

  it('a symlink pointing at a file the bundle has the same text as is still replaced', async () => {
    await write();
    const core = join(root, TYPES_DIR, 'core', 'index.d.ts');
    writeFileSync(join(outside, 'same.d.ts'), readFileSync(core, 'utf8'));
    rmSync(core);
    symlinkSync(join(outside, 'same.d.ts'), core);
    await write();
    expect(lstatSync(core).isSymbolicLink()).toBe(false);
    expect(outsideFiles()).toEqual(['keep.txt', 'same.d.ts']);
  });

  it.each(['.render-riff', TYPES_DIR])(
    'refuses to write when %s is a symlink (nothing outside changes)',
    async (rel) => {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      symlinkSync(outside, join(root, rel));
      await expect(write()).rejects.toThrow(/symlink/);
      expect(outsideFiles()).toEqual(['keep.txt']);
      expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('mine\n');
    },
  );

  it('a symlinked tsconfig.json is kept, its target untouched', async () => {
    symlinkSync(join(outside, 'nothing.json'), join(root, 'tsconfig.json')); // dangling
    const r = await write();
    expect(r.tsconfig).toBe('kept');
    expect(outsideFiles()).toEqual(['keep.txt']);
  });
});

describe('the app writer (project open, module changes, project.writeTypes)', () => {
  const make = (log: string[] = []) =>
    createProjectTypes({
      root: () => root,
      sourceDir: () => sourceDir,
      defaultActive: () => ['render-riff/vfx'],
      log: (l) => log.push(l),
    });

  it('writes the default modules, keeps the .gitignore hint for the Console once', async () => {
    const p = make();
    const r = await refreshProjectTypes(p);
    expect(r.modules).toEqual(['render-riff/vfx']);
    expect(r.gitignoreHint).toBe(GITIGNORE_HINT);
    expect(takeTypesNotes(p)).toEqual([GITIGNORE_HINT]);
    await refreshProjectTypes(p);
    expect(takeTypesNotes(p)).toEqual([]);
    expect((await refreshProjectTypes(p)).gitignoreHint).toBe(GITIGNORE_HINT); // the API still says it
  });

  it('is quiet when .gitignore already ignores .render-riff', async () => {
    put('.gitignore', '.render-riff/\n');
    const p = make();
    expect((await refreshProjectTypes(p)).gitignoreHint).toBeNull();
    expect(takeTypesNotes(p)).toEqual([]);
  });

  it('rewrites only when the set of enabled modules changed; a failure is logged, not thrown', async () => {
    const log: string[] = [];
    const p = make(log);
    await refreshProjectTypes(p);
    rmSync(join(root, TYPES_DIR, 'modules', 'vfx.d.ts'));
    await syncProjectTypes(p, ['render-riff', 'render-riff/vfx']); // same set (the core is implied)
    expect(existsSync(join(root, TYPES_DIR, 'modules', 'vfx.d.ts'))).toBe(false);
    await syncProjectTypes(p, ['render-riff']);
    await syncProjectTypes(p, ['render-riff', 'render-riff/vfx']);
    expect(existsSync(join(root, TYPES_DIR, 'modules', 'vfx.d.ts'))).toBe(true);
    const broken = createProjectTypes({
      root: () => root,
      sourceDir: () => join(root, 'nope'),
      defaultActive: () => [],
      log: (l) => log.push(l),
    });
    await expect(syncProjectTypes(broken, [])).resolves.toBeUndefined();
    expect(log.join('\n')).toMatch(/could not write the type definitions/);
  });

  it('smokeTypes passes on the shipped bundle and names a missing one', async () => {
    expect(await smokeTypes(sourceDir, ['render-riff/vfx'])).toBeNull();
    await expect(smokeTypes(join(root, 'nope'), [])).rejects.toThrow(/script types/);
  });
});

// RB01 (review B concurrency 4): start-up, scripts:begin and project.writeTypes share one queue
describe('the app writer queue (RB01)', () => {
  type Call = { active: readonly string[]; finish: () => void };
  const fakeWriter = () => {
    const calls: Call[] = [];
    let running = 0;
    let most = 0;
    const write = (o: WriteTypesOptions) =>
      new Promise<TypesWriteResult>((resolve) => {
        running++;
        most = Math.max(most, running);
        calls.push({
          active: o.active,
          finish: () => {
            running--;
            resolve({ dir: '', modules: [...o.active], skipped: [], files: [], tsconfig: 'kept' });
          },
        });
      });
    return { calls, write, most: () => most };
  };
  const makeWith = (write: (o: WriteTypesOptions) => Promise<TypesWriteResult>) =>
    createProjectTypes({
      root: () => root,
      sourceDir: () => sourceDir,
      defaultActive: () => ['render-riff/vfx'],
      log: () => {},
      write,
    });
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('never runs two writes at once; requests waiting meanwhile become one with the latest set', async () => {
    const w = fakeWriter();
    const p = makeWith(w.write);
    const startup = refreshProjectTypes(p);
    await settle();
    expect(w.calls).toHaveLength(1);
    const begin1 = syncProjectTypes(p, ['render-riff/a']);
    const api = refreshProjectTypes(p);
    const begin2 = syncProjectTypes(p, ['render-riff/b']);
    await settle();
    expect(w.calls).toHaveLength(1); // the first still runs: nothing else started
    w.calls[0]!.finish();
    await settle();
    expect(w.calls).toHaveLength(2);
    expect(w.calls[1]!.active).toEqual(['render-riff/b']);
    w.calls[1]!.finish();
    await Promise.all([startup, begin1, api, begin2]);
    expect((await api).modules).toEqual(['render-riff/b']);
    expect(w.most()).toBe(1);
    expect(p.active).toEqual(['render-riff/b']);
  });

  it('a request after the queue drained runs again; one for the set already written does not', async () => {
    const w = fakeWriter();
    const p = makeWith(w.write);
    const a = syncProjectTypes(p, ['render-riff/a']);
    await settle();
    w.calls[0]!.finish();
    await a;
    await syncProjectTypes(p, ['render-riff/a']);
    expect(w.calls).toHaveLength(1);
    const b = refreshProjectTypes(p);
    await settle();
    expect(w.calls[1]!.active).toEqual(['render-riff/a']); // the last set
    w.calls[1]!.finish();
    await b;
  });

  it('a sync for the set of the write already queued joins it (no second write)', async () => {
    const w = fakeWriter();
    const p = makeWith(w.write);
    const first = syncProjectTypes(p, ['render-riff/a']);
    await settle();
    const again = syncProjectTypes(p, ['render-riff/a']);
    await settle();
    w.calls[0]!.finish();
    await Promise.all([first, again]);
    expect(w.calls).toHaveLength(1);
  });

  it('a failed write does not wedge the queue, and the same set is tried again next time', async () => {
    let fail = true;
    let n = 0;
    const log: string[] = [];
    const p = createProjectTypes({
      root: () => root,
      sourceDir: () => sourceDir,
      defaultActive: () => [],
      log: (l) => log.push(l),
      write: async (o) => {
        n++;
        if (fail) throw new Error('disk full');
        return { dir: '', modules: [...o.active], skipped: [], files: [], tsconfig: 'kept' };
      },
    });
    await syncProjectTypes(p, ['render-riff/a']);
    expect(log.join('\n')).toMatch(/could not write the type definitions: Error: disk full/);
    fail = false;
    await syncProjectTypes(p, ['render-riff/a']);
    expect(n).toBe(2);
    expect(p.active).toEqual(['render-riff/a']);
  });

  it('a refused write (symlinked .render-riff) leaves one Console line, not one per load', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'rr-types-outside-'));
    try {
      symlinkSync(outside, join(root, '.render-riff'));
      const log: string[] = [];
      const p = createProjectTypes({
        root: () => root,
        sourceDir: () => sourceDir,
        defaultActive: () => [],
        log: (l) => log.push(l),
      });
      await expect(refreshProjectTypes(p)).rejects.toThrow(/symlink/);
      await syncProjectTypes(p, ['render-riff/vfx']);
      const notes = takeTypesNotes(p);
      expect(notes.filter((n) => /symlink/.test(n))).toHaveLength(1);
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});

describe('gitignoreHint', () => {
  it('hints when .gitignore is missing or lacks .render-riff', () => {
    expect(gitignoreHint(root)).toBe(GITIGNORE_HINT);
    put('.gitignore', 'node_modules\n');
    expect(gitignoreHint(root)).toBe(GITIGNORE_HINT);
  });

  it.each([
    '.render-riff',
    '.render-riff/',
    '/.render-riff/',
    '  .render-riff/  ',
    '.render-riff/*',
  ])('is quiet when .gitignore has %j', (line) => {
    put('.gitignore', `a\n${line}\nb\n`);
    expect(gitignoreHint(root)).toBeNull();
  });

  it('does not touch .gitignore', async () => {
    put('.gitignore', 'a\n');
    gitignoreHint(root);
    expect(read('.gitignore')).toBe('a\n');
  });
});

describe('projectTsconfigText', () => {
  it('is JSON that fits the loader limits (relative imports, erasable syntax only)', () => {
    const c = JSON.parse(projectTsconfigText()).compilerOptions;
    expect(c.erasableSyntaxOnly).toBe(true);
    expect(c.allowImportingTsExtensions).toBe(true);
    expect(c.verbatimModuleSyntax).toBe(true);
    expect(c.types).toEqual([]);
  });
});

// --- tsc over the written files (what VS Code would report) -----------------------------------

function check(files: Record<string, string>, active: string[] = ['render-riff/vfx']) {
  return async () => {
    await write(active);
    for (const [rel, text] of Object.entries(files)) put(rel, text);
    const cfgPath = join(root, 'tsconfig.json');
    const parsed = ts.parseJsonConfigFileContent(
      ts.readConfigFile(cfgPath, ts.sys.readFile).config,
      ts.sys,
      root,
    );
    const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options });
    return ts
      .getPreEmitDiagnostics(program)
      .map(
        (d) =>
          `${d.file ? d.file.fileName.replace(`${root}/`, '') : ''} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`,
      );
  };
}

const GOOD = `import { defineComponent, prop, Entity, Orbit } from 'render-riff';
import type { ScriptContext } from 'render-riff';
import { helper } from './lib/helper.ts';
import * as vfx from 'render-riff/vfx';

export const Spin = defineComponent({
  id: 'spin',
  props: {
    speed: prop.number({ default: 1, min: 0 }),
    label: prop.string({ default: 'a' }),
    target: prop.ref(Entity),
    orbit: prop.ref(Orbit),
  },
  update(self, ctx: ScriptContext) {
    const s: number = self.props.speed;
    self.props.label = helper(s) + String(vfx);
    const t = self.props.target;
    if (t) t.transform = { ...t.transform };
    void ctx;
  },
});
`;

describe('tsc over the written types (what VS Code reports)', () => {
  it('a correct script has no errors', async () => {
    const problems = await check({
      'scripts/spin.ts': GOOD,
      'scripts/lib/helper.ts': 'export const helper = (n: number): string => `n=${n}`;\n',
    })();
    expect(problems).toEqual([]);
  }, 60_000);

  it('a wrong prop type is an error', async () => {
    const problems = await check({
      'scripts/spin.ts': `import { defineComponent, prop } from 'render-riff';
export const Spin = defineComponent({
  id: 'spin',
  props: { speed: prop.number() },
  update(self) {
    self.props.speed = 'fast';
  },
});
`,
    })();
    expect(problems.join('\n')).toMatch(/scripts\/spin\.ts TS2322/);
  }, 60_000);

  it('an import of a script that does not exist is an error', async () => {
    const problems = await check({
      'scripts/spin.ts': `import { nope } from './nope.ts';\nexport const x = nope;\n`,
    })();
    expect(problems.join('\n')).toMatch(/scripts\/spin\.ts TS2307/);
  }, 60_000);

  it('an import of a module that is off is an error; on, it resolves', async () => {
    const files = {
      'scripts/a.ts': `import * as m from 'render-riff/vfx';\nexport const x = m;\n`,
    };
    expect(await check(files, [])()).toEqual([expect.stringMatching(/scripts\/a\.ts TS2307/)]);
    rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), 'rr-types-'));
    expect(await check(files, ['render-riff/vfx'])()).toEqual([]);
  }, 60_000);

  it('SC02: render-riff/midi types CC values and note events; disabled, its import is an error', async () => {
    const files = {
      'scripts/knob.ts': `import { defineComponent } from 'render-riff';
import { cc, ccRaw, notes, type MidiNoteEvent } from 'render-riff/midi';
export const Knob = defineComponent({
  id: 'knob',
  update(self) {
    const v: number = cc(1, 16) + ccRaw(1, 16) / 127;
    const hits: readonly MidiNoteEvent[] = notes().filter((n) => n.type === 'on' && n.channel === 10);
    void [self, v, hits.map((n) => n.velocity + n.velocityRaw + n.note)];
  },
});
`,
    };
    expect(await check(files, ['render-riff/vfx', 'render-riff/midi'])()).toEqual([]);
    expect(existsSync(join(root, TYPES_DIR, 'modules', 'midi.d.ts'))).toBe(true);
    rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), 'rr-types-'));
    // (the callbacks' parameters lose their types too: more errors follow)
    expect(await check(files, ['render-riff/vfx'])()).toContainEqual(
      expect.stringMatching(/scripts\/knob\.ts TS2307 Cannot find module 'render-riff\/midi'/),
    );
    expect(existsSync(join(root, TYPES_DIR, 'modules', 'midi.d.ts'))).toBe(false);
    rmSync(root, { recursive: true, force: true });
    root = mkdtempSync(join(tmpdir(), 'rr-types-'));
    const wrong = await check(
      {
        'scripts/a.ts': `import { cc } from 'render-riff/midi';\nexport const v: string = cc(1);\n`,
      },
      ['render-riff/midi'],
    )();
    expect(wrong.join('\n')).toMatch(/scripts\/a\.ts TS2554/);
  }, 60_000);

  it('enum, namespace and parameter properties are errors (erasableSyntaxOnly)', async () => {
    const problems = await check({
      'scripts/a.ts': `export enum E { A }\nexport class C { constructor(public x: number) {} }\n`,
    })();
    expect(problems.join('\n')).toMatch(/TS1294/);
  }, 60_000);

  it('a type-only name imported as a value is an error (verbatimModuleSyntax)', async () => {
    const problems = await check({
      'scripts/a.ts': `import { ScriptContext } from 'render-riff';\nexport const f = (c: ScriptContext) => c;\n`,
    })();
    expect(problems.join('\n')).toMatch(/TS1484/);
  }, 60_000);
});
