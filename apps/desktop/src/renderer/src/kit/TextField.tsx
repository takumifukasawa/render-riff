/**
 * TextField (UI01): a single-line input. Numbers are typed text (`inputMode`), never type=number.
 * Inside it is vernia-ui's TextField (K5): it sets spellCheck / autoComplete off, `numeric`,
 * `invalid`; the kit's `.rr-text` rules (kit.css) keep the layout (full width, shrinkable).
 */
import { forwardRef, type InputHTMLAttributes } from 'react';
import { TextField as VerniaTextField } from 'vernia-ui/experimental';

export type TextFieldProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'title' | 'type' | 'size'
> & {
  /** `numeric` = a decimal keypad hint; the value is still text (parse with kit/slider-model). */
  numeric?: boolean;
  invalid?: boolean;
  /** No effect since K4: one control height (18 px). Kept so callers compile. */
  size?: 'sm' | 'md' | 'lg';
};

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { numeric, invalid, size: _size, className, ...rest }, // eslint-disable-line @typescript-eslint/no-unused-vars
  ref,
) {
  return (
    <VerniaTextField
      ref={ref}
      numeric={numeric}
      invalid={invalid}
      className={`rr-text${className ? ` ${className}` : ''}`}
      {...rest}
    />
  );
});
