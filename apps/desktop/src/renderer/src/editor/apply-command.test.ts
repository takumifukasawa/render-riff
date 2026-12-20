import { describe, expect, it, vi } from 'vitest';
import type { SketchApi } from '../../../shared/preload-api';
import { createCommandRegistry } from '../commands/registry';
import { argsProblem } from '../commands/args-schema';
import {
  EDITOR_APPLY_ARGS,
  onEditorApplyQueued,
  runEditorApply,
  startEditorApplyCommand,
} from './apply-command';
import {
  createFunctionRegistry,
  registerFunctionRegistry,
  type EditableFunction,
} from './functions/registry';
import {
  createFunctionSessions,
  diagnosticsFunctionSessions,
  editedFunctionSessions,
  loadedFunctionSessions,
  selectFunctionSessions,
  textFunctionSessions,
} from './functions/sessions';
import { diagnosticsGet } from '../api/editor/diagnostics';

const fn = (id: string, apply: EditableFunction['apply']): EditableFunction => ({
  id,
  label: id,
  group: 'g',
  sketch: 'sk',
  file: `${id}.glsl`,
  defaultText: () => `// default ${id}`,
  apply,
});
const diag = { path: 'sketches/sk/b.glsl', stage: 'Validate' as const, message: 'x', range: null };

function setup() {
  const registry = createFunctionRegistry();
  const applyA = vi.fn(async () => ({ status: 'applied', diagnostics: [] }));
  const applyB = vi.fn(async () => ({ status: 'compile-failed', diagnostics: [diag] }));
  registerFunctionRegistry(registry, fn('a', applyA));
  registerFunctionRegistry(registry, fn('b', applyB));
  const sessions = createFunctionSessions('a');
  loadedFunctionSessions(sessions, 'a', 'void a() {}');
  const load = vi.fn(async () => 'void b() { broken }');
  const deps = {
    registry: () => registry,
    sessions: () => sessions,
    sketch: () => ({ load }) as unknown as SketchApi,
  };
  return { deps, sessions, applyA, applyB, load };
}

describe('editor.apply (R704, F1 / S2)', () => {
  it('applies the active function with the editor text and waits for the outcome', async () => {
    const { deps, applyA } = setup();
    await expect(runEditorApply(undefined, deps)).resolves.toEqual({
      function: 'a',
      status: 'applied',
      errors: 0,
    });
    expect(applyA).toHaveBeenCalledWith('void a() {}');
  });

  it('{function} of another slot applies the file on disk and records its diagnostics', async () => {
    const { deps, sessions, applyA, applyB, load } = setup();
    await expect(runEditorApply({ function: 'b' }, deps)).resolves.toEqual({
      function: 'b',
      status: 'compile-failed',
      errors: 1,
    });
    expect(load).toHaveBeenCalledWith('sk', 'b.glsl', '// default b');
    expect(applyB).toHaveBeenCalledWith('void b() { broken }');
    expect(applyA).not.toHaveBeenCalled();
    expect(diagnosticsFunctionSessions(sessions, 'b')).toEqual([diag]);
    // the session shows the applied text, so diagnostics.get can name the line
    expect(textFunctionSessions(sessions, 'b')).toBe('void b() { broken }');
    expect(selectFunctionSessions(sessions, 'a')).toBe(false); // the active function is untouched
  });

  it('{function, text} applies that text; unknown function / unsaved edits are errors', async () => {
    const { deps, sessions, applyB, load } = setup();
    await runEditorApply({ function: 'b', text: 'void b() {}' }, deps);
    expect(applyB).toHaveBeenCalledWith('void b() {}');
    expect(load).not.toHaveBeenCalled();
    await expect(runEditorApply({ function: 'zzz' }, deps)).rejects.toMatchObject({
      apiError: { code: 'invalid' },
    });
    // unsaved edits in b: not replaced by the disk text
    loadedFunctionSessions(sessions, 'b', 'disk b');
    editedFunctionSessions(sessions, 'b', 'edited b');
    await expect(runEditorApply({ function: 'b' }, deps)).rejects.toMatchObject({
      apiError: { code: 'disabled' },
    });
  });

  it('{function, text}: diagnostics.get reads line / column from the applied text, not the editor text', async () => {
    const registry = createFunctionRegistry();
    const text = '// one\n// two\nvoid a() {\n  nope;\n}\n';
    const from = text.indexOf('nope');
    registerFunctionRegistry(
      registry,
      fn('a', async () => ({
        status: 'compile-failed',
        diagnostics: [
          {
            path: 'sketches/sk/a.glsl',
            stage: 'Parse',
            message: 'nope',
            range: { from, to: from + 4 },
          },
        ],
      })),
    );
    registerFunctionRegistry(
      registry,
      fn('b', async () => ({
        status: 'compile-failed',
        diagnostics: [
          {
            path: 'sketches/sk/b.glsl',
            stage: 'Parse',
            message: 'nope',
            range: { from, to: from + 4 },
          },
        ],
      })),
    );
    const sessions = createFunctionSessions('a');
    // the editor holds another (longer first line) text for a; b was never loaded
    loadedFunctionSessions(sessions, 'a', `// ${'x'.repeat(80)}\nvoid a() {}\n`);
    const deps = { registry: () => registry, sessions: () => sessions, sketch: () => undefined };
    await runEditorApply({ function: 'a', text }, deps);
    await runEditorApply({ function: 'b', text }, deps);
    const at = { line: 4, col: 3 };
    expect(diagnosticsGet(registry, sessions).diagnostics).toEqual([
      expect.objectContaining({ function: 'a', ...at }),
      expect.objectContaining({ function: 'b', ...at }),
    ]);
    // the editor text is not replaced by an API text
    expect(textFunctionSessions(sessions, 'a')).toBe(`// ${'x'.repeat(80)}\nvoid a() {}\n`);
  });

  it('a queued apply tells the UI', async () => {
    const registry = createFunctionRegistry();
    registerFunctionRegistry(
      registry,
      fn('a', async () => ({ status: 'queued', diagnostics: null })),
    );
    const sessions = createFunctionSessions('a');
    loadedFunctionSessions(sessions, 'a', 'x');
    const seen: string[] = [];
    const off = onEditorApplyQueued((f) => seen.push(f.id));
    const r = await runEditorApply(undefined, {
      registry: () => registry,
      sessions: () => sessions,
      sketch: () => undefined,
    });
    off();
    expect(r).toMatchObject({ status: 'queued' });
    expect(seen).toEqual(['a']);
  });

  it('is a window-level command with a strict args schema', () => {
    const { deps } = setup();
    const reg = createCommandRegistry();
    const off = startEditorApplyCommand(reg, deps);
    expect(reg.commands.get('editor.apply')?.args).toBe(EDITOR_APPLY_ARGS);
    expect(argsProblem(EDITOR_APPLY_ARGS, { function: 'b' })).toBeNull();
    expect(argsProblem(EDITOR_APPLY_ARGS, { fn: 'b' })).not.toBeNull();
    off();
    expect(reg.commands.has('editor.apply')).toBe(false);
  });
});
