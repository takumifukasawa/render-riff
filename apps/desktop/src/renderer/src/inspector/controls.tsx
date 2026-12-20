/**
 * Small operator controls shared by the inspector and the developer panel (U03). UI02: Row /
 * Toggle / Segmented / Readout / Note are built on the kit parts (kit/, decision 0017: tokens in
 * styles/vj-tokens.css, contrast checked by styles/contrast.test.ts; controls are
 * `--vj-control-h` = 28 px, decision 0013). `buttonClass` / `FIELD_CLASS` / `RANGE_CLASS` stay
 * only for the panels UI03 migrates (Hierarchy, Frame Debugger, output chrome) and go with it.
 */
import type { ReactNode } from 'react';
import { Button, FieldRow, Segmented as KitSegmented, Toggle as KitToggle, Tooltip } from '../kit';

export type Tone = 'on' | 'danger';

/** Class of a button / toggle; `on` = pressed look. */
export function buttonClass(on = false, tone: Tone = 'on'): string {
  const fill = on
    ? tone === 'danger'
      ? 'bg-vj-control-danger text-vj-control-on-fg'
      : 'bg-vj-control-on text-vj-control-on-fg'
    : 'bg-vj-control-bg text-vj-control-fg hover:brightness-125';
  return `inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded border border-vj-control-border px-2 text-xs ${fill} disabled:cursor-not-allowed disabled:opacity-50`;
}

/** Class of a text field / select. */
export const FIELD_CLASS =
  'h-7 min-w-0 rounded border border-vj-control-border bg-vj-control-bg px-1.5 text-xs text-vj-control-fg';

/** Class of a range input (28 px hit area). */
export const RANGE_CLASS = 'h-7 min-w-0 flex-1 accent-vj-meter';

/** One inspector row: label column + control column (the kit FieldRow). */
export function Row(p: {
  label: ReactNode;
  title?: string;
  children: ReactNode;
  /** `data-row` (the row key; tests and search). */
  rowKey?: string;
}) {
  return (
    <FieldRow label={p.label} tip={p.title} rowKey={p.rowKey}>
      {p.children}
    </FieldRow>
  );
}

/** Read-only text of a row; `tip` is its tooltip. */
export function Readout(p: {
  children: ReactNode;
  tip?: string;
  muted?: boolean;
  truncate?: boolean;
  testId?: string;
}) {
  const el = (
    <span
      className={`rr-readout${p.muted ? ' rr-readout-muted' : ''}${p.truncate ? ' rr-truncate' : ''}`}
      data-testid={p.testId}
    >
      {p.children}
    </span>
  );
  return p.tip ? <Tooltip text={p.tip}>{el}</Tooltip> : el;
}

/** An inline status note under a field (kit tokens; role status). */
export function Note(p: { children: ReactNode; tone?: 'warn' | 'error'; testId?: string }) {
  return (
    <p role="status" className="rr-note" data-tone={p.tone ?? 'warn'} data-testid={p.testId}>
      {p.children}
    </p>
  );
}

/**
 * An on / off value: the kit Toggle (vernia-ui Switch, role switch, `aria-checked`). `title` is its
 * tooltip and its accessible name. The click handler receives no value: callers write `!on`.
 */
export function Toggle(p: {
  on: boolean;
  onClick: () => void;
  testId?: string;
  title?: string;
  disabled?: boolean;
}) {
  const el = (
    <KitToggle
      checked={p.on}
      disabled={p.disabled}
      aria-label={p.title ?? 'On / off'}
      data-testid={p.testId}
      onChange={() => p.onClick()}
    />
  );
  return p.title ? <Tooltip text={p.title}>{el}</Tooltip> : el;
}

/**
 * A push button that shows a pressed state (`aria-pressed`) but is not an on / off value: a window
 * opener, a Learn / Keep mark, fullscreen (inputs.md: aria-pressed for modes and marks). The kit Button.
 */
export function PressButton(p: {
  on: boolean;
  onClick: () => void;
  testId?: string;
  title?: string;
  tone?: Tone;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Button
      data-testid={p.testId}
      aria-pressed={p.on}
      tip={p.title}
      disabled={p.disabled}
      variant={p.tone === 'danger' ? 'danger' : 'default'}
      onClick={p.onClick}
    >
      {p.children}
    </Button>
  );
}

/** Exclusive choice (2 to 4 options): the kit Segmented. */
export function Segmented<T extends string | number>(p: {
  options: readonly T[];
  value: T | undefined;
  onPick: (v: T) => void;
  label?: (v: T) => string;
  title?: (v: T) => string;
  testId: (v: T) => string;
  /** Accessible name of the group. */
  name?: string;
  /** SB07: every option disabled (e.g. a script-driven field in Play). */
  disabled?: boolean;
}) {
  return <KitSegmented {...p} aria-label={p.name ?? 'Options'} />;
}

/** A titled group of the developer panel. */
export function Group(p: { title: string; children: ReactNode; testId?: string }) {
  return (
    <section
      className="border-vj-panel-border min-w-64 flex-1 border-b py-1"
      data-testid={p.testId}
    >
      <h3 className="text-vj-panel-fg px-2 py-1 text-xs font-semibold">{p.title}</h3>
      {p.children}
    </section>
  );
}
