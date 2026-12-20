/**
 * Segmented (R6): a thin typed wrapper over vernia-ui's Segmented for the inspector and the output
 * chrome: options may be numbers, each item carries its `data-testid` and tooltip, and a value
 * outside the options (or `undefined`) leaves every item unchosen. A click on the chosen item
 * reports nothing, so a no-op never runs (same rule as TimelineModeToggle).
 */
import { Segmented as VerniaSegmented } from 'vernia-ui';

export type SegmentedProps<T extends string | number> = {
  options: readonly T[];
  value: T | undefined;
  onPick: (v: T) => void;
  label?: (v: T) => string;
  title?: (v: T) => string;
  testId: (v: T) => string;
  'aria-label': string;
  disabled?: boolean;
};

export function Segmented<T extends string | number>(p: SegmentedProps<T>) {
  const items = p.options.map((o) => ({
    id: String(o),
    label: p.label ? p.label(o) : String(o),
    ...(p.title ? { tip: p.title(o) } : {}),
    'data-testid': p.testId(o),
  }));
  return (
    <VerniaSegmented
      aria-label={p['aria-label']}
      items={items}
      value={p.value === undefined ? '' : String(p.value)}
      disabled={p.disabled}
      onChange={(id) => {
        const o = p.options.find((x) => String(x) === id);
        if (o !== undefined && o !== p.value) p.onPick(o);
      }}
    />
  );
}
