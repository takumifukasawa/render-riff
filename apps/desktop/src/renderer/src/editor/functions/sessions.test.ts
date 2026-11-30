import { describe, expect, it } from 'vitest';
import type { EditorDiagnostic } from '../diagnostics';
import {
  createFunctionSessions,
  activeFunctionSessions,
  selectFunctionSessions,
  loadedFunctionSessions,
  editedFunctionSessions,
  dirtyIdsFunctionSessions,
  isDirtyFunctionSessions,
  textFunctionSessions,
  baselineIsFunctionSessions,
  setDiagnosticsFunctionSessions,
  diagnosticsFunctionSessions,
  subscribeFunctionSessions,
  offerLiveFunctionSessions,
  baselineFunctionSessions,
  errorIdsFunctionSessions,
  fileGoneFunctionSessions,
  goneFunctionSessions,
  clearGoneFunctionSessions,
} from './sessions';

const diag = (message: string): EditorDiagnostic => ({
  path: 'p',
  stage: 'Parse',
  message,
  range: null,
});

describe('FunctionSessions', () => {
  it('starts on the given function and select() reports a change only once', () => {
    const s = createFunctionSessions('a');
    expect(activeFunctionSessions(s)).toBe('a');
    expect(selectFunctionSessions(s, 'b')).toBe(true);
    expect(selectFunctionSessions(s, 'b')).toBe(false);
    expect(activeFunctionSessions(s)).toBe('b');
  });

  it('keeps unsaved edits per function across switches', () => {
    const s = createFunctionSessions('a');
    expect(loadedFunctionSessions(s, 'a', 'disk A')).toEqual({
      kind: 'disk',
      text: 'disk A',
      baseline: 'disk A',
    });
    editedFunctionSessions(s, 'a', 'edited A');
    selectFunctionSessions(s, 'b');
    expect(loadedFunctionSessions(s, 'b', 'disk B').kind).toBe('disk');
    editedFunctionSessions(s, 'b', 'edited B');
    expect(dirtyIdsFunctionSessions(s)).toEqual(['a', 'b']);

    selectFunctionSessions(s, 'a');
    // Back on A: the disk is unchanged, so the unsaved draft is restored, still dirty.
    expect(loadedFunctionSessions(s, 'a', 'disk A')).toEqual({
      kind: 'draft',
      text: 'edited A',
      baseline: 'disk A',
    });
    expect(isDirtyFunctionSessions(s, 'a')).toBe(true);
    // B's edit is untouched by A's.
    expect(textFunctionSessions(s, 'b')).toBe('edited B');
  });

  it('saving makes the edit the new baseline; a clean function shows the disk text again', () => {
    const s = createFunctionSessions('a');
    loadedFunctionSessions(s, 'a', 'one');
    editedFunctionSessions(s, 'a', 'two');
    baselineIsFunctionSessions(s, 'a', 'two');
    expect(isDirtyFunctionSessions(s, 'a')).toBe(false);
    expect(loadedFunctionSessions(s, 'a', 'three').kind).toBe('disk'); // changed on disk while clean: reload it
    expect(textFunctionSessions(s, 'a')).toBe('three');
  });

  it('raises a conflict when the file changed on disk while an unsaved edit was parked', () => {
    const s = createFunctionSessions('a');
    loadedFunctionSessions(s, 'a', 'v1');
    editedFunctionSessions(s, 'a', 'mine');
    expect(loadedFunctionSessions(s, 'a', 'v2')).toEqual({
      kind: 'conflict',
      text: 'mine',
      baseline: 'v1',
      disk: 'v2',
    });
  });

  it('keeps diagnostics per function, independent of text', () => {
    const s = createFunctionSessions('a');
    setDiagnosticsFunctionSessions(s, 'b', [diag('lane error')]);
    setDiagnosticsFunctionSessions(s, 'a', [diag('accel error')]);
    expect(diagnosticsFunctionSessions(s, 'a').map((d) => d.message)).toEqual(['accel error']);
    expect(diagnosticsFunctionSessions(s, 'b').map((d) => d.message)).toEqual(['lane error']);
    expect(diagnosticsFunctionSessions(s, 'zzz')).toEqual([]);
    // Loading a function that only had diagnostics keeps them and counts as clean.
    expect(loadedFunctionSessions(s, 'b', 'text').kind).toBe('disk');
    expect(diagnosticsFunctionSessions(s, 'b')).toHaveLength(1);
    expect(isDirtyFunctionSessions(s, 'b')).toBe(false);
  });

  it('U05: errorIds lists the given ids that hold diagnostics, in the given order', () => {
    const s = createFunctionSessions('a');
    setDiagnosticsFunctionSessions(s, 'b', [diag('x')]);
    setDiagnosticsFunctionSessions(s, 'c', [diag('y')]);
    setDiagnosticsFunctionSessions(s, 'c', []);
    setDiagnosticsFunctionSessions(s, 'z', [diag('unregistered')]);
    expect(errorIdsFunctionSessions(s, ['a', 'b', 'c'])).toEqual(['b']);
  });

  it('notifies subscribers on selection, edits and diagnostics', () => {
    const s = createFunctionSessions('a');
    let n = 0;
    subscribeFunctionSessions(s, () => n++);
    loadedFunctionSessions(s, 'a', 'x');
    selectFunctionSessions(s, 'b');
    editedFunctionSessions(s, 'a', 'y');
    setDiagnosticsFunctionSessions(s, 'a', [diag('e')]);
    editedFunctionSessions(s, 'a', 'y'); // no change
    expect(n).toBe(3);
  });

  it('ignores edits of a function that was never loaded', () => {
    const s = createFunctionSessions('a');
    editedFunctionSessions(s, 'never', 'x');
    expect(textFunctionSessions(s, 'never')).toBeNull();
  });

  it('T411: running code from the output side shows as an unsaved draft in a clean editor', () => {
    const s = createFunctionSessions('a');
    // before the first load: kept for it
    expect(offerLiveFunctionSessions(s, 'b', 'live b')).toBe(false);
    expect(loadedFunctionSessions(s, 'b', 'disk b')).toEqual({
      kind: 'draft',
      text: 'live b',
      baseline: 'disk b',
    });
    expect(isDirtyFunctionSessions(s, 'b')).toBe(true);
    // after the load: a clean editor takes it at once
    loadedFunctionSessions(s, 'a', 'disk a');
    expect(offerLiveFunctionSessions(s, 'a', 'live a')).toBe(true);
    expect(textFunctionSessions(s, 'a')).toBe('live a');
    expect(baselineFunctionSessions(s, 'a')).toBe('disk a');
    // unsaved edits win; the same text is no change
    editedFunctionSessions(s, 'a', 'mine');
    expect(offerLiveFunctionSessions(s, 'a', 'live a2')).toBe(false);
    expect(textFunctionSessions(s, 'a')).toBe('mine');
    // the file text itself is no draft
    expect(offerLiveFunctionSessions(s, 'c', 'same')).toBe(false);
    expect(loadedFunctionSessions(s, 'c', 'same')).toEqual({
      kind: 'disk',
      text: 'same',
      baseline: 'same',
    });
  });
});

describe('PF01: a function whose file was renamed / trashed in the Project panel', () => {
  it('is marked until cleared; the mark notifies', () => {
    const s = createFunctionSessions('a');
    let calls = 0;
    subscribeFunctionSessions(s, () => calls++);
    expect(goneFunctionSessions(s, 'a')).toBeNull();
    fileGoneFunctionSessions(s, 'a', 'x.glsl was moved to the trash');
    expect(goneFunctionSessions(s, 'a')).toBe('x.glsl was moved to the trash');
    expect(calls).toBe(1);
    clearGoneFunctionSessions(s, 'a');
    expect(goneFunctionSessions(s, 'a')).toBeNull();
  });
});
