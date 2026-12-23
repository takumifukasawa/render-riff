/**
 * VI2 / VO1: what the Inspector's override rows share (ParticlesOverrideRows.tsx; the columns also
 * MeshRows.tsx): the editing of
 * one overridable value, or of the three params of a colour together (`useOverrideEdit`), and the
 * columns around the field (`OverrideBox`): dot | field | key marker | Keep | Menu.
 */
import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import type { ParamDecl, ParamValue } from '@render-riff/params';
import type { ScenePath } from '@render-riff/scene';
import type { EngineCommand } from '../host/protocol';
import { DropdownMenu, Tooltip, type MenuItem } from '../kit';
import { beginSceneGestureLock, type SceneGestureLock } from '../scene/scene-edits';
import { liveDotText, sameLive } from '../vfx-stack/live';
import { fieldReadOnly, KeepButton, type EntityRowCtx } from './EntityRows';
import {
  clearOverride,
  overrideOf,
  overridePath,
  particlesOf,
  saveOverride,
  type OverrideAt,
  type OverrideValue,
} from './particles-overrides';
import './particles-overrides.css';

export type OverrideIo = {
  send: (c: EngineCommand) => void;
  /** This window's preview client. */
  client: string;
  /**
   * Write params of one module of an effect file as one apply (`what`: their name in its history);
   * resolves why they were not written (null: written).
   */
  writeEffect: (
    effect: string,
    module: string,
    values: Readonly<Record<string, OverrideValue>>,
    what: string,
  ) => Promise<string | null>;
  report: (message: string) => void;
};

/**
 * How long a saved value is shown until the lane answers with it: two `vfx.live` periods (2 Hz)
 * and the way there. An override the effect drops never comes back: the field then shows the lane.
 */
const HOLD_MS = 1500;

export function overrideMenuItems(p: {
  /** The Throttle: it has no effect value. */
  throttle: boolean;
  effect: string;
  overridden: boolean;
  /** The value shown is the one the lane starts at. */
  asSaved: boolean;
}): MenuItem[] {
  if (p.throttle)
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
            tip: `Every entity using ${p.effect} without its own value here changes; the override here is removed`,
          }
        : { enabled: false, reason: 'The effect file already has this value' }),
    },
  ];
}

/** One param of a row. */
export type OverridePart = {
  at: OverrideAt;
  /** The lane's declaration; `default` = the saved value (override, else the effect's). */
  decl: ParamDecl;
  /** The live value under any timeline hold, and what a timeline shows over it. */
  value: ParamValue;
  timeline: ParamValue | undefined;
};

/** Which of a row's params the entity overrides. */
export type Overridden = 'all' | 'some' | 'none';

export type OverrideEdit = {
  readOnly: boolean;
  /** The values the row shows, one per part. */
  shown: readonly ParamValue[];
  saved: readonly ParamValue[];
  overrides: readonly (OverrideValue | undefined)[];
  overridden: Overridden;
  /** The live value shown is not the saved one (never while an edit is on its way). */
  differs: boolean;
  /** The value below a timeline's hold is the one the lane starts at. */
  asSaved: boolean;
  paths: readonly ScenePath[];
  commit: (values: readonly OverrideValue[]) => boolean;
  begin: () => void;
  move: (values: readonly OverrideValue[]) => void;
  end: () => void;
  cancel: () => void;
  /** A Menu item. */
  run: (item: string) => void;
};

type Values = readonly OverrideValue[];
type Drag = {
  lock: SceneGestureLock;
  /** The values shown at its start, and the live ones below a timeline's hold. */
  from: readonly ParamValue[];
  live: readonly ParamValue[];
  values: Values | null;
};

const sameAll = (a: readonly ParamValue[], b: readonly ParamValue[]): boolean =>
  a.every((v, i) => sameLive(v, b[i]!));

/** Forget `state` at its `until` (null: not timed). */
function useExpiry<T extends { until: number | null }>(
  state: T | null,
  set: Dispatch<SetStateAction<T | null>>,
): void {
  useEffect(() => {
    if (!state || state.until === null) return;
    const t = setTimeout(
      () => set((now) => (now === state ? null : now)),
      Math.max(0, state.until - Date.now()),
    );
    return () => clearTimeout(t);
  }, [state, set]);
}

export function useOverrideEdit(p: {
  ctx: EntityRowCtx;
  effect: string;
  io: OverrideIo;
  /** The row's name (undo labels) and the name of its param(s) in the effect's history. */
  label: string;
  what: string;
  /** One value, or params of one module. */
  parts: readonly OverridePart[];
}): OverrideEdit {
  const { ctx, io, effect, parts, label } = p;
  const { store } = ctx;
  const entity = ctx.entity.id;
  const component = particlesOf(ctx.entity)!;
  const ats = parts.map((x) => x.at);
  const paths = ats.map((at) => overridePath(component, at));
  const readOnly = paths.some((path) => fieldReadOnly(ctx, path));
  const overrides = ats.map((at) => overrideOf(component, at));
  const saved = parts.map((x) => x.decl.default as ParamValue);
  /**
   * After Esc: the live values from before the drag, until the lane answers with them. Its last
   * answer may be a previewed value, which the next edit must not start from.
   */
  const [restored, setRestored] = useState<{ values: readonly ParamValue[]; until: number } | null>(
    null,
  );
  const answered = parts.map((x) => x.value);
  if (restored && sameAll(answered, restored.values)) setRestored(null);
  useExpiry(restored, setRestored);
  const live = restored ? restored.values : answered;

  /** The user's values while dragging (`until` null) and until the lane answers with them. */
  const [hold, setHold] = useState<{ values: Values; until: number | null } | null>(null);
  if (hold && hold.until !== null && sameAll(live, hold.values) && sameAll(saved, hold.values))
    setHold(null);
  useExpiry(hold, setHold);

  const shown = hold ? hold.values : parts.map((x, i) => x.timeline ?? live[i]!);
  const below = hold ? hold.values : live;

  const commit = (values: Values): boolean => {
    let ok = true;
    // already the saved values: nothing to save, but the live ones may be others (MIDI)
    if (overrides.every((o, i) => o !== undefined && sameLive(o, values[i]!)))
      values.forEach((value, i) =>
        io.send({ type: 'param.set', id: `vfx.${entity}.${parts[i]!.decl.id}`, value }),
      );
    else ok = saveOverride(store, entity, ats, values, `Set ${label}`);
    setHold(ok ? { values, until: Date.now() + HOLD_MS } : null);
    return ok;
  };

  const drag = useRef<Drag | null>(null);
  const endDrag = (keep: boolean) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    const held = d.lock.held();
    d.lock.release();
    const ok =
      keep && held && !!d.values && d.values.some((v, i) => v !== d.from[i]) && commit(d.values);
    for (const at of ats)
      io.send({
        type: 'vfx.previewEnd',
        name: effect,
        ...at,
        lane: entity,
        client: io.client,
        restore: !ok,
      });
    if (ok) return;
    setHold(null);
    if (d.values) setRestored({ values: d.live, until: Date.now() + HOLD_MS });
  };
  // the row goes away under a drag (another selection, the output closed): as Esc
  const abandon = useRef(() => {});
  useEffect(() => {
    abandon.current = () => endDrag(false);
  });
  useEffect(() => () => abandon.current(), []);

  const count = overrides.filter((o) => o !== undefined).length;
  const run = (item: string) => {
    if (item === 'revert') {
      setHold(null);
      clearOverride(store, entity, ats, `Revert ${label}`);
    } else if (item === 'write' && ats[0]!.module !== undefined) {
      // under a timeline: the value below its hold, as the VFX panel's "Write live value to file"
      const values = Object.fromEntries(
        parts.map((x, i) => {
          const v = below[i] as OverrideValue;
          return [x.at.param, x.decl.type === 'int' ? Math.round(v as number) : v];
        }),
      );
      void io.writeEffect(effect, ats[0]!.module, values, p.what).then((why) => {
        if (why === null) {
          if (count > 0)
            clearOverride(store, entity, ats, `Use effect value of ${label}`, overrides);
        } else
          io.report(
            `${label} was not written to effect ${effect}: ${why}` +
              (count > 0 ? ' (the override stays)' : ''),
          );
      });
    }
  };

  return {
    readOnly,
    shown,
    saved,
    overrides,
    overridden: count === 0 ? 'none' : count === parts.length ? 'all' : 'some',
    differs: !hold && !sameAll(shown, saved),
    asSaved: sameAll(below, saved),
    paths,
    commit,
    begin: () => {
      const lock = beginSceneGestureLock(store, `Drag ${label}`);
      drag.current = lock && { lock, from: shown, live, values: null };
    },
    move: (values) => {
      const d = drag.current;
      if (!d || !d.lock.held()) return;
      d.values = values;
      setHold({ values, until: null });
      ats.forEach((at, i) =>
        io.send({
          type: 'vfx.preview',
          name: effect,
          ...at,
          value: values[i] as number,
          lane: entity,
          client: io.client,
        }),
      );
    },
    end: () => endDrag(true),
    cancel: () => endDrag(false),
    run,
  };
}

/**
 * The row's columns. The first shows one dot, as the VFX panel's param rows: filled = the live value
 * is not the saved one, else hollow = the entity overrides the param (dashed: only some channels of
 * a colour). An overridden row also has a bar at its left edge (particles-overrides.css), so it
 * is seen at once and next to a filled dot too.
 */
export function OverrideBox(p: {
  ctx: EntityRowCtx;
  edit: Pick<OverrideEdit, 'overridden' | 'differs' | 'readOnly' | 'paths' | 'run'>;
  label: string;
  /** What the row's value is ("overridden on this entity"): the Menu's and the dot's text. */
  source: string;
  /** The filled dot's text. */
  differsText: string;
  testId: string;
  keepKey: string;
  items: MenuItem[];
  marker: ReactNode;
  children: ReactNode;
}) {
  const { edit, testId, source } = p;
  return (
    <div
      className="rr-override"
      data-overridden={{ all: 'true', some: 'partial', none: undefined }[edit.overridden]}
      data-live-differs={edit.differs || undefined}
    >
      <span className="rr-override-live">
        {edit.differs ? (
          <Tooltip text={p.differsText}>
            <span
              className="rr-vfx-live-dot"
              role="img"
              aria-label={p.differsText}
              data-testid={`${testId}-live`}
            />
          </Tooltip>
        ) : (
          edit.overridden !== 'none' && (
            // no Tooltip of its own: the row's tip, which has the text, opens over it
            <span
              className="rr-vfx-own-dot"
              role="img"
              aria-label={source}
              data-testid={`${testId}-own`}
            />
          )
        )}
      </span>
      <div className="rr-override-field">{p.children}</div>
      {p.marker}
      {p.ctx.keep && (
        <KeepButton
          ctx={p.ctx}
          path={edit.paths[0]!}
          also={edit.paths.slice(1)}
          rowKey={p.keepKey}
        />
      )}
      <DropdownMenu
        variant="ghost"
        className="rr-override-menu"
        data-testid={`${testId}-menu`}
        aria-pressed={edit.overridden !== 'none'}
        aria-label={`${p.label}: ${source}`}
        tip={source}
        disabled={edit.readOnly}
        menuLabel={`${p.label} actions`}
        menuTestId={`${testId}-menu-list`}
        items={p.items}
        onRun={edit.run}
      >
        ⋯
      </DropdownMenu>
    </div>
  );
}

/** The filled dot's text of one value. */
export const differsTextOf = (shown: ParamValue, saved: ParamValue): string =>
  `${liveDotText(shown)} (saved: ${String(saved)})`;
