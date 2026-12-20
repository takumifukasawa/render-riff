/**
 * UL1b: the next look of menus and their triggers. Status is a coloured dot in a fixed-width
 * leading column (labels align, no words); a trigger is a grey button with a chevron, and status
 * on a trigger is a small count pill (rule 12: status colours stay small). Styles: next.css.
 */
import type { ChipTone } from '../kit';

export type StatusTone = ChipTone;

/** The leading column of a menu item: a status dot, or empty (it keeps its width). */
export function MenuIcon({ tone }: { tone?: StatusTone }) {
  return (
    <span className="lab-menu-icon" aria-hidden="true">
      {tone && tone !== 'idle' && <span className="lab-dot" data-tone={tone} />}
    </span>
  );
}

export function Chevron() {
  return (
    <svg className="lab-chevron" viewBox="0 0 8 8" aria-hidden="true">
      <path d="M1 2.5 4 5.5 7 2.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}

/** A count pill; only error / warn take a colour. */
export function CountPill({ n, tone }: { n: number; tone?: StatusTone }) {
  return (
    <span className="lab-count" data-tone={tone}>
      {n}
    </span>
  );
}
