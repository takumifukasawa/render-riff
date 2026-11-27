import { describe, expect, it } from 'vitest';
import type { EditorDiagnostic } from '../diagnostics';
import { FunctionSessions } from './sessions';

const diag = (message: string): EditorDiagnostic => ({
  path: 'p',
  stage: 'Parse',
  message,
  range: null,
});

describe('FunctionSessions', () => {
  it('starts on the given function and select() reports a change only once', () => {
    const s = new FunctionSessions('a');
    expect(s.active).toBe('a');
    expect(s.select('b')).toBe(true);
    expect(s.select('b')).toBe(false);
    expect(s.active).toBe('b');
  });

  it('keeps unsaved edits per function across switches', () => {
    const s = new FunctionSessions('a');
    expect(s.loaded('a', 'disk A')).toEqual({ kind: 'disk', text: 'disk A', baseline: 'disk A' });
    s.edited('a', 'edited A');
    s.select('b');
    expect(s.loaded('b', 'disk B').kind).toBe('disk');
    s.edited('b', 'edited B');
    expect(s.dirtyIds()).toEqual(['a', 'b']);

    s.select('a');
    // Back on A: the disk is unchanged, so the unsaved draft is restored, still dirty.
    expect(s.loaded('a', 'disk A')).toEqual({
      kind: 'draft',
      text: 'edited A',
      baseline: 'disk A',
    });
    expect(s.isDirty('a')).toBe(true);
    // B's edit is untouched by A's.
    expect(s.text('b')).toBe('edited B');
  });

  it('saving makes the edit the new baseline; a clean function shows the disk text again', () => {
    const s = new FunctionSessions('a');
    s.loaded('a', 'one');
    s.edited('a', 'two');
    s.baselineIs('a', 'two');
    expect(s.isDirty('a')).toBe(false);
    expect(s.loaded('a', 'three').kind).toBe('disk'); // changed on disk while clean: reload it
    expect(s.text('a')).toBe('three');
  });

  it('raises a conflict when the file changed on disk while an unsaved edit was parked', () => {
    const s = new FunctionSessions('a');
    s.loaded('a', 'v1');
    s.edited('a', 'mine');
    expect(s.loaded('a', 'v2')).toEqual({
      kind: 'conflict',
      text: 'mine',
      baseline: 'v1',
      disk: 'v2',
    });
  });

  it('keeps diagnostics per function, independent of text', () => {
    const s = new FunctionSessions('a');
    s.setDiagnostics('b', [diag('lane error')]);
    s.setDiagnostics('a', [diag('accel error')]);
    expect(s.diagnostics('a').map((d) => d.message)).toEqual(['accel error']);
    expect(s.diagnostics('b').map((d) => d.message)).toEqual(['lane error']);
    expect(s.diagnostics('zzz')).toEqual([]);
    // Loading a function that only had diagnostics keeps them and counts as clean.
    expect(s.loaded('b', 'text').kind).toBe('disk');
    expect(s.diagnostics('b')).toHaveLength(1);
    expect(s.isDirty('b')).toBe(false);
  });

  it('notifies subscribers on selection, edits and diagnostics', () => {
    const s = new FunctionSessions('a');
    let n = 0;
    s.subscribe(() => n++);
    s.loaded('a', 'x');
    s.select('b');
    s.edited('a', 'y');
    s.setDiagnostics('a', [diag('e')]);
    s.edited('a', 'y'); // no change
    expect(n).toBe(3);
  });

  it('ignores edits of a function that was never loaded', () => {
    const s = new FunctionSessions('a');
    s.edited('never', 'x');
    expect(s.text('never')).toBeNull();
  });

  it('T411: running code from the output side shows as an unsaved draft in a clean editor', () => {
    const s = new FunctionSessions('a');
    // before the first load: kept for it
    expect(s.offerLive('b', 'live b')).toBe(false);
    expect(s.loaded('b', 'disk b')).toEqual({ kind: 'draft', text: 'live b', baseline: 'disk b' });
    expect(s.isDirty('b')).toBe(true);
    // after the load: a clean editor takes it at once
    s.loaded('a', 'disk a');
    expect(s.offerLive('a', 'live a')).toBe(true);
    expect(s.text('a')).toBe('live a');
    expect(s.baseline('a')).toBe('disk a');
    // unsaved edits win; the same text is no change
    s.edited('a', 'mine');
    expect(s.offerLive('a', 'live a2')).toBe(false);
    expect(s.text('a')).toBe('mine');
    // the file text itself is no draft
    expect(s.offerLive('c', 'same')).toBe(false);
    expect(s.loaded('c', 'same')).toEqual({ kind: 'disk', text: 'same', baseline: 'same' });
  });
});
