/**
 * Small operator controls shared by the inspector and the developer panel (U03). Dense, dark
 * tokens (styles/vj-tokens.css; contrast checked by styles/contrast.test.ts): every control is at
 * least 28 px high (decision 0013, Production), text 12 px, borders `--vj-control-border`.
 */
import type { ReactNode } from 'react';

export type Tone = 'on' | 'danger';

/** Class of a button / toggle; `on` = pressed look. */
export function buttonClass(on = false, tone: Tone = 'on'): string {
  const fill = on
    ? tone === 'danger'
      ? 'bg-vj-control-danger text-white'
      : 'bg-vj-control-on text-white'
    : 'bg-vj-control-bg text-vj-control-fg hover:brightness-125';
  return `inline-flex h-7 min-w-7 shrink-0 items-center justify-center rounded border border-vj-control-border px-2 text-xs ${fill} disabled:cursor-not-allowed disabled:opacity-50`;
}

/** Class of a text field / select. */
export const FIELD_CLASS =
  'h-7 min-w-0 rounded border border-vj-control-border bg-vj-control-bg px-1.5 text-xs text-vj-control-fg';

/** Class of a range input (28 px hit area). */
export const RANGE_CLASS = 'h-7 min-w-0 flex-1 accent-emerald-500';

/** One inspector row: label column + control column. */
export function Row(p: {
  label: ReactNode;
  title?: string;
  children: ReactNode;
  /** `data-row` (the row key; tests and search). */
  rowKey?: string;
}) {
  return (
    <div
      className="grid min-h-8 grid-cols-[minmax(6.5rem,38%)_1fr] items-center gap-2 px-2 py-0.5"
      data-row={p.rowKey}
      title={p.title}
    >
      <div className="text-vj-panel-fg-muted min-w-0 truncate text-xs">{p.label}</div>
      <div className="flex min-w-0 flex-wrap items-center gap-1">{p.children}</div>
    </div>
  );
}

export function Toggle(p: {
  on: boolean;
  onClick: () => void;
  testId?: string;
  title?: string;
  tone?: Tone;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      data-testid={p.testId}
      aria-pressed={p.on}
      title={p.title}
      disabled={p.disabled}
      onClick={p.onClick}
      className={buttonClass(p.on, p.tone)}
    >
      {p.children}
    </button>
  );
}

/** One button per option; the pressed one is `value`. */
export function Segmented<T extends string | number>(p: {
  options: readonly T[];
  value: T | undefined;
  onPick: (v: T) => void;
  label?: (v: T) => string;
  title?: (v: T) => string;
  testId: (v: T) => string;
}) {
  return (
    <>
      {p.options.map((o) => (
        <Toggle
          key={String(o)}
          on={p.value === o}
          onClick={() => p.onPick(o)}
          testId={p.testId(o)}
          {...(p.title ? { title: p.title(o) } : {})}
        >
          {p.label ? p.label(o) : String(o)}
        </Toggle>
      ))}
    </>
  );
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
