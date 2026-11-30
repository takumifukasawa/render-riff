/** TextField (UI01): a single-line input. Numbers are typed text (`inputMode`), never type=number. */
import { forwardRef, type InputHTMLAttributes } from 'react';

export type TextFieldProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'title' | 'type' | 'size'
> & {
  /** `numeric` = a decimal keypad hint; the value is still text (parse with kit/slider-model). */
  numeric?: boolean;
  invalid?: boolean;
  size?: 'sm' | 'md' | 'lg';
};

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  { numeric, invalid, size = 'md', className, ...rest },
  ref,
) {
  return (
    <input
      ref={ref}
      type="text"
      inputMode={numeric ? 'decimal' : undefined}
      spellCheck={false}
      autoComplete="off"
      aria-invalid={invalid || undefined}
      data-size={size}
      className={`rr-text${className ? ` ${className}` : ''}`}
      {...rest}
    />
  );
});
