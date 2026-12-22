/**
 * EDITOR window (G3-5, plan g3-vfx-stack-ui.md "キーボード"): the VFX panel's commands, keys in
 * commands/keymap.ts (`scope: 'vfx'`, before the scene rows that share a chord).
 *
 * - `vfx.undo` / `vfx.redo` (Mod+Z / Mod+Shift+Z): the shown effect's own history (the API's
 *   `vfx.undo` / `vfx.redo` with the shown name), never the scene's.
 * - `vfx.moveUp` / `vfx.moveDown` (Alt+Up / Alt+Down), `vfx.remove` (Delete / Backspace),
 *   `vfx.duplicate` (Mod+D), `vfx.toggleEnabled` (Space): act on the row that holds the focus,
 *   each as one `vfx.apply` (= one undo step), through the same ops as the row Menu.
 *
 * Enabled only while the focus is in the panel and not in a text field; a row command also needs a
 * focused row the op allows (a single-module row cannot be removed). The external API has no focus
 * and no selected row, so it uses `vfx.undo` / `vfx.apply` itself (not these). Space is left to a
 * focused button / switch (its own click), so the Toggle does not flip twice.
 */
import { registerCommands, type Command, type CommandRegistry } from '../commands/registry';
import type { StackDoc, StackEdit, StackOps, StackStage } from './model';
import { focusedVfxRow, focusOnControl, vfxFocused, type VfxRowRef } from './commands-panel';
import { applyVfxEdit, redoVfxStack, undoVfxStack, vfxStackOps, type VfxStackStore } from './store';

const FOCUS_REASON = 'Focus a module row of the VFX panel';

type RowOp = (ops: StackOps, doc: StackDoc, stage: StackStage, id: string) => StackEdit | null;

export function vfxCommands(store: () => VfxStackStore): Command[] {
  const history = (can: 'canUndo' | 'canRedo') => () => {
    const s = store();
    return vfxFocused() && s.linked && s.state.name !== null && s.state.get?.[can] === true;
  };
  /** The edit of the focused row, null when nothing to act on. */
  const rowEdit = (op: RowOp): StackEdit | null => {
    const s = store();
    const row: VfxRowRef | null = focusedVfxRow();
    const doc = s.state.doc;
    if (!row || !doc || s.state.status !== 'ready') return null;
    return op(vfxStackOps(s), doc, row.stage, row.id);
  };
  const rowCommand = (
    title: string,
    op: RowOp,
    extra: { destructive?: boolean; notOnControl?: boolean } = {},
  ): Omit<Command, 'id'> => ({
    title,
    run: () => {
      const edit = rowEdit(op);
      return edit ? applyVfxEdit(store(), edit).then((done) => ({ done })) : { done: false };
    },
    enabled: () =>
      vfxFocused() && !(extra.notOnControl && focusOnControl()) && rowEdit(op) !== null,
    disabledReason: FOCUS_REASON,
    ...(extra.destructive ? { effects: ['destructive'] as const } : {}),
  });
  return [
    {
      id: 'vfx.undo',
      title: 'VFX: Undo',
      run: () => undoVfxStack(store()).then((done) => ({ done })),
      enabled: history('canUndo'),
      disabledReason: `${FOCUS_REASON}; nothing to undo`,
    },
    {
      id: 'vfx.redo',
      title: 'VFX: Redo',
      run: () => redoVfxStack(store()).then((done) => ({ done })),
      enabled: history('canRedo'),
      disabledReason: `${FOCUS_REASON}; nothing to redo`,
    },
    {
      id: 'vfx.moveUp',
      ...rowCommand('VFX: Move module up', (o, d, st, id) => o.moveUp(d, st, id)),
    },
    {
      id: 'vfx.moveDown',
      ...rowCommand('VFX: Move module down', (o, d, st, id) => o.moveDown(d, st, id)),
    },
    {
      id: 'vfx.remove',
      ...rowCommand('VFX: Remove module', (o, d, st, id) => o.removeModule(d, st, id), {
        destructive: true,
      }),
    },
    {
      id: 'vfx.duplicate',
      ...rowCommand('VFX: Duplicate module', (o, d, st, id) => o.duplicateModule(d, st, id)),
    },
    {
      id: 'vfx.toggleEnabled',
      ...rowCommand('VFX: Turn module on / off', (o, d, st, id) => o.toggleEnabled(d, st, id), {
        notOnControl: true,
      }),
    },
  ];
}

/** Registers the VFX panel commands in `reg`. Returns the unregister function. */
export function registerVfxCommands(reg: CommandRegistry, store: () => VfxStackStore): () => void {
  return registerCommands(reg, vfxCommands(store));
}
