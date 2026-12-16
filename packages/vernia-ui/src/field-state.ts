/**
 * The disabled / invalid states every input takes, with one stylesheet (field-state.css) for all:
 * - a component puts `fieldStateAttrs(p)` and the class FIELD_CLASS on its visible field box (the
 *   element with the fill), or FIELD_ROW_CLASS on a row whose own parts style themselves;
 * - disabled: no fill, a 1 px line, the value in the inert text grey, cursor not-allowed. The
 *   component itself stops drags, keys, popovers, step buttons and focus;
 * - invalid: a 1 px ring inside in the theme's invalid colour (the error colour kept away from the
 *   accent), with no glyph or text; the reason, where one exists, is the owner's
 *   aria-describedby / title. The focus ring sits outside it, so both read. The value stays
 *   editable.
 */

import { PREFIX } from './theme';

/** the class of a field box with a fill (field-state.css) */
export const FIELD_CLASS = `${PREFIX}-field`;
/** the class of a row whose parts style themselves (field-state.css sets only the cursor) */
export const FIELD_ROW_CLASS = `${PREFIX}-field-row`;

export type FieldStateProps = {
  disabled?: boolean;
  invalid?: boolean;
};

export type FieldState = 'normal' | 'disabled' | 'invalid';
export const FIELD_STATES: readonly FieldState[] = ['normal', 'disabled', 'invalid'];

/** disabled wins over invalid (a field that cannot be edited shows no error to fix). */
export const fieldState = (p: FieldStateProps): FieldState =>
  p.disabled ? 'disabled' : p.invalid ? 'invalid' : 'normal';

/** The props of a state switch value. */
export const stateProps = (s: FieldState): FieldStateProps => ({
  disabled: s === 'disabled' || undefined,
  invalid: s === 'invalid' || undefined,
});

/** Attributes for the field box: the state for the shared styles, and the ARIA flags. */
export function fieldStateAttrs(p: FieldStateProps): {
  'data-field-state'?: 'disabled' | 'invalid';
  'aria-invalid'?: true;
  'aria-disabled'?: true;
} {
  const s = fieldState(p);
  if (s === 'disabled') return { 'data-field-state': s, 'aria-disabled': true };
  if (s === 'invalid') return { 'data-field-state': s, 'aria-invalid': true };
  return {};
}

/** Only the state attribute, for a row (`lfs-row`) whose parts carry their own ARIA flags. */
export const rowStateAttrs = (
  p: FieldStateProps,
): { 'data-field-state'?: 'disabled' | 'invalid' } => {
  const s = fieldState(p);
  return s === 'normal' ? {} : { 'data-field-state': s };
};
