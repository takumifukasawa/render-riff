import { Prec } from '@codemirror/state';
import { keymap, type EditorView } from '@codemirror/view';
import { codeMirrorKeys, parseChord, type Platform } from '../commands/chord';
import { KEYMAP, keymapFor } from '../commands/keymap';
import { currentPlatform } from '../commands/window-commands';

export interface EditorCallbacks {
  apply: (text: string) => void;
  save: (text: string) => void;
}

/** The editor-focus commands this keymap knows (rows with `when: 'editorFocus'`). */
const HANDLERS: Record<string, keyof EditorCallbacks> = {
  'editor.apply': 'apply',
  'editor.save': 'save',
};

/**
 * The `when: 'editorFocus'` rows of commands/keymap.ts as CodeMirror bindings: Cmd/Ctrl+Enter
 * applies, Cmd/Ctrl+S saves only. They return true so CodeMirror calls preventDefault (no browser
 * default for Cmd+S, no newline for Cmd+Enter).
 */
export function editorKeymap(
  cb: () => EditorCallbacks,
  platform: Platform = currentPlatform(),
  table = KEYMAP,
) {
  const bindings = keymapFor('editor', table)
    .filter((e) => e.when === 'editorFocus')
    .flatMap((e) => {
      const handler = HANDLERS[e.command];
      if (!handler) throw new Error(`no CodeMirror handler for ${e.command}`);
      const run = (view: EditorView): boolean => {
        cb()[handler](view.state.doc.toString());
        return true;
      };
      return codeMirrorKeys(parseChord(e.key), platform).map((key) => ({ key, run }));
    });
  return Prec.highest(keymap.of(bindings));
}
