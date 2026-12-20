/**
 * UL3a: one Inspector-like panel for the heading options: a panel header with dock tabs and
 * actions, five sections (one collapsed, one with an enable toggle and a count) and groups inside
 * sections, filled with the next inputs. Headings are drawn only from the --gl-* variables
 * (headings.css); the option class on the panel picks the values. Values are local state.
 */
import { useId, useState, type CSSProperties, type ReactNode } from 'react';
import { Chip, FieldRow, type ChipRowItem } from '../kit';
import { ChipRowNext } from '../next/ChipRowNext';
import { ColorStripsPopoverNext } from '../next/ColorStripsPopoverNext';
import { hsvaFromHex, type Hsva } from '../next/color-next-model';
import type { NumberSpec } from '../next/number-field-next-model';
import { NumberFieldNext } from '../next/NumberFieldNext';
import { SPECS, AXES, posOf } from '../next/specs';
import { TimecodeNext } from '../next/TimeNext';
import type { TimeValue } from '../next/time-next-model';
import { CheckboxNext, SwitchNext } from '../next/ToggleNext';
import type { HeadingOptionId } from './route';

/** the sections' own tints (option C's rail) */
const TINT = {
  transform: '#6e9bd8',
  material: '#a98be0',
  timing: '#5cbf9f',
  post: '#e07f97',
  render: '#8b8d98',
} as const;

const SPEC = {
  strength: { min: 0, max: 10, step: 0.01, snap: 0.5, precision: 2 },
  intensity: { min: 0, max: 2, step: 0.01, snap: 0.1, precision: 2 },
  threshold: { min: 0, max: 1, step: 0.01, snap: 0.1, precision: 2 },
  gamma: { min: 0.1, max: 4, step: 0.01, snap: 0.1, precision: 2 },
  samples: { min: 1, max: 256, step: 1, snap: 16, precision: 0 },
} satisfies Record<string, NumberSpec>;

const START = {
  px: 0,
  py: 1.2,
  pz: -3.5,
  rx: 0,
  ry: 45,
  rz: 0,
  scale: 1,
  rough: 0.4,
  metal: 0.1,
  strength: 1.5,
  speed: 1,
  intensity: 0.8,
  threshold: 0.6,
  exposure: -0.5,
  gamma: 2.2,
  samples: 64,
};
type Key = keyof typeof START;
const SPEC_OF: Record<Key, NumberSpec> = { ...SPECS, ...SPEC };

const STATUS: readonly { id: string; tone: 'ok' | 'warn' | 'idle'; full: string; short: string }[] =
  [
    { id: 'live', tone: 'ok', full: 'Live input', short: 'Live' },
    { id: 'cache', tone: 'warn', full: 'Cache stale', short: 'Cache' },
    { id: 'loop', tone: 'idle', full: 'Loop 4 bars', short: 'Loop' },
  ];

function Icon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
const ICON = {
  chevron: 'M2.5 4.5 6 8l3.5-3.5',
  reset: 'M2.5 6a3.5 3.5 0 1 0 1-2.5M2.5 1.8v1.9h1.9',
  more: 'M2.6 6h.1M6 6h.1M9.4 6h.1',
  search: 'M5.2 8.6a3.4 3.4 0 1 0 0-6.8 3.4 3.4 0 0 0 0 6.8ZM7.7 7.7l2.6 2.6',
  pin: 'M4.5 1.8h3M5 1.8v3.4L3.2 7h5.6L7 5.2V1.8M6 7v3.4',
};

function IconBtn({ label, d }: { label: string; d: string }) {
  return (
    <button type="button" className="gl-icon-btn" aria-label={label} title={label}>
      <Icon d={d} />
    </button>
  );
}

function SectionBlock(p: {
  title: string;
  tint: string;
  defaultOpen?: boolean;
  /** an enable toggle before the title */
  enable?: { value: boolean; onChange: (v: boolean) => void };
  /** a count after the title (meta level) */
  count?: number;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(p.defaultOpen ?? true);
  const uid = useId();
  const toggle = () => setOpen((o) => !o);
  return (
    <section
      className="gl-sec"
      data-open={open}
      style={{ '--gl-tint': p.tint } as CSSProperties}
      aria-labelledby={`${uid}-t`}
    >
      <div className="gl-sec-head" data-level="section">
        <button
          type="button"
          className="gl-chev"
          aria-expanded={open}
          aria-controls={`${uid}-b`}
          aria-labelledby={`${uid}-t`}
          onClick={toggle}
        >
          <Icon d={ICON.chevron} />
        </button>
        {p.enable && (
          <CheckboxNext
            label={`${p.title} enabled`}
            value={p.enable.value}
            onChange={p.enable.onChange}
            inRow
          />
        )}
        <span id={`${uid}-t`} className="gl-sec-title" onClick={toggle}>
          {p.title}
        </span>
        {p.count !== undefined && (
          <span className="gl-meta" aria-label={`${p.count} groups on`}>
            {p.count}
          </span>
        )}
        <IconBtn label={`Reset ${p.title}`} d={ICON.reset} />
        <IconBtn label={`${p.title} options`} d={ICON.more} />
      </div>
      <div id={`${uid}-b`} className="gl-sec-body" hidden={!open}>
        {p.children}
      </div>
    </section>
  );
}

function Group(p: {
  title: string;
  enable?: { value: boolean; onChange: (v: boolean) => void };
  children: ReactNode;
}) {
  return (
    <div className="gl-grp" role="group" aria-label={p.title}>
      <div className="gl-grp-head" data-level="group">
        {p.enable && (
          <CheckboxNext
            label={`${p.title} enabled`}
            value={p.enable.value}
            onChange={p.enable.onChange}
            inRow
          />
        )}
        <span>{p.title}</span>
      </div>
      <div className="gl-grp-body">{p.children}</div>
    </div>
  );
}

export function InspectorMock({ opt, width }: { opt: HeadingOptionId; width: number }) {
  const [v, setV] = useState(START);
  const [color, setColor] = useState<Hsva>(() => hsvaFromHex('#c85168')!);
  const [emit, setEmit] = useState<Hsva>(() => hsvaFromHex('#ffd08a')!);
  const [start, setStart] = useState<TimeValue>({ frames: 855, fps: 24 });
  const [loop, setLoop] = useState(true);
  const [post, setPost] = useState(true);
  const [bloom, setBloom] = useState(true);
  const [shadows, setShadows] = useState(true);
  const set = (k: Key) => (n: number) => setV((o) => ({ ...o, [k]: n }));

  const num = (label: string, k: Key) => (
    <FieldRow label={label}>
      <NumberFieldNext label={label} value={v[k]} spec={SPEC_OF[k]} onChange={set(k)} />
    </FieldRow>
  );
  const vec = (label: string, keys: readonly Key[]) => (
    <FieldRow label={label}>
      <div className="lnf-vector">
        {keys.map((k, i) => (
          <NumberFieldNext
            key={k}
            label={label}
            axis={AXES[i]}
            position={posOf(i, keys.length)}
            value={v[k]}
            spec={SPEC_OF[k]}
            onChange={set(k)}
          />
        ))}
      </div>
    </FieldRow>
  );
  const chips: ChipRowItem[] = STATUS.map((s, i) => ({
    id: s.id,
    tone: s.tone,
    rank: STATUS.length - i,
    label: s.full,
    render: (short) => <Chip tone={s.tone}>{short ? s.short : s.full}</Chip>,
  }));

  return (
    <div
      className={`lab-next gl-panel gl-opt-${opt}`}
      style={{ width }}
      data-testid={`gl-panel-${width}`}
    >
      <div className="gl-ph" data-level="panel">
        <div className="gl-ph-tabs" role="tablist" aria-label="Dock">
          <span className="gl-ph-tab" role="tab" aria-selected="true">
            Inspector
          </span>
          <span className="gl-ph-tab" role="tab" aria-selected="false">
            Outliner
          </span>
        </div>
        <IconBtn label="Search" d={ICON.search} />
        <IconBtn label="Pin" d={ICON.pin} />
        <IconBtn label="Panel options" d={ICON.more} />
      </div>
      <div className="gl-body">
        <SectionBlock title="Transform" tint={TINT.transform}>
          {vec('Position', ['px', 'py', 'pz'])}
          {vec('Rotation', ['rx', 'ry', 'rz'])}
          {num('Scale', 'scale')}
        </SectionBlock>
        <SectionBlock title="Material" tint={TINT.material}>
          <FieldRow label="Base colour">
            <ColorStripsPopoverNext label="Base colour" value={color} onChange={setColor} />
          </FieldRow>
          {num('Roughness', 'rough')}
          {num('Metalness', 'metal')}
          <Group title="Emission">
            <FieldRow label="Colour">
              <ColorStripsPopoverNext label="Emission colour" value={emit} onChange={setEmit} />
            </FieldRow>
            {num('Strength', 'strength')}
          </Group>
        </SectionBlock>
        <SectionBlock title="Timing" tint={TINT.timing}>
          <FieldRow label="Start">
            <TimecodeNext label="Start" value={start} onChange={setStart} inRow />
          </FieldRow>
          {num('Speed', 'speed')}
          <FieldRow label="Loop">
            <SwitchNext label="Loop" value={loop} onChange={setLoop} inRow />
          </FieldRow>
          <FieldRow label="Status">
            <ChipRowNext items={chips} aria-label="Status" moreLabel="More status" />
          </FieldRow>
        </SectionBlock>
        <SectionBlock
          title="Post"
          tint={TINT.post}
          enable={{ value: post, onChange: setPost }}
          count={(bloom ? 1 : 0) + 1}
        >
          <Group title="Bloom" enable={{ value: bloom, onChange: setBloom }}>
            {num('Intensity', 'intensity')}
            {num('Threshold', 'threshold')}
          </Group>
          <Group title="Tone map">
            {num('Exposure', 'exposure')}
            {num('Gamma', 'gamma')}
          </Group>
        </SectionBlock>
        <SectionBlock title="Render" tint={TINT.render} defaultOpen={false}>
          {num('Samples', 'samples')}
          <FieldRow label="Shadows">
            <SwitchNext label="Shadows" value={shadows} onChange={setShadows} inRow />
          </FieldRow>
        </SectionBlock>
      </div>
    </div>
  );
}
