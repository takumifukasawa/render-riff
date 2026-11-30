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
  onClick?: () => void;
  children: ReactNode;
};

export function Chip({ tone = 'idle', tip, testId, size = 'md', onClick, children }: ChipProps) {
  const el = onClick ? (
    <button
      type="button"
      className="rr-chip"
      data-tone={tone}
      data-size={size}
      data-testid={testId}
      onClick={onClick}
    >
      {children}
    </button>
  ) : (
    <span className="rr-chip" data-tone={tone} data-size={size} data-testid={testId}>
      {children}
    </span>
  );
  return tip ? <Tooltip text={tip}>{el}</Tooltip> : el;
}
