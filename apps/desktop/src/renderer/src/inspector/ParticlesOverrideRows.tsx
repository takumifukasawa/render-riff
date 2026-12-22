/**
 * VI2 (plan vfx-entity-instances.md A "UI", Q1 (a), Q4 (a)): the Inspector's rows of a particles
 * entity's VFX params and Throttle. A row edits the entity's OVERRIDE, saved in the scene; the
 * effect file is only written by the row Menu's "Write to effect file".
 * - Drag: `vfx.preview` of this lane alone; released = one scene op (one undo step), then
 *   `vfx.previewEnd`. Esc puts the live value back and writes nothing. The drag holds the scene
 *   like any field drag (R412), and Play / Stop / a scene load under it ends it without a write.
 * - The field shows the live value (what a timeline holds, else what MIDI / `param.set` / the
 *   scene set). Three states: the Menu button is pressed for an overridden param, and the VFX
 *   panel's dot shows that the live value is not the saved one (the lane's default: the override,
 *   else the effect's value; both from one `vfx.live` answer, so a late answer shows no dot).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { effectIdOfLane } from '@render-riff/features';
import type { ParamDecl, ParamValue } from '@render-riff/params';
import { appendConsoleLog, getConsoleLog } from '../console/console-log';
import { getEngineClient } from '../host/engine-client';
import type { EngineCommand, VfxLiveLane } from '../host/protocol';
import { DropdownMenu, NumberField, Select, Tooltip, type MenuItem } from '../kit';
import { beginSceneGestureLock, type SceneGestureLock } from '../scene/scene-edits';
import { writeEffectParam } from '../vfx-stack/effect-actions';
import { liveDotText, sameLive } from '../vfx-stack/live';
import { pageVfxStack } from '../vfx-stack/page';
import { numberFieldSpec } from '../vfx-stack/strip-model';
import { Row, Segmented, Toggle } from './controls';
import { fieldReadOnly, KeepButton, type EntityRowCtx } from './EntityRows';
import { paramKey } from './inspector-model';
import { EmptyKeySlot } from './key-marker-wiring';
import { ParamKeyMarker } from './ParamRow';
import {
  clearOverride,
  overrideAt,
  overrideOf,
  overridePath,
  particlesOf,
  saveOverride,
  THROTTLE_AT,
  type OverrideAt,
  type OverrideValue,
} from './particles-overrides';
import './particles-overrides.css';

export type OverrideIo = {
  send: (c: EngineCommand) => void;
  /** This window's preview client. */
  client: string;
  /** Write one param of an effect file; resolves why it was not written (null: written). */
  writeEffect: (
    effect: string,
    at: { module: string; param: string },
    value: OverrideValue,
  ) => Promise<string | null>;
  report: (message: string) => void;
};

function pageIo(): OverrideIo {
  return {
    send: (c) => void getEngineClient().send(c),
    client: pageVfxStack().client,
    writeEffect: (effect, at, value) =>
      writeEffectParam((req) => getEngineClient().request('vfx.call', req), effect, at, value),
    report: (message) => {
      console.warn(`[vfx] ${message}`);
      appendConsoleLog(getConsoleLog(), { level: 'warn', source: 'particles', message });
    },
  };
}

/**
 * How long a saved value is shown until the lane answers with it: two `vfx.live` periods (2 Hz)
 * and the way there. An override the effect drops never comes back: the field then shows the lane.
 */
const HOLD_MS = 1500;

export function overrideMenuItems(p: {
  at: OverrideAt;
  effect: string;
  overridden: boolean;
  /** The value shown is the one the lane starts at. */
  asSaved: boolean;
}): MenuItem[] {
  if (p.at.module === undefined)
    return [
      {
        id: 'revert',
        label: 'Revert',
        testId: 'param-override-revert',
        ...(p.overridden
          ? { tip: 'Remove the saved Throttle: this entity starts at 0' }
          : { enabled: false, reason: 'No Throttle is saved on this entity (it starts at 0)' }),
      },
    ];
  return [
    {
      id: 'revert',
      label: 'Revert to effect value',
      testId: 'param-override-revert',
      ...(p.overridden
        ? { tip: 'Remove the override saved on this entity' }
        : { enabled: false, reason: 'This entity already uses the effect value' }),
    },
    {
      id: 'write',
      label: 'Write to effect file',
      testId: 'param-override-write',
      ...(p.overridden || !p.asSaved
        ? {
            tip: `Every entity using ${p.effect} without its own value of this param changes; the override here is removed`,
          }
        : { enabled: false, reason: 'The effect file already has this value' }),
    },
  ];
}

type Drag = { lock: SceneGestureLock; from: number; value: number };

type OverrideRowProps = {
  ctx: EntityRowCtx;
  effect: string;
  at: OverrideAt;
  /** The lane's declaration; `default` = the saved value (override, else the effect's). */
  decl: ParamDecl;
  /** The live value under any timeline hold, and what a timeline shows over it. */
  value: ParamValue;
  timeline: ParamValue | undefined;
  io: OverrideIo;
};

function OverrideRow(p: OverrideRowProps) {
  const { ctx, at, decl, io, effect } = p;
  const { store } = ctx;
  const entity = ctx.entity.id;
  const id = `vfx.${entity}.${decl.id}`;
  const component = particlesOf(ctx.entity)!;
  const path = overridePath(component, at);
  const readOnly = fieldReadOnly(ctx, path);
  const override = overrideOf(component, at);
  const saved = decl.default as ParamValue;

  /** The user's value while dragging (`until` null) and until the lane answers with it. */
  const [hold, setHold] = useState<{ value: OverrideValue; until: number | null } | null>(null);
  if (hold && hold.until !== null && sameLive(p.value, hold.value) && sameLive(saved, hold.value))
    setHold(null);
  useEffect(() => {
    if (!hold || hold.until === null) return;
    const t = setTimeout(
      () => setHold((h) => (h === hold ? null : h)),
      Math.max(0, hold.until - Date.now()),
    );
    return () => clearTimeout(t);
  }, [hold]);

  const shown = hold ? hold.value : (p.timeline ?? p.value);
  const differs = !hold && !sameLive(shown, saved);

  const commit = (value: OverrideValue): boolean => {
    let ok = true;
    // already the saved value: nothing to save, but the live value may be another one (MIDI)
    if (override !== undefined && sameLive(override, value))
      io.send({ type: 'param.set', id, value });
    else ok = saveOverride(store, entity, at, value, `Set ${decl.label}`);
    setHold(ok ? { value, until: Date.now() + HOLD_MS } : null);
    return ok;
  };

  const drag = useRef<Drag | null>(null);
  const endPreview = (restore: boolean) =>
    io.send({
      type: 'vfx.previewEnd',
      name: effect,
      ...at,
      lane: entity,
      client: io.client,
      restore,
    });
  const endDrag = (keep: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const held = d.lock.held();
    d.lock.release();
    const ok = keep && held && d.value !== d.from && commit(d.value);
    endPreview(!ok);
    if (!ok) setHold(null);
  };
  // the row goes away under a drag (another selection, the output closed): as Esc
  const abandon = useRef(() => {});
  useEffect(() => {
    abandon.current = () => endDrag(false);
  });
  useEffect(() => () => abandon.current(), []);

  const testId = `param-${paramKey(id)}`;
  let field: ReactNode;
  if (decl.type === 'bool') {
    field = (
      <Toggle
        on={shown === true}
        testId={testId}
        title={`${decl.label} on / off (${id})`}
        disabled={readOnly}
        onClick={() => commit(shown !== true)}
      />
    );
  } else if (decl.type === 'enum') {
    const pick = (v: string) => void (v !== shown && commit(v));
    field =
      decl.options.length <= 4 ? (
        <Segmented
          name={decl.label}
          options={decl.options}
          value={typeof shown === 'string' ? shown : undefined}
          onPick={pick}
          testId={(v) => `${testId}-${v}`}
          title={(v) => `${decl.label}: ${v} (${id})`}
          disabled={readOnly}
        />
      ) : (
        <Select
          testId={testId}
          aria-label={decl.label}
          options={decl.options.map((o) => ({ value: o, label: o }))}
          value={String(shown)}
          disabled={readOnly}
          onChange={pick}
        />
      );
  } else if (decl.type === 'float' || decl.type === 'int') {
    const spec = numberFieldSpec({ type: decl.type, min: decl.min, max: decl.max });
    const fit = (v: number) => (decl.type === 'int' ? Math.round(v) : v);
    const number = typeof shown === 'number' ? shown : 0;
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
          disabled={readOnly}
          onDragStart={() => {
            const lock = beginSceneGestureLock(store, `Drag ${decl.label}`);
            drag.current = lock && { lock, from: number, value: number };
          }}
          onDrag={(raw) => {
            const d = drag.current;
            if (!d || !d.lock.held()) return;
            d.value = fit(raw);
            setHold({ value: d.value, until: null });
            io.send({
              type: 'vfx.preview',
              name: effect,
              ...at,
              value: d.value,
              lane: entity,
              client: io.client,
            });
          }}
          onDragEnd={() => endDrag(true)}
          onDragCancel={() => endDrag(false)}
          onSubmit={(v) => void commit(fit(v))}
        />
      </div>
    );
  }

  const run = (item: string) => {
    if (item === 'revert') {
      setHold(null);
      clearOverride(store, entity, at, `Revert ${decl.label}`);
    } else if (item === 'write' && at.module !== undefined) {
      // under a timeline: the value below its hold, as the VFX panel's "Write live value to file"
      const live = (hold ? hold.value : p.value) as OverrideValue;
      const value = decl.type === 'int' ? Math.round(live as number) : live;
      void io.writeEffect(effect, { module: at.module, param: at.param }, value).then((why) => {
        if (why === null) {
          if (override !== undefined)
            clearOverride(store, entity, at, `Use effect value of ${decl.label}`, override);
        } else
          io.report(
            `${decl.label} was not written to effect ${effect}: ${why}` +
              (override !== undefined ? ' (the override stays)' : ''),
          );
      });
    }
  };

  const overridden = override !== undefined;
  const source =
    at.module === undefined
      ? overridden
        ? 'saved on this entity'
        : 'not saved: starts at 0'
      : overridden
        ? 'overridden on this entity'
        : 'effect value';
  const differsText = `${liveDotText(shown)} (saved: ${String(saved)})`;
  return (
    <Row
      label={decl.label}
      title={[id, decl.description, source].filter(Boolean).join(' — ')}
      rowKey={id}
    >
      <div
        className="rr-override"
        data-overridden={overridden || undefined}
        data-live-differs={differs || undefined}
      >
        <span className="rr-override-live">
          {differs && (
            <Tooltip text={differsText}>
              <span
                className="rr-vfx-live-dot"
                role="img"
                aria-label={differsText}
                data-testid={`${testId}-live`}
              />
            </Tooltip>
          )}
        </span>
        <div className="rr-override-field">{field}</div>
        {decl.type !== 'float' && decl.type !== 'int' ? null : readOnly ? (
          <EmptyKeySlot testId={`param-key-${paramKey(id)}`} />
        ) : (
          <ParamKeyMarker
            param={id}
            label={decl.label}
            shown={() => shown as number}
            testId={`param-key-${paramKey(id)}`}
          />
        )}
        {ctx.keep && <KeepButton ctx={ctx} path={path} rowKey={paramKey(id)} />}
        <DropdownMenu
          variant="ghost"
          className="rr-override-menu"
          data-testid={`${testId}-menu`}
          aria-pressed={overridden}
          aria-label={`${decl.label}: ${source}`}
          tip={source}
          disabled={readOnly}
          menuLabel={`${decl.label} actions`}
          menuTestId={`${testId}-menu-list`}
          items={overrideMenuItems({
            at,
            effect,
            overridden,
            asSaved: sameLive(hold ? hold.value : p.value, saved),
          })}
          onRun={run}
        >
          ⋯
        </DropdownMenu>
      </div>
    </Row>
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
  io?: OverrideIo;
}) {
  const { ctx, lane } = p;
  const io = p.io ?? pageIo();
  const name = particlesOf(ctx.entity)?.data['lane'];
  if (typeof name !== 'string') return null;
  const base = { ctx, io, effect: effectIdOfLane(name) };
  const key = (id: string) => `${ctx.entity.id}.${id}`;
  return (
    <>
      {lane.throttle && (
        <OverrideRow
          {...base}
          key={key(THROTTLE_AT.param)}
          at={THROTTLE_AT}
          decl={throttleDecl(lane.throttle.default)}
          value={lane.throttle.value}
          timeline={lane.throttle.held}
        />
      )}
      {lane.decls.map((decl) => (
        <OverrideRow
          {...base}
          key={key(decl.id)}
          at={overrideAt(decl.id)}
          decl={decl}
          value={lane.values[decl.id] ?? (decl.default as ParamValue)}
          timeline={lane.held?.[decl.id]}
        />
      ))}
    </>
  );
}
