/**
 * Chip (UI02): a small status pill of the header (text says the state, the tone colours the
 * border; never colour only). Without `onClick` it is a span; with it, a button (same look plus
 * hover / focus). `tip` is the tooltip.
 */
import type { ReactNode } from 'react';
import { Tooltip } from './Tooltip';

export type ChipTone = 'idle' | 'ok' | 'warn' | 'error';

export type ChipProps = {
  tone?: ChipTone;
  tip?: string;
  testId?: string;
  size?: 'sm' | 'md' | 'lg';
  /** The chip shrinks to the room it has (data text); LAST in its row. `wide` is the fixed slot. */
  truncate?: boolean;
  /** A fixed-width slot (`--vj-size-slot-wide`): the text truncates, siblings never shift. */
  wide?: boolean;
  /** `data-slot` (what tests and the layout look for). */
  slot?: string;
  onClick?: () => void;
  children: ReactNode;
};

export function Chip({
  tone = 'idle',
  tip,
  testId,
  size = 'md',
  wide,
  truncate,
  slot,
  onClick,
  children,
}: ChipProps) {
  const el = onClick ? (
    <button
      type="button"
      className="rr-chip"
      data-tone={tone}
      data-size={size}
      data-wide={wide || undefined}
      data-truncate={truncate || undefined}
      data-slot={slot}
      data-testid={testId}
      onClick={onClick}
    >
      <span className="rr-truncate">{children}</span>
    </button>
  ) : (
    <span
      className="rr-chip"
      data-tone={tone}
      data-size={size}
      data-wide={wide || undefined}
      data-truncate={truncate || undefined}
      data-slot={slot}
      data-testid={testId}
    >
      <span className="rr-truncate">{children}</span>
    </span>
  );
  if (tip) return <Tooltip text={tip}>{el}</Tooltip>;
  // a cut-off label: the full text is the tooltip
  return typeof children === 'string' && children ? (
    <Tooltip text={children} ifTruncated>
      {el}
    </Tooltip>
  ) : (
    el
  );
}
