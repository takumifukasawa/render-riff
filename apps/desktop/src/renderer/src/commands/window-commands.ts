/**
 * The window's command registry and key dispatcher (U01). Each window is its own page, so the
 * module-level registry is per window: the editor and the output page each have one.
 */
import { useEffect, useRef } from 'react';
import { matchChord, parseChord, platformFromNavigator, type Chord, type Platform } from './chord';
import { keymapFor, type KeymapEntry, type WindowKind } from './keymap';
import {
  createCommandRegistry,
  execCommand,
  isEnabledCommand,
  registerCommand,
  type Command,
  type CommandSource,
  type CommandRegistry,
} from './registry';

let windowRegistry: CommandRegistry | null = null;

export function getWindowCommands(): CommandRegistry {
  windowRegistry ??= createCommandRegistry();
  return windowRegistry;
}

export function currentPlatform(): Platform {
  return platformFromNavigator(typeof navigator === 'undefined' ? undefined : navigator);
}

type KeyEventLike = Parameters<typeof matchChord>[1] & {
  /** Key auto-repeat (the key is held). */
  repeat?: boolean;
  preventDefault(): void;
  stopPropagation(): void;
};

/**
 * SH2: whether a `ctrlForText` row leaves this key to the focused element: Ctrl without Cmd, in the
 * command palette (Ctrl+N / Ctrl+P move its row), or on macOS in the code editor (CodeMirror's
 * emacs-style keys). On Windows and Linux Ctrl is `Mod`, so there the code editor does not keep it.
 */
function ctrlKeyIsForPage(e: KeyEventLike, platform: Platform, focus: Element | null): boolean {
  if (!e.ctrlKey || e.metaKey || !focus) return false;
  if (focus.closest('[data-slot="palette"]')) return true;
  return platform === 'mac' && focus.closest('.cm-editor') !== null;
}

/**
 * Runs the first enabled command whose chord matches; then preventDefault + stopPropagation (the
 * key is consumed: CodeMirror and the page do not see it). `when: 'editorFocus'` rows are skipped
 * (CodeMirror binds them). Returns the command id that ran, or null.
 *
 * V02 (decision 0013 addendum): key auto-repeat runs nothing. A held Cmd+Shift+. must not flip a
 * latching panic at the repeat rate, a held F5 must not flip the layout; the repeats of a chord that
 * would run are still consumed, so the editor does not receive them either.
 */
export function dispatchKey(
  reg: CommandRegistry,
  entries: readonly { entry: KeymapEntry; chord: Chord }[],
  e: KeyEventLike,
  platform: Platform,
  focus: Element | null = typeof document === 'undefined' ? null : document.activeElement,
): string | null {
  for (const { entry, chord } of entries) {
    if (entry.when || !matchChord(chord, e, platform)) continue;
    if (entry.ctrlForText && ctrlKeyIsForPage(e, platform, focus)) continue;
    if (e.repeat) {
      if (!isEnabledCommand(reg, entry.command, entry.args)) continue;
      e.preventDefault();
      e.stopPropagation();
      return null;
    }
    if (!execCommand(reg, entry.command, entry.args)) continue;
    e.preventDefault();
    e.stopPropagation();
    return entry.command;
  }
  return null;
}

/** Binds the keymap rows of `kind` on `target` (capture phase). Returns the detach function. */
export function attachKeymap(
  target: Pick<Window, 'addEventListener' | 'removeEventListener'>,
  reg: CommandRegistry,
  kind: WindowKind,
  platform: Platform = currentPlatform(),
): () => void {
  const entries = keymapFor(kind).map((entry) => ({ entry, chord: parseChord(entry.key) }));
  const onKey = (e: KeyboardEvent) => void dispatchKey(reg, entries, e, platform);
  target.addEventListener('keydown', onKey, true);
  return () => target.removeEventListener('keydown', onKey, true);
}

/** React: bind this window's keymap while the component is mounted. */
export function useKeymap(kind: WindowKind): void {
  useEffect(() => attachKeymap(window, getWindowCommands(), kind), [kind]);
}

/**
 * React: register a command in this window's registry while mounted. `run` / `enabled` may change
 * every render (the latest is called).
 */
export function useCommand(
  id: string,
  title: string,
  run: (args?: unknown, source?: CommandSource) => unknown,
  enabled?: (args?: unknown, source?: CommandSource) => boolean,
  extra?: Pick<Command, 'args' | 'disabledReason' | 'effects'>,
): void {
  const latest = useRef({ run, enabled });
  const extraLatest = useRef(extra);
  useEffect(() => {
    latest.current = { run, enabled };
    extraLatest.current = extra;
  });
  useEffect(
    () =>
      registerCommand(getWindowCommands(), {
        id,
        title,
        run: (args, source) => latest.current.run(args, source),
        enabled: (args, source) => latest.current.enabled?.(args, source) ?? true,
        ...extraLatest.current,
      }),
    [id, title],
  );
}
