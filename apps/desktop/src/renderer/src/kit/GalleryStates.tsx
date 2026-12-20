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
  ListBox,
  ListRow,
  NumberField,
  VerniaNumberField,
  Select,
  Slider,
  Spinbutton,
  Tabs,
  TextField,
  Toggle,
  TimelineModeToggle,
  TrackRow,
} from './index';

const OPTIONS = [
  { value: 'a', label: 'Option A' },
  { value: 'b', label: 'Option B' },
];
const noop = () => {};
/** A display-only NumberField (the States row does not edit). */
const numberProps = (label: string, value: number) => ({
  label,
  value,
  step: 0.01,
  precision: 3,
  testId: `states-number-${label.toLowerCase()}`,
  onDragStart: noop,
  onDrag: noop,
  onDragEnd: noop,
  onDragCancel: noop,
  onSubmit: noop,
});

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

/** One Timeline track row in its own relative box (the part is absolutely placed). */
function TrackRowCell(p: { selected?: boolean; problem?: string }) {
  return (
    <div className="rr-gallery-timeline-cell" role="tree" aria-label="Track row">
      <TrackRow
        label="Position"
        depth={1}
        kind="property"
        expandable
        selected={p.selected}
        problem={p.problem}
        index={0}
      />
    </div>
  );
}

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
  {
    part: 'TimelineModeToggle',
    cells: {
      default: <TimelineModeToggle mode="dope" onMode={noop} />,
      hover: (
        <Forced state="hover" target='[data-mode="curves"]'>
          <TimelineModeToggle mode="dope" onMode={noop} />
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible" target='[data-mode="curves"]'>
          <TimelineModeToggle mode="dope" onMode={noop} />
        </Forced>
      ),
      pressed: <TimelineModeToggle mode="curves" onMode={noop} />,
      disabled: <TimelineModeToggle mode="dope" onMode={noop} disabled />,
    },
  },
  {
    part: 'TrackRow',
    cells: {
      default: <TrackRowCell />,
      hover: (
        <Forced state="hover" target=".rr-lrow">
          <TrackRowCell />
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible" target=".rr-lrow">
          <TrackRowCell />
        </Forced>
      ),
      pressed: <TrackRowCell selected />,
      error: <TrackRowCell problem="No entity named Ghost" />,
    },
  },
  {
    part: 'ListRow',
    cells: {
      default: (
        <ListBox aria-label="Default row">
          <ListRow variant="row" role="option" className="rr-list-item">
            Row
          </ListRow>
        </ListBox>
      ),
      hover: (
        <ListBox aria-label="Hover row">
          <Forced state="hover">
            <ListRow variant="row" role="option" className="rr-list-item">
              Row
            </ListRow>
          </Forced>
        </ListBox>
      ),
      'focus-visible': (
        <ListBox aria-label="Focus row">
          <Forced state="focus-visible">
            <ListRow variant="row" role="option" tabIndex={0} className="rr-list-item">
              Row
            </ListRow>
          </Forced>
        </ListBox>
      ),
      pressed: (
        <ListBox aria-label="Selected row">
          <ListRow variant="row" role="option" selected className="rr-list-item">
            Selected
          </ListRow>
        </ListBox>
      ),
      disabled: (
        <ListBox aria-label="Greyed row">
          <ListRow variant="row" role="option" inert aria-disabled className="rr-list-item">
            Greyed
          </ListRow>
        </ListBox>
      ),
      empty: (
        <ListBox aria-label="Empty row">
          <ListRow variant="row" role="option" className="rr-list-item">
            <span className="rr-truncate" />
          </ListRow>
        </ListBox>
      ),
    },
  },
  {
    part: 'Spinbutton',
    cells: {
      default: (
        <Spinbutton aria-label="Default" value={1}>
          1.000
        </Spinbutton>
      ),
      hover: (
        <Forced state="hover">
          <Spinbutton aria-label="Hover" value={1}>
            1.000
          </Spinbutton>
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible">
          <Spinbutton aria-label="Focus" value={1}>
            1.000
          </Spinbutton>
        </Forced>
      ),
      disabled: (
        <Spinbutton aria-label="Locked" value={1} disabled>
          1.000
        </Spinbutton>
      ),
      empty: (
        <Spinbutton aria-label="Zero" value={0}>
          0.000
        </Spinbutton>
      ),
    },
  },
  {
    part: 'NumberField',
    cells: {
      default: <NumberField {...numberProps('Default', 1)} />,
      hover: (
        <Forced state="hover">
          <NumberField {...numberProps('Hover', 1)} />
        </Forced>
      ),
      'focus-visible': (
        <Forced state="focus-visible">
          <NumberField {...numberProps('Focus', 1)} />
        </Forced>
      ),
      disabled: <NumberField {...numberProps('Locked', 1)} disabled />,
      empty: <NumberField {...numberProps('Zero', 0)} />,
    },
  },
  {
    // vernia-ui draws its own hover (no forced hover); focus-visible is the kit ring (unlayered)
    part: 'VerniaNumberField',
    cells: {
      default: <VerniaNumberField {...numberProps('Vn default', 1)} />,
      'focus-visible': (
        <Forced state="focus-visible" target='[role="spinbutton"]'>
          <VerniaNumberField {...numberProps('Vn focus', 1)} />
        </Forced>
      ),
      disabled: <VerniaNumberField {...numberProps('Vn locked', 1)} disabled />,
      empty: <VerniaNumberField {...numberProps('Vn zero', 0)} />,
    },
  },
  {
    part: 'Button link caption card',
    cells: {
      default: (
        <>
          <Button variant="link">link</Button>
          <Button variant="card">
            <span>card</span>
          </Button>
        </>
      ),
      hover: (
        <>
          <Forced state="hover">
            <Button variant="link">link</Button>
          </Forced>
          <Forced state="hover">
            <Button variant="card">
              <span>card</span>
            </Button>
          </Forced>
        </>
      ),
      'focus-visible': (
        <>
          <Forced state="focus-visible">
            <Button variant="link">link</Button>
          </Forced>
          <Forced state="focus-visible">
            <Button variant="card">
              <span>card</span>
            </Button>
          </Forced>
        </>
      ),
      pressed: (
        <Button variant="card" aria-pressed="true" data-learning>
          <span>learning</span>
        </Button>
      ),
      disabled: (
        <Button variant="card" disabled>
          <span>card</span>
        </Button>
      ),
    },
  },
  {
    part: 'Tabs strip',
    cells: {
      default: (
        <Tabs
          aria-label="Strip default"
          variant="strip"
          value="a"
          onChange={noop}
          tabs={[
            { id: 'a', label: 'One' },
            { id: 'b', label: 'Two' },
          ]}
        />
      ),
      hover: (
        <Forced state="hover" target=".rr-tab[aria-selected='false']">
          <Tabs
            aria-label="Strip hover"
            variant="strip"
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
            aria-label="Strip focus"
            variant="strip"
            value="a"
            onChange={noop}
            tabs={[
              { id: 'a', label: 'One' },
              { id: 'b', label: 'Two' },
            ]}
          />
        </Forced>
      ),
      error: (
        <Tabs
          aria-label="Strip error"
          variant="strip"
          value="a"
          onChange={noop}
          tabs={[
            { id: 'a', label: 'One' },
            {
              id: 'b',
              label: 'Two',
              marks: (
                <span aria-hidden="true" className="rr-tab-mark-error">
                  !
                </span>
              ),
            },
          ]}
        />
      ),
    },
  },
];

/**
 * UI11 (decision 0017 Q136): the ONE selection look of every list / tree / tile, one cell per row
 * state, for a plain row and a tile (the tree row is the same look). Forced: `data-list-active`
 * stands for a list that holds the focus, `data-drop` for a drag over the row. The same cells are
 * what the Project, Hierarchy, palette, folder picker, Source and Frame Debugger rows draw.
 */
const ROW_STATES: { id: string; label: string; active: boolean; row: Record<string, unknown> }[] = [
  { id: 'default', label: 'default', active: false, row: {} },
  { id: 'hover', label: 'hover', active: false, row: { 'data-force': 'hover' } },
  { id: 'focus', label: 'keyboard focus', active: true, row: { 'data-force': 'focus-visible' } },
  {
    id: 'selected-focused',
    label: 'selected (list focused)',
    active: true,
    row: { selected: true },
  },
  {
    id: 'selected-idle',
    label: 'selected (list not focused)',
    active: false,
    row: { selected: true },
  },
  { id: 'current', label: 'current (open / active)', active: false, row: { current: true } },
  { id: 'inert', label: 'inert (greyed)', active: false, row: { inert: true } },
  { id: 'drop', label: 'drop target', active: false, row: { 'data-drop': 'into' } },
  {
    id: 'drop-bad',
    label: 'drop refused',
    active: false,
    row: { 'data-drop': 'into', 'data-drop-ok': 'false' },
  },
];

function SelectionStates() {
  return (
    <div data-testid="gallery-states-listrow-selection" className="rr-gallery-rowstates">
      {ROW_STATES.map((s) => (
        <div key={s.id} className="rr-gallery-cell" data-state={s.id}>
          <b>{s.label}</b>
          <ListBox aria-label={s.label} {...(s.active ? { 'data-list-active': '' } : {})}>
            <ListRow
              variant="row"
              role="option"
              tabIndex={s.id === 'focus' ? 0 : undefined}
              className="rr-list-item"
              {...(s.row as object)}
            >
              <span className="rr-truncate">Row</span>
              <span className="rr-lrow-sub">detail</span>
            </ListRow>
            <ListRow variant="tile" role="option" className="rr-tile" {...(s.row as object)}>
              Tile
            </ListRow>
          </ListBox>
        </div>
      ))}
    </div>
  );
}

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
      <h2 className="rr-gallery-section">Row states: one look for every list, tree and tile</h2>
      <SelectionStates />
    </section>
  );
}
