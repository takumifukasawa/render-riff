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
 * its effect's params (`vfx.live`, 2 Hz while the Inspector is shown with this entity selected),
 * one generated ParamRow each (`param.set` on `vfx.<entity>.<module>.<param>`: only this entity,
 * not the file; MIDI writes the same place).
 */
import { useEffect } from 'react';
import { effectIdOfLane, laneOfEffectId } from '@render-riff/features';
import type { VfxLiveLane } from '../host/protocol';
import type { VfxListEntry } from '../../../shared/api/methods-vfx';
import { PANEL_IDS } from '../../../shared/panels';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { IconButton, Select, type SelectOption } from '../kit';
import { setEntityValue } from '../scene/scene-edits';
import { particlesLanePath } from '../vfx-stack/effect-actions';
import { useVfxEffectList } from '../vfx-stack/effect-list';
import {
  connectPageInspectorVfxEffectList,
  pageInspectorVfxEffectList,
  pageVfxLive,
  pageVfxLiveDeps,
  pageVfxStack,
} from '../vfx-stack/page';
import { openVfxEffect } from '../vfx-stack/store';
import { connectVfxLive, liveLaneOf, useVfxLive } from '../vfx-stack/live';
import { Readout, Row } from './controls';
import type { ParamRowSpec } from './inspector-model';
import { ParamRow } from './ParamRow';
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

/** The generated rows of a lane's live params (global id `vfx.<entity>.<module>.<param>`). */
export function liveParamRows(entity: string, lane: VfxLiveLane): ParamRowSpec[] {
  return lane.decls.map((decl) => {
    const id = `vfx.${entity}.${decl.id}`;
    return { kind: 'param', key: id, label: decl.label, id, decl, midiSlot: null };
  });
}

/** This entity's live rows, or one muted line while there are no live values (no output). */
export function ParticlesLiveField(p: { entity: string; lane: VfxLiveLane | null }) {
  if (!p.lane || p.lane.decls.length === 0)
    return (
      <Row label="Live" rowKey={PARTICLES_LIVE_ROW}>
        <Readout muted tip="This entity's live values appear while the output runs its effect">
          Not running
        </Readout>
      </Row>
    );
  const lane = p.lane;
  return (
    <div data-testid="inspector-particles-live">
      {liveParamRows(p.entity, lane).map((row) => (
        <ParamRow key={row.key} row={row} value={lane.values[row.decl.id]} />
      ))}
    </div>
  );
}

/** The page rows: `vfx.live` while the Inspector is shown and this entity is the selected one. */
export function ParticlesLiveRows({ ctx }: { ctx: EntityRowCtx }) {
  const live = pageVfxLive();
  const id = ctx.entity.id;
  useEffect(
    () =>
      connectVfxLive(
        live,
        pageVfxLiveDeps(PANEL_IDS.inspector, (t) => t.entity === id),
      ),
    [live, id],
  );
  const st = useVfxLive(live);
  const c = ctx.entity.components.find((x) => x.type === 'particles');
  const name = typeof c?.data['lane'] === 'string' ? c.data['lane'] : null;
  return <ParticlesLiveField entity={id} lane={liveLaneOf(st, name, id)} />;
}
