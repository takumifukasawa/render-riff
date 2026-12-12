/**
 * TB7b (decision 0029 §7): the Timeline panel toolbar's editing controls: the duration (display
 * frames, kit NumberField), `+ Track` (from the entity selected in the scene, or a param the
 * output declares), `+ Key` at the playhead on the selected track row (D2), Remove of the selected
 * row's tracks and Rebind of an unresolved binding to the selected entity. Every action is one
 * undo step of the timeline document; a refusal is reported by the panel.
 */
import { useLayoutEffect, useRef } from 'react';
import type { Entity, Scene, SceneRegistry } from '@render-riff/scene';
import type { DocOp, TimelineAsset } from '@render-riff/timeline';
import { Button, DropdownMenu, NumberField, type MenuItem } from '../kit';
import type { DeclaredParam } from '../host/protocol';
import { durationFramesOps } from './edit-detail';
import type { EditTarget } from './edit-target';
import {
  addKeysAtPlayhead,
  addTrackFromChoice,
  entityCurveValue,
  entityTrackChoices,
  paramChannelValue,
  paramTrackChoices,
  rebindOps,
  removeRowsOps,
  rowKeyTargets,
  rowTrackIds,
  type KeyTarget,
  type TrackChoice,
} from './edit-tracks';
import type { KeyValueNeed, KeyValues } from './key-values';
import type { NumberEdit } from './TimelineDetail';
import type { KeyRef } from './gesture-refs';
import type { Row } from './view-model';
import { createBindingResolver, resolveBinding } from '@render-riff/timeline';

export type TimelineEditBarProps = {
  asset: TimelineAsset;
  target: EditTarget;
  tpf: number;
  /** The scene the bindings resolve in and the scene values come from (D2). */
  scene: Scene | null;
  /** The director's bindings table (resolves a binding name to an entity). */
  director: unknown;
  registry: SceneRegistry;
  /** The entity selected in the scene (null: none). */
  entity: Entity | null;
  params: readonly DeclaredParam[] | null;
  onOpenTrackMenu: () => void;
  /** The track-list row selected in the panel (null: none). */
  row: Row | null;
  playheadTick: () => number;
  report: (problem: string | null) => void;
  /** RB2: a hint, not a refusal (shown in the panel, not written to the Console). */
  hint?: (text: string) => void;
  numberEdit: NumberEdit;
  /** Keys added at the playhead (the panel selects them). */
  onKeysAdded: (keys: KeyRef[]) => void;
  /** TB7c: `+ Key` for command `timeline.addKey` (K); null while there is nothing to key. */
  addKeyRef?: { current: (() => unknown) | null };
  /**
   * RB2 (0029 D2): read the current values at the press (Edit: fresh params; Play: the output's
   * live values). Absent (tests, the design reference): the scene / last known params, at once.
   */
  readValues?: ((need: KeyValueNeed) => Promise<KeyValues>) | undefined;
};

export function TimelineEditBar({ addKeyRef, ...p }: TimelineEditBarProps) {
  const { asset, target, tpf, entity, row, report } = p;
  const apply = (ops: DocOp[], label: string) =>
    ops.length === 0 ? report(null) : report(target.apply(ops, label));

  const entityChoices = entity ? entityTrackChoices(entity, p.registry) : [];
  const paramChoices = p.params ? paramTrackChoices(asset, p.params) : [];
  const choices = new Map<string, TrackChoice>(
    [...entityChoices, ...paramChoices].map((c) => [c.id, c]),
  );
  const items: MenuItem[] = [
    { id: 'h:entity', label: entity ? `Entity "${entity.name}"` : 'Entity', heading: true },
    ...(entity
      ? entityChoices.map((c) => ({ id: c.id, label: c.label, testId: `timeline-add-${c.id}` }))
      : [{ id: 'none:entity', label: 'Select an entity in the Hierarchy', enabled: false }]),
    { id: 'h:param', label: 'Params', heading: true },
    ...(p.params === null
      ? [{ id: 'none:param', label: 'Asking the output…', enabled: false }]
      : paramChoices.length === 0
        ? [{ id: 'none:param', label: 'No untracked params', enabled: false }]
        : paramChoices.map((c) => ({ id: c.id, label: c.label, testId: `timeline-add-${c.id}` }))),
  ];
  /** The track for `choice` (an entity's first key from `from`, the entity's values now). */
  const trackWith = (choice: TrackChoice, from: Entity | null, tick: number) => {
    const r = addTrackFromChoice(asset, choice, {
      binding: entity?.name ?? '',
      entity: choice.kind === 'param' ? null : from,
      playheadTick: tick,
      tpf,
    });
    if ('problem' in r) report(r.problem);
    else apply(r.ops, `Add track ${r.trackId}`);
  };
  const addTrack = (id: string) => {
    const choice = choices.get(id);
    if (!choice) return;
    const tick = p.playheadTick();
    // RB2 (D2): in Play an entity's first key takes the value the output shows
    if (!p.readValues || choice.kind === 'param' || !entity) return trackWith(choice, entity, tick);
    const at = entity;
    return p.readValues({ entities: [at.id], params: false }).then(
      (v) => latest.current.trackWith(choice, (v.live && v.liveEntity(at.id)) || at, tick),
      () => latest.current.trackWith(choice, at, tick),
    );
  };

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
    else (p.hint ?? report)('Select a track row to key');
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
    return p.readValues(need).then(
      (v) => latest.current.keyWith(tick, v),
      () => latest.current.keyWith(tick, null),
    );
  };

  const canKey = targets.length > 0;
  useLayoutEffect(() => {
    if (addKeyRef) addKeyRef.current = canKey ? addKey : null;
  });

  const trackIds = row ? rowTrackIds(row) : [];
  const unresolved =
    row?.kind === 'binding' &&
    (row.problem?.kind === 'unresolved' || row.problem?.kind === 'duplicate-name');
  const rebind = () => {
    if (!row || !entity) return;
    apply(rebindOps(asset, trackIds, entity.name), `Rebind to ${entity.name}`);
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
      <DropdownMenu
        size="sm"
        items={items}
        menuLabel="Add track"
        menuTestId="timeline-add-track-menu"
        data-testid="timeline-add-track"
        onPointerDown={p.onOpenTrackMenu}
        onRun={addTrack}
      >
        + Track
      </DropdownMenu>
      <Button
        size="sm"
        data-testid="timeline-add-key"
        disabled={targets.length === 0}
        tip="Add a key at the playhead on the selected track row (K)"
        onClick={addKey}
      >
        + Key
      </Button>
      <Button
        size="sm"
        data-testid="timeline-remove-track"
        disabled={trackIds.length === 0}
        tip="Remove the selected row's tracks"
        onClick={() => row && apply(removeRowsOps(asset, [row]), 'Remove track')}
      >
        Remove
      </Button>
      {unresolved && (
        <Button
          size="sm"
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
