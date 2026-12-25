/**
 * Dialog (UI04, decision 0017): a modal designed window over the app (replaces the OS dialogs).
 * role dialog + aria-modal, labelled by its title; Tab stays inside (dialog-model.ts); Escape
 * calls `onClose`; the focus goes to `[data-autofocus]` (else the first control) and returns to the
 * opener on close. Drawn in a portal above the page, under popups (select list, menu, tooltip).
 */
import { createContext, useContext, useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { trapIndex } from './dialog-model';
import { isImeKey } from './ime-key';

/**
 * Where dialogs are drawn (default: `document.body`, over the whole window). The design reference
 * page (UI07) gives each screen frame its own element, so a dialog shows INSIDE its frame.
 */
export const DialogContainer = createContext<HTMLElement | null>(null);

export type DialogProps = {
  title: string;
  children: ReactNode;
  /** The action row (kit Buttons), right aligned. */
  footer?: ReactNode;
  /** Escape / a backdrop press. */
  onClose: () => void;
  size?: 'md' | 'lg';
  testId?: string;
};

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"]):not(:disabled), [role="listbox"]';

export function Dialog({ title, children, footer, onClose, size = 'md', testId }: DialogProps) {
  const id = useId();
  const ref = useRef<HTMLDivElement>(null);
  const container = useContext(DialogContainer);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const el = ref.current;
    const target = el?.querySelector<HTMLElement>('[data-autofocus]') ?? el;
    target?.focus({ preventScroll: true });
    return () => opener?.focus({ preventScroll: true });
  }, []);
  return createPortal(
    <div
      className="rr-dialog-backdrop"
      data-contained={container ? 'true' : undefined}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        tabIndex={-1}
        data-size={size}
        data-testid={testId}
        className="rr-dialog"
        onKeyDown={(e) => {
          if (isImeKey(e)) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
            return;
          }
          if (e.key !== 'Tab') return;
          const list = [...(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
          const next = trapIndex(
            list.length,
            list.indexOf(document.activeElement as HTMLElement),
            e.shiftKey,
          );
          if (next !== null) {
            e.preventDefault();
            list[next]?.focus({ preventScroll: true });
          }
        }}
      >
        <h2 id={`${id}-title`} className="rr-dialog-title">
          {title}
        </h2>
        <div className="rr-dialog-body">{children}</div>
        {footer && <div className="rr-dialog-footer">{footer}</div>}
      </div>
    </div>,
    container ?? document.body,
  );
}
