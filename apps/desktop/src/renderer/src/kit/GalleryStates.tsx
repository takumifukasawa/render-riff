/**
 * Gallery states (UI07): every kit part in every state it has, side by side: default, hover,
 * focus-visible, pressed / selected, disabled, error, loading, empty. A state is FORCED, never
 * produced by the pointer: hover and focus-visible through `data-force` (kit.css draws the same
 * look for `[data-force~='hover']` as for `:hover`), the rest through props / ARIA / data. So the
 * screenshot of a block is the same on every run (e2e design-ref.spec.ts). Dev only.
 */
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import {
  Button,
  Checkbox,
  Chip,
  IconButton,
  Select,
  Slider,
  Tabs,
  TextField,
  Toggle,
} from './index';

const OPTIONS = [
  { value: 'a', label: 'Option A' },
  { value: 'b', label: 'Option B' },
];
const noop = () => {};

/** Sets `data-force` on the first element (or the `target` match) inside, after every render. */
function Forced({
  state,
  target,
  children,
}: {
  state: string;
  target?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const root = ref.current;
    const el = root && (target ? root.querySelector(target) : root.firstElementChild);
    el?.setAttribute('data-force', state);
    return () => el?.removeAttribute('data-force');
  });
  return (
    <span ref={ref} className="rr-gallery-forced">
      {children}
    </span>
  );
}

const STATES = [
  'default',
  'hover',
  'focus-visible',
  'pressed',
  'disabled',
  'error',
  'loading',
  'empty',
] as const;
type StateName = (typeof STATES)[number];

type Row = { part: string; cells: Partial<Record<StateName, ReactNode>> };

const ROWS: Row[] = [
  {
    part: 'Button',
    cells: {
      default: <Button>Label</Button>,
      hover: (
        <Forced state="hover">
          <Button>Label</Button>
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible">
          <Button>Label</Button>
        </Forced>
      ),
      pressed: <Button aria-pressed="true">Label</Button>,
      disabled: <Button disabled>Label</Button>,
      error: <Button variant="danger">Delete</Button>,
      loading: (
        <Button disabled aria-busy="true">
          Capturing…
        </Button>
      ),
    },
  },
  {
    part: 'IconButton',
    cells: {
      default: <IconButton label="Add">+</IconButton>,
      hover: (
        <Forced state="hover">
          <IconButton label="Add">+</IconButton>
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible">
          <IconButton label="Add">+</IconButton>
        </Forced>
      ),
      pressed: (
        <IconButton label="Add" aria-pressed="true">
          +
        </IconButton>
      ),
      disabled: (
        <IconButton label="Add" disabled>
          +
        </IconButton>
      ),
    },
  },
  {
    part: 'Chip (button)',
    cells: {
      default: <Chip onClick={noop}>idle</Chip>,
      hover: (
        <Forced state="hover">
          <Chip onClick={noop}>idle</Chip>
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible">
          <Chip onClick={noop}>idle</Chip>
        </Forced>
      ),
      error: (
        <Chip tone="error" onClick={noop}>
          error
        </Chip>
      ),
      loading: (
        <Chip tone="warn" onClick={noop}>
          connecting…
        </Chip>
      ),
      empty: <Chip onClick={noop}>-</Chip>,
    },
  },
  {
    part: 'TextField',
    cells: {
      default: <TextField aria-label="Default" defaultValue="value" />,
      hover: (
        <Forced state="hover">
          <TextField aria-label="Hover" defaultValue="value" />
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible">
          <TextField aria-label="Focus" defaultValue="value" />
        </Forced>
      ),
      disabled: <TextField aria-label="Disabled" defaultValue="locked" disabled />,
      error: <TextField aria-label="Error" defaultValue="bad value" invalid />,
      loading: <TextField aria-label="Loading" defaultValue="Loading…" disabled aria-busy="true" />,
      empty: <TextField aria-label="Empty" placeholder="Placeholder" />,
    },
  },
  {
    part: 'Select',
    cells: {
      default: <Select aria-label="Default" options={OPTIONS} value="a" onChange={noop} />,
      hover: (
        <Forced state="hover" target=".rr-select">
          <Select aria-label="Hover" options={OPTIONS} value="a" onChange={noop} />
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible" target=".rr-select">
          <Select aria-label="Focus" options={OPTIONS} value="a" onChange={noop} />
        </Forced>
      ),
      disabled: (
        <Select aria-label="Disabled" options={OPTIONS} value="b" disabled onChange={noop} />
      ),
      loading: (
        <Select
          aria-label="Loading"
          options={[]}
          value={null}
          placeholder="Loading…"
          disabled
          onChange={noop}
        />
      ),
      empty: (
        <Select
          aria-label="Empty"
          options={OPTIONS}
          value={null}
          placeholder="Choose..."
          onChange={noop}
        />
      ),
    },
  },
  {
    part: 'Checkbox',
    cells: {
      default: (
        <Checkbox checked={false} onChange={noop}>
          Off
        </Checkbox>
      ),
      hover: (
        <Forced state="hover">
          <Checkbox checked={false} onChange={noop}>
            Off
          </Checkbox>
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible">
          <Checkbox checked={false} onChange={noop}>
            Off
          </Checkbox>
        </Forced>
      ),
      pressed: (
        <Checkbox checked onChange={noop}>
          On
        </Checkbox>
      ),
      disabled: (
        <Checkbox checked disabled onChange={noop}>
          Locked
        </Checkbox>
      ),
      empty: (
        <Checkbox checked={false} mixed onChange={noop}>
          Mixed
        </Checkbox>
      ),
    },
  },
  {
    part: 'Toggle',
    cells: {
      default: (
        <Toggle checked={false} onChange={noop}>
          Off
        </Toggle>
      ),
      hover: (
        <Forced state="hover">
          <Toggle checked={false} onChange={noop}>
            Off
          </Toggle>
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible">
          <Toggle checked={false} onChange={noop}>
            Off
          </Toggle>
        </Forced>
      ),
      pressed: (
        <Toggle checked onChange={noop}>
          On
        </Toggle>
      ),
      disabled: (
        <Toggle checked={false} disabled onChange={noop}>
          Locked
        </Toggle>
      ),
    },
  },
  {
    part: 'Slider',
    cells: {
      default: <Slider label="Gain" min={0} max={1} step={0.05} value={0.5} onChange={noop} />,
      'focus-visible': (
        <Forced state="focus-visible" target=".rr-slider-track">
          <Slider label="Focus" min={0} max={1} step={0.05} value={0.5} onChange={noop} />
        </Forced>
      ),
      disabled: (
        <Slider label="Locked" min={0} max={1} step={0.05} value={0.5} disabled onChange={noop} />
      ),
      empty: <Slider label="Zero" min={0} max={1} step={0.05} value={0} onChange={noop} />,
    },
  },
  {
    part: 'Tabs',
    cells: {
      default: (
        <Tabs
          aria-label="Default"
          value="a"
          onChange={noop}
          tabs={[
            { id: 'a', label: 'One' },
            { id: 'b', label: 'Two' },
            { id: 'c', label: 'Off', disabled: true },
          ]}
        />
      ),
      hover: (
        <Forced state="hover" target=".rr-tab[aria-selected='false']">
          <Tabs
            aria-label="Hover"
            value="a"
            onChange={noop}
            tabs={[
              { id: 'a', label: 'One' },
              { id: 'b', label: 'Two' },
            ]}
          />
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible" target=".rr-tab[aria-selected='true']">
          <Tabs
            aria-label="Focus"
            value="a"
            onChange={noop}
            tabs={[
              { id: 'a', label: 'One' },
              { id: 'b', label: 'Two' },
            ]}
          />
        </Forced>
      ),
    },
  },
];

export function GalleryStates() {
  return (
    <section aria-label="States" data-testid="gallery-states">
      <h2 className="rr-gallery-section">Parts x states (forced: no pointer, no keyboard)</h2>
      <div className="rr-gallery-states">
        <div className="rr-gallery-states-row">
          <b />
          {STATES.map((s) => (
            <b key={s}>{s}</b>
          ))}
        </div>
        {ROWS.map((row) => (
          <div
            key={row.part}
            className="rr-gallery-states-row"
            data-testid={`gallery-states-${row.part.toLowerCase().replace(/[^a-z]+/g, '-')}`}
          >
            <b>{row.part}</b>
            {STATES.map((s) => (
              <div key={s} className="rr-gallery-cell" data-state={s}>
                {row.cells[s] ?? <span className="rr-gallery-na">n/a</span>}
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
