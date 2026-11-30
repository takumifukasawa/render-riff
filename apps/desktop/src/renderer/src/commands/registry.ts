/**
 * The command registry (U01, decision 0013 "bones" #4): every user action is a named command.
 * Keys (commands/keymap.ts), buttons and MIDI only invoke commands by id. One registry per window
 * (commands/window-commands.ts); plain data + functions.
 */

export type Command = {
  /** Stable id, `<area>.<action>` (e.g. `layout.toggle`). */
  id: string;
  /** Human-readable name (menus, palette, tooltips). */
  title: string;
  run: (args?: unknown) => void;
  /** False = the command does nothing for these args (a key bound to it is left to the page). */
  enabled?: (args?: unknown) => boolean;
  /** Why the command is not available (the palette shows it on a greyed row). */
  disabledReason?: string;
  /**
   * K401: a command that takes one word as its argument (palette: `panic.set safe`). `toArgs` turns
   * the chosen value into the `args` of `run` / `enabled`. `required`: the palette completes the
   * argument instead of running without one.
   */
  arg?: CommandArg;
};

export type CommandArg = {
  values: readonly string[];
  toArgs: (value: string) => unknown;
  required?: boolean;
  /**
   * PB03: the argument is free text (`scene.new stage2`): the typed word is offered as a choice
   * too, blocked by the returned problem (null = it can run).
   */
  free?: (text: string) => string | null;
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
  cmd.run(args);
  return true;
}
