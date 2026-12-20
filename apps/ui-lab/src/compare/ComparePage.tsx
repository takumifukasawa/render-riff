/**
 * UL1: every kit part twice, side by side: the current styles (left) and the target look
 * (right, inside `.lab-next`, next/next.css; the number and colour fields there are vernia-ui's). Each demo is its own component so the two sides keep
 * separate state. Forced states use the kit's `data-force` hook (hover / focus-visible), where
 * the part passes attributes through; the others are hover-able by pointer.
 */
import { useState, type ReactNode } from 'react';
import {
  Button,
  Checkbox,
  Chip,
  ChipRow,
  ColorField,
  DropdownMenu,
  FieldRow,
  IconButton,
  NumberField,
  Section,
  Select,
  Slider,
  Spinbutton,
  Tabs,
  TextField,
  Toggle,
  type ChipRowItem,
  type ChipTone,
  type MenuItem,
  type SelectOption,
} from '../kit';
import { InspectorRows } from './InspectorRows';
import { St } from './St';
import { NumberDemoNext, SliderDemoNext } from './NextNumberDemos';
import { ColorField as ColorFieldNext } from 'vernia-ui';
import { ChipRowNext } from '../next/ChipRowNext';
import { Chevron, MenuIcon } from '../next/menu-next';

/** `next` = the right column: a demo may draw a lab part of the target design there (UL1b). */
type Demo = { title: string; note?: string; render: (next: boolean) => ReactNode };

const noop = () => {};
const PlusIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M11 5h2v14h-2zM5 11h14v2H5z" fill="currentColor" />
  </svg>
);

function ButtonDemo() {
  const [on, setOn] = useState(true);
  return (
    <>
      <St s="normal">
        <Button>Apply</Button>
        <Button variant="primary">Save</Button>
        <Button variant="ghost">Ghost</Button>
        <IconButton label="Add">
          <PlusIcon />
        </IconButton>
      </St>
      <St s="hover">
        <Button data-force="hover">Apply</Button>
        <Button variant="ghost" data-force="hover">
          Ghost
        </Button>
      </St>
      <St s="focus">
        <Button data-force="focus-visible">Apply</Button>
      </St>
      <St s="pressed">
        <Button aria-pressed={on} onClick={() => setOn((v) => !v)}>
          Loop
        </Button>
      </St>
      <St s="disabled">
        <Button disabled>Apply</Button>
        <Button variant="primary" disabled>
          Save
        </Button>
      </St>
    </>
  );
}

function TextFieldDemo() {
  const [text, setText] = useState('Main camera');
  return (
    <>
      <St s="normal">
        <TextField aria-label="Name" value={text} onChange={(e) => setText(e.target.value)} />
      </St>
      <St s="placeholder">
        <TextField aria-label="Search" placeholder="Search" />
      </St>
      <St s="hover">
        <TextField aria-label="Name hover" defaultValue="Main camera" data-force="hover" />
      </St>
      <St s="focus">
        <TextField aria-label="Name focus" defaultValue="Main camera" data-force="focus-visible" />
      </St>
      <St s="disabled">
        <TextField aria-label="Name disabled" defaultValue="Main camera" disabled />
      </St>
      <St s="invalid">
        <TextField aria-label="Name invalid" defaultValue="Main/camera" invalid />
      </St>
    </>
  );
}

function NumberFieldDemo() {
  const [v, setV] = useState(1.25);
  const props = {
    step: 0.01,
    precision: 2,
    onDragStart: noop,
    onDragEnd: noop,
    onDragCancel: noop,
    onDrag: setV,
    onSubmit: setV,
  };
  return (
    <>
      <St s="normal">
        <NumberField {...props} value={v} label="Scale" testId="lab-num" />
      </St>
      <St s="hover">
        <Spinbutton aria-label="Scale hover" value={v} data-force="hover">
          {v}
        </Spinbutton>
      </St>
      <St s="focus">
        <Spinbutton aria-label="Scale focus" value={v} data-force="focus-visible">
          {v}
        </Spinbutton>
      </St>
      <St s="disabled">
        <NumberField {...props} value={v} label="Scale" testId="lab-num-off" disabled />
      </St>
    </>
  );
}

function SliderDemo() {
  const [v, setV] = useState(0.4);
  return (
    <>
      <St s="normal">
        <Slider label="Roughness" min={0} max={1} step={0.01} value={v} onChange={setV} />
      </St>
      <St s="no readout">
        <Slider label="Mix" min={0} max={1} step={0.01} value={v} onChange={setV} typed={false} />
      </St>
      <St s="disabled">
        <Slider label="Roughness" min={0} max={1} step={0.01} value={v} onChange={setV} disabled />
      </St>
    </>
  );
}

const BLEND: SelectOption[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'add', label: 'Add' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'screen', label: 'Screen', disabled: true },
];

function SelectDemo() {
  const [v, setV] = useState('add');
  return (
    <>
      <St s="normal">
        <Select aria-label="Blend" options={BLEND} value={v} onChange={setV} />
      </St>
      <St s="placeholder">
        <Select aria-label="Blend" options={BLEND} value={null} onChange={setV} placeholder="—" />
      </St>
      <St s="disabled">
        <Select aria-label="Blend" options={BLEND} value={v} onChange={setV} disabled />
      </St>
      <St s="list (static copy)">
        <div className="rr-popup rr-list lab-static-popup" role="presentation">
          {BLEND.map((o) => (
            <div
              key={o.value}
              className="rr-option"
              data-active={o.value === v || undefined}
              aria-disabled={o.disabled || undefined}
            >
              <span className="rr-option-text">{o.label}</span>
            </div>
          ))}
        </div>
      </St>
    </>
  );
}

function CheckDemo() {
  const [a, setA] = useState(true);
  const [b, setB] = useState(false);
  return (
    <>
      <St s="off / on / mixed">
        <Checkbox checked={b} onChange={setB}>
          Visible
        </Checkbox>
        <Checkbox checked={a} onChange={setA}>
          Visible
        </Checkbox>
        <Checkbox checked={false} mixed onChange={noop}>
          Mixed
        </Checkbox>
      </St>
      <St s="toggle">
        <Toggle checked={b} onChange={setB} aria-label="Loop off" />
        <Toggle checked={a} onChange={setA} aria-label="Loop on" />
      </St>
      <St s="hover">
        <Checkbox checked={false} onChange={noop} data-force="hover">
          Visible
        </Checkbox>
        <Toggle checked={false} onChange={noop} data-force="hover" aria-label="Loop hover" />
      </St>
      <St s="focus">
        <Checkbox checked onChange={noop} data-force="focus-visible">
          Visible
        </Checkbox>
      </St>
      <St s="disabled">
        <Checkbox checked onChange={noop} disabled>
          Visible
        </Checkbox>
        <Toggle checked onChange={noop} disabled aria-label="Loop disabled" />
      </St>
    </>
  );
}

function ColorDemo({ next }: { next: boolean }) {
  const Field = next ? ColorFieldNext : ColorField;
  const [c, setC] = useState('#0090ff');
  return (
    <>
      <St s="normal">
        <Field label="Tint" value={c} onChange={setC} />
      </St>
      <St s="disabled">
        <Field label="Tint" value="#c85168" onChange={noop} disabled />
      </St>
      {next && (
        <St s="invalid">
          <ColorFieldNext label="Tint" value={c} onChange={setC} invalid />
        </St>
      )}
    </>
  );
}

const CHIPS: ChipRowItem[] = [
  {
    id: 'fps',
    tone: 'ok',
    rank: 3,
    label: '60 fps',
    render: (short) => <Chip tone="ok">{short ? '60' : '60 fps'}</Chip>,
  },
  {
    id: 'gpu',
    tone: 'warn',
    rank: 2,
    label: 'GPU 14 ms',
    render: (short) => <Chip tone="warn">{short ? 'GPU' : 'GPU 14 ms'}</Chip>,
  },
  {
    id: 'err',
    tone: 'error',
    rank: 1,
    label: '2 errors',
    render: (short) => <Chip tone="error">{short ? '2' : '2 errors'}</Chip>,
  },
  { id: 'idle', tone: 'idle', rank: 0, label: 'iPhone', render: () => <Chip>iPhone</Chip> },
];

function ChipDemo({ next }: { next: boolean }) {
  const row = (label: string) =>
    next ? (
      <ChipRowNext items={CHIPS} aria-label={label} moreLabel="More status" />
    ) : (
      <ChipRow items={CHIPS} aria-label={label} moreLabel="More status" />
    );
  return (
    <>
      <St s="tones">
        <Chip>Idle</Chip>
        <Chip tone="ok">Live</Chip>
        <Chip tone="warn">Slow</Chip>
        <Chip tone="error">Error</Chip>
      </St>
      <St s="pressable">
        <Chip onClick={noop}>Recording 3</Chip>
      </St>
      <St s="row">
        <div className="lab-fill">{row('Status')}</div>
      </St>
      <St s="row, narrow">
        <div className="lab-narrow">{row('Status narrow')}</div>
      </St>
    </>
  );
}

function SectionDemo() {
  return (
    <>
      <St s="open">
        <div className="lab-fill">
          <Section title="Transform">
            <FieldRow label="Name">
              <TextField aria-label="Name" defaultValue="Cube" />
            </FieldRow>
            <FieldRow label="Visible">
              <Toggle checked onChange={noop} aria-label="Visible" />
            </FieldRow>
          </Section>
        </div>
      </St>
      <St s="closed">
        <div className="lab-fill">
          <Section title="Material" defaultOpen={false}>
            <span />
          </Section>
        </div>
      </St>
    </>
  );
}

const MENU: (MenuItem & { tone?: ChipTone })[] = [
  { id: 'gpu', label: 'GPU 14 ms', tone: 'warn' },
  { id: 'err', label: '2 errors', tone: 'error' },
  { id: 'fps', label: '60 fps', tone: 'ok' },
  { id: 'sep', label: '', separator: true },
  { id: 'copy', label: 'Copy report', shortcut: '⌘C' },
  { id: 'clear', label: 'Clear', enabled: false },
];

/** The next look gives every item the leading column (a dot or empty), so the labels align. */
const menuItems = (next: boolean): MenuItem[] =>
  MENU.map(({ tone, ...i }) =>
    next && !i.separator ? { ...i, icon: <MenuIcon tone={tone} /> } : i,
  );

function MenuDemo({ next }: { next: boolean }) {
  const items = menuItems(next);
  return (
    <>
      <St s="trigger">
        <DropdownMenu items={items} menuLabel="Status" onRun={noop}>
          {next ? (
            <>
              Status
              <Chevron />
            </>
          ) : (
            'Status ▾'
          )}
        </DropdownMenu>
      </St>
      <St s="open (static copy)">
        <div className="rr-popup rr-menu lab-static-popup" role="presentation">
          {items.map((i) =>
            i.separator ? (
              <div key={i.id} className="rr-menu-sep" />
            ) : (
              <div
                key={i.id}
                className="rr-menu-item"
                data-force={i.id === 'err' ? 'hover' : undefined}
                aria-disabled={i.enabled === false || undefined}
              >
                {i.icon}
                <span className="rr-menu-label">{i.label}</span>
                {i.shortcut && <span className="rr-menu-key">{i.shortcut}</span>}
              </div>
            ),
          )}
        </div>
      </St>
    </>
  );
}

const TABS = [
  { id: 'scene', label: 'Scene' },
  { id: 'game', label: 'Game' },
  { id: 'debug', label: 'Frame Debugger' },
  { id: 'off', label: 'Disabled', disabled: true },
];

function TabsDemo() {
  const [a, setA] = useState('scene');
  const [b, setB] = useState('game');
  return (
    <>
      <St s="underline">
        <div className="lab-fill">
          <Tabs tabs={TABS} value={a} onChange={setA} aria-label="Views" />
        </div>
      </St>
      <St s="strip">
        <div className="lab-fill">
          <Tabs tabs={TABS} value={b} onChange={setB} aria-label="Views strip" variant="strip" />
        </div>
      </St>
    </>
  );
}

const DEMOS: Demo[] = [
  { title: 'Button', render: () => <ButtonDemo /> },
  { title: 'TextField', render: () => <TextFieldDemo /> },
  {
    title: 'NumberField',
    note: 'current: hover / focus on Spinbutton, the shell NumberField draws. next: vernia-ui NumberField (hover ◂ ▸, drag speed inside the field, click ƒ) by pointer',
    render: (next) => (next ? <NumberDemoNext /> : <NumberFieldDemo />),
  },
  {
    title: 'Slider',
    note: 'next: a ranged value is the bar inside vernia-ui NumberField',
    render: (next) => (next ? <SliderDemoNext /> : <SliderDemo />),
  },
  { title: 'Select', note: 'hover by pointer', render: () => <SelectDemo /> },
  { title: 'Checkbox / Toggle', render: () => <CheckDemo /> },
  {
    title: 'ColorField',
    note: 'next: the swatch follows each valid keystroke; invalid shows on Enter / blur',
    render: (next) => <ColorDemo next={next} />,
  },
  {
    title: 'Chip / ChipRow',
    note: 'narrow: the overflow trigger and its menu',
    render: (next) => <ChipDemo next={next} />,
  },
  {
    title: 'Menu',
    note: 'the static copy hovers "2 errors"',
    render: (next) => <MenuDemo next={next} />,
  },
  { title: 'Section', note: 'hover by pointer', render: () => <SectionDemo /> },
  { title: 'Tabs', note: 'hover by pointer', render: () => <TabsDemo /> },
  {
    title: 'Inspector rows',
    note: 'next: vernia-ui NumberField for the numbers, the magnet button turns snap on',
    render: (next) => <InspectorRows next={next} />,
  },
];

export function ComparePage() {
  return (
    <div className="lab-compare">
      <div className="lab-compare-head">
        <span />
        <span>Current</span>
        <span>Next (.lab-next)</span>
      </div>
      {DEMOS.map((d) => (
        <section key={d.title} className="lab-compare-row" aria-label={d.title}>
          <div className="lab-compare-title">
            <h2>{d.title}</h2>
            {d.note && <p>{d.note}</p>}
          </div>
          <div className="lab-panel">{d.render(false)}</div>
          <div className="lab-panel lab-next">{d.render(true)}</div>
        </section>
      ))}
    </div>
  );
}
