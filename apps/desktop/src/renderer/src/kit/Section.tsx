/** Section (UI01): a collapsible block; replaces <details>. The header is a button (aria-expanded). */
import { useId, useState, type ReactNode } from 'react';

export type SectionProps = {
  title: string;
  children: ReactNode;
  /** Uncontrolled initial state (default open). */
  defaultOpen?: boolean;
  /** Controlled state. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  testId?: string;
  /** `data-testid` of the header button. */
  headTestId?: string;
};

export function Section(p: SectionProps) {
  const [inner, setInner] = useState(p.defaultOpen ?? true);
  const open = p.open ?? inner;
  const uid = useId();
  const toggle = () => {
    if (p.open === undefined) setInner(!open);
    p.onOpenChange?.(!open);
  };
  return (
    <section className="rr-section" data-testid={p.testId} data-open={open}>
      <h3 style={{ margin: 0 }}>
        <button
          type="button"
          className="rr-section-head"
          aria-expanded={open}
          aria-controls={`${uid}-body`}
          data-testid={p.headTestId}
          onClick={toggle}
        >
          <span className="rr-chevron" aria-hidden="true" />
          <span className="rr-truncate">{p.title}</span>
        </button>
      </h3>
      <div id={`${uid}-body`} className="rr-section-body" hidden={!open}>
        {p.children}
      </div>
    </section>
  );
}
