/**
 * EDITOR window (M3c, plan f4-m3-materials.md D9): where Mod+Z is the selected material's: the focus
 * is in the Inspector (or in the picker one of its colour fields opened) and a material is selected.
 * The scene keys are off there, as in the VFX and Timeline panels. No store and no React, so the
 * scene commands can import it.
 */
import { focusScope } from '../hierarchy/hierarchy-state';
import { selectedMaterialId } from '../selection/material-selection';
import { getAppSelection, getSelection } from '../selection/selection';

const INSPECTOR = '[data-slot="inspector"]';

const activeElement = (): Element | null =>
  typeof document === 'undefined' ? null : document.activeElement;

const inInspector = (el: Element): boolean =>
  el.closest(INSPECTOR) !== null ||
  // the colour picker is drawn outside the panel
  (el.closest('.vn-color-popover') !== null &&
    document.querySelector(`${INSPECTOR} .vn-color-swatch[aria-expanded="true"]`) !== null);

/** The focus is on the material shown in the Inspector (a text field in it included). */
export const materialHasFocus = (el: Element | null = activeElement()): boolean =>
  el !== null && selectedMaterialId(getSelection(getAppSelection())) !== null && inInspector(el);

/** The material's keys act: the same, and not in a text field (it has its own undo). */
export function materialFocused(el: Element | null = activeElement()): boolean {
  if (!materialHasFocus(el)) return false;
  const scope = focusScope(el);
  return scope !== 'text' && scope !== 'code';
}
