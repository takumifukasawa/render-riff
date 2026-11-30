/**
 * The palette's glue to the window (K401), without React: the entries of the command registry and
 * the declared params, the focus the palette must not disturb, the recents file, and the open state.
 * Plain data + functions.
 */
import type { ParamValue } from '@render-riff/params';
import type { Command, CommandRegistry } from '../commands/registry';
import { listCommands } from '../commands/registry';
import { GLOBAL_PARAM_SOURCES, paramRows } from '../inspector/inspector-model';
import { commandKey, paramKey, pushRecent, type Entry } from './palette-model';

/** The palette's own command (Mod+K): not listed in the palette. */
export const PALETTE_COMMAND = 'palette.toggle';

/** Params of these namespaces exist in the engine only while the stage-3 view is open. */
const STAGE3_NAMESPACES = ['lighting.', 'shadow.', 'sdf.'];

/** Shown when a command declares no `disabledReason` of its own (the command registers its reason). */
const FALLBACK_REASON = 'Not available now (depends on the focus or the current state)';

export function disabledReasonOf(cmd: Pick<Command, 'id' | 'disabledReason'>): string {
  if (cmd.disabledReason) return cmd.disabledReason;
  return FALLBACK_REASON;
}

/** Is the command available for the first value of its argument, or for no argument? */
export function commandIsEnabled(cmd: Command): boolean {
  if (!cmd.enabled) return true;
  const arg = cmd.arg;
  if (arg && arg.values.length > 0) return arg.values.some((v) => cmd.enabled!(arg.toArgs(v)));
  return cmd.enabled(undefined);
}

/**
 * Every command and param as palette entries. Call inside `withFocusAt(returnTo, ...)`: a command's
 * `enabled` reads the focus, and the palette's own input has it while it is open.
 */
export function buildEntries(
  reg: CommandRegistry,
  values: Readonly<Record<string, ParamValue>> | undefined,
  stage3Open: boolean,
): Entry[] {
  const commands = listCommands(reg)
    .filter((c) => c.id !== PALETTE_COMMAND)
    .map((c): Entry => ({
      kind: 'command',
      key: commandKey(c.id),
      id: c.id,
      title: c.title,
      ...(c.arg ? { arg: c.arg } : {}),
      disabled: commandIsEnabled(c) ? null : disabledReasonOf(c),
    }));
  const params = paramRows(GLOBAL_PARAM_SOURCES, []).map((r): Entry => {
    const needsStage3 = STAGE3_NAMESPACES.some((p) => r.id.startsWith(p));
    return {
      kind: 'param',
      key: paramKey(r.id),
      id: r.id,
      label: r.decl.label,
      decl: r.decl,
      current: values?.[r.id],
      disabled: needsStage3 && !stage3Open ? 'The stage-3 view is closed' : null,
    };
  });
  return [...commands, ...params];
}

/**
 * Runs `fn` as if `el` still had the focus: commands decide `enabled` from `document.activeElement`
 * (focus scopes: the code editor, text fields, the Hierarchy panel), and while the palette is open
 * its own input has it. Synchronous; the override is removed in `finally`.
 */
export function withFocusAt<T>(el: Element | null, fn: () => T): T {
  if (typeof document === 'undefined' || !el) return fn();
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => el });
  try {
    return fn();
  } finally {
    delete (document as { activeElement?: unknown }).activeElement;
  }
}

// ---------------------------------------------------------------- recents (localStorage)

const RECENT_KEY = 'rr.palette.recent';

/** UI09: `look.preset` (a removed show cue) in saved recents is dropped, logged once per window. */
let loggedStaleRecents = false;
const isRemovedCommandKey = (k: string) => /^look\.preset(?:\s|$)/.test(k);

export function loadRecents(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    const keys = raw.filter((k): k is string => typeof k === 'string');
    const kept = keys.filter((k) => !isRemovedCommandKey(k));
    if (kept.length !== keys.length && !loggedStaleRecents) {
      loggedStaleRecents = true;
      console.info('palette: dropped the removed command look.preset from the saved recents');
    }
    return kept;
  } catch {
    return [];
  }
}

export function recordRecent(key: string): string[] {
  const next = pushRecent(loadRecents(), key);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // storage unavailable: recents just do not persist
  }
  return next;
}

// ---------------------------------------------------------------- open state

export type PaletteState = {
  open: boolean;
  /** The element that had the focus when the palette opened (Escape gives it back). */
  returnTo: Element | null;
  /** PF02 F8: the text the palette opens with (a File menu item: `scene.open `). */
  query: string;
};

let state: PaletteState = { open: false, returnTo: null, query: '' };
const listeners = new Set<() => void>();

export const getPaletteState = (): PaletteState => state;
export const subscribePalette = (cb: () => void): (() => void) => {
  listeners.add(cb);
  return () => void listeners.delete(cb);
};
const set = (s: PaletteState) => {
  state = s;
  for (const cb of [...listeners]) cb();
};

export function openPalette(opts: { query?: string } = {}): void {
  if (state.open) return;
  set({
    open: true,
    returnTo: typeof document === 'undefined' ? null : document.activeElement,
    query: opts.query ?? '',
  });
}

/** Closes and gives the focus back to where it was. Returns the element that got it. */
export function closePalette(): Element | null {
  if (!state.open) return null;
  const el = state.returnTo;
  set({ open: false, returnTo: null, query: '' });
  if (el instanceof HTMLElement) el.focus({ preventScroll: true });
  return el;
}

export function togglePalette(): void {
  if (state.open) closePalette();
  else openPalette();
}
