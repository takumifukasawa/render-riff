import type { IpcRenderer, IpcRendererEvent } from 'electron';
import { CHANNELS } from '../shared/channels';
import {
  isEditorAsk,
  type EditorAnswer,
  type EditorAskKind,
  type LeaveKind,
} from '../shared/editor-ask';
import type { UnsavedApi } from '../shared/preload-api';

export type EditorAsks = {
  /** The page's handler of `kind` (one at a time, the last one given); returns stop. */
  handle(kind: EditorAskKind, fn: () => unknown): () => void;
};

/** MD1: runs the page's handler for what main asks the editor and sends the answer back. */
export function createEditorAsks(ipc: Pick<IpcRenderer, 'on' | 'send'>): EditorAsks {
  const handlers = new Map<EditorAskKind, () => unknown>();
  ipc.on(CHANNELS.editorAsk, (_e: IpcRendererEvent, ask: unknown) => {
    if (!isEditorAsk(ask)) return;
    const { id, kind } = ask;
    const answer = (a: EditorAnswer) => ipc.send(CHANNELS.editorAnswer, a);
    const fn = handlers.get(kind);
    if (!fn) return answer({ id, ok: false, error: `the editor does not handle ${kind} now` });
    // an async wrapper: a handler that throws answers like one that rejects
    void (async () => fn())().then(
      (value) => answer({ id, ok: true, value }),
      (e: unknown) => answer({ id, ok: false, error: e instanceof Error ? e.message : String(e) }),
    );
  });
  return {
    handle: (kind, fn) => {
      handlers.set(kind, fn);
      return () => {
        if (handlers.get(kind) === fn) handlers.delete(kind);
      };
    },
  };
}

const LEAVES: readonly LeaveKind[] = ['quit', 'reload', 'close'];

/** MS1: the page's side of `unsaved.*`. */
export const createUnsavedApi = (asks: EditorAsks): UnsavedApi => ({
  onList: (get) => asks.handle('unsaved.list', get),
  onAsk: (ask) => {
    const offs = LEAVES.map((kind) => asks.handle(`unsaved.${kind}`, () => ask(kind)));
    return () => offs.forEach((off) => off());
  },
});
