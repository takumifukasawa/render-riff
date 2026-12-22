/**
 * EDITOR window (G3-5, plan g3-vfx-stack-ui.md "キーボード"): where the VFX panel's keys act.
 * Same idea as timeline/commands-panel.ts: the keys are enabled only while the focus is inside the
 * panel and not in a text field / the code editor; the scene keys (`scene.undo|redo|delete|
 * duplicate|rename|deselect`) are off there (`vfxPanelHasFocus`), so Mod+Z goes to the effect.
 * Kept free of the store and React so the scene commands can import it.
 *
 * The panel root is `[data-slot="vfx-stack"]` (VfxStackView); a module row is `.rr-vfx-module` with
 * `data-stage` / `data-id`. The selected row is the row that holds the focus.
 */
import { focusScope } from '../hierarchy/hierarchy-state';
import { STACK_STAGES, type StackStage } from './model';

const PANEL = '[data-slot="vfx-stack"]';
const ROW = '.rr-vfx-module';

const activeElement = (): Element | null =>
  typeof document === 'undefined' ? null : document.activeElement;

/** Is `el` inside the VFX panel? */
export const inVfxPanel = (el: Element | null): boolean => el?.closest(PANEL) != null;

/** The panel has the focus (a text field in it included): the scene keys stay off there. */
export const vfxPanelHasFocus = (el: Element | null = activeElement()): boolean => inVfxPanel(el);

/** The VFX keys act: the focus is in the panel and not in a text field or the code editor. */
export function vfxFocused(el: Element | null = activeElement()): boolean {
  if (!el || !inVfxPanel(el)) return false;
  const s = focusScope(el);
  return s !== 'text' && s !== 'code';
}

export type VfxRowRef = { stage: StackStage; id: string };

/** The module row holding the focus (null: the focus is on the header, a stage title, ...). */
export function focusedVfxRow(el: Element | null = activeElement()): VfxRowRef | null {
  const row = el?.closest<HTMLElement>(ROW);
  const stage = row?.dataset.stage;
  const id = row?.dataset.id;
  if (!row || !id || !STACK_STAGES.includes(stage as StackStage)) return null;
  return { stage: stage as StackStage, id };
}

/** A button / switch with the focus handles Space itself (a click): `vfx.toggleEnabled` stays off. */
export function focusOnControl(el: Element | null = activeElement()): boolean {
  return el?.closest('button, [role="switch"], [role="button"], a[href]') != null;
}
