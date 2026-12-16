/**
 * UL2a5: the disabled / invalid states every next input takes (Tweeq's common `disabled` /
 * `invalid` attributes). One helper and one stylesheet (field-state.css) for all of them:
 * - a component puts `fieldStateAttrs(p)` and the class `lfs` on its visible field box (the element
 *   with the fill), or `lfs-row` on a row whose own parts (kit TextField, swatch) style themselves;
 * - disabled (research rule 2): no fill, a 1 px line, the value in the inert grey, cursor
 *   not-allowed; bars / swatches / strips dimmed but readable. The component itself stops drags,
 *   keys, the popover, the step buttons and focus;
 * - invalid: a 1 px ring inside in the status error colour (kept away from the accent, UL1e), no
 *   glyph or text; the reason, where one exists, is the owner's aria-describedby / title); the focus ring
 *   sits outside it, so both read. The value stays editable.
 */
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
