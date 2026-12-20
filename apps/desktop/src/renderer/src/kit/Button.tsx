/** Button / IconButton (UI01, decision 0017). No `title` prop: a tooltip is `tip` (the Tooltip part). */
import { forwardRef, type ButtonHTMLAttributes, type ReactElement, type ReactNode } from 'react';
import {
  Button as VerniaButton,
  IconButton as VerniaIconButton,
  type ButtonVariant as VerniaButtonVariant,
} from 'vernia-ui/experimental';
import { Tooltip } from './Tooltip';

export type ButtonVariant =
  'default' | 'primary' | 'danger' | 'ok' | 'warn' | 'ghost' | 'link' | 'caption' | 'card';

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title'> & {
  variant?: ButtonVariant;
  /** No effect since K4: every button is the theme's control height (18 px). Kept so callers compile. */
  size?: 'sm' | 'md' | 'lg';
  /** Tooltip text (replaces `title=`). */
  tip?: string;
  /**
   * The label is data (a name, a path): the button shrinks to the room it has, the label ends in
   * an ellipsis and the full text is the tooltip. Put it LAST in its row (siblings stay put).
   */
  truncate?: boolean;
};

/** The kit variants vernia-ui does not have are a kit className over its `default` (kit.css). */
const VERNIA_VARIANT: Record<ButtonVariant, VerniaButtonVariant> = {
  default: 'default',
  primary: 'primary',
  danger: 'danger',
  ghost: 'ghost',
  link: 'link',
  ok: 'default',
  warn: 'default',
  caption: 'default',
  card: 'default',
};

function kitClass(variant: ButtonVariant, className: string | undefined): string {
  const extra = VERNIA_VARIANT[variant] === variant ? '' : ` rr-btn-${variant}`;
  return `rr-btn${extra}${className ? ` ${className}` : ''}`;
}

/** The kit Tooltip around a vernia-ui button (not vernia-ui's native `title`: `tip` is not passed down). */
function withTip(
  btn: ReactElement<{ 'data-tip'?: string }>,
  tip: string | undefined,
  disabled: boolean | undefined,
) {
  if (!tip) return btn;
  // a disabled button gets no mouse events: its tip hangs on a wrapper (the reason it is disabled)
  return disabled ? (
    <Tooltip text={tip}>
      <span className="rr-tip-anchor">{btn}</span>
    </Tooltip>
  ) : (
    <Tooltip text={tip}>{btn}</Tooltip>
  );
}

const NO_NATIVE_TITLE = { title: undefined } as object;

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = 'default',
    // `size` is accepted for the callers that still pass it; the height is one value (18 px)
    size: _size, // eslint-disable-line @typescript-eslint/no-unused-vars
    tip,
    truncate,
    className,
    type = 'button',
    children,
    ...rest
  },
  ref,
) {
  const btn = (
    <VerniaButton
      ref={ref}
      type={type}
      variant={VERNIA_VARIANT[variant]}
      data-tip={tip}
      data-truncate={truncate || undefined}
      className={kitClass(variant, className)}
      {...rest}
    >
      {truncate ? <span className="rr-truncate">{children}</span> : children}
    </VerniaButton>
  );
  const auto = truncate && !tip && typeof children === 'string' ? children : undefined;
  if (auto && !rest.disabled)
    return (
      <Tooltip text={auto} ifTruncated>
        {btn}
      </Tooltip>
    );
  return withTip(btn, tip, rest.disabled);
});

export type IconButtonProps = Omit<ButtonProps, 'children' | 'tip' | 'aria-label'> & {
  /** The accessible name AND the tooltip. */
  label: string;
  /** The icon (an inline SVG or a glyph). */
  children: ReactNode;
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  {
    label,
    variant = 'default',
    size: _size, // eslint-disable-line @typescript-eslint/no-unused-vars
    truncate: _truncate, // eslint-disable-line @typescript-eslint/no-unused-vars

    className,
    type = 'button',
    children,
    ...rest
  },
  ref,
) {
  const btn = (
    <VerniaIconButton
      ref={ref}
      type={type}
      label={label}
      data-tip={label}
      // vernia-ui's IconButton sets `title` from `label`; the kit Tooltip shows the tip instead
      {...NO_NATIVE_TITLE}
      variant={VERNIA_VARIANT[variant]}
      className={`rr-icon-btn ${kitClass(variant, className)}`}
      {...rest}
    >
      {children}
    </VerniaIconButton>
  );
  return withTip(btn, label, rest.disabled);
});
