/**
 * VI2 (plan vfx-entity-instances.md A "UI", Q1 (a), Q4 (a)): the Inspector's rows of a particles
 * entity's VFX params and Throttle. A row edits the entity's OVERRIDE, saved in the scene; the
 * effect file is only written by the row Menu's "Write to effect file".
 * - Drag: `vfx.preview` of this lane alone; released = one scene op (one undo step), then
 *   `vfx.previewEnd`. Esc puts the live value back and writes nothing. The drag holds the scene
 *   like any field drag (R412), and Play / Stop / a scene load under it ends it without a write.
 * - VO1: three params that are one colour are one row (ColorField + intensity) that writes, reverts
 *   and previews the three together; the R / G / B rows open under it.
 * - The field shows the live value (what a timeline holds, else what MIDI / `param.set` / the
 *   scene set). Three states: an overridden param has a bar at the row's left edge, the VFX
 *   panel's hollow dot and a pressed Menu button, and the filled dot shows that the live value is not the saved one (the lane's default: the override,
 *   else the effect's value; both from one `vfx.live` answer, so a late answer shows no dot).
 * - VR1: a double-click on an overridden number, or Backspace / Delete on it, is the Menu's Revert.
 *   vernia-ui resets only a number that is not the default already: an override shown with the
 *   effect's own value is removed by the Menu.
 */
import { useId, useState, type ReactNode } from 'react';
import { effectIdOfLane } from '@render-riff/features';
import type { ParamDecl, ParamValue } from '@render-riff/params';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { getEngineClient } from '../host/engine-client';
import type { VfxLiveLane } from '../host/protocol';
import { NumberField, Select } from '../kit';
import { ColorInput, ColorLabel } from '../vfx-stack/ColorParam';
import { colorView, groupColors, type ColorGroup, type Rgb } from '../vfx-stack/color-model';
import { writeEffectParams } from '../vfx-stack/effect-actions';
import type { EffectValues } from '../vfx-stack/effect-values';
import { pageVfxStack } from '../vfx-stack/page';
import { isShownText, numberFieldSpec } from '../vfx-stack/strip-model';
import { Row, Segmented, Toggle } from './controls';
import type { EntityRowCtx } from './EntityRows';
import { paramKey } from './inspector-model';
import { EmptyKeySlot } from './key-marker-wiring';
import {
  differsTextOf,
  OverrideBox,
  overrideMenuItems,
  useOverrideEdit,
  type OverrideIo,
  type OverridePart,
} from './override-row';
import { ParamKeyMarker } from './ParamRow';
import { overrideAt, particlesOf, THROTTLE_AT } from './particles-overrides';

export type { OverrideIo } from './override-row';

function pageIo(): OverrideIo {
  return {
    send: (c) => void getEngineClient().send(c),
    client: pageVfxStack().client,
    writeEffect: (effect, module, values, what) =>
      writeEffectParams(
        (req) => getEngineClient().request('vfx.call', req),
        effect,
        module,
        values,
        what,
      ),
    report: (message) => {
      console.warn(`[vfx] ${message}`);
      appendConsoleLog(getConsoleLog(), { level: 'warn', source: 'particles', message });
    },
  };
}

type RowProps = {
  ctx: EntityRowCtx;
  effect: string;
  io: OverrideIo;
  effectValues: EffectValues;
};

function OverrideRow(p: RowProps & { part: OverridePart }) {
  const { ctx, effect, io, part } = p;
  const { at, decl } = part;
  const id = `vfx.${ctx.entity.id}.${decl.id}`;
  const edit = useOverrideEdit({
    ctx,
    effect,
    io,
    label: decl.label,
    what: at.param,
    parts: [part],
  });
  const shown = edit.shown[0]!;
  const overridden = edit.overridden === 'all';

  const testId = `param-${paramKey(id)}`;
  let field: ReactNode;
  if (decl.type === 'bool') {
    field = (
      <Toggle
        on={shown === true}
        testId={testId}
        title={`${decl.label} on / off (${id})`}
        disabled={edit.readOnly}
        onClick={() => edit.commit([shown !== true])}
      />
    );
  } else if (decl.type === 'enum') {
    const pick = (v: string) => void (v !== shown && edit.commit([v]));
    field =
      decl.options.length <= 4 ? (
        <Segmented
          name={decl.label}
          options={decl.options}
          value={typeof shown === 'string' ? shown : undefined}
          onPick={pick}
          testId={(v) => `${testId}-${v}`}
          title={(v) => `${decl.label}: ${v} (${id})`}
          disabled={edit.readOnly}
        />
      ) : (
        <Select
          testId={testId}
          aria-label={decl.label}
          options={decl.options.map((o) => ({ value: o, label: o }))}
          value={String(shown)}
          disabled={edit.readOnly}
          onChange={pick}
        />
      );
  } else if (decl.type === 'float' || decl.type === 'int') {
    const spec = numberFieldSpec({ type: decl.type, min: decl.min, max: decl.max });
    const fit = (v: number) => (decl.type === 'int' ? Math.round(v) : v);
    const number = typeof shown === 'number' ? shown : 0;
    // what the row shows without its override (a Throttle that is not saved starts at 0)
    const without = at.module === undefined ? 0 : p.effectValues[decl.id];
    field = (
      <div className="rr-slider" data-testid={testId}>
        <NumberField
          testId={`${testId}-slider`}
          label={decl.label}
          value={number}
          step={spec.step}
          precision={spec.precision}
          unit={decl.unit}
          min={decl.min}
          max={decl.max}
          disabled={edit.readOnly}
          onDragStart={edit.begin}
          onDrag={(v) => edit.move([fit(v)])}
          onDragEnd={edit.end}
          onDragCancel={edit.cancel}
          onSubmit={(v) => {
            if (!isShownText(v, number, spec.precision)) edit.commit([fit(v)]);
          }}
          defaultValue={overridden && typeof without === 'number' ? without : undefined}
          onReset={() => edit.run('revert')}
        />
      </div>
    );
  }

  const source =
    at.module === undefined
      ? overridden
        ? 'saved on this entity'
        : 'not saved: starts at 0'
      : overridden
        ? 'overridden on this entity'
        : 'effect value';
  return (
    <Row
      label={decl.label}
      title={[id, decl.description, source].filter(Boolean).join(' — ')}
      rowKey={id}
    >
      <OverrideBox
        ctx={ctx}
        edit={edit}
        label={decl.label}
        source={source}
        differsText={differsTextOf(shown, edit.saved[0]!)}
        testId={testId}
        keepKey={paramKey(id)}
        items={overrideMenuItems({
          throttle: at.module === undefined,
          effect,
          overridden,
          asSaved: edit.asSaved,
        })}
        marker={
          decl.type !== 'float' && decl.type !== 'int' ? null : edit.readOnly ? (
            <EmptyKeySlot testId={`param-key-${paramKey(id)}`} />
          ) : (
            <ParamKeyMarker
              param={id}
              label={decl.label}
              shown={() => shown as number}
              testId={`param-key-${paramKey(id)}`}
            />
          )
        }
      >
        {field}
      </OverrideBox>
    </Row>
  );
}

const LETTERS = ['R', 'G', 'B'] as const;

/** VO1: a colour's row and, opened, the rows of its three params. */
function ColorOverrideRows(p: RowProps & { color: ColorGroup<OverridePart> }) {
  const { ctx, effect, io, color } = p;
  const module = color.rgb[0].at.module!;
  const id = `vfx.${ctx.entity.id}.${module}.${color.name}`;
  const label = `${module} ${color.name}`;
  const edit = useOverrideEdit({ ctx, effect, io, label, what: color.name, parts: color.rgb });
  const [open, setOpen] = useState(false);
  const channelsId = useId();
  const testId = `param-${paramKey(id)}`;
  const rgb = edit.shown.map(Number) as unknown as Rgb;
  const max = Math.min(
    ...color.rgb.map((c) => (c.decl.type === 'float' ? (c.decl.max ?? Infinity) : Infinity)),
  );
  const own = LETTERS.filter((_, i) => edit.overrides[i] !== undefined);
  const source =
    edit.overridden === 'none'
      ? 'effect value'
      : edit.overridden === 'all'
        ? 'overridden on this entity'
        : `only ${own.join(', ')} overridden on this entity`;
  const text = (v: Rgb) => {
    const c = colorView(v);
    return `${c.hex} x ${Number(c.intensity.toFixed(2))}`;
  };
  const saved = edit.saved.map(Number) as unknown as Rgb;
  return (
    <>
      <Row
        label={
          <ColorLabel
            text={label}
            open={open}
            onToggle={() => setOpen(!open)}
            controls={channelsId}
            testId={`${testId}-open`}
          />
        }
        title={[id, 'linear colour x intensity', source].join(' — ')}
        rowKey={id}
      >
        <OverrideBox
          ctx={ctx}
          edit={edit}
          label={label}
          source={source}
          differsText={`live: ${text(rgb)} (saved: ${text(saved)})`}
          testId={testId}
          keepKey={paramKey(id)}
          items={overrideMenuItems({
            throttle: false,
            effect,
            overridden: edit.overridden !== 'none',
            asSaved: edit.asSaved,
          })}
          // a key is on one param: the R / G / B rows have the markers
          marker={<EmptyKeySlot testId={`param-key-${paramKey(id)}`} />}
        >
          <ColorInput
            rgb={rgb}
            max={Number.isFinite(max) ? max : undefined}
            label={label}
            testId={testId}
            disabled={edit.readOnly}
            edit={{ ...edit, commit: (v) => void edit.commit(v) }}
          />
        </OverrideBox>
      </Row>
      <div id={channelsId} className="rr-color-channels" hidden={!open}>
        {open
          ? color.rgb.map((part) => (
              <OverrideRow
                key={part.decl.id}
                ctx={ctx}
                effect={effect}
                io={io}
                effectValues={p.effectValues}
                part={part}
              />
            ))
          : null}
      </div>
    </>
  );
}

const throttleDecl = (saved: number): ParamDecl => ({
  id: THROTTLE_AT.param,
  label: 'Throttle',
  type: 'float',
  default: saved,
  min: 0,
  max: 1,
  description: 'Spawn rate = base x Throttle^2',
});

/** The rows of a running lane: the Throttle, then every live param of the effect. */
export function ParticlesOverrideRows(p: {
  ctx: EntityRowCtx;
  lane: VfxLiveLane;
  /** The effect's own values (absent / not known yet: no reset from the field). */
  effectValues?: EffectValues;
  io?: OverrideIo;
}) {
  const { ctx, lane } = p;
  const io = p.io ?? pageIo();
  const name = particlesOf(ctx.entity)?.data['lane'];
  if (typeof name !== 'string') return null;
  const base = { ctx, io, effect: effectIdOfLane(name), effectValues: p.effectValues ?? {} };
  const key = (id: string) => `${ctx.entity.id}.${id}`;
  const parts = lane.decls.map((decl): OverridePart => ({
    at: overrideAt(decl.id),
    decl,
    value: lane.values[decl.id] ?? (decl.default as ParamValue),
    timeline: lane.held?.[decl.id],
  }));
  return (
    <>
      {lane.throttle && (
        <OverrideRow
          {...base}
          key={key(THROTTLE_AT.param)}
          part={{
            at: THROTTLE_AT,
            decl: throttleDecl(lane.throttle.default),
            value: lane.throttle.value,
            timeline: lane.throttle.held,
          }}
        />
      )}
      {groupColors(
        parts,
        (x) => (x.decl.type === 'float' ? x.decl.color : undefined),
        (x) => x.at.module ?? '',
      ).map((x) =>
        'one' in x ? (
          <OverrideRow {...base} key={key(x.one.decl.id)} part={x.one} />
        ) : (
          <ColorOverrideRows
            {...base}
            key={key(`${x.color.rgb[0].at.module} ${x.color.name}`)}
            color={x.color}
          />
        ),
      )}
    </>
  );
}
