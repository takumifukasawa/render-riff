/**
 * TB7b (decision 0029 §7): the Timeline panel toolbar's editing controls: the duration (display
 * frames, kit NumberField), `+ Track`, `+ Key` at the playhead on the selected track row (D2),
 * Remove of the selected row's tracks and Rebind of an unresolved binding to the selected entity.
 * Every action is one undo step of the timeline document; a refusal is reported by the panel.
 *
 * AT4 (decision 0036): `+ Track` opens a search + tree picker (kit TreePicker) of every scene
 * entity (the Hierarchy selection first and active) and the scene params; an entity adds its
 * clipless placeholder track (an empty row) and opens that row's property picker; a param leaf
 * adds the param track at once. A binding row's `+` (TimelinePanel) opens the property picker of
 * the row's entity, grouped like the Inspector; the Scene params row's `+` opens the param tree.
 * Both pickers are drawn here so every track add goes through one place.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Entity, Scene, SceneRegistry } from '@render-riff/scene';
import type { DocOp, TimelineAsset } from '@render-riff/timeline';
import { Button, NumberField, rectOf, TreePicker, type TreePickerState } from '../kit';
import { keepOrigin } from '../api/origin';
import type { DeclaredParam } from '../host/protocol';
import { durationFramesOps } from './edit-detail';
import type { EditTarget } from './edit-target';
import {
  addKeysAtPlayhead,
  addTrackFromChoice,
  entityCurveValue,
  newEntityTrack,
  paramChannelValue,
  rebindRowOps,
  removeRowsOps,
  rowBinding,
  rowKeyTargets,
  rowRemoveBlocked,
  rowTrackIds,
  type KeyTarget,
  type TrackChoice,
} from './edit-tracks';
import type { KeyValueNeed, KeyValues } from './key-values';
import type { NumberEdit } from './TimelineDetail';
import type { KeyRef } from './gesture-refs';
import { AUDIO_ROW_ID } from './audio-row';
import { setAudioOps } from './audio-ops';
import { AudioFilePicker } from './audio-picker';
import { useAudioFiles } from './use-audio-files';
import { bindingTrackGroups, trackPickerModel } from './track-menus';
import {
  ENTITIES_GROUP,
  groupIds,
  paramNodes,
  rowPick,
  rowPickerNodes,
  toolbarPick,
  toolbarPickerNodes,
  toolbarPreferredId,
} from './track-picker-nodes';
import type { Row } from './view-model';
import { createBindingResolver, resolveBinding } from '@render-riff/timeline';

type Rect = ReturnType<typeof rectOf>;

const NO_IDS: readonly string[] = [];
const NO_RECT = { left: 0, top: 0, width: 0, height: 0 };
const EMPTY_SCENE = { version: 0, entities: [] } as unknown as Scene;

/** What the panel opens through the bar (commands, the rows' `+`, the row context menu). */
export type TrackPickerControl = {
  /** `+ Track` (command `timeline.addTrack`). */
  openToolbar(): void;
  /**
   * A binding row's property picker / the Scene params row's param tree (`anchor` null: the row's
   * `+`). `toggle` (a press on the row's `+`): a second press closes the row's open picker.
   */
  openRow(row: Row, anchor: Rect | null, toggle?: boolean): void;
};

/**
 * 0036 §5: the query and the open branches are kept per picker for the session (the row pickers
 * keep the groups closed by hand: a new entity's groups start open).
 */
const session: {
  toolbar: Partial<TreePickerState>;
  params: Partial<TreePickerState>;
  rowClosed: ReadonlySet<string>;
} = { toolbar: { expanded: [ENTITIES_GROUP] }, params: {}, rowClosed: new Set() };

/**
 * The toolbar picker's start state: the kept one, with "Entities" open while there is a Hierarchy
 * selection (0036 §2 Q4: `+ Track`, Enter adds it, even after the group was collapsed by hand).
 */
function toolbarInitial(preferredId: string | null): Partial<TreePickerState> {
  const kept = session.toolbar;
  if (preferredId === null || kept.expanded?.includes(ENTITIES_GROUP)) return kept;
  return { ...kept, expanded: [...(kept.expanded ?? []), ENTITIES_GROUP] };
}

/** RA1 (review M1): after a pick the next opening starts from the tree, so Enter adds the selection. */
const clearToolbarQuery = () => {
  session.toolbar = { ...session.toolbar, query: '' };
};

/** The test id of a row's `+` (the row picker opens next to it). */
export const rowAddTestId = (rowId: string): string => `timeline-plus-${rowId}`;

/**
 * RA1 (review C5): the row's `+` as the picker's own opener (a press on it is not outside, so its
 * click can close the picker). Looked up at the press: the track list may have re-rendered it.
 */
const rowPlusRef = (rowId: string): { readonly current: Element | null } => ({
  get current() {
    return document.querySelector(`[data-testid="${rowAddTestId(rowId)}"]`);
  },
});

export type TimelineEditBarProps = {
  asset: TimelineAsset;
  target: EditTarget;
  tpf: number;
  /** The scene the bindings resolve in and the scene values come from (D2). */
  scene: Scene | null;
  /** The director's bindings table (resolves a binding name to an entity). */
  director: unknown;
  registry: SceneRegistry;
  /** The entity selected in the scene (null: none; Rebind binds to it). */
  entity: Entity | null;
  /** The Hierarchy selection (entity ids): listed first in the `+ Track` picker. */
  selectedIds?: readonly string[];
  params: readonly DeclaredParam[] | null;
  /** An output window is linked (the Scene params branch says "Start the output…" when not). */
  outputLinked?: () => boolean;
  onOpenTrackMenu: () => void;
  /** The track-list row selected in the panel (null: none). */
  row: Row | null;
  /** A row of the track list by id (the picker of a row added just now). */
  rowById?: (id: string) => Row | null;
  /** Select a track-list row (the row of an entity added from `+ Track`). */
  onSelectRow?: (id: string) => void;
  playheadTick: () => number;
  report: (problem: string | null) => void;
  /** RB2: a hint, not a refusal (shown in the panel, not written to the Console). */
  hint?: (text: string) => void;
  numberEdit: NumberEdit;
  /** Keys added at the playhead (the panel selects them). */
  onKeysAdded: (keys: KeyRef[]) => void;
  /** TB7c: `+ Key` for command `timeline.addKey` (K); null while there is nothing to key. */
  addKeyRef?: { current: (() => unknown) | null };
  /** AT4: the pickers for the commands and the track list. */
  pickerRef?: { current: TrackPickerControl | null };
  /**
   * RB2 (0029 D2): read the current values at the press (Edit: fresh params; Play: the output's
   * live values). Absent (tests, the design reference): the scene / last known params, at once.
   */
  readValues?: ((need: KeyValueNeed) => Promise<KeyValues>) | undefined;
};

export function TimelineEditBar({ addKeyRef, pickerRef, ...p }: TimelineEditBarProps) {
  const { asset, target, tpf, entity, row, report } = p;
  const apply = (ops: DocOp[], label: string) =>
    ops.length === 0 ? report(null) : report(target.apply(ops, label));

  /** The track for `choice` on `binding` (an entity's first key from `from`, its values now). */
  const trackWith = (choice: TrackChoice, binding: string, from: Entity | null, tick: number) => {
    const r = addTrackFromChoice(asset, choice, {
      binding,
      entity: choice.kind === 'param' ? null : from,
      playheadTick: tick,
      tpf,
    });
    if ('problem' in r) report(r.problem);
    else apply(r.ops, `Add track ${r.trackId}`);
  };
  /** A property track for the row's entity; RB2 (D2): in Play its first key takes the live value. */
  const addToEntity = (choice: TrackChoice, binding: string, at: Entity) => {
    const tick = p.playheadTick();
    if (!p.readValues) return trackWith(choice, binding, at, tick);
    return p.readValues({ entities: [at.id], params: false }).then(
      (v) => latest.current.trackWith(choice, binding, (v.live && v.liveEntity(at.id)) || at, tick),
      () => latest.current.trackWith(choice, binding, at, tick),
    );
  };

  // ---- AT4 (0036 §2 / §3): the `+ Track` picker and the rows' pickers -------------------------
  const trackBtn = useRef<HTMLButtonElement>(null);
  const [toolbarAt, setToolbarAt] = useState<Rect | null>(null);
  // `openedWith`: the document at the opening (a row added just now is not in it yet)
  const [rowPicker, setRowPicker] = useState<{
    rowId: string;
    anchor: Rect | null;
    openedWith: TimelineAsset;
  } | null>(null);
  /** The open row picker's row has been in the track list (RA1, review C1). */
  const rowSeen = useRef(false);
  const openRowPicker = (rowId: string, anchor: Rect | null) => {
    rowSeen.current = false;
    setRowPicker({ rowId, anchor, openedWith: asset });
  };
  // CA5 (0037 §2.2): `+ Track` › Audio opens the audio file picker
  const [audioAt, setAudioAt] = useState<Rect | null>(null);
  const audioFiles = useAudioFiles();
  const open = toolbarAt !== null || rowPicker !== null;
  const selectedIds = p.selectedIds ?? (entity ? [entity.id] : NO_IDS);
  // built only while a picker is open (a scene walk per render would cost every frame, 0026)
  const model = useMemo(
    () =>
      open
        ? trackPickerModel({
            scene: p.scene ?? EMPTY_SCENE,
            selectedIds,
            asset,
            director: p.director as never,
            params: p.params,
            outputLinked: p.outputLinked?.() ?? true,
          })
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- outputLinked is read at open
    [open, p.scene, selectedIds, asset, p.director, p.params],
  );
  const openToolbar = () => {
    p.onOpenTrackMenu();
    const el = trackBtn.current;
    setRowPicker(null);
    setToolbarAt(el ? rectOf(el) : { left: 0, top: 0, width: 0, height: 0 });
  };
  const closeToolbar = (refocus: boolean) => {
    setToolbarAt(null);
    if (refocus) trackBtn.current?.focus({ preventScroll: true });
  };
  const addEntity = (id: string) => {
    const e = p.scene?.entities.find((x) => x.id === id);
    if (!e) return;
    const r = newEntityTrack(asset, e.name);
    if ('problem' in r) return report(r.problem);
    const problem = target.apply(r.ops, `Add ${e.name}`);
    report(problem);
    setToolbarAt(null);
    if (problem) return;
    // Q3: the new row is selected and its property picker opens (Escape leaves the empty row)
    const rowId = `binding:${e.name}`;
    p.onSelectRow?.(rowId);
    openRowPicker(rowId, null);
  };
  const pickToolbar = (leafId: string) => {
    const pick = model ? toolbarPick(model, leafId) : null;
    if (!pick) return;
    clearToolbarQuery();
    if (pick.kind === 'entity') return addEntity(pick.id);
    setToolbarAt(null);
    if (pick.kind === 'audio')
      return setAudioAt(trackBtn.current ? rectOf(trackBtn.current) : NO_RECT);
    trackWith(pick.choice, '', null, p.playheadTick()); // Q5: a param track at once
  };

  const pickedRow = rowPicker ? (p.rowById?.(rowPicker.rowId) ?? null) : null;
  const rowEntity =
    pickedRow?.entityId && p.scene
      ? (p.scene.entities.find((e) => e.id === pickedRow.entityId) ?? null)
      : null;
  // RA1 (review C1): a picker whose row went (an agent, a reload) is dropped, so it never comes
  // back on its own when a row of that id returns; a row added just now gets until the document changes
  useLayoutEffect(() => {
    if (!rowPicker) return;
    if (pickedRow) rowSeen.current = true;
    else if (rowSeen.current || asset !== rowPicker.openedWith) setRowPicker(null);
  }, [rowPicker, pickedRow, asset]);
  const rowBindingName = pickedRow ? rowBinding(pickedRow) : null;
  const rowGroups =
    rowEntity && rowBindingName !== null
      ? bindingTrackGroups(rowEntity, p.registry, asset, rowBindingName)
      : [];
  const rowNodes =
    pickedRow?.kind === 'group' ? (model ? paramNodes(model) : []) : rowPickerNodes(rowGroups);
  const closeRow = (refocus: boolean) => {
    const id = rowPicker?.rowId;
    setRowPicker(null);
    if (refocus && id)
      document
        .querySelector<HTMLElement>(`[data-testid="${rowAddTestId(id)}"]`)
        ?.closest<HTMLElement>('[data-timeline-panel]')
        ?.focus({ preventScroll: true });
  };
  const pickRow = (leafId: string) => {
    if (!pickedRow) return;
    if (pickedRow.kind === 'group') {
      const pick = model ? toolbarPick(model, leafId) : null;
      if (pick?.kind !== 'param') return;
      setRowPicker(null);
      return trackWith(pick.choice, '', null, p.playheadTick());
    }
    const choice = rowPick(rowGroups, leafId);
    if (!choice || !rowEntity || rowBindingName === null) return;
    setRowPicker(null);
    return addToEntity(choice, rowBindingName, rowEntity);
  };
  // a picker opened for a row without an anchor (a new row, a command) opens next to its `+`
  useLayoutEffect(() => {
    if (!rowPicker || rowPicker.anchor) return;
    const plus = document.querySelector(`[data-testid="${rowAddTestId(rowPicker.rowId)}"]`);
    const el = plus ?? trackBtn.current;
    setRowPicker({
      ...rowPicker,
      anchor: el ? rectOf(el) : { left: 0, top: 0, width: 0, height: 0 },
    });
  }, [rowPicker]);
  useLayoutEffect(() => {
    if (!pickerRef) return;
    pickerRef.current = {
      openToolbar,
      openRow: (r, anchor, toggle) => {
        setToolbarAt(null);
        if (toggle && rowPicker?.rowId === r.id) return setRowPicker(null);
        openRowPicker(r.id, anchor);
      },
    };
  });

  // + Key: the curves under the selected row, at the playhead (D2)
  const targets = row ? rowKeyTargets(asset, row) : [];
  const resolver = p.scene ? createBindingResolver(p.scene, p.director as never) : null;
  const entityOf = (t: KeyTarget): string | null =>
    resolver && t.binding !== null ? resolveBinding(resolver, t.binding).entity : null;
  const paramValue = (t: KeyTarget, params: readonly DeclaredParam[] | null) => {
    const track = asset.tracks.find((x) => x.id === t.trackId);
    const param = track?.kind === 'param' ? params?.find((x) => x.id === track.param) : undefined;
    return param ? paramChannelValue(param, t.curve.channel) : null;
  };
  /** Keys at `tick`; `v`: the values read at the press (null: the scene / last known params). */
  const keyWith = (tick: number, v: KeyValues | null) => {
    const params = v?.params ?? p.params;
    const sceneValue = (t: KeyTarget) => {
      if (t.binding === null) return paramValue(t, params);
      const id = entityOf(t);
      const e = id ? p.scene!.entities.find((x) => x.id === id) : undefined;
      return e ? entityCurveValue(e, t.curve) : null;
    };
    // Play: the output's live value wins over the curve (D2)
    const live = v?.live
      ? (t: KeyTarget) => {
          if (t.binding === null) return v.params ? paramValue(t, v.params) : null;
          const id = entityOf(t);
          const e = id ? v.liveEntity(id) : null;
          return e ? entityCurveValue(e, t.curve) : null;
        }
      : undefined;
    const r = addKeysAtPlayhead(asset, tpf, targets, tick, sceneValue, live);
    if (r.ops.length > 0) {
      const problem = target.apply(r.ops, 'Add key');
      report(problem ?? (r.problems.length > 0 ? r.problems.join('; ') : null));
      if (!problem) p.onKeysAdded(r.keys);
    } else if (r.problems.length > 0) report(r.problems[0]!);
    else (p.hint ?? report)(row ? 'Select a property row to key' : 'Select a track row to key');
  };
  // the answer acts on what the bar shows then (the latest render's closures)
  const latest = useRef({ keyWith, trackWith });
  useLayoutEffect(() => {
    latest.current = { keyWith, trackWith };
  });
  const addKey = () => {
    const tick = p.playheadTick();
    if (!p.readValues) return keyWith(tick, null);
    const ids = new Set<string>();
    for (const t of targets) {
      const id = entityOf(t);
      if (id) ids.add(id);
    }
    const need = { entities: [...ids], params: targets.some((t) => t.binding === null) };
    // S1c: an API `timeline.addKey` stays the API's after the wait
    const key = keepOrigin((v: KeyValues | null) => latest.current.keyWith(tick, v));
    return p.readValues(need).then(key, () => key(null));
  };

  const canKey = targets.length > 0;
  useLayoutEffect(() => {
    if (addKeyRef) addKeyRef.current = canKey ? addKey : null;
  });

  // 0036 §1: by binding name, so empty and unresolved rows work too
  const trackIds = row ? rowTrackIds(row, asset) : [];
  const removeBlocked = row ? rowRemoveBlocked(row) : null;
  const unresolved =
    row?.kind === 'binding' &&
    (row.problem?.kind === 'unresolved' || row.problem?.kind === 'duplicate-name');
  const rebind = () => {
    if (!row || !entity) return;
    apply(rebindRowOps(asset, row, entity.name), `Rebind to ${entity.name}`);
  };

  return (
    <>
      <span className="rr-tl-detail-label">Duration</span>
      <NumberField
        label="Duration (frames)"
        testId="timeline-duration"
        value={Math.round(asset.duration / tpf)}
        step={1}
        precision={0}
        {...p.numberEdit('Duration', (doc, v) => durationFramesOps(doc, v, tpf))}
      />
      <Button
        ref={trackBtn}
        data-testid="timeline-add-track"
        aria-haspopup="dialog"
        aria-expanded={toolbarAt !== null}
        tip="Add an entity or a scene param"
        onClick={() => (toolbarAt ? closeToolbar(false) : openToolbar())}
      >
        + Track
      </Button>
      {toolbarAt && model && (
        <TreePicker
          nodes={toolbarPickerNodes(model)}
          anchor={toolbarAt}
          ignoreRef={trackBtn}
          aria-label="Add track"
          searchLabel="Search entities and params"
          preferredId={toolbarPreferredId(model)}
          initial={toolbarInitial(toolbarPreferredId(model))}
          onStateChange={(st) => (session.toolbar = st)}
          testId="timeline-add-track-picker"
          onPick={pickToolbar}
          onClose={closeToolbar}
        />
      )}
      {audioAt && (
        <AudioFilePicker
          anchor={audioAt}
          snap={audioFiles}
          ignoreRef={trackBtn}
          onPick={(file) => {
            setAudioAt(null);
            const problem = target.apply(setAudioOps(asset, file), 'Add audio');
            report(problem);
            if (!problem) p.onSelectRow?.(AUDIO_ROW_ID);
          }}
          onClose={(refocus) => {
            setAudioAt(null);
            if (refocus) trackBtn.current?.focus({ preventScroll: true });
          }}
        />
      )}
      {rowPicker?.anchor && pickedRow && (
        <TreePicker
          key={rowPicker.rowId}
          nodes={rowNodes}
          anchor={rowPicker.anchor}
          ignoreRef={rowPlusRef(rowPicker.rowId)}
          aria-label={
            pickedRow.kind === 'group'
              ? 'Add a scene param track'
              : `Add track to ${pickedRow.label}`
          }
          searchLabel={pickedRow.kind === 'group' ? 'Search params' : 'Search properties'}
          {...(pickedRow.kind === 'group'
            ? {
                initial: session.params,
                onStateChange: (st: TreePickerState) => (session.params = st),
              }
            : {
                initial: {
                  expanded: groupIds(rowNodes).filter((g) => !session.rowClosed.has(g)),
                },
                onStateChange: (st: TreePickerState) => {
                  const open = new Set(st.expanded);
                  const closed = new Set(session.rowClosed);
                  for (const g of groupIds(rowNodes))
                    if (open.has(g)) closed.delete(g);
                    else closed.add(g);
                  session.rowClosed = closed;
                },
              })}
          testId="timeline-prop-picker"
          onPick={pickRow}
          onClose={closeRow}
        />
      )}
      <Button
        data-testid="timeline-add-key"
        disabled={targets.length === 0}
        tip="Add a key at the playhead on the selected track row (K)"
        onClick={addKey}
      >
        + Key
      </Button>
      <Button
        data-testid="timeline-remove-track"
        disabled={trackIds.length === 0 || removeBlocked !== null}
        tip={removeBlocked ?? "Remove the selected row's tracks"}
        onClick={() => row && apply(removeRowsOps(asset, [row]), 'Remove track')}
      >
        Remove
      </Button>
      {unresolved && (
        <Button
          variant="warn"
          data-testid="timeline-rebind"
          disabled={!entity}
          tip={entity ? `Bind to "${entity.name}"` : 'Select the entity to bind in the Hierarchy'}
          onClick={rebind}
        >
          Rebind
        </Button>
      )}
    </>
  );
}
