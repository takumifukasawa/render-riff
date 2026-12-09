// SB04: the committed `.d.ts` bundle (apps/desktop/resources/script-types) is generated from the
// packages/scene sources, and it describes exactly the API the output window gives scripts.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { generateScriptTypes, SCRIPT_TYPES_DIR, scriptTypesDrift } from './gen-script-types.mjs';
import { scriptApiOf } from '../apps/desktop/src/renderer/src/scripts/script-api';
import { CORE_MODULE, createBuiltinModuleRegistry } from '../packages/scene/src/index';

/** Names `file` (a .d.ts) exports as values / as types only, as TypeScript resolves them. */
function exportsOf(file) {
  const program = ts.createProgram([file], {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    lib: ['lib.es2022.d.ts'],
    types: [],
    noEmit: true,
  });
  const checker = program.getTypeChecker();
  const symbols = checker.getExportsOfModule(
    checker.getSymbolAtLocation(program.getSourceFile(file)),
  );
  const resolved = symbols.map((s) =>
    s.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s,
  );
  const values = [];
  symbols.forEach((s, i) => {
    if (resolved[i].flags & ts.SymbolFlags.Value) values.push(s.name);
  });
  return values.sort();
}

describe('apps/desktop/resources/script-types', () => {
  it('is up to date with the sources (fix: npm run gen:script-types)', async () => {
    expect(await scriptTypesDrift()).toEqual([]);
  }, 60_000);

  it('types exactly the values `render-riff` gives a script at runtime', () => {
    const api = scriptApiOf(createBuiltinModuleRegistry());
    expect(exportsOf(join(SCRIPT_TYPES_DIR, 'core', 'index.d.ts'))).toEqual(
      Object.keys(api[CORE_MODULE]).sort(),
    );
  });

  it('has a .d.ts for every built-in module but the core and its exports match the runtime', async () => {
    const r = createBuiltinModuleRegistry();
    const api = scriptApiOf(r);
    const generated = await generateScriptTypes();
    for (const name of r.modules.keys()) {
      if (name === CORE_MODULE) continue;
      const rel = `modules/${name.slice('render-riff/'.length)}.d.ts`;
      expect(
        generated.has(rel),
        `${name} needs ${rel}: add it to MODULE_TYPES in scripts/gen-script-types.mjs`,
      ).toBe(true);
      expect(exportsOf(join(SCRIPT_TYPES_DIR, rel)), name).toEqual(Object.keys(api[name]).sort());
    }
  });

  it('render-riff/midi: the hand-written .d.ts has the runtime types (SC02)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rr-midi-types-'));
    try {
      const probe = join(dir, 'probe.ts');
      const dts = JSON.stringify(join(SCRIPT_TYPES_DIR, 'modules', 'midi'));
      const src = JSON.stringify(
        join(import.meta.dirname, '..', 'packages', 'scene', 'src', 'midi'),
      );
      writeFileSync(
        probe,
        `import * as d from ${dts};
import type { MidiNoteEvent, MidiScriptApi } from ${src};
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
export const ok: [
  Eq<typeof d.cc, MidiScriptApi['cc']>,
  Eq<typeof d.ccRaw, MidiScriptApi['ccRaw']>,
  Eq<typeof d.notes, MidiScriptApi['notes']>,
  Eq<d.MidiNoteEvent, MidiNoteEvent>,
] = [true, true, true, true];
`,
      );
      const program = ts.createProgram([probe], {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        lib: ['lib.es2022.d.ts'],
        types: [],
        strict: true,
        noEmit: true,
      });
      const problems = ts
        .getPreEmitDiagnostics(program)
        .map((x) => ts.flattenDiagnosticMessageText(x.messageText, ' '));
      expect(problems).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  /** tsc diagnostics of `files` (name -> source) compiled in a temp dir with `options`. */
  function compile(files, options = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'rr-types-probe-'));
    try {
      const paths = Object.entries(files).map(([name, text]) => {
        writeFileSync(join(dir, name), text);
        return join(dir, name);
      });
      const program = ts.createProgram(paths, {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        lib: ['lib.es2022.d.ts'],
        types: [],
        strict: true,
        noEmit: true,
        ...options,
      });
      return ts
        .getPreEmitDiagnostics(program)
        .map((x) => ts.flattenDiagnosticMessageText(x.messageText, ' '));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('render-riff/vfx: the hand-written .d.ts has the runtime types (SC04b)', () => {
    const dts = JSON.stringify(join(SCRIPT_TYPES_DIR, 'modules', 'vfx'));
    const src = JSON.stringify(
      join(import.meta.dirname, '..', 'packages', 'scene', 'src', 'vfx-module'),
    );
    const probe = `import * as d from ${dts};
import type { VfxScriptApi, VfxTarget } from ${src};
type Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
export const ok: [Eq<typeof d.burst, VfxScriptApi['burst']>, Eq<d.VfxTarget, VfxTarget>] = [
  true,
  true,
];
`;
    expect(compile({ 'probe.ts': probe })).toEqual([]);
  }, 60_000);

  it('render-riff/vfx: a project script using burst type-checks as in a project (SC04b)', () => {
    // the paths a project's tsconfig.json maps (main/script-types.ts projectTsconfigText)
    const options = {
      lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
      skipLibCheck: true,
      verbatimModuleSyntax: true,
      paths: {
        'render-riff': [join(SCRIPT_TYPES_DIR, 'core', 'index.d.ts')],
        'render-riff/*': [join(SCRIPT_TYPES_DIR, 'modules', '*')],
      },
    };
    const script = `import { defineComponent, prop, Entity } from 'render-riff';
import { burst, type VfxTarget } from 'render-riff/vfx';

export const Boom = defineComponent({
  id: 'boom',
  props: { target: prop.ref(Entity), count: prop.number({ default: 10 }) },
  update(self, ctx) {
    burst(self.props.target, self.props.count);
    burst(ctx.getComponent(self.entity, 'particles'), 1);
    burst(ctx.findEntity('Sparks'), 2);
    const t: VfxTarget = 'sparks';
    burst(t, 3);
    // @ts-expect-error the count is a number
    burst('sparks', '3');
    // @ts-expect-error a VFX target is an entity / a component / an id
    burst(3, 1);
    // @ts-expect-error burst returns nothing
    const r: number = burst('sparks', 1);
    void r;
  },
});
`;
    expect(compile({ 'boom.ts': script }, options)).toEqual([]);
  }, 60_000);
});
