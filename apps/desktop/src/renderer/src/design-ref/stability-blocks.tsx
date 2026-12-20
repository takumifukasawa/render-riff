/**
 * Kit part blocks of the layout stability check (UI08). Each block puts the part next to static
 * siblings (a row, a stack) and varies one slot's text and the part's state; the siblings and the
 * part's own box must not move. The text-bearing slot of a content-sized part (Button, Chip, a tab)
 * is the LAST in its row and listed in `grows` (it may get wider, bounded by the frame); a slot
 * with a fixed or flex width (field label, Select, TextField, Notice message) is not.
 */
import {
  Button,
  Checkbox,
  Chip,
  FieldRow,
  IconButton,
  ListBox,
  ListRow,
  Notice,
  NumberField,
  Section,
  Select,
  Slider,
  Spinbutton,
  Tabs,
  TextField,
  TimelineModeToggle,
  TimelineUnitToggle,
  Toggle,
  TrackRow,
  TreePickerPanel,
} from '../kit';
import { AudioLabel } from '../timeline/audio-row';
import { PinnedRows } from '../timeline/pinned-rows';
import { TimelineDetailSection } from '../timeline/TimelineDetail';
import { TEXT_LONG, TEXT_SHORT, type StableBlock, type StableCtx } from './stable-layout';

const noop = () => {};
const row = (children: React.ReactNode) => <div className="rr-stable-row">{children}</div>;
const stack = (children: React.ReactNode) => <div className="rr-stable-stack">{children}</div>;
/** NumberField callbacks of a display-only block. */
const NUMBER_NOOP = {
  step: 0.001,
  precision: 3,
  onDragStart: noop,
  onDrag: noop,
  onDragEnd: noop,
  onDragCancel: noop,
  onSubmit: noop,
};
const st = (name: string) => ({ 'data-stable': name });

const stateProps = (c: StableCtx) => ({
  disabled: c.disabled || undefined,
  'aria-pressed': c.pressed ? ('true' as const) : undefined,
  'aria-busy': c.busy || undefined,
});

export const PART_BLOCKS: StableBlock[] = [
  {
    id: 'button',
    title: 'Button / IconButton',
    items: '[data-stable]',
    grows: '[data-stable="text"]',
    render: (c) =>
      row(
        <>
          <Button {...st('a')} {...stateProps(c)} variant={c.invalid ? 'danger' : 'default'}>
            Save
          </Button>
          <IconButton {...st('icon')} label="Add" {...stateProps(c)}>
            +
          </IconButton>
          <Button {...st('primary')} variant="primary" {...stateProps(c)}>
            OK
          </Button>
          <Button {...st('text')} truncate {...stateProps(c)}>
            {c.text}
          </Button>
        </>,
      ),
  },
  {
    id: 'button-lg',
    title: 'Button sizes',
    items: '[data-stable]',
    grows: '[data-stable="text"]',
    states: ['hover', 'focus-visible', 'pressed', 'disabled'],
    render: (c) =>
      row(
        <>
          <Button {...st('sm')} size="sm" {...stateProps(c)}>
            Small
          </Button>
          <Button {...st('lg')} size="lg" {...stateProps(c)}>
            Large
          </Button>
          <Button {...st('ghost')} variant="ghost" {...stateProps(c)}>
            Ghost
          </Button>
          <Button {...st('text')} size="lg" truncate {...stateProps(c)}>
            {c.text}
          </Button>
        </>,
      ),
  },
  {
    id: 'textfield',
    title: 'TextField',
    items: '.rr-field, .rr-field-label, .rr-text',
    render: (c) =>
      stack(
        <>
          <FieldRow label={c.text}>
            {({ controlId }) => (
              <TextField
                id={controlId}
                value={c.text}
                onChange={noop}
                invalid={c.invalid}
                disabled={c.disabled}
                aria-busy={c.busy || undefined}
              />
            )}
          </FieldRow>
          <FieldRow label="Static">
            {({ controlId }) => (
              <TextField id={controlId} value="static" onChange={noop} disabled={c.disabled} />
            )}
          </FieldRow>
        </>,
      ),
  },
  {
    id: 'textfield-numeric',
    title: 'TextField numeric',
    texts: ['0', '-12345.6789', '88888.8888', '1'],
    states: ['hover', 'focus-visible', 'disabled', 'error'],
    items: '.rr-field, .rr-text',
    render: (c) =>
      stack(
        <>
          <FieldRow label="Value">
            {({ controlId }) => (
              <TextField
                id={controlId}
                numeric
                value={c.text}
                onChange={noop}
                invalid={c.invalid}
                disabled={c.disabled}
              />
            )}
          </FieldRow>
          <FieldRow label="Other">
            {({ controlId }) => <TextField id={controlId} numeric value="0.00" onChange={noop} />}
          </FieldRow>
        </>,
      ),
  },
  {
    id: 'fieldrow-hint',
    title: 'FieldRow label and hint',
    texts: [
      TEXT_SHORT,
      TEXT_LONG,
      'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(4),
      'メインカメラ（長い名前）',
    ],
    states: [],
    items: '.rr-field, .rr-field-label, .rr-field-control, .rr-field-hint',
    render: (c) =>
      stack(
        <>
          <FieldRow label={c.text} hint={c.text}>
            {({ controlId }) => <TextField id={controlId} value="x" onChange={noop} />}
          </FieldRow>
          <FieldRow label="Below" hint="Static hint">
            {({ controlId }) => <TextField id={controlId} value="y" onChange={noop} />}
          </FieldRow>
        </>,
      ),
  },
  {
    id: 'select',
    title: 'Select',
    items: '.rr-field, .rr-select',
    render: (c) =>
      stack(
        <>
          <FieldRow label="Effect">
            {({ labelId }) => (
              <Select
                aria-labelledby={labelId}
                options={[
                  { value: 'a', label: c.text || 'None' },
                  { value: 'b', label: 'Other' },
                ]}
                value={c.text ? 'a' : null}
                placeholder={c.busy ? 'Loading…' : 'Choose...'}
                disabled={c.disabled || c.busy}
                onChange={noop}
              />
            )}
          </FieldRow>
          <FieldRow label="Static">
            {({ labelId }) => (
              <Select
                aria-labelledby={labelId}
                options={[{ value: 'a', label: 'Option' }]}
                value="a"
                onChange={noop}
              />
            )}
          </FieldRow>
        </>,
      ),
  },
  {
    id: 'checkbox',
    title: 'Checkbox / Toggle',
    states: ['hover', 'focus-visible', 'pressed', 'disabled'],
    items: '.rr-check',
    grows: '.rr-check:first-child',
    render: (c) =>
      stack(
        <>
          <Checkbox checked={c.pressed} disabled={c.disabled} onChange={noop}>
            {c.text}
          </Checkbox>
          <Toggle checked={c.pressed} disabled={c.disabled} onChange={noop}>
            {c.text}
          </Toggle>
          <Checkbox checked={false} onChange={noop}>
            Static
          </Checkbox>
        </>,
      ),
  },
  {
    id: 'slider',
    title: 'Slider',
    texts: [TEXT_SHORT, TEXT_LONG],
    states: ['hover', 'focus-visible', 'disabled'],
    items: '.rr-field, .rr-slider',
    render: (c) =>
      stack(
        <>
          <FieldRow label={c.text}>
            {() => (
              <Slider
                label="Gain"
                min={0}
                max={100000}
                step={1}
                value={c.text === TEXT_LONG ? 88888 : 5}
                disabled={c.disabled}
                onChange={noop}
              />
            )}
          </FieldRow>
          <FieldRow label="Static">
            {() => <Slider label="Other" min={0} max={1} step={0.05} value={0.5} onChange={noop} />}
          </FieldRow>
        </>,
      ),
  },
  {
    id: 'tabs',
    title: 'Tabs',
    states: ['hover', 'focus-visible', 'disabled'],
    items: '.rr-tabs, .rr-tab',
    grows: '.rr-tab:last-child',
    render: (c) => (
      <Tabs
        aria-label="Stable tabs"
        value="a"
        onChange={noop}
        tabs={[
          { id: 'a', label: 'Alpha' },
          { id: 'b', label: 'Beta', disabled: c.disabled },
          { id: 'c', label: c.text || '-' },
        ]}
      />
    ),
  },
  {
    id: 'tabs-strip',
    title: 'Tabs strip with More',
    texts: [TEXT_SHORT, '', TEXT_LONG, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(4)],
    states: ['hover', 'focus-visible', 'error'],
    // the strip's box never moves; WHICH tabs fit (and so whether the More button shows) is a
    // function of the room, not of a state, and may change with a label
    items: '.rr-tabs-wrap, .rr-tabs-strip',
    render: (c) => (
      <div style={{ width: '22rem' }}>
        <Tabs
          aria-label="Stable strip"
          variant="strip"
          overflow
          slot="stable-strip"
          moreLabel="More tabs"
          value="a"
          onChange={noop}
          tabs={[
            { id: 'a', label: 'Alpha' },
            {
              id: 'b',
              label: c.text || '-',
              marks: c.invalid ? (
                <span aria-hidden="true" className="rr-tab-mark-error">
                  !
                </span>
              ) : undefined,
            },
            { id: 'c', label: 'Gamma' },
            { id: 'd', label: 'Delta' },
            { id: 'e', label: 'Epsilon' },
            { id: 'f', label: 'Zeta' },
          ]}
        />
      </div>
    ),
  },
  {
    id: 'treepicker',
    title: 'TreePicker',
    states: ['hover', 'disabled'],
    items: '.rr-tpick, .rr-tpick-list, .rr-tpick-row, .rr-tpick-reason',
    force: '.rr-tpick-row',
    render: (c) => (
      <TreePickerPanel
        nodes={[
          {
            id: 'g',
            label: 'Group',
            children: [
              { id: 'a', label: c.text, disabled: c.disabled, reason: 'Already has a track' },
              { id: 'b', label: 'Static row' },
            ],
          },
        ]}
        aria-label="Stable picker"
        initial={{ expanded: ['g'] }}
        autoFocus={false}
        onPick={noop}
        onClose={noop}
      />
    ),
  },
  {
    id: 'listrow',
    title: 'ListRow / ListBox',
    states: ['hover', 'focus-visible', 'selected', 'disabled'],
    items: '.rr-lrow',
    render: (c) => (
      <div style={{ width: '16rem' }}>
        <ListBox aria-label="Stable rows">
          <ListRow
            variant="row"
            role="option"
            tabIndex={0}
            selected={c.state === 'selected'}
            current={c.pressed}
            inert={c.disabled}
            className="rr-list-item"
          >
            <span className="rr-truncate" style={{ flex: '1 1 0' }}>
              {c.text}
            </span>
          </ListRow>
          <ListRow variant="row" role="option" className="rr-list-item">
            <span className="rr-truncate">Static row</span>
          </ListRow>
          <ListRow as="button" variant="status" tone={c.invalid ? 'error' : 'none'}>
            <span className="rr-truncate">{c.text}</span>
          </ListRow>
        </ListBox>
      </div>
    ),
  },
  {
    id: 'timeline-mode',
    title: 'TimelineModeToggle (Dope | Curves)',
    texts: [TEXT_SHORT],
    states: ['hover', 'focus-visible', 'pressed', 'disabled'],
    items: '.rr-tl-mode .rr-btn, [data-stable]',
    force: '.rr-tl-mode .rr-btn',
    render: (c) =>
      row(
        <>
          <TimelineModeToggle
            mode={c.pressed ? 'curves' : 'dope'}
            onMode={noop}
            disabled={c.disabled}
          />
          <Button {...st('after')}>{c.text}</Button>
        </>,
      ),
  },
  // CA0 (decision 0037): the slots F2 slice C fills keep their boxes
  {
    id: 'timeline-unit',
    title: 'TimelineUnitToggle (Frames | Beats)',
    texts: [TEXT_SHORT],
    states: ['hover', 'focus-visible', 'pressed', 'disabled'],
    items: '.rr-tl-mode .rr-btn, [data-stable]',
    force: '.rr-tl-mode .rr-btn',
    render: (c) =>
      row(
        <>
          <TimelineUnitToggle
            unit={c.pressed ? 'beats' : 'frames'}
            onUnit={noop}
            disabled={c.disabled}
            disabledTip="Set a tempo to use beats"
          />
          <Button {...st('after')}>{c.text}</Button>
        </>,
      ),
  },
  // CA6 (decision 0037 §4.1): the Tempo button sits in a fixed-width slot, whatever it says
  {
    id: 'timeline-tempo',
    title: 'Timeline Tempo button (fixed-width slot)',
    texts: [TEXT_SHORT, TEXT_LONG],
    states: ['hover', 'focus-visible', 'pressed', 'disabled'],
    items: '.rr-tl-tempo, .rr-tl-tempo .rr-btn, [data-stable]',
    force: '.rr-tl-tempo .rr-btn',
    render: (c) =>
      row(
        <>
          <span className="rr-tl-tempo">
            <Button size="sm" {...stateProps(c)}>
              {c.text}
            </Button>
          </span>
          <Button {...st('after')}>{TEXT_SHORT}</Button>
        </>,
      ),
  },
  {
    // FX3: the name slot has a fixed width, so the fields after it never move with the name
    id: 'timeline-detail-section',
    title: 'Timeline detail section (name slot, then fields)',
    states: [],
    items: '.rr-tl-detail-name, [data-stable]',
    render: (c) =>
      row(
        <TimelineDetailSection kind="audio" name={c.text}>
          <Button {...st('field')}>Field</Button>
        </TimelineDetailSection>,
      ),
  },
  {
    id: 'timeline-pinned-row',
    title: 'Timeline pinned row (fixed height, 3 track rows)',
    states: [],
    items: '.rr-tl-pinned-row, [data-stable]',
    render: (c) =>
      stack(
        <>
          <div className="rr-tl-list">
            <PinnedRows
              side="label"
              rows={[
                {
                  id: 'audio',
                  rows: 3,
                  label: <span className="rr-truncate">{c.text}</span>,
                  lane: null,
                },
              ]}
            />
          </div>
          <Button {...st('below')}>Below</Button>
        </>,
      ),
  },
  {
    id: 'timeline-audio-label',
    title: 'Timeline Audio row label (fixed height, 3 track rows)',
    states: ['hover', 'focus-visible', 'selected', 'disabled'],
    items: '.rr-tl-pinned-row, .rr-tl-audio-label, [data-stable]',
    render: (c) =>
      stack(
        <>
          <div className="rr-tl-list">
            <PinnedRows
              side="label"
              rows={[
                {
                  id: 'audio',
                  rows: 3,
                  label: (
                    <AudioLabel
                      name={c.text}
                      status={{
                        tone: c.invalid ? 'error' : 'info',
                        text: c.text,
                        tip: c.text,
                      }}
                      muted={c.pressed}
                      canMute={!c.disabled}
                      selected={c.state === 'selected'}
                      onSelect={noop}
                      onMute={noop}
                      onMenu={noop}
                    />
                  ),
                  lane: null,
                },
              ]}
            />
          </div>
          <Button {...st('below')}>Below</Button>
        </>,
      ),
  },
  {
    id: 'trackrow',
    title: 'TrackRow (Timeline track list)',
    states: ['hover', 'focus-visible', 'selected'],
    items: '.rr-lrow.rr-track-row',
    render: (c) => (
      <div
        role="tree"
        aria-label="Stable tracks"
        style={{
          position: 'relative',
          width: '16rem',
          height: 'calc(2 * var(--vj-size-timeline-row))',
        }}
      >
        <TrackRow
          label={c.text}
          depth={1}
          kind="property"
          expandable
          selected={c.state === 'selected'}
          problem={c.invalid ? 'No entity' : null}
          index={0}
        />
        <TrackRow label="Static row" depth={0} kind="binding" index={1} />
      </div>
    ),
  },
  {
    id: 'spinbutton',
    title: 'Spinbutton (scrub number)',
    texts: ['0.000', '-12345.678', '88888.888', '1'],
    states: ['hover', 'focus-visible', 'disabled'],
    items: '.rr-field, .rr-number',
    render: (c) =>
      stack(
        <>
          <FieldRow label="Scale">
            {() => (
              <Spinbutton aria-label="Scale" value={0} disabled={c.disabled}>
                {c.text}
              </Spinbutton>
            )}
          </FieldRow>
          <FieldRow label="Other">
            {() => (
              <Spinbutton aria-label="Other" value={0}>
                0.000
              </Spinbutton>
            )}
          </FieldRow>
        </>,
      ),
  },
  {
    id: 'numberfield',
    title: 'NumberField (drag / type)',
    texts: ['0', '-12345.678', '88888.888', '1'],
    states: ['hover', 'focus-visible', 'disabled'],
    items: '.rr-field, .rr-number',
    render: (c) =>
      stack(
        <>
          <FieldRow label="Ease in">
            {() => (
              <NumberField
                {...NUMBER_NOOP}
                label="Ease in"
                testId="stable-numberfield"
                value={Number(c.text) || 0}
                disabled={c.disabled}
              />
            )}
          </FieldRow>
          <FieldRow label="Other">
            {() => (
              <NumberField
                {...NUMBER_NOOP}
                label="Other"
                testId="stable-numberfield-other"
                value={0}
              />
            )}
          </FieldRow>
        </>,
      ),
  },
  {
    id: 'button-variants',
    title: 'Button link / caption / card',
    states: ['hover', 'focus-visible', 'pressed', 'disabled'],
    items: '[data-stable]',
    grows: '[data-stable="text"]',
    render: (c) =>
      row(
        <>
          <IconButton
            {...st('caption')}
            label="Close"
            variant="caption"
            disabled={c.disabled || undefined}
          >
            x
          </IconButton>
          <Button {...st('card')} variant="card" {...stateProps(c)}>
            <span className="rr-truncate">Fader</span>
          </Button>
          <Button {...st('text')} variant="link" truncate {...stateProps(c)}>
            {c.text}
          </Button>
        </>,
      ),
  },
  {
    id: 'section',
    title: 'Section',
    states: ['hover', 'focus-visible'],
    items: '.rr-section, .rr-section-head, .rr-section-body',
    render: (c) =>
      stack(
        <>
          <Section title={c.text || '-'}>
            <p style={{ margin: 0 }}>Body</p>
          </Section>
          <Section title="Static">
            <p style={{ margin: 0 }}>Body</p>
          </Section>
        </>,
      ),
  },
  {
    id: 'chip',
    title: 'Chip',
    states: ['hover', 'focus-visible', 'error'],
    items: '.rr-chip',
    grows: '.rr-chip:last-child',
    render: (c) =>
      row(
        <>
          <Chip wide onClick={noop} tone={c.invalid ? 'error' : 'idle'}>
            {c.text}
          </Chip>
          <Chip tone="ok">ok</Chip>
          <Chip truncate>{c.text}</Chip>
        </>,
      ),
  },
  {
    id: 'notice',
    title: 'Notice strip',
    states: ['hover', 'focus-visible', 'error'],
    items: '.rr-notice, .rr-notice-text, .rr-notice .rr-btn',
    render: (c) => (
      <Notice
        tone={c.invalid ? 'error' : 'ask'}
        label="Confirm"
        message={c.text}
        actions={[
          { label: 'Open', onClick: noop },
          { label: 'Cancel', onClick: noop },
        ]}
      />
    ),
  },
];
