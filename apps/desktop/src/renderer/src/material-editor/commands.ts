/**
 * EDITOR window (M3c): `material.undo` / `material.redo` (Mod+Z / Mod+Shift+Z, `scope: 'material'`
 * in commands/keymap.ts): the history of the material file the Inspector shows, never the scene's.
 * Enabled only while the focus is there (`materialFocused`). The external API has no focus: it uses
 * its own `material.undo {name}`.
 */
import { registerCommands, type Command, type CommandRegistry } from '../commands/registry';
import { stepDocEdit } from '../doc-edit/store';
import { materialFocused } from './focus';
import type { MaterialEditStore } from './page';

export function materialCommands(store: () => MaterialEditStore): Command[] {
  const step = (kind: 'undo' | 'redo', can: 'canUndo' | 'canRedo') => ({
    run: () => stepDocEdit(store(), kind).then((done) => ({ done })),
    enabled: () => {
      if (!materialFocused()) return false;
      const { linked, state } = store();
      // (an edit on its way is a step the copy does not have yet)
      return linked && state.name !== null && (state.busy || state.copy?.[can] === true);
    },
    disabledReason: `Focus the Inspector with a material selected; nothing to ${kind}`,
  });
  return [
    { id: 'material.undo', title: 'Material: Undo', ...step('undo', 'canUndo') },
    { id: 'material.redo', title: 'Material: Redo', ...step('redo', 'canRedo') },
  ];
}

export const registerMaterialCommands = (
  reg: CommandRegistry,
  store: () => MaterialEditStore,
): (() => void) => registerCommands(reg, materialCommands(store));
