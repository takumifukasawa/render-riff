// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodeEditor } from './code-editor';

let parent: HTMLElement;
let ed: CodeEditor;

function setup(doc = 'hello') {
  parent = document.createElement('div');
  document.body.append(parent);
  ed = new CodeEditor();
  ed.create(parent, doc);
  const apply = vi.fn();
  const save = vi.fn();
  ed.onApply(apply);
  ed.onSave(save);
  return { apply, save };
}

function key(init: KeyboardEventInit): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  ed.editorView.contentDOM.dispatchEvent(ev);
  return ev;
}

afterEach(() => {
  ed.destroy();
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
    expect(ed.getDoc()).toBe('abc');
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
    ed.editorView.dispatch({ selection: { anchor: 5 } });
    ed.setDoc('HELLO WORLD!');
    expect(ed.getDoc()).toBe('HELLO WORLD!');
    expect(ed.editorView.state.selection.main.head).toBe(5);
    ed.editorView.dispatch({ selection: { anchor: 12 } });
    ed.setDoc('ab');
    expect(ed.editorView.state.selection.main.head).toBe(2);
  });

  it('is safe to create/destroy twice (StrictMode)', () => {
    setup();
    ed.destroy();
    ed.create(parent, 'again');
    expect(ed.getDoc()).toBe('again');
  });
});
