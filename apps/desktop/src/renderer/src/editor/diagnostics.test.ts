// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { forEachDiagnostic, setDiagnostics } from '@codemirror/lint';
import { fromCompilerDiagnostic } from '../functions/diagnostics';
import {
  isCompilerUnavailable,
  splitDiagnostics,
  splitWgsl,
  toLintDiagnostics,
  type EditorDiagnostic,
} from './diagnostics';
import {
  createCodeEditor,
  mountCodeEditor,
  setDiagnosticsCodeEditor,
  editorViewCodeEditor,
  destroyCodeEditor,
} from './code-editor';

// "あ" and "😀" differ in UTF-8 bytes vs UTF-16 units; ranges are UTF-16.
const SRC = '// あ😀 コメント\nvec3 acceleration(vec3 p, vec3 v, float t) {\n  return q;\n}\n';
const Q = SRC.indexOf('q;');

const located: EditorDiagnostic = {
  path: 'sketches/default/acceleration.glsl',
  stage: 'Validate',
  message: 'unknown identifier q',
  range: { from: Q, to: Q + 1 },
};
const positionless: EditorDiagnostic = {
  path: 'settings.particleCount',
  stage: 'Pipeline',
  message: 'pipeline failed',
  range: null,
};

describe('toLintDiagnostics', () => {
  it('maps UTF-16 ranges verbatim (Japanese + surrogate pair text)', () => {
    const out = toLintDiagnostics([located], SRC.length);
    expect(out).toHaveLength(1);
    expect(SRC.slice(out[0]!.from, out[0]!.to)).toBe('q');
    expect(out[0]).toMatchObject({ severity: 'error', source: 'Validate' });
  });

  it('skips positionless diagnostics', () => {
    expect(toLintDiagnostics([positionless], SRC.length)).toEqual([]);
    const { underlined, panelOnly } = splitDiagnostics([located, positionless], SRC.length);
    expect(underlined).toHaveLength(1);
    expect(panelOnly).toEqual([positionless]);
  });

  it('clamps out-of-range and widens empty ranges', () => {
    const [d] = toLintDiagnostics(
      [{ ...located, range: { from: SRC.length + 5, to: SRC.length + 9 } }],
      SRC.length,
    );
    expect(d!.to).toBe(SRC.length);
    expect(d!.from).toBe(SRC.length - 1);
  });
});

describe('fromCompilerDiagnostic', () => {
  it('uses the fragment-relative utf16 range only for the edited fragment', () => {
    const user = fromCompilerDiagnostic(
      {
        stage: 'validate',
        message: 'm',
        location: { fragmentId: 'acceleration', utf16: { start: 3, end: 5 } },
      },
      'p',
    );
    expect(user).toMatchObject({ stage: 'Validate', range: { from: 3, to: 5 } });
    const tpl = fromCompilerDiagnostic(
      {
        stage: 'template',
        message: 'm',
        location: { fragmentId: null, utf16: { start: 3, end: 5 } },
      },
      'p',
    );
    expect(tpl).toMatchObject({ stage: 'Pipeline', range: null });
    expect(
      fromCompilerDiagnostic({ stage: 'parse', message: 'm', location: null }, 'p').range,
    ).toBeNull();
  });
});

describe('splitWgsl', () => {
  it('splits around a range, whole text without one', () => {
    expect(splitWgsl('abcdef', { from: 1, to: 3 })).toEqual({
      before: 'a',
      mark: 'bc',
      after: 'def',
    });
    expect(splitWgsl('abcdef')).toEqual({ before: 'abcdef', mark: '', after: '' });
  });
});

describe('lint decorations land in the editor state', () => {
  it('pure state: diagnostic positions are the UTF-16 offsets', () => {
    const state = EditorState.create({ doc: SRC });
    const tr = state.update(
      setDiagnostics(state, toLintDiagnostics([located, positionless], SRC.length)),
    );
    const seen: [number, number][] = [];
    forEachDiagnostic(tr.state, (_d, from, to) => seen.push([from, to]));
    expect(seen).toEqual([[Q, Q + 1]]);
  });

  it('CodeEditor.setDiagnostics underlines only located diagnostics', () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const ed = createCodeEditor();
    mountCodeEditor(ed, parent, SRC);
    setDiagnosticsCodeEditor(ed, [located, positionless]);
    const seen: [number, number][] = [];
    forEachDiagnostic(editorViewCodeEditor(ed).state, (_d, from, to) => seen.push([from, to]));
    expect(seen).toEqual([[Q, Q + 1]]);
    expect(parent.querySelectorAll('.cm-lintRange').length).toBe(1);
    destroyCodeEditor(ed);
    parent.remove();
  });
});

describe('isCompilerUnavailable', () => {
  const host = (message: string): EditorDiagnostic => ({
    path: 'p',
    stage: 'Host',
    message,
    range: null,
  });
  it('detects the crash-cap host error only', () => {
    expect(isCompilerUnavailable([host('compiler host: compiler unavailable')])).toBe(true);
    expect(isCompilerUnavailable([host('compiler host: compiler error: boom')])).toBe(false);
    expect(
      isCompilerUnavailable([
        { path: 'p', stage: 'Parse', message: 'compiler unavailable', range: null },
      ]),
    ).toBe(false);
    expect(isCompilerUnavailable([])).toBe(false);
  });
});
