// SB04: the committed `.d.ts` bundle (apps/desktop/resources/script-types) is generated from the
// packages/scene sources, and it describes exactly the API the output window gives scripts.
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
});
