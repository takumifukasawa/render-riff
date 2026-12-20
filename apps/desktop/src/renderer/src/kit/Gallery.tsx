/**
 * Kit parts (UI01, dev only): every kit part with its behaviour on one section of the design
 * reference page (design-ref/DesignRef.tsx), for a look with `RENDER_RIFF_KIT_GALLERY=1 npm run
 * dev` and for the e2e. Each card is a screenshot block (`gallery-card-<slug>`). Not part of any
 * production menu: reachable only through gallery-flag.ts.
 */
import { useState, type ReactNode } from 'react';
import {
  Button,
  Checkbox,
  Chip,
  Combobox,
  Dialog,
  DropdownMenu,
  FieldRow,
  IconButton,
  ListBox,
  ListRow,
  Menu,
  Notice,
  NumberField,
  VectorField,
  ColorField,
  ScrollArea,
  Section,
  Select,
  Slider,
  Tabs,
  TextField,
  Toggle,
  TimelineCanvas,
  TimelineModeToggle,
  TimelinePlayhead,
  curveColor,
  drawEndLine,
  Tooltip,
  TrackRow,
  type TimelineTokens,
} from './index';
import { GalleryVariants } from './GalleryVariants';
import { GalleryTreePicker } from './GalleryTreePicker';

/** CA7: the Combobox card's suggestions (event names with the declaring components). */
const EVENT_OPTIONS = [
  { value: 'hit', detail: 'Spin' },
  { value: 'drop', detail: 'Spin, Flash' },
  { value: 'blink', detail: 'Flash' },
];
const OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'bloom', label: 'Bloom' },
  { value: 'blur', label: 'Blur' },
  { value: 'grain', label: 'Film grain (disabled)', disabled: true },
  { value: 'vignette', label: 'Vignette' },
];
const MENU = [
  { id: 'rename', label: 'Rename', shortcut: 'F2' },
  { id: 'duplicate', label: 'Duplicate' },
  { id: 'delete', label: 'Delete (disabled)', enabled: false },
  { id: 'reveal', label: 'Reveal' },
];
const noop = () => {};

/** The Curves canvas in small: grid + zero line, the four channel hues, an ease shade, the shared end line. */
function galleryCurves(ctx: CanvasRenderingContext2D, w: number, h: number, t: TimelineTokens) {
  ctx.fillStyle = t.laneBg;
  ctx.fillRect(0, 0, w, h);
  const c = t.curves!;
  ctx.fillStyle = c.easeShade;
  ctx.fillRect(w * 0.1, 0, w * 0.2, h);
  ctx.fillStyle = c.grid;
  for (let i = 1; i < 4; i++) ctx.fillRect(0, Math.round((h * i) / 4), w, t.lineW);
  ctx.fillStyle = c.zero;
  ctx.fillRect(0, Math.round(h / 2), w, t.lineW);
  ctx.lineWidth = t.lineW;
  (['x', 'y', 'z', 'w', 0, 1, 2, 3, 4, 5, 6, 7] as const).forEach((k, i) => {
    ctx.strokeStyle = curveColor(c, k);
    ctx.beginPath();
    for (let x = 0; x <= w; x += 2) {
      const y =
        h / 2 + Math.sin((x / w) * Math.PI * 2 + i * 0.5) * (h / 2 - 4) * (0.35 + (i % 4) * 0.2);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  });
  drawEndLine(ctx, t, w * 0.85, w, h);
}

/** A tiny lane for the Timeline card: one clip with ease ramps and three keys, tokens only. */
function galleryLane(ctx: CanvasRenderingContext2D, w: number, h: number, t: TimelineTokens) {
  ctx.fillStyle = t.laneBg;
  ctx.fillRect(0, 0, w, h);
  const x0 = w * 0.1;
  const x1 = w * 0.9;
  const top = t.clipInset;
  const bh = t.rowH - 2 * t.clipInset;
  ctx.fillStyle = t.clipFill;
  ctx.fillRect(x0, top, x1 - x0, bh);
  ctx.strokeStyle = t.clipEdge;
  ctx.lineWidth = t.lineW;
  ctx.strokeRect(x0, top, x1 - x0, bh);
  ctx.strokeStyle = t.ease;
  ctx.beginPath();
  ctx.moveTo(x0, top + bh);
  ctx.lineTo(x0 + w * 0.15, top);
  ctx.moveTo(x1 - w * 0.15, top);
  ctx.lineTo(x1, top + bh);
  ctx.stroke();
  for (const f of [0.2, 0.5, 0.8]) {
    const x = w * f;
    const y = t.rowH / 2;
    ctx.beginPath();
    ctx.moveTo(x, y - t.keyR);
    ctx.lineTo(x + t.keyR, y);
    ctx.lineTo(x, y + t.keyR);
    ctx.lineTo(x - t.keyR, y);
    ctx.closePath();
    ctx.fillStyle = t.key;
    ctx.fill();
    ctx.strokeStyle = t.keyEdge;
    ctx.stroke();
  }
}

const slug = (title: string) =>
  title
    .toLowerCase()
    .replace(/\(.*\)/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

const VECTORS = [
  { testId: 'gallery-vec2', label: 'Vector2', axes: ['x', 'y'], value: [1, 2] },
  { testId: 'gallery-vec3', label: 'Vector3', axes: ['x', 'y', 'z'], value: [1, 2, 3] },
  { testId: 'gallery-vec4', label: 'Vector4', axes: ['x', 'y', 'z', 'w'], value: [1, 2, 3, 4] },
  {
    testId: 'gallery-scale-locked',
    label: 'Scale (lock on)',
    axes: ['x', 'y', 'z'],
    value: [1, 1, 1],
    lock: true,
  },
  {
    testId: 'gallery-scale-free',
    label: 'Scale (lock off)',
    axes: ['x', 'y', 'z'],
    value: [1, 1, 1],
    lock: false,
  },
  {
    testId: 'gallery-vec3-disabled',
    label: 'Vector3 (disabled)',
    axes: ['x', 'y', 'z'],
    value: [1, 2, 3],
    disabled: true,
  },
] as {
  testId: string;
  label: string;
  axes: string[];
  value: number[];
  lock?: boolean;
  disabled?: boolean;
}[];

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      className="rr-gallery-card"
      aria-label={title}
      data-testid={`gallery-card-${slug(title)}`}
    >
      <h2>{title}</h2>
      <div className="rr-gallery-body">{children}</div>
    </section>
  );
}
const Row = ({ children }: { children: ReactNode }) => (
  <div className="rr-gallery-row">{children}</div>
);

export function PartsGallery() {
  const [effect, setEffect] = useState('bloom');
  const [eventName, setEventName] = useState('hit');
  const [checked, setChecked] = useState(true);
  const [mixed, setMixed] = useState(true);
  const [on, setOn] = useState(false);
  const [gain, setGain] = useState(0.5);
  const [tab, setTab] = useState('a');
  const [text, setText] = useState('Hello');
  const [ran, setRan] = useState('');
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);
  const [notice, setNotice] = useState<'ask' | 'error' | null>('ask');
  const [dialog, setDialog] = useState(false);
  return (
    <>
      <div className="rr-gallery-grid">
        <Card title="Button">
          <Row>
            <Button>Default</Button>
            <Button variant="primary">Primary</Button>
            <Button variant="danger">Danger</Button>
            <Button variant="ghost">Ghost</Button>
            <Button disabled>Disabled</Button>
            <Button aria-pressed="true">Pressed</Button>
            <Button variant="link">Link</Button>
            <Button variant="ok">Ok</Button>
            <Button variant="warn">Warn</Button>
          </Row>
          <Row>
            <IconButton label="Refresh" data-testid="gallery-icon-button">
              <span aria-hidden="true">{'↻'}</span>
            </IconButton>
            <IconButton label="Add" variant="ghost">
              <span aria-hidden="true">+</span>
            </IconButton>
          </Row>
        </Card>
        <Card title="Tooltip">
          <Row>
            <Tooltip text="Reloads the project tree">
              <Button data-testid="gallery-tooltip-target">Hover or focus me</Button>
            </Tooltip>
          </Row>
        </Card>
        <Card title="TextField">
          <FieldRow label="Name">
            {({ controlId }) => (
              <TextField id={controlId} value={text} onChange={(e) => setText(e.target.value)} />
            )}
          </FieldRow>
          <FieldRow label="Invalid">
            {({ controlId }) => <TextField id={controlId} defaultValue="bad value" invalid />}
          </FieldRow>
          <FieldRow label="Disabled">
            {({ controlId }) => <TextField id={controlId} defaultValue="locked" disabled />}
          </FieldRow>
        </Card>
        <Card title="Select">
          <FieldRow label="Effect">
            {({ labelId }) => (
              <Select
                aria-labelledby={labelId}
                options={OPTIONS}
                value={effect}
                onChange={setEffect}
                testId="gallery-select"
              />
            )}
          </FieldRow>
          <FieldRow label="Empty">
            {({ labelId }) => (
              <Select
                aria-labelledby={labelId}
                options={OPTIONS}
                value={null}
                placeholder="Choose..."
                onChange={() => {}}
              />
            )}
          </FieldRow>
          <FieldRow label="Disabled">
            {({ labelId }) => (
              <Select
                aria-labelledby={labelId}
                options={OPTIONS}
                value="blur"
                disabled
                onChange={() => {}}
              />
            )}
          </FieldRow>
          <div data-testid="gallery-select-value">{effect}</div>
        </Card>
        <Card title="Combobox">
          <FieldRow label="Event">
            {() => (
              <Combobox
                aria-label="Event"
                options={EVENT_OPTIONS}
                value={eventName}
                onCommit={setEventName}
                testId="gallery-combobox"
              />
            )}
          </FieldRow>
          <FieldRow label="Unknown">
            {() => (
              <Combobox
                aria-label="Unknown event"
                options={EVENT_OPTIONS}
                value="typo"
                tone="warn"
                onCommit={() => {}}
              />
            )}
          </FieldRow>
        </Card>
        <Card title="Checkbox / Toggle">
          <Checkbox checked={checked} onChange={setChecked} data-testid="gallery-checkbox">
            Show grid
          </Checkbox>
          <Checkbox checked={false} mixed={mixed} onChange={() => setMixed(false)}>
            Some children
          </Checkbox>
          <Checkbox checked disabled onChange={() => {}}>
            Disabled
          </Checkbox>
          <Toggle checked={on} onChange={setOn} data-testid="gallery-toggle">
            Blackout
          </Toggle>
        </Card>
        <Card title="Slider">
          <FieldRow label="Gain">
            {() => (
              <Slider
                label="Gain"
                min={0}
                max={1}
                step={0.05}
                value={gain}
                onChange={setGain}
                testId="gallery-slider"
              />
            )}
          </FieldRow>
          <FieldRow label="Disabled">
            {() => (
              <Slider
                label="Locked"
                min={0}
                max={10}
                step={1}
                value={4}
                disabled
                onChange={() => {}}
              />
            )}
          </FieldRow>
        </Card>
        <Card title="Menu">
          <Row>
            <DropdownMenu
              items={MENU}
              menuLabel="Actions"
              menuTestId="gallery-menu"
              data-testid="gallery-menu-button"
              onRun={setRan}
            >
              Actions
            </DropdownMenu>
            <div
              tabIndex={0}
              role="button"
              aria-label="Context menu area"
              data-testid="gallery-context-area"
              className="rr-btn"
              onContextMenu={(e) => {
                e.preventDefault();
                setCtx({ x: e.clientX, y: e.clientY });
              }}
            >
              Right-click me
            </div>
          </Row>
          <div data-testid="gallery-menu-ran">{ran}</div>
          {ctx && (
            <Menu
              items={MENU}
              x={ctx.x}
              y={ctx.y}
              aria-label="Context actions"
              testId="gallery-context-menu"
              onRun={(id) => {
                setCtx(null);
                setRan(id);
              }}
              onClose={() => setCtx(null)}
            />
          )}
        </Card>
        <Card title="Tabs">
          <Tabs
            aria-label="Gallery tabs"
            tabs={[
              { id: 'a', label: 'Alpha' },
              { id: 'b', label: 'Beta' },
              { id: 'c', label: 'Gamma (disabled)', disabled: true },
              { id: 'd', label: 'Delta' },
            ]}
            value={tab}
            onChange={setTab}
            renderPanel={(id) => <p>Panel {id}</p>}
          />
        </Card>
        <Card title="Section / FieldRow">
          <Section title="Open section">
            <FieldRow label="Position X" hint="Metres">
              {({ controlId }) => <TextField id={controlId} numeric defaultValue="0.00" />}
            </FieldRow>
          </Section>
          <Section title="Closed section" defaultOpen={false}>
            <p>Hidden until opened.</p>
          </Section>
        </Card>
        <Card title="Chip / status note / readouts (UI02)">
          <Row>
            <Chip>idle</Chip>
            <Chip tone="ok">ok</Chip>
            <Chip tone="warn">warn</Chip>
            <Chip tone="error">error</Chip>
            <Chip tone="ok" onClick={() => {}} tip="A chip that is a button">
              button
            </Chip>
          </Row>
          <p className="rr-note">Warn note: a status line under a field.</p>
          <p className="rr-note" data-tone="error">
            Error note: the value was not applied.
          </p>
          <Row>
            <span className="rr-readout">Readout</span>
            <span className="rr-readout rr-readout-muted">muted</span>
            <span className="rr-meter">
              <span className="rr-meter-fill" style={{ width: '60%' }} />
            </span>
            <span className="rr-swatch" style={{ background: 'rgb(200 80 40)' }} />
          </Row>
        </Card>
        <Card title="Notice / Confirm strip">
          <Row>
            <Button onClick={() => setNotice('ask')}>Ask</Button>
            <Button onClick={() => setNotice('error')}>Error</Button>
          </Row>
          {notice && (
            <Notice
              tone={notice}
              label={notice === 'ask' ? 'Confirm' : 'Scene'}
              slot="gallery-notice"
              message={
                notice === 'ask'
                  ? 'Open another scene? Unsaved edits are kept in memory only.'
                  : 'Could not open scenes/missing.scene.json.'
              }
              onEscape={() => setNotice(null)}
              actions={
                notice === 'ask'
                  ? [
                      { label: 'Open', onClick: () => setNotice(null) },
                      { label: 'Cancel', onClick: () => setNotice(null) },
                    ]
                  : [{ label: 'Dismiss', onClick: () => setNotice(null) }]
              }
            />
          )}
        </Card>
        <Card title="Dialog (modal; Escape closes, Tab stays inside)">
          <Row>
            <Button data-testid="gallery-dialog-open" onClick={() => setDialog(true)}>
              Open dialog
            </Button>
          </Row>
          {dialog && (
            <Dialog
              title="Dialog"
              testId="gallery-dialog"
              onClose={() => setDialog(false)}
              footer={
                <>
                  <Button onClick={() => setDialog(false)}>Cancel</Button>
                  <Button variant="primary" data-autofocus onClick={() => setDialog(false)}>
                    OK
                  </Button>
                </>
              }
            >
              <p>A designed modal window over the app.</p>
            </Dialog>
          )}
        </Card>
        <Card title="ScrollArea (designed scrollbar)">
          <ScrollArea style={{ height: '6rem' }} aria-label="Scrolling list" tabIndex={0}>
            {Array.from({ length: 30 }, (_, i) => (
              <div key={i}>Row {i + 1}</div>
            ))}
          </ScrollArea>
        </Card>
      </div>
      <div className="rr-gallery-grid">
        <Card title="TreePicker">
          <GalleryTreePicker />
        </Card>
      </div>
      <GalleryVariants />
      {/* UI10: its own grid, so the cards above keep their rows (and baselines) */}
      <div className="rr-gallery-grid">
        <Card title="ListRow / ListBox (UI10)">
          <ListBox aria-label="Gallery rows">
            <ListRow variant="row" role="option" className="rr-list-item">
              Plain row
            </ListRow>
            <ListRow variant="row" role="option" current className="rr-list-item">
              Current row (open)
            </ListRow>
            <ListRow variant="row" role="option" selected className="rr-list-item">
              Selected row
            </ListRow>
            <ListRow variant="row" role="option" inert className="rr-list-item">
              Greyed row
            </ListRow>
            <ListRow variant="row" role="option" className="rr-list-item" data-testid="gallery-row">
              <span className="rr-truncate">
                A very long row name that is cut off with an ellipsis instead of wrapping
              </span>
            </ListRow>
          </ListBox>
          <ListRow as="button" variant="status" data-testid="gallery-status-row">
            <span className="rr-truncate">0 errors Status line: open the Console</span>
          </ListRow>
        </Card>
        <Card title="NumberField (drag / type)">
          <div className="rr-gallery-row">
            <NumberField
              label="Ease in"
              testId="gallery-numberfield"
              value={12}
              step={1}
              precision={0}
              onDragStart={noop}
              onDrag={noop}
              onDragEnd={noop}
              onDragCancel={noop}
              onSubmit={noop}
            />
            <NumberField
              label="Value"
              testId="gallery-numberfield-locked"
              value={0.25}
              step={0.01}
              precision={3}
              disabled
              onDragStart={noop}
              onDrag={noop}
              onDragEnd={noop}
              onDragCancel={noop}
              onSubmit={noop}
            />
          </div>
        </Card>
        <Card title="Button link / caption / card">
          <Row>
            <Button variant="link">function.id.shader</Button>
            <IconButton label="Minimise" variant="caption">
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor">
                <path d="M1 5h8" />
              </svg>
            </IconButton>
            <IconButton label="Close" variant="caption" data-kind="close">
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor">
                <path d="M1 1l8 8M9 1l-8 8" />
              </svg>
            </IconButton>
          </Row>
          <Row>
            <Button variant="card">
              <span>1 Fader label</span>
              <span className="rr-fader-meter" />
            </Button>
          </Row>
        </Card>
        <Card title="Tabs strip with More (UI10)">
          <div style={{ width: '16rem' }}>
            <Tabs
              aria-label="Gallery strip"
              variant="strip"
              overflow
              slot="gallery-strip"
              moreLabel="More tabs"
              value="d"
              onChange={() => {}}
              tabs={[
                { id: 'a', label: 'Alpha' },
                { id: 'b', label: 'Beta', marks: <span aria-hidden="true">●</span> },
                { id: 'c', label: 'Gamma' },
                {
                  id: 'd',
                  label: 'Delta',
                  marks: (
                    <span aria-hidden="true" className="rr-tab-mark-error">
                      !
                    </span>
                  ),
                },
                { id: 'e', label: 'Epsilon' },
              ]}
            />
          </div>
        </Card>
        <Card title="Timeline parts (TB7a)">
          <div className="rr-gallery-timeline" role="tree" aria-label="Gallery tracks">
            <TrackRow label="Camera" depth={0} kind="binding" expandable expanded index={0} />
            <TrackRow label="Position" depth={1} kind="property" expandable index={1} />
            <TrackRow label="x" depth={2} kind="channel" selected index={2} />
            <TrackRow
              label="Ghost (unresolved)"
              depth={0}
              kind="activation"
              problem="No entity named Ghost"
              index={3}
            />
          </div>
          <div className="rr-gallery-timeline-lane">
            <TimelineCanvas draw={galleryLane} />
            <TimelinePlayhead />
          </div>
          <div className="rr-gallery-timeline-curves">
            <TimelineModeToggle mode="curves" onMode={noop} />
            <div className="rr-gallery-timeline-curve-canvas">
              <TimelineCanvas draw={galleryCurves} />
              <TimelinePlayhead />
            </div>
          </div>
        </Card>
        <Card title="VectorField (2-4 axes, ratio lock)">
          {VECTORS.map((v) => (
            <FieldRow key={v.testId} label={v.label}>
              {() => (
                <VectorField
                  value={v.value}
                  axes={v.axes}
                  step={0.01}
                  precision={2}
                  label={v.label}
                  testId={v.testId}
                  disabled={v.disabled}
                  lock={v.lock}
                  onLockChange={v.lock === undefined ? undefined : noop}
                  onDragStart={noop}
                  onDrag={noop}
                  onDragEnd={noop}
                  onDragCancel={noop}
                  onSubmit={noop}
                />
              )}
            </FieldRow>
          ))}
        </Card>
        <Card title="ColorField (swatch, hex, picker)">
          <FieldRow label="Colour">
            {() => (
              <ColorField
                label="Colour"
                testId="gallery-colorfield"
                value="#3b82f6"
                onChange={noop}
              />
            )}
          </FieldRow>
          <FieldRow label="Invalid">
            {() => (
              <ColorField
                label="Invalid colour"
                testId="gallery-colorfield-invalid"
                value="not-a-colour"
                onChange={noop}
              />
            )}
          </FieldRow>
          <FieldRow label="Disabled">
            {() => (
              <ColorField
                label="Locked colour"
                testId="gallery-colorfield-disabled"
                value="#3b82f6"
                disabled
                onChange={noop}
              />
            )}
          </FieldRow>
        </Card>
      </div>
    </>
  );
}
