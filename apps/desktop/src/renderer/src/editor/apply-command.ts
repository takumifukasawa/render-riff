/**
 * EDITOR window: the `editor.apply` command at window level (R704, decision 0021 C / D). Cmd/Ctrl+
 * Enter in the code editor, the Apply button and the external API all run it:
 * `editor.apply {function?, text?}` compiles + applies one editable function and resolves with the
 * outcome (`{function, status, errors}`), so `diagnostics.get` right after it is current.
 *
 * - `function`: the function id (default: the active one).
 * - `text`: what to apply (default: the editor's text of the active function; for another function
 *   the file on disk, which is what an agent that wrote the file means). A function with unsaved
 *   editor edits is not applied from disk (it would drop them): pass `text` or save / discard.
 *
 * Registered with the page's other document commands (editor-commands.ts), so it exists before the
 * App renders; it needs the function registry the App builds on its first render. Plain data +
 * functions.
 */
import type { SketchApi } from '../../../shared/preload-api';
import { createApiError } from '../../../shared/api/protocol';
import type { CommandArgs } from '../commands/args-schema';
import { registerCommand, type CommandRegistry } from '../commands/registry';
import { getFunctionSessions, peekFunctionRegistry } from './functions/app-functions';
import {
  findFunctionRegistry,
  type EditableFunction,
  type FunctionRegistry,
} from './functions/registry';
import {
  activeFunctionSessions,
  adoptedFunctionSessions,
  applyingFunctionSessions,
  isDirtyFunctionSessions,
  setDiagnosticsFunctionSessions,
  textFunctionSessions,
  type FunctionSessions,
} from './functions/sessions';

export const EDITOR_APPLY_ARGS: CommandArgs = {
  schema: {
    type: 'object',
    properties: {
      function: { type: 'string', description: 'Function id (default: the active function).' },
      text: { type: 'string', description: 'GLSL to apply (default: the editor text / the file).' },
    },
    additionalProperties: false,
  },
  optional: true,
};

/** What `editor.apply` resolves. */
export type EditorApplyResult = {
  function: string;
  /** `applied` / `compile-failed` / `gpu-failed` / `stale` / `queued` (not running: kept for later). */
  status: string;
  /** Diagnostics of that apply (their detail: `diagnostics.get`). */
  errors: number;
};

export type EditorApplyDeps = {
  registry: () => FunctionRegistry | null;
  sessions: () => FunctionSessions;
  sketch: () => SketchApi | undefined;
};

const pageDeps = (): EditorApplyDeps => ({
  registry: peekFunctionRegistry,
  sessions: getFunctionSessions,
  sketch: () => (typeof window === 'undefined' ? undefined : window.api?.sketch),
});

const queuedListeners = new Set<(fn: EditableFunction) => void>();
/** The UI shows "not running, applied when it starts" when an apply was queued. Returns unsubscribe. */
export function onEditorApplyQueued(cb: (fn: EditableFunction) => void): () => void {
  queuedListeners.add(cb);
  return () => void queuedListeners.delete(cb);
}

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Applies `text` to `fn`, records the diagnostics in the function's session. */
export async function applyEditableFunction(
  deps: Pick<EditorApplyDeps, 'sessions'>,
  fn: EditableFunction,
  text: string,
): Promise<EditorApplyResult> {
  applyingFunctionSessions(deps.sessions(), fn.id, text);
  const r = await fn.apply(text);
  if (r.status === 'queued') for (const l of [...queuedListeners]) l(fn);
  else if (r.diagnostics) setDiagnosticsFunctionSessions(deps.sessions(), fn.id, r.diagnostics);
  return { function: fn.id, status: r.status, errors: r.diagnostics?.length ?? 0 };
}

/** The command's body (exported for tests and the App's own Apply paths). */
export async function runEditorApply(
  args: unknown,
  deps: EditorApplyDeps = pageDeps(),
): Promise<EditorApplyResult> {
  const registry = deps.registry();
  if (!registry) throw createApiError('noEditor', 'the editor has not built its functions yet');
  const sessions = deps.sessions();
  const a = (args ?? {}) as { function?: unknown; text?: unknown };
  const active = activeFunctionSessions(sessions);
  const id = str(a.function) ?? active;
  const fn = findFunctionRegistry(registry, id);
  if (!fn)
    throw createApiError('invalid', `no editable function ${id}`, { path: ['args', 'function'] });
  let text = str(a.text);
  if (text === null && id === active) text = textFunctionSessions(sessions, id);
  else if (text === null) {
    // another function: the file on disk is what was meant (the Code panel shows only the active one)
    if (isDirtyFunctionSessions(sessions, id))
      throw createApiError('disabled', `${id} has unsaved edits in the editor`, {
        reason: 'unsaved edits: pass text, or save / discard them first',
      });
    const sketch = deps.sketch();
    if (!sketch) throw createApiError('noEditor', 'the sketch files are not available');
    text = await sketch.load(fn.sketch, fn.file, fn.defaultText());
    // its session now shows this text, so diagnostics.get can give line / column
    adoptedFunctionSessions(sessions, id, text);
  }
  if (text === null) throw createApiError('invalid', `${id} has no text yet`, { path: ['args'] });
  return applyEditableFunction({ sessions: () => sessions }, fn, text);
}

/** Registers `editor.apply` in `reg`. Returns the unregister function. */
export function startEditorApplyCommand(
  reg: CommandRegistry,
  deps: EditorApplyDeps = pageDeps(),
): () => void {
  return registerCommand(reg, {
    id: 'editor.apply',
    title: 'Apply',
    run: (args) => runEditorApply(args, deps),
    args: EDITOR_APPLY_ARGS,
  });
}
