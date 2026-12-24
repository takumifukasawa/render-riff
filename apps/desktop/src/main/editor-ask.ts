/**
 * MD1: main asks the editor page something and waits (bounded) for the answer
 * (shared/editor-ask.ts). `gone`: the page reloaded, crashed or closed; what is still open fails
 * at once. Plain Node: the send is injected (main/index.ts).
 */
import { isEditorAnswer, type EditorAsk, type EditorAskKind } from '../shared/editor-ask';

type Open = {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout | undefined;
};

export type EditorAsker = {
  /** Sends to the editor page; false when there is none. */
  readonly send: (ask: EditorAsk) => boolean;
  nextId: number;
  readonly open: Map<number, Open>;
};

export const createEditorAsker = (send: EditorAsker['send']): EditorAsker => ({
  send,
  nextId: 1,
  open: new Map(),
});

/** `timeoutMs` null: as long as the page lives (the user has to decide something, MS1). */
export function askEditor(
  self: EditorAsker,
  kind: EditorAskKind,
  timeoutMs: number | null,
): Promise<unknown> {
  const id = self.nextId++;
  return new Promise((resolve, reject) => {
    const timer =
      timeoutMs === null
        ? undefined
        : setTimeout(() => {
            self.open.delete(id);
            reject(new Error(`the editor window did not answer ${kind} in ${timeoutMs} ms`));
          }, timeoutMs);
    self.open.set(id, { resolve, reject, timer });
    if (self.send({ id, kind })) return;
    clearTimeout(timer);
    self.open.delete(id);
    reject(new Error('the editor window is not open'));
  });
}

/** An answer from the editor page (anything malformed, late or unknown is dropped). */
export function answerEditorAsk(self: EditorAsker, raw: unknown): void {
  if (!isEditorAnswer(raw)) return;
  const o = self.open.get(raw.id);
  if (!o) return;
  self.open.delete(raw.id);
  clearTimeout(o.timer);
  if (raw.ok) o.resolve(raw.value);
  else o.reject(new Error(raw.error));
}

export function editorAskerGone(self: EditorAsker): void {
  for (const o of self.open.values()) {
    clearTimeout(o.timer);
    o.reject(new Error('the editor window went away'));
  }
  self.open.clear();
}
