/**
 * EDITOR window (MS1): the question about unsaved shader text before a quit, a reload or a close of
 * this window. Main asks (main/leave-ask.ts); the words and the names are those of the project
 * switch (switch-flow.ts). Plain functions; wired in editor-commands.ts.
 */
import type { LeaveKind } from '../../../shared/editor-ask';
import type { UnsavedApi } from '../../../shared/preload-api';

/** `when`: what drops the text ("the app quits"); `go`: the word for doing it ("Quit"). */
export const unsavedCodeQuestion = (
  names: readonly string[],
  when: string,
  go: string,
): { message: string; ok: string } => ({
  message: `Unsaved shader edits (${names.join(', ')}) will be lost when ${when}. ${go} anyway?`,
  ok: `${go} anyway`,
});

const WORDS: Record<LeaveKind, readonly [when: string, go: string]> = {
  quit: ['the app quits', 'Quit'],
  reload: ['the editor reloads', 'Reload'],
  close: ['the editor window closes', 'Close'],
};

/** Answers main's questions; returns stop. `ask` is the notice strip's (`askScene`). */
export function startLeaveQuestion(
  api: UnsavedApi,
  unsavedCode: () => readonly string[],
  ask: (message: string, ok: string) => Promise<boolean>,
): () => void {
  const offList = api.onList(() => [...unsavedCode()]);
  const offAsk = api.onAsk(async (kind) => {
    const names = unsavedCode();
    if (names.length === 0) return true;
    const q = unsavedCodeQuestion(names, ...WORDS[kind]);
    return ask(q.message, q.ok);
  });
  return () => {
    offList();
    offAsk();
  };
}
