/**
 * The command registry (U01, decision 0013 "bones" #4): every user action is a named command.
 * Keys (commands/keymap.ts), buttons and MIDI only invoke commands by id. One registry per window
 * (commands/window-commands.ts); plain data + functions.
 */

import { paletteArgOf, type CommandArgs } from './args-schema';

/**
 * What running a command does beyond its window (AI02, decision 0021 D). The external API refuses
 * `output` and, unless the call says `allowRelaunch`, `relaunch` (0021 G).
 * - `relaunch`: the app relaunches (project switch: open / new / sample / recent).
 * - `dialog`: it may ask the user (a native dialog or the editor's notice question).
 * - `output`: it changes the live output (panic, output placement / visibility, fullscreen).
 * - `destructive`: it removes something the user made (undo may bring it back).
 */
export type CommandEffect = 'relaunch' | 'dialog' | 'output' | 'destructive';

export const COMMAND_EFFECTS: readonly CommandEffect[] = [
  'relaunch',
  'dialog',
  'output',
  'destructive',
];

/**
 * Who runs a command (`enabled`'s second argument). `api` = the external API (0021): nothing is
 * focused for it, so focus-dependent checks (which text field has the focus) do not apply; the
 * state checks still do. Keys, buttons and the palette pass nothing (the user's window).
 */
export type CommandSource = 'api';

export type Command = {
  /** Stable id, `<area>.<action>` (e.g. `layout.toggle`). */
  id: string;
  /** Human-readable name (menus, palette, tooltips). */
  title: string;
  /**
   * Runs the command. The return value (a promise is awaited) is the result the external API's
   * `commands.run` returns (plain JSON data, or nothing); keys, buttons and the palette ignore it.
   */
  run: (args?: unknown, source?: CommandSource) => unknown;
  /** False = the command does nothing for these args (a key bound to it is left to the page). */
  enabled?: (args?: unknown, source?: CommandSource) => boolean;
  /** Why the command is not available (the palette shows it on a greyed row). */
  disabledReason?: string;
  /** D14: a toggle's state now (the palette's check, `commands.list` `checked`); none = not a toggle. */
  checked?: () => boolean;
  /** AI02: what it does beyond its window (none = only window / document state). */
  effects?: readonly CommandEffect[];
  /**
   * AI02 (decision 0021 D): the JSON Schema of `args` (none = takes no args). The palette's
   * one-word argument is derived from it (args-schema.ts `paletteArgOf`).
   */
  args?: CommandArgs;
};

export type CommandRegistry = {
  commands: Map<string, Command>;
};

export function createCommandRegistry(): CommandRegistry {
  return { commands: new Map() };
}

/** Adds a command; throws when the id is taken. Returns the unregister function. */
export function registerCommand(reg: CommandRegistry, cmd: Command): () => void {
  if (reg.commands.has(cmd.id)) throw new Error(`command already registered: ${cmd.id}`);
  reg.commands.set(cmd.id, cmd);
  return () => {
    if (reg.commands.get(cmd.id) === cmd) reg.commands.delete(cmd.id);
  };
}

/** Adds several commands (window-level registration, AI02). Returns one unregister function. */
export function registerCommands(reg: CommandRegistry, cmds: readonly Command[]): () => void {
  const offs = cmds.map((c) => registerCommand(reg, c));
  return () => {
    for (const off of offs) off();
  };
}

export function findCommand(reg: CommandRegistry, id: string): Command | undefined {
  return reg.commands.get(id);
}

export function listCommands(reg: CommandRegistry): readonly Command[] {
  return [...reg.commands.values()];
}

export function isEnabledCommand(reg: CommandRegistry, id: string, args?: unknown): boolean {
  const cmd = reg.commands.get(id);
  if (!cmd) return false;
  return cmd.enabled ? cmd.enabled(args) : true;
}

/** Runs the command; false when it is unknown or disabled for these args. */
export function execCommand(reg: CommandRegistry, id: string, args?: unknown): boolean {
  const cmd = reg.commands.get(id);
  if (!cmd || (cmd.enabled && !cmd.enabled(args))) return false;
  const out = cmd.run(args);
  // keys / buttons ignore the result, but a rejected one must not go unhandled
  if (out instanceof Promise) out.catch((e: unknown) => console.warn(`[command ${id}]`, e));
  return true;
}

/**
 * Is the command available now: for some value of its enum argument, or without args (the
 * palette's greyed rows and `commands.list`'s `enabled`). Reads the focus like `enabled` does.
 */
export function commandIsEnabled(cmd: Command, source?: CommandSource): boolean {
  if (!cmd.enabled) return true;
  const arg = paletteArgOf(cmd.args);
  if (arg && arg.values.length > 0)
    return arg.values.some((v) => cmd.enabled!(arg.toArgs(v), source));
  return cmd.enabled(undefined, source);
}

/** A toggle's state (null = the command is not a toggle). */
export function commandChecked(cmd: Pick<Command, 'checked'>): boolean | null {
  return cmd.checked ? cmd.checked() : null;
}

/** Shown when a command declares no `disabledReason` of its own. */
const FALLBACK_REASON = 'Not available now (depends on the focus or the current state)';

/** Why the command is not available (its own reason, else the fallback). */
export function disabledReasonOf(cmd: Pick<Command, 'id' | 'disabledReason'>): string {
  if (cmd.disabledReason) return cmd.disabledReason;
  return FALLBACK_REASON;
}
