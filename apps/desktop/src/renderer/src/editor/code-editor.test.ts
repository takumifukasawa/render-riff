// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CodeEditor,
  createCodeEditor,
  mountCodeEditor,
  onApplyCodeEditor,
  onSaveCodeEditor,
  editorViewCodeEditor,
  destroyCodeEditor,
  getDocCodeEditor,
  setDocCodeEditor,
} from './code-editor';

let parent: HTMLElement;
let ed: CodeEditor;

function setup(doc = 'hello') {
  parent = document.createElement('div');
  document.body.append(parent);
  ed = createCodeEditor();
  mountCodeEditor(ed, parent, doc);
  const apply = vi.fn();
  const save = vi.fn();
  onApplyCodeEditor(ed, apply);
  onSaveCodeEditor(ed, save);
  return { apply, save };
}

function key(init: KeyboardEventInit): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  editorViewCodeEditor(ed).contentDOM.dispatchEvent(ev);
  return ev;
}

afterEach(() => {
  destroyCodeEditor(ed);
  parent.remove();
});

describe('keys', () => {
  it('Cmd+Enter and Ctrl+Enter apply with current text, no newline', () => {
    const { apply, save } = setup('abc');
    const a = key({ key: 'Enter', metaKey: true });
    const b = key({ key: 'Enter', ctrlKey: true });
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenCalledWith('abc');
    expect(save).not.toHaveBeenCalled();
    expect(a.defaultPrevented && b.defaultPrevented).toBe(true);
    expect(getDocCodeEditor(ed)).toBe('abc');
  });

  it('Cmd+S saves only and prevents browser default', () => {
    const { apply, save } = setup('xyz');
    const ev = key({ key: 's', metaKey: true });
    expect(save).toHaveBeenCalledWith('xyz');
    expect(apply).not.toHaveBeenCalled();
    expect(ev.defaultPrevented).toBe(true);
  });
});

describe('setDoc', () => {
  it('replaces text, keeps the cursor when it still fits, clamps otherwise', () => {
    setup('hello world');
    editorViewCodeEditor(ed).dispatch({ selection: { anchor: 5 } });
    setDocCodeEditor(ed, 'HELLO WORLD!');
    expect(getDocCodeEditor(ed)).toBe('HELLO WORLD!');
    expect(editorViewCodeEditor(ed).state.selection.main.head).toBe(5);
    editorViewCodeEditor(ed).dispatch({ selection: { anchor: 12 } });
    setDocCodeEditor(ed, 'ab');
    expect(editorViewCodeEditor(ed).state.selection.main.head).toBe(2);
  });

  it('is safe to create/destroy twice (StrictMode)', () => {
    setup();
    destroyCodeEditor(ed);
    mountCodeEditor(ed, parent, 'again');
    expect(getDocCodeEditor(ed)).toBe('again');
  });
});
