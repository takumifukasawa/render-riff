/**
 * TextField (UI01): a single-line input. Numbers are typed text (`inputMode`), never type=number.
 * Inside it is vernia-ui's TextField (K5): it sets spellCheck / autoComplete off, `numeric`,
 * `invalid`; the kit's `.rr-text` rules (kit.css) keep the layout (full width, shrinkable).
 * SH2: a key of an IME conversion reaches neither `onKeyDown` nor the elements around the field.
 */
import { forwardRef, type InputHTMLAttributes } from 'react';
import { TextField as VerniaTextField } from 'vernia-ui/experimental';
import { stopImeKey } from './ime-key';

export type TextFieldProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'title' | 'type' | 'size'
> & {
  /** `numeric` = a decimal keypad hint; the value is still text (parse with kit/slider-model). */
  numeric?: boolean;
  invalid?: boolean;
};

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { numeric, invalid, className, onKeyDown, ...rest },
  ref,
) {
  return (
    <VerniaTextField
      ref={ref}
      numeric={numeric}
      invalid={invalid}
      className={`rr-text${className ? ` ${className}` : ''}`}
      {...rest}
      onKeyDown={(e) => {
        if (!stopImeKey(e)) onKeyDown?.(e);
      }}
    />
  );
});
