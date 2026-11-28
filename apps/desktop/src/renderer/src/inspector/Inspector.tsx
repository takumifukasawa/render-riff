/**
 * The Inspector panel (U03, decision 0013): one searchable list of collapsible sections, the
 * selection's sections first (none before 4b), then the global ones (inspector-model.ts). Rows
 * generated from param declarations render as `ParamRow`; the other rows by key (CUSTOM_ROWS).
 * Open / closed sections are remembered (inspector-state.ts). While a search is typed the matching
 * sections are shown open (the remembered state is not changed, the headers do not toggle). In a wide dock (the Show strip)
 * the sections flow into columns.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useEngineEvent } from '../host/engine-client';
import { useSelection } from '../selection/selection';
import { PanicControl } from '../ui/FailureControl';
import { MIDI_SLOTS } from '../midi/mapping';
import { LutFileControl } from '../ui/LutFileControl';
import {
  MonitorWindowsControl,
  ScenePostControl,
  SceneRateControl,
  SceneScaleControl,
} from '../ui/MonitorControl';
import {
  PlacementDisplayControl,
  PlacementFullscreenControl,
  PlacementOnTopControl,
} from '../ui/OutputPlacementControl';
import { RenderResolutionControl } from '../ui/RenderResolutionControl';
import { FIELD_CLASS, Row } from './controls';
import { filterSections, inspectorSections, type SectionSpec } from './inspector-model';
import { getInspectorStore, isSectionOpen, useInspectorState } from './inspector-state';
import { LookLayoutControl, LookPresetControl, type LookProps } from './LookRows';
import { MidiBindableList, MidiDeviceControl, MidiResetControl, MidiSlotControl } from './MidiRows';
import { ParamRow } from './ParamRow';

export type InspectorProps = { look: LookProps };

type Ctx = InspectorProps;

/** Non-param rows by key (inspector-model.ts names them; a missing key is a test failure). */
export const CUSTOM_ROWS: Readonly<Record<string, (ctx: Ctx) => ReactNode>> = {
  'grade-lut-file': () => <LutFileControl />,
  'render-resolution': () => <RenderResolutionControl />,
  'monitor-windows': () => <MonitorWindowsControl />,
  'scene-post': () => <ScenePostControl />,
  'scene-scale': () => <SceneScaleControl />,
  'scene-rate': () => <SceneRateControl />,
  'output-display': () => <PlacementDisplayControl />,
  'output-on-top': () => <PlacementOnTopControl />,
  'output-fullscreen': () => <PlacementFullscreenControl />,
  'output-panic': () => <PanicControl />,
  'midi-device': () => <MidiDeviceControl />,
  ...Object.fromEntries(
    Array.from({ length: MIDI_SLOTS }, (_, i) => [
      `midi-slot-${i}`,
      () => <MidiSlotControl slot={i} />,
    ]),
  ),
  'midi-reset': () => <MidiResetControl />,
  'midi-bindable': () => <MidiBindableList />,
  'look-preset': (c) => <LookPresetControl {...c.look} />,
  'look-layout': (c) => <LookLayoutControl {...c.look} />,
};

function Section(p: {
  section: SectionSpec;
  open: boolean;
  onToggle: () => void;
  post: Readonly<Record<string, unknown>> | undefined;
  ctx: Ctx;
}) {
  const s = p.section;
  const head =
    'flex h-8 w-full items-center gap-1.5 px-2 text-left text-xs font-semibold text-vj-panel-fg';
  if (s.reserved)
    return (
      <section
        className="border-vj-panel-border break-inside-avoid border-b"
        data-testid={`inspector-section-${s.id}`}
        data-reserved="true"
      >
        <button
          type="button"
          disabled
          aria-disabled="true"
          className={`${head} cursor-not-allowed opacity-80`}
          title="Reserved: filled by a later stage"
        >
          <span aria-hidden className="text-vj-panel-fg-muted w-3">
            ·
          </span>
          {s.reserved}
        </button>
      </section>
    );
  return (
    <section
      className="border-vj-panel-border break-inside-avoid border-b"
      data-testid={`inspector-section-${s.id}`}
      data-open={p.open}
    >
      <button
        type="button"
        className={`${head} hover:bg-vj-panel-header`}
        aria-expanded={p.open}
        data-testid={`inspector-toggle-${s.id}`}
        onClick={p.onToggle}
      >
        <span aria-hidden className="text-vj-panel-fg-muted w-3">
          {p.open ? '▾' : '▸'}
        </span>
        {s.title}
      </button>
      {p.open && (
        <div className="pb-1">
          {s.rows.map((r) =>
            r.kind === 'param' ? (
              <ParamRow key={r.key} row={r} value={p.post?.[r.id]} />
            ) : (
              <Row key={r.key} label={r.label} rowKey={r.key}>
                {CUSTOM_ROWS[r.key]?.(p.ctx) ?? null}
              </Row>
            ),
          )}
        </div>
      )}
    </section>
  );
}

export function Inspector({ look }: InspectorProps) {
  const selection = useSelection();
  const sections = useMemo(() => inspectorSections(selection), [selection]);
  const [query, setQuery] = useState('');
  const shown = useMemo(() => filterSections(sections, query), [sections, query]);
  const state = useInspectorState();
  const store = getInspectorStore();
  const post = useEngineEvent('hud.tick')?.engine.post;
  const searching = query.trim() !== '';
  const ctx: Ctx = { look };
  return (
    <div className="bg-vj-panel text-vj-panel-fg min-h-full text-xs" data-slot="inspector">
      <div className="bg-vj-panel border-vj-panel-border sticky top-0 z-10 border-b p-1.5">
        <input
          type="search"
          className={`${FIELD_CLASS} w-full`}
          placeholder="Search"
          aria-label="Search the inspector"
          data-testid="inspector-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('');
          }}
        />
      </div>
      {shown.length === 0 ? (
        <div className="text-vj-panel-fg-muted p-2" data-testid="inspector-empty">
          Nothing matches “{query.trim()}”
        </div>
      ) : (
        <div className="columns-[20rem] gap-0">
          {shown.map((s) => (
            <Section
              key={s.id}
              section={s}
              open={searching || isSectionOpen(state, s.id)}
              onToggle={() => {
                // while searching every match is shown open: the remembered state stays
                if (!searching) store.setOpen(s.id, !isSectionOpen(state, s.id));
              }}
              post={post}
              ctx={ctx}
            />
          ))}
        </div>
      )}
    </div>
  );
}
