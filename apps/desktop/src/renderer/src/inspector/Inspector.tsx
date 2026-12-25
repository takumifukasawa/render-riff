/**
 * The Inspector panel (U03, decision 0013): one searchable list of collapsible sections, the
 * selection's sections first (SC03: a scene entity's, entity-sections.ts + EntityRows.tsx), then
 * the global ones (inspector-model.ts). Rows
 * generated from param declarations render as `ParamRow`; the other rows by key (CUSTOM_ROWS).
 * Open / closed sections are remembered (inspector-state.ts). While a search is typed the matching
 * sections are shown open (the remembered state is not changed, the headers do not toggle). In a wide dock the sections flow
 * into columns.
 */
import { useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useEngineEvent } from '../host/engine-client';
import type { ScriptOverridesEvent, ScriptsStateEvent, ScriptValuesEvent } from '../host/protocol';
import { scriptFieldsOf, timelineFieldsOf } from '../scripts/script-overrides';
import { shownEntityOf } from '../scene-view/shown-doc';
import { MaterialInspector } from '../material-editor/MaterialInspector';
import { PostFileInspector } from '../post-editor/PostFileInspector';
import { selectedPostId } from '../selection/post-file-selection';
import { selectedMaterialId } from '../selection/material-selection';
import { useSelection, type Selection, type SelectionItem } from '../selection/selection';
import {
  echoedEntity,
  getAppRecorder,
  subscribeRecorder,
  type RecordEcho,
} from '../timeline/record-session';
import {
  getAppRecordEnv,
  getAppRecordState,
  recordActive,
  recordRefusalText,
  useRecordState,
} from '../timeline/record-state';
import { useRecordNotice } from '../timeline/record-notice';
import { useEditorScene, type EditorSceneView } from '../scene/use-editor-scene';
import { entitySectionSpecs } from './entity-sections';
import { EntityRow, getComponentSections, type EntityRowCtx } from './EntityRows';
import { appSceneRegistry } from '../scene/app-registry';
import { useMaterialsReport } from '../scene/editor-materials';
import { useMidiTargetsView } from '../midi/use-midi-targets';
import { MIDI_SLOTS } from '../midi/mapping';
import { PostVolumeShortcut } from './PostProcessRows';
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
  OutputWindowControl,
  StartStandaloneControl,
  AvOffsetControl,
} from '../ui/OutputPlacementControl';
import { RenderResolutionControl } from '../ui/RenderResolutionControl';
import { Section, TextField, Tooltip } from '../kit';
import { Note, Row } from './controls';
import {
  filterSections,
  inspectorEmptyText,
  inspectorSections,
  type SectionSpec,
  type SelectionSectionsOf,
} from './inspector-model';
import { getInspectorStore, isSectionOpen, useInspectorState } from './inspector-state';
import {
  LookFgControl,
  LookFontSizeControl,
  LookLayoutControl,
  LookLineBgAlphaControl,
  LookLineBgControl,
  LookLineHeightControl,
  LookOpacityControl,
  LookShadowControl,
  LookStartControl,
  type LookProps,
} from './LookRows';
import {
  MidiDeviceControl,
  MidiKeymapEditor,
  MidiKeymapToggle,
  MidiResetControl,
  MidiSlotControl,
} from './MidiRows';
import { ModulesList } from './ModulesRows';
import { ParamRow } from './ParamRow';

export type InspectorProps = {
  look: LookProps;
  /** The selection shown (default: the window's; the design reference page gives each screen its own). */
  selection?: Selection;
};

/** TBR3a: Record for the inspector: active, the entity it records (the first selected), echoes. */
type RecordView = { active: boolean; entity: string | null; echoes: readonly RecordEcho[] };

export type Ctx = { look: LookProps; scene: EditorSceneView | null; record?: RecordView };

const NO_ECHOES: readonly RecordEcho[] = [];

/** The entity behind a selected item (authored first, then the runtime layer; read-only). */
function entityOf(view: EditorSceneView | null, item: SelectionItem) {
  if (!view || item.kind !== 'entity') return null;
  const authored = view.scene.entities.find((e) => e.id === item.id);
  if (authored) return { entity: authored, readOnly: false };
  const runtime = view.runtime.entities.find((e) => e.id === item.id);
  return runtime ? { entity: runtime, readOnly: true } : null;
}

/** SC04: component type id -> the disabled module defining it (from `scripts.state`). */
function inactiveTypesOf(scripts: ScriptsStateEvent | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of scripts?.modules ?? [])
    if (m.state !== 'enabled') for (const c of m.components) out.set(c, m.name);
  return out;
}

/** SC03: a selected scene entity's sections (Entity, Transform, its components). */
function entitySectionsOf(
  view: EditorSceneView | null,
  overrides: ScriptOverridesEvent | null,
  scripts: ScriptsStateEvent | null,
): SelectionSectionsOf {
  return (item) => {
    const found = entityOf(view, item);
    // C401: with the scene, so a camera that breaks the real-image line-up shows its warnings
    // SA04: with the fields the scripts override ("Driven by script")
    return found && view
      ? entitySectionSpecs(found.entity, getComponentSections(), appSceneRegistry, view.scene, {
          scriptFields: scriptFieldsOf(overrides, found.entity.id),
          // TL11: "Driven by timeline" (Play and Edit Preview)
          timelineFields: found.readOnly ? [] : timelineFieldsOf(overrides, found.entity.id),
          // SB03: a script saved during Play ("changed: Restart to apply" on project components)
          scriptsChanged: view.store.play !== null && scripts?.changed === true,
          // SC04: components of a disabled plugin module show as inactive
          inactiveTypes: inactiveTypesOf(scripts),
        })
      : [];
  };
}

/**
 * SA04b (decision 0023): in Play a row shows the scripts' effective values (`script.values`) and
 * the fields a script writes (`script.overrides`) are read-only. TBR2: a timeline-held field of the
 * selected entity shows its effective value (`script.values` `effective`) in Play and Edit Preview.
 * TBR3a (0031 F3 / B2-2): the held fields are passed on their own (not merged into the script
 * ones): read-only, unless Record is active for this entity and the field can record; a keyed
 * value shows at once (local echo, D16) until the output's values show it.
 */
export function entityCtx(
  view: EditorSceneView | null,
  id: string,
  overrides: ScriptOverridesEvent | null,
  values: ScriptValuesEvent | null,
  record: RecordView | null = null,
  now: number = Date.now(),
): EntityRowCtx | null {
  const found = view ? entityOf(view, { kind: 'entity', id }) : null;
  if (!found || !view) return null;
  // RV02: only during Play (a late script.overrides never marks an Edit row)
  const scriptFields =
    found.readOnly || view.store.play === null ? [] : scriptFieldsOf(overrides, id);
  // TL11: the timeline layer's held fields (Play and Edit Preview)
  const timelineFields = found.readOnly ? [] : timelineFieldsOf(overrides, id);
  // SA07: in Play an authored entity's rows can be marked Keep after Stop
  const keep = !found.readOnly && view.store.play !== null ? { keep: view.keeps } : {};
  const recording = !!record?.active && !found.readOnly && record.entity === id;
  const echoes = record?.echoes ?? NO_ECHOES;
  if (scriptFields.length === 0 && timelineFields.length === 0 && echoes.length === 0)
    return { ...found, store: view.store, ...(recording ? { recording } : {}), ...keep };
  // TBR2 (0031 D16): the scripts' patch, then the selection's timeline-held values (Play and
  // Edit Preview): a timeline-driven row shows the value the picture shows
  const shown = shownEntityOf(found.entity, values);
  return {
    entity: echoes.length > 0 ? echoedEntity(shown, echoes, values, now) : shown,
    readOnly: found.readOnly,
    store: view.store,
    ...(scriptFields.length > 0 ? { scriptFields } : {}),
    ...(timelineFields.length > 0 ? { timelineFields } : {}),
    ...(recording ? { recording } : {}),
    ...keep,
  };
}

/** TBR3a: Record as the inspector needs it (re-renders on Record, the output state, echoes). */
function useRecordView(selection: readonly SelectionItem[]): RecordView {
  useRecordState();
  const timelineState = useEngineEvent('timeline.state');
  const rec = getAppRecorder();
  useSyncExternalStore(
    (cb) => (rec ? subscribeRecorder(rec, cb) : () => {}),
    () => rec?.rev ?? 0,
  );
  const state = getAppRecordState();
  const env = getAppRecordEnv();
  void timelineState; // the suspension reads the output's latest timeline.state
  return {
    active: !!env && recordActive(state, env),
    entity: selection.find((x) => x.kind === 'entity')?.id ?? null,
    echoes: rec?.echoes ?? NO_ECHOES,
  };
}

/** TBR3a (0031 D19): the last refused record edit of the selection (Console has it too). */
function RecordRefusalNote({ selection }: { selection: readonly SelectionItem[] }) {
  useRecordState();
  const r = getAppRecordState().refusal;
  if (!r || !selection.some((x) => x.kind === 'entity' && x.id === r.entity)) return null;
  return <Note testId="inspector-record-refusal">{recordRefusalText(r)}</Note>;
}

/**
 * TBK6 (0032 D11): the key notice ("Keyed Position at f12 in main") as an overlay hanging from the
 * header: it takes no room, so a notice appearing or going never moves a section (0017 UI08).
 */
export function InspectorKeyNotice() {
  const notice = useRecordNotice();
  if (!notice) return null;
  return (
    <div
      role="status"
      key={notice.id}
      data-testid="inspector-key-notice"
      className="bg-vj-panel border-vj-panel-border text-vj-panel-fg pointer-events-none absolute inset-x-0 top-full truncate border-b px-2 py-1"
    >
      {notice.text}
    </div>
  );
}

/** Non-param rows by key (inspector-model.ts names them; a missing key is a test failure). */
export const CUSTOM_ROWS: Readonly<Record<string, (ctx: Ctx) => ReactNode>> = {
  // P401: the global Post / Grade sections became the Post Process Volume (a scene actor)
  'post-volume': () => <PostVolumeShortcut />,
  'render-resolution': () => <RenderResolutionControl />,
  'monitor-windows': () => <MonitorWindowsControl />,
  'scene-post': () => <ScenePostControl />,
  'scene-scale': () => <SceneScaleControl />,
  'scene-rate': () => <SceneRateControl />,
  'output-display': () => <PlacementDisplayControl />,
  'output-on-top': () => <PlacementOnTopControl />,
  'output-fullscreen': () => <PlacementFullscreenControl />,
  'output-window': () => <OutputWindowControl />,
  'output-start-standalone': () => <StartStandaloneControl />,
  'output-av-offset': () => <AvOffsetControl />,
  'midi-device': () => <MidiDeviceControl />,
  ...Object.fromEntries(
    Array.from({ length: MIDI_SLOTS }, (_, i) => [
      `midi-slot-${i}`,
      () => <MidiSlotControl slot={i} />,
    ]),
  ),
  'midi-reset': () => <MidiResetControl />,
  'modules-list': () => <ModulesList />,
  'midi-keymap': () => <MidiKeymapToggle />,
  'midi-keymap-json': () => <MidiKeymapEditor />,
  'look-start': (c) => <LookStartControl {...c.look} />,
  'look-fg': (c) => <LookFgControl {...c.look} />,
  'look-font-size': (c) => <LookFontSizeControl {...c.look} />,
  'look-line-height': (c) => <LookLineHeightControl {...c.look} />,
  'look-line-bg': (c) => <LookLineBgControl {...c.look} />,
  'look-line-bg-alpha': (c) => <LookLineBgAlphaControl {...c.look} />,
  'look-text-shadow': (c) => <LookShadowControl {...c.look} />,
  'look-opacity': (c) => <LookOpacityControl {...c.look} />,
  'look-layout': (c) => <LookLayoutControl {...c.look} />,
};

function InspectorSection(p: {
  section: SectionSpec;
  open: boolean;
  onToggle: () => void;
  post: Readonly<Record<string, unknown>> | undefined;
  ctx: Ctx;
}) {
  const s = p.section;
  if (s.reserved)
    return (
      <section
        className="rr-section"
        data-testid={`inspector-section-${s.id}`}
        data-reserved="true"
      >
        <Tooltip text="Reserved: filled by a later stage">
          <div className="rr-section-reserved" aria-disabled="true">
            <span aria-hidden>·</span>
            {s.reserved}
          </div>
        </Tooltip>
      </section>
    );
  return (
    <Section
      title={s.title}
      open={p.open}
      onOpenChange={() => p.onToggle()}
      testId={`inspector-section-${s.id}`}
      headTestId={`inspector-toggle-${s.id}`}
    >
      {p.open &&
        s.rows.map((r) =>
          s.entity ? (
            <EntityEntityRow key={r.key} section={s} rowKey={r.key} label={r.label} ctx={p.ctx} />
          ) : r.kind === 'param' ? (
            <ParamRow key={r.key} row={r} value={p.post?.[r.id]} />
          ) : (
            <Row key={r.key} label={r.label} rowKey={r.key}>
              {CUSTOM_ROWS[r.key]?.(p.ctx) ?? null}
            </Row>
          ),
        )}
    </Section>
  );
}

function EntityEntityRow(p: { section: SectionSpec; rowKey: string; label: string; ctx: Ctx }) {
  const overrides = useEngineEvent('script.overrides');
  const values = useEngineEvent('script.values');
  useMaterialsReport(); // M2b-3: a mesh row and its marker show the material's values
  const ctx = p.section.entity
    ? entityCtx(p.ctx.scene, p.section.entity.id, overrides, values, p.ctx.record ?? null)
    : null;
  return ctx ? <EntityRow section={p.section} rowKey={p.rowKey} label={p.label} ctx={ctx} /> : null;
}

/** T415: the generated Lighting / Shadow rows read the stage-3 view's params (absent while closed). */
export function useGlobalParams(): Readonly<Record<string, unknown>> | undefined {
  const tick = useEngineEvent('hud.tick');
  const enginePost = tick?.engine.post;
  const stage3Params = tick?.stage3?.params;
  return useMemo(
    () => (stage3Params ? { ...enginePost, ...stage3Params } : enginePost),
    [enginePost, stage3Params],
  );
}

/**
 * The search field and the collapsible section list the Inspector and the Settings panel share
 * (same rows, same remembered open state, same keywords search).
 */
export function SectionPanel(p: {
  sections: readonly SectionSpec[];
  ctx: Ctx;
  slot: string;
  searchLabel: string;
  searchTestId: string;
  emptyText: (query: string) => string;
  header?: ReactNode;
}) {
  const [query, setQuery] = useState('');
  const shown = useMemo(() => filterSections(p.sections, query), [p.sections, query]);
  const state = useInspectorState();
  const store = getInspectorStore();
  const post = useGlobalParams();
  const searching = query.trim() !== '';
  return (
    <div className="bg-vj-panel text-vj-panel-fg min-h-full text-xs" data-slot={p.slot}>
      <div className="bg-vj-panel border-vj-panel-border sticky top-0 z-10 border-b p-1.5">
        <InspectorKeyNotice />
        <TextField
          placeholder="Search"
          aria-label={p.searchLabel}
          data-testid={p.searchTestId}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setQuery('');
          }}
        />
        {p.header}
      </div>
      {shown.length === 0 ? (
        <div className="text-vj-panel-fg-muted p-2" data-testid="inspector-empty">
          {p.emptyText(query)}
        </div>
      ) : (
        <div className="rr-columns">
          {shown.map((s) => (
            <InspectorSection
              key={s.id}
              section={s}
              open={searching || isSectionOpen(state, s.id)}
              onToggle={() => {
                // while searching every match is shown open: the remembered state stays
                if (!searching) store.setOpen(s.id, !isSectionOpen(state, s.id));
              }}
              post={post}
              ctx={p.ctx}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** M3c: a selected material file has a screen of its own; else the sections of the selection. */
export function Inspector(p: InspectorProps) {
  const selection = useSelection(p.selection);
  const material = selectedMaterialId(selection);
  const post = selectedPostId(selection);
  if (post !== null) return <PostFileInspector key={post} id={post} />; // M4R
  return material === null ? <SelectionInspector {...p} /> : <MaterialInspector id={material} />;
}

function SelectionInspector({ look, selection: own }: InspectorProps) {
  const selection = useSelection(own);
  const scene = useEditorScene();
  const overrides = useEngineEvent('script.overrides');
  // SB03: the project's component types come with `scripts.state` (editor-boot.ts registers them)
  const scripts = useEngineEvent('scripts.state');
  const { targets } = useMidiTargetsView();
  // M2b-3: a mesh has a row per param its material declares (the registry answers from the report)
  const materials = useMaterialsReport();
  const sections = useMemo(() => {
    void materials;
    return inspectorSections(selection, entitySectionsOf(scene, overrides, scripts), targets);
  }, [selection, scene, overrides, scripts, targets, materials]);
  const record = useRecordView(selection);
  const ctx: Ctx = { look, scene, record };
  return (
    <SectionPanel
      sections={sections}
      ctx={ctx}
      slot="inspector"
      searchLabel="Search the inspector"
      searchTestId="inspector-search"
      emptyText={(q) => inspectorEmptyText(q, selection.length > 0)}
      header={<RecordRefusalNote selection={selection} />}
    />
  );
}
