/**
 * G3-6 (plan g3-vfx-stack-ui.md "UI の置き場", Q-G31 (a)): the Inspector Particles section's
 * Effect row. A Select of the `vfx.list` names writes the entity's `particles.lane` (one scene
 * op = one undo step); while there is no list (no output) the lane stays a read-only Readout with
 * a muted "output not running" beside it (G-R2).
 * "Edit effect" shows the VFX panel (`panel.show {id: 'vfx-stack'}`) with that effect. The
 * effects themselves are edited in the VFX panel only: they are shared by every entity naming them.
 * FX-FP: the lane value `free-particles` runs effect `freeParticles` (packages/features
 * `effectIdOfLane`); a lane whose effect `vfx.list` does not know shows why (no effect file) and
 * no Edit effect.
 *
 * G3-7 (Q-G33 (a)): the section's live rows (`ParticlesLiveRows`): this entity's live values of
 * its effect's params (`vfx.live`, 2 Hz while the Inspector shows this entity).
 * VI2: they edit the entity's overrides, saved in the scene (ParticlesOverrideRows.tsx).
 */
import { useEffect, useState } from 'react';
import { effectIdOfLane, laneOfEffectId } from '@render-riff/features';
import { onEngineLink } from '../host/editor-boot';
import { useEngineEvent } from '../host/engine-client';
import type { VfxLiveLane } from '../host/protocol';
import type { VfxListEntry } from '../../../shared/api/methods-vfx';
import { PANEL_IDS } from '../../../shared/panels';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { IconButton, Select, type SelectOption } from '../kit';
import { setEntityValue } from '../scene/scene-edits';
import { particlesLanePath } from '../vfx-stack/effect-actions';
import { useVfxEffectList } from '../vfx-stack/effect-list';
import { notRunningReason, type EffectState, type NotRunning } from '../vfx-stack/not-running';
import { AUTOSHOW } from '../stage3/stage3-shell';
import {
  connectPageInspectorVfxEffectList,
  pageInspectorVfxEffectList,
  pageLiveTargetOf,
  pageVfxLive,
  pageVfxLiveDeps,
  pageVfxStack,
} from '../vfx-stack/page';
import { openVfxEffect } from '../vfx-stack/store';
import { useEffectValues, type EffectValues } from '../vfx-stack/effect-values';
import { connectVfxLive, lastLaneOf, useVfxLive } from '../vfx-stack/live';
import { Readout, Row } from './controls';
import { ParticlesOverrideRows, type OverrideIo } from './ParticlesOverrideRows';
import { fieldReadOnly, type EntityRowCtx } from './EntityRows';

/** The Select's options: the list's names (a bad file marked), the current lane kept first. */
export function laneOptions(effects: readonly VfxListEntry[], lane: string): SelectOption[] {
  const out: SelectOption[] = effects.map((e) => {
    const value = laneOfEffectId(e.name);
    return { value, label: e.status === 'bad' ? `${value} (bad)` : value };
  });
  if (lane !== '' && !out.some((o) => o.value === lane)) out.unshift({ value: lane, label: lane });
  return out;
}

/** FX-FP: whether `vfx.list` knows the effect lane value `lane` runs. */
export function laneEffectKnown(effects: readonly VfxListEntry[], lane: string): boolean {
  const id = effectIdOfLane(lane);
  return effects.some((e) => e.name === id);
}

/** Show the VFX panel with effect `name`. */
export function editEffect(name: string): void {
  openVfxEffect(pageVfxStack(), name);
  execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.vfxStack });
}

/** Why the Effect row has no Select (G-R2: the Readout alone looked like a fixed value). */
function noChoiceTip(path: string[] | null): string {
  return path === null
    ? 'This entity has no particles component'
    : 'The effect list comes from the output window: start the output to choose another effect';
}

/** FX-FP: why an effect `vfx.list` does not know cannot be edited. */
function unknownEffectTip(lane: string): string {
  return `No effect file vfx/${effectIdOfLane(lane)}.vfx.json in this project: choose an effect, or create one in the VFX panel`;
}

export function ParticlesEffectField(p: {
  ctx: EntityRowCtx;
  effects: readonly VfxListEntry[];
  onEdit: (name: string) => void;
}) {
  const { ctx } = p;
  const c = ctx.entity.components.find((x) => x.type === 'particles');
  const lane = typeof c?.data['lane'] === 'string' ? c.data['lane'] : '';
  const path = particlesLanePath(ctx.entity);
  // FX-FP: a list that does not hold the effect: say so instead of an Edit effect that fails
  const unknown = p.effects.length > 0 && lane !== '' && !laneEffectKnown(p.effects, lane);
  return (
    <div className="rr-row">
      {p.effects.length === 0 || path === null ? (
        <>
          <Readout truncate testId="inspector-particles-lane" tip={noChoiceTip(path)}>
            {lane}
          </Readout>
          <Readout muted testId="inspector-particles-lane-why" tip={noChoiceTip(path)}>
            {path === null ? 'no particles component' : 'output not running'}
          </Readout>
        </>
      ) : (
        <Select
          className="rr-grow-line"
          aria-label="Effect"
          testId="inspector-particles-lane"
          tip="The effect file this entity runs (vfx/<name>.vfx.json)"
          options={laneOptions(p.effects, lane)}
          value={lane}
          disabled={fieldReadOnly(ctx, path)}
          onChange={(next) => {
            if (next !== lane) setEntityValue(ctx.store, ctx.entity.id, path, next, 'Set effect');
          }}
        />
      )}
      {unknown ? (
        <Readout muted testId="inspector-particles-lane-why" tip={unknownEffectTip(lane)}>
          no effect file
        </Readout>
      ) : null}
      <IconButton
        variant="ghost"
        label={unknown ? unknownEffectTip(lane) : 'Edit effect'}
        data-testid="inspector-particles-edit"
        disabled={lane === '' || unknown}
        onClick={() => p.onEdit(effectIdOfLane(lane))}
      >
        ✎
      </IconButton>
    </div>
  );
}

/** The page row: the Inspector's own `vfx.list` while the Inspector is shown and linked. */
export function ParticlesEffectRow({ ctx }: { ctx: EntityRowCtx }) {
  const list = pageInspectorVfxEffectList();
  useEffect(() => connectPageInspectorVfxEffectList(list), [list]);
  const effects = useVfxEffectList(list);
  return <ParticlesEffectField ctx={ctx} effects={effects} onEdit={editEffect} />;
}

/** G3-7: the Inspector key of the live rows (EntityRows renders them without a row of their own). */
export const PARTICLES_LIVE_ROW = 'particles-live';

/** This entity's live rows, or one muted line that says why there are no live values (U5). */
export function ParticlesLiveField(p: {
  ctx: EntityRowCtx;
  lane: VfxLiveLane | null;
  why?: NotRunning;
  effectValues?: EffectValues;
  io?: OverrideIo;
}) {
  if (!p.lane || (p.lane.decls.length === 0 && !p.lane.throttle))
    return (
      <Row label="Live" rowKey={PARTICLES_LIVE_ROW}>
        <Readout
          muted
          truncate
          testId="inspector-particles-live-why"
          tip={p.why?.tip ?? "This entity's live values appear while the output runs its effect"}
        >
          {p.why ? `Not running: ${p.why.text}` : 'Not running'}
        </Readout>
      </Row>
    );
  return (
    <div className="rr-field-group" data-testid="inspector-particles-live">
      <ParticlesOverrideRows ctx={p.ctx} lane={p.lane} effectValues={p.effectValues} io={p.io} />
    </div>
  );
}

/** What `vfx.list` says about the effect of lane value `lane`. */
export function effectStateOf(effects: readonly VfxListEntry[], lane: string): EffectState {
  if (effects.length === 0) return 'unknown';
  const e = effects.find((x) => x.name === effectIdOfLane(lane));
  return !e ? 'missing' : e.status === 'bad' ? 'bad' : 'ok';
}

/** U5: why entity `ctx.entity` has no live values now. */
function useNotRunning(ctx: EntityRowCtx): NotRunning {
  const [linked, setLinked] = useState(false);
  useEffect(() => onEngineLink(setLinked), []);
  const stage3Open = useEngineEvent('stage3.open')?.open ?? AUTOSHOW;
  // fetched by the Effect row of the same section
  const effects = useVfxEffectList(pageInspectorVfxEffectList());
  const data = ctx.entity.components.find((x) => x.type === 'particles')?.data;
  const lane = typeof data?.['lane'] === 'string' ? data['lane'] : '';
  return notRunningReason({
    linked,
    enabled: data?.['enabled'] !== false,
    effect: effectStateOf(effects, lane),
    name: effectIdOfLane(lane),
    stage3Open,
  });
}

/**
 * The page rows: `vfx.live` while the Inspector is shown. The entity is the one the rows are for,
 * also with more than one selected (U1: they stay editable, so their values must be current).
 */
export function ParticlesLiveRows({ ctx }: { ctx: EntityRowCtx }) {
  const live = pageVfxLive();
  const id = ctx.entity.id;
  useEffect(
    () =>
      connectVfxLive(
        live,
        pageVfxLiveDeps(PANEL_IDS.inspector, () => pageLiveTargetOf(id)),
      ),
    [live, id],
  );
  const st = useVfxLive(live);
  const why = useNotRunning(ctx);
  const c = ctx.entity.components.find((x) => x.type === 'particles');
  const name = typeof c?.data['lane'] === 'string' ? effectIdOfLane(c.data['lane']) : null;
  // VR1: read only for an entity with overrides
  const effectValues = useEffectValues(c?.data['params'] === undefined ? null : name);
  return (
    <ParticlesLiveField
      ctx={ctx}
      lane={lastLaneOf(st, name, id)}
      why={why}
      effectValues={effectValues}
    />
  );
}
