import { describe, expect, it } from 'vitest';
import {
  addScriptError,
  clearScriptErrors,
  createScriptErrors,
  MAX_SCRIPT_ERRORS,
  scriptDiagnostics,
  scriptLoadDiagnostics,
} from './script-errors';

describe('script errors in diagnostics.get (RV02, 0022 E: stage Script)', () => {
  const thrown = {
    kind: 'component' as const,
    componentType: 'testMover',
    entity: 'e1',
    entityName: 'Cube',
    component: 'c1',
    stage: 'update',
    message: 'boom',
  };
  it('a component exception: component type, message, stage Script; file / line when known', () => {
    const s = createScriptErrors();
    addScriptError(s, thrown);
    addScriptError(s, { ...thrown, file: 'scripts/mover.ts', line: 12 });
    addScriptError(s, { ...thrown, stage: 'event', event: 'hit' });
    addScriptError(s, {
      kind: 'system',
      module: 'project',
      stage: 'update',
      order: 'after',
      message: 'bad',
    });
    expect(scriptDiagnostics(s, '/work/proj')).toEqual([
      {
        function: 'testMover',
        componentType: 'testMover',
        file: '',
        path: '',
        line: null,
        col: null,
        message: 'Cube (e1/c1): update threw: boom',
        stage: 'Script',
      },
      {
        function: 'testMover',
        componentType: 'testMover',
        file: 'scripts/mover.ts',
        path: '/work/proj/scripts/mover.ts',
        line: 12,
        col: null,
        message: 'Cube (e1/c1): update threw: boom',
        stage: 'Script',
      },
      {
        function: 'testMover',
        componentType: 'testMover',
        file: '',
        path: '',
        line: null,
        col: null,
        // CA3 (0037 §6.5): a timeline event handler names the event
        message: 'Cube (e1/c1): event "hit" threw: boom',
        stage: 'Script',
      },
      {
        function: 'project system',
        file: '',
        path: '',
        line: null,
        col: null,
        message: 'project system (update, after) threw: bad',
        stage: 'Script',
      },
    ]);
    clearScriptErrors(s);
    expect(scriptDiagnostics(s, null)).toEqual([]);
  });
  it('keeps the last MAX_SCRIPT_ERRORS', () => {
    const s = createScriptErrors();
    for (let i = 0; i < MAX_SCRIPT_ERRORS + 5; i++)
      addScriptError(s, { ...thrown, message: `${i}` });
    const d = scriptDiagnostics(s, null);
    expect(d).toHaveLength(MAX_SCRIPT_ERRORS);
    expect(d[0]!.message).toBe('Cube (e1/c1): update threw: 5');
  });
});

describe('SB02 project script load problems in diagnostics.get', () => {
  it('are stage Script with file, absolute path, line and col', () => {
    expect(
      scriptLoadDiagnostics(
        { diagnostics: [{ file: 'scripts/a.ts', line: 2, col: 5, message: 'syntax error: x' }] },
        '/p',
      ),
    ).toEqual([
      {
        function: 'scripts/a.ts',
        file: 'scripts/a.ts',
        path: '/p/scripts/a.ts',
        line: 2,
        col: 5,
        message: 'syntax error: x',
        stage: 'Script',
      },
    ]);
    expect(scriptLoadDiagnostics(null, '/p')).toEqual([]);
  });
});
