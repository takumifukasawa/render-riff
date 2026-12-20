/**
 * Notice / Confirm strip (UI01): the strip under the header (PF02 / PF04 look) as a kit part. A
 * `tone="error"` strip says something failed; `tone="ask"` is a question (role alertdialog, the
 * first action takes the focus). Actions are kit Buttons. Escape calls `onEscape`.
 */
import { useEffect, useRef, type ReactNode } from 'react';
import { Button } from './Button';
import { Tooltip } from './Tooltip';

export type NoticeAction = { label: string; onClick: () => void; testId?: string };

export type NoticeProps = {
  tone: 'error' | 'warn' | 'ask';
  message: ReactNode;
  actions: readonly NoticeAction[];
  /** The strip's accessible name ('Confirm' for a question). */
  label: string;
  large?: boolean;
  onEscape?: () => void;
  /** `data-slot` / `data-kind` of the strip (tests). */
  slot?: string;
  kind?: string;
  /** A question stays above overlays (z-index). */
  raised?: boolean;
  /** A new value re-focuses the first action of a question (a new question, same text). */
  focusKey?: unknown;
};

export function Notice(p: NoticeProps) {
  const ask = p.tone === 'ask';
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (ask) first.current?.focus();
  }, [ask, p.focusKey]);
  const textId = `${p.slot ?? 'notice'}-text`;
  return (
    <div
      data-slot={p.slot}
      data-kind={p.kind}
      data-tone={p.tone}
      role={ask ? 'alertdialog' : 'alert'}
      aria-label={p.label}
      aria-describedby={textId}
      className="rr-notice"
      style={p.raised ? { position: 'relative', zIndex: 60 } : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && p.onEscape) {
          e.preventDefault();
          e.stopPropagation();
          p.onEscape();
        }
      }}
    >
      {typeof p.message === 'string' && p.message ? (
        <Tooltip text={p.message} ifTruncated>
          <p id={textId} className="rr-notice-text rr-truncate">
            {p.message}
          </p>
        </Tooltip>
      ) : (
        <p id={textId} className="rr-notice-text rr-truncate">
          {p.message}
        </p>
      )}
      {p.actions.map((a, i) => (
        <Button
          key={a.label}
          ref={i === 0 ? first : undefined}
          size={p.large ? 'lg' : 'md'}
          data-testid={a.testId}
          onClick={a.onClick}
        >
          {a.label}
        </Button>
      ))}
    </div>
  );
}
