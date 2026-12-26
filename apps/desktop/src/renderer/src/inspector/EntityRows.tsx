/**
 * The rows of a selected scene entity's inspector sections (SC03; specs in entity-sections.ts):
 * Entity (A401: the type header = icon + type label + sub-type dropdown, the name, Add
 * Component), Transform (position, rotation as the stored Euler degrees, scale), the
 * actor's section and the component sections of the app's registry (`getComponentSections()`,
 * keyed by actor / component type id; mesh = colour, light = colour / intensity (T414), cast
 * shadows (T415); the light's kind is its sub-type, switched in the header). A type registers its
 * section with `registerComponentSection(getComponentSections(), {...})`; a type without one
 * shows a read-only summary (or an Enabled toggle when its data has `enabled`). Every typed entry
 * is one transaction, every drag-scrub one coalesced transaction (Escape cancels it).
 * Runtime-layer entities are shown read-only. An entity with a Missing role stays editable (V604);
 * only a Missing component's data is locked (its summary row is read-only).
 *
 * C401 cameras: Camera (Live = a virtual camera of the scene, default blend, lens), Virtual Camera
 * (enabled, lens, blend-in), the capture camera (the iPhone Camera: enabled, blend-in, lens from
 * the capture; "Driven by capture" in Transform, read-only), Orbit (target, distance / yaw / pitch
 * as numbers or `param <id>`, lag) and Follow (target, lags); the "Camera warnings" section lists
 * what breaks the line-up with the real image (packages/scene `cameraWarnings`).
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createScaleLock } from './scale-lock';
import {
  takesMaterial,
  roleLabel,
  TIMELINE_DIRECTOR_COMPONENT,
  roleIcon,
  componentById,
  componentEnabled,
  DEFAULT_CAMERA_BLEND,
  findComponent,
  isMissingRole,
  isSdfMapFile,
  mainCamera,
  sceneCameraList,
  isKept,
  PROJECT_COMPONENT_OWNER,
  primaryData,
  primaryDataPath,
  shownDataValue,
  type ComponentItem,
  type Entity,
  type KeepMark,
  type Vec3,
  type JsonObject,
  type PropMeta,
  type ScenePath,
} from '@render-riff/scene';
import { ActorIcon } from '../hierarchy/actor-icons';
import { appSceneRegistry } from '../scene/app-registry';
import { useEngineEvent } from '../host/engine-client';
import { openScriptInEditor } from '../scripts/open-script';
import { isScriptDrivenPath } from '../scripts/script-overrides';
import { fieldPathOfRow, keepPathOfRow } from './keep-paths';
import type { MarkerField } from '../timeline/key-field';
import { markerFieldOfRow } from './key-marker-rows';
import { EmptyKeySlot, RowKeyMarker } from './key-marker-wiring';
import { shownFieldValue } from '../timeline/record-session';
import { PANEL_IDS } from '../../../shared/panels';
import { execCommand } from '../commands/registry';
import { getWindowCommands } from '../commands/window-commands';
import { getFunctionSessions, sdfMapFunctionId } from '../editor/functions/app-functions';
import { selectFunctionSessions } from '../editor/functions/sessions';
import { beginFieldDrag, setFieldValue, useFieldDrag } from '../edit/field-edit';
import { fieldRecordable } from '../timeline/record-session';
import {
  addComponent,
  clearCameraLive,
  removeComponent,
  renameEntity,
  setActorEnabled,
  setComponentEnabled,
  setActorSubType,
  setEntityValue,
} from '../scene/scene-edits';
import { roleSub, roleTypeDef } from '../scene/role-def';
import { sdfMapRefusalOf, useSceneRefusal } from '../scene/scene-refusals';
import type { EditorScene } from '../scene/scene-store';
import { fieldDropProps } from '../project/project-dnd';
import {
  Button,
  ColorField,
  decimalsOf,
  DropdownMenu,
  NumberField,
  Select,
  Slider,
  TextField,
  Tooltip,
  VectorField,
  type MenuItem,
  type SelectOption,
} from '../kit';
import { SCENE_RESTART_COMMAND } from '../ui/restart-commands';
import { clampProp, colorOfHex, hexOfColor, numberStepOf, refOptions } from './prop-values';
import { Note, PressButton, Readout, Row, Toggle } from './controls';
import { DirectorPreviewRow, DirectorTimelineRow } from './DirectorRows';
import {
  ADD_COMPONENT_ROW,
  addableComponentTypes,
  CAMERA_WARNINGS_ROW,
  CAPTURE_CAMERA_SECTION,
  DIRECTOR_PREVIEW_ROW,
  DRIVEN_ROW,
  SCRIPT_DRIVEN_ROW,
  TIMELINE_DRIVEN_ROW,
  SCRIPT_CHANGED_ROW,
  INACTIVE_ROW,
  SCRIPT_OPEN_ROW,
  propRowKey,
  LIVE_LOCK_ROW,
  componentSummary,
  createComponentSections,
  ENABLED_KEYWORDS,
  registerComponentSection,
  REMOVE_COMPONENT_ROW,
  COMPONENT_ENABLED_ROW,
  SUMMARY_ROW,
  TYPE_ROW,
  type ComponentSectionRegistry,
} from './entity-sections';
import type { SectionSpec } from './inspector-model';
import {
  MESH_MATERIAL_ROWS,
  MeshMaterialRow,
  MeshParamRow,
  meshRowTip,
  MeshValueBox,
} from './MeshRows';
import { meshParamOfRow } from './mesh-values';
import { registerPostProcessSections } from './PostProcessRows';
import { PARTICLES_LIVE_ROW, ParticlesEffectRow, ParticlesLiveRows } from './ParticlesRows';

export type EntityRowCtx = {
  /** SA04b: in Play with the scripts' effective values of its overridden fields. */
  entity: Entity;
  store: EditorScene;
  readOnly: boolean;
  /**
   * SA04b (decision 0023): the fields of this entity a script writes now (Play; `transform.t`,
   * `components.<id>.data.<key>`): a control editing one is read-only (`fieldReadOnly`).
   */
  scriptFields?: readonly string[];
  /**
   * TL11: the fields the timeline layer holds (Play and Edit Preview): read-only too, unless
   * `recording` and the field can record (TBR3a, decision 0031 B2-1 / B2-2).
   */
  timelineFields?: readonly string[];
  /** TBR3a: Record is active for this entity (on, not suspended, the first selected, authored). */
  recording?: boolean;
  /**
   * SA07: set in Play for an authored entity: the values marked "Keep after Stop" (a row with a
   * path shows its Keep button; `keep-paths.ts`).
   */
  keep?: readonly KeepMark[];
  /** SA01: the component item a component section's rows edit (its stable id). */
  componentId?: string;
  /** M1c: the row's key marker, for a row that places it in its own columns (`OverrideBox`). */
  marker?: ReactNode;
};

/**
 * SA01: the component item of type `type` a row edits: the section's item (`ctx.componentId`),
 * else the first of that type.
 */
const rowComponent = (ctx: EntityRowCtx, type: string): ComponentItem | undefined =>
  (ctx.componentId !== undefined ? componentById(ctx.entity, ctx.componentId) : undefined) ??
  findComponent(ctx.entity, type);
export type EntityRowRender = (ctx: EntityRowCtx) => ReactNode;

/**
 * SA04b: a control editing `path` is read-only (the row, or a script writes that field). TL11 /
 * TBR3a (0031 B2-2): a timeline-held field too, unless Record is active and the field can record
 * (its edit then becomes a key; edit/field-edit.ts routes it).
 */
export const fieldReadOnly = (ctx: EntityRowCtx, path: ScenePath): boolean => {
  if (ctx.readOnly) return true;
  if (isScriptDrivenPath(ctx.timelineFields, path))
    return !(ctx.recording && fieldRecordable(appSceneRegistry, ctx.entity, path));
  return isScriptDrivenPath(ctx.scriptFields, path);
};

/** TBR3a: the field-edit options of a row (the shown entity = the record's start values). */
const fieldOpts = (ctx: EntityRowCtx, step?: number) => ({
  shown: ctx.entity,
  ...(step !== undefined ? { step } : {}),
});

const NO_DATA: JsonObject = {};
/** V602: the row entity's role data (decision 0024 accessors; `{}` for an Empty). */
export const roleData = (ctx: EntityRowCtx): JsonObject => primaryData(ctx.entity) ?? NO_DATA;
/** V602: the path to `keys` inside the row entity's role data. */
export const rolePath = (ctx: EntityRowCtx, ...keys: string[]): ScenePath =>
  primaryDataPath(ctx.entity, ...keys);

/** The path an edit writes and what it writes there for a value of the field. */
export type FieldTarget = { path: ScenePath; wrap: (value: unknown) => unknown };

/** One number of an entity at `path`, stored as `encode(v)` (default: the number itself). */
export function SceneNumber(p: {
  ctx: EntityRowCtx;
  path: ScenePath;
  value: number;
  /** The stored value for a shown value (captured when a drag starts). */
  encode?: (v: number) => unknown;
  /** Where an edit goes, asked when it starts (default: `path`, the encoded value as is). */
  target?: () => FieldTarget;
  step: number;
  precision: number;
  min?: number;
  max?: number;
  unit?: string;
  label: string;
  testId: string;
}) {
  const drag = useFieldDrag();
  const encodeAtStart = useRef<(v: number) => unknown>((v) => v);
  const { store, entity } = p.ctx;
  const readOnly = fieldReadOnly(p.ctx, p.path);
  const encode = p.encode ?? ((v: number) => v);
  const target = p.target ?? ((): FieldTarget => ({ path: p.path, wrap: (v) => v }));
  return (
    <NumberField
      value={p.value}
      step={p.step}
      precision={p.precision}
      min={p.min}
      max={p.max}
      unit={p.unit}
      label={p.label}
      testId={p.testId}
      disabled={readOnly}
      onDragStart={() => {
        const t = target();
        encodeAtStart.current = (v) => t.wrap(encode(v));
        drag.begin(
          beginFieldDrag(store, entity.id, t.path, `Drag ${p.label}`, fieldOpts(p.ctx, p.step)),
        );
      }}
      onDrag={(v) => drag.update(encodeAtStart.current(v))}
      onDragEnd={() => drag.end()}
      onDragCancel={() => drag.cancel()}
      onDragLost={() => drag.lost()}
      onSubmit={(v) => {
        const t = target();
        setFieldValue(
          store,
          entity.id,
          t.path,
          t.wrap(encode(v)),
          `Set ${p.label}`,
          fieldOpts(p.ctx, p.step),
        );
      }}
    />
  );
}

const AXES = ['x', 'y', 'z'] as const;

export function Axes(p: { children: ReactNode }) {
  return <div className="rr-axes">{p.children}</div>;
}

export function Axis(p: { name: string; children: ReactNode }) {
  // a <div>, not a <label>: a click on the axis name would press the field's first button (vernia-ui's ◂)
  return (
    <div className="rr-row">
      <span className="rr-vector-name">{p.name}</span>
      {p.children}
    </div>
  );
}

export function VecRow(p: {
  ctx: EntityRowCtx;
  base: ScenePath;
  values: readonly number[];
  names: readonly string[];
  label: string;
  testId: string;
  step: number;
  precision: number;
  min?: number;
  max?: number;
  /** An edit of one axis stores the whole vector (`base` holds none yet). */
  whole?: boolean;
  /** Where a `whole` edit goes (default: `base`). */
  target?: () => FieldTarget;
}) {
  return (
    <Axes>
      {p.names.map((n, i) => (
        <Axis key={n} name={n}>
          <SceneNumber
            ctx={p.ctx}
            path={p.whole ? p.base : [...p.base, i]}
            value={p.values[i] ?? 0}
            encode={p.whole ? (v) => p.values.map((x, k) => (k === i ? v : x)) : undefined}
            target={p.whole ? p.target : undefined}
            step={p.step}
            precision={p.precision}
            min={p.min}
            max={p.max}
            label={`${p.label} ${n}`}
            testId={`${p.testId}-${n}`}
          />
        </Axis>
      ))}
    </Axes>
  );
}

/**
 * `r` with axis `i` set to `v` (V606, decision 0024 B): what is typed / dragged is written as is,
 * no wrap and no re-derivation through a quaternion.
 */
export function rotationWithAxis(r: readonly number[], i: number, v: number): Vec3 {
  const out: Vec3 = [r[0]!, r[1]!, r[2]!];
  out[i] = v;
  return out;
}

/**
 * A Transform vector (Position / Rotation / Scale): one kit VectorField (K6). `whole` = the
 * field is stored as the whole vector at `base` (Rotation; a locked Scale writes all components);
 * else each axis is written at `[...base, i]` (a drag or edit of one axis).
 */
function VectorRow(p: {
  ctx: EntityRowCtx;
  base: ScenePath;
  values: readonly number[];
  label: string;
  testId: string;
  step: number;
  precision: number;
  /** Always write the whole vector (Rotation, decision 0024 B). */
  whole?: boolean;
  /** The ratio lock (Scale); absent = no lock button. */
  lock?: { on: boolean; set: (on: boolean) => void };
}) {
  const drag = useFieldDrag();
  const { store, entity } = p.ctx;
  const readOnly = fieldReadOnly(p.ctx, p.base);
  const locked = p.lock?.on === true;
  const target = (index: number) => {
    const whole = p.whole === true || locked;
    return {
      path: whole ? p.base : [...p.base, index],
      value: (next: number[]): unknown =>
        locked ? next : p.whole ? rotationWithAxis(p.values, index, next[index]!) : next[index],
      label: `${p.label}${whole && locked ? '' : ` ${AXES[index]}`}`,
    };
  };
  const encodeAtStart = useRef<(next: number[]) => unknown>((n) => n);
  return (
    <VectorField
      value={p.values}
      axes={AXES}
      step={p.step}
      precision={p.precision}
      label={p.label}
      testId={p.testId}
      disabled={readOnly}
      lock={p.lock?.on}
      onLockChange={p.lock?.set}
      onDragStart={(i) => {
        const t = target(i);
        encodeAtStart.current = t.value;
        drag.begin(
          beginFieldDrag(store, entity.id, t.path, `Drag ${t.label}`, fieldOpts(p.ctx, p.step)),
        );
      }}
      onDrag={(next) => drag.update(encodeAtStart.current(next))}
      onDragEnd={() => drag.end()}
      onDragCancel={() => drag.cancel()}
      onDragLost={() => drag.lost()}
      onSubmit={(next, i) => {
        const t = target(i);
        void setFieldValue(
          store,
          entity.id,
          t.path,
          t.value(next),
          `Set ${t.label}`,
          fieldOpts(p.ctx, p.step),
        );
      }}
    />
  );
}

const scaleLock = createScaleLock();

/** Scale: the ratio lock is kept for the editor session (default off), shared by every Scale row. */
function ScaleRow({ ctx }: { ctx: EntityRowCtx }) {
  const on = useSyncExternalStore(scaleLock.subscribe, scaleLock.get);
  return (
    <VectorRow
      ctx={ctx}
      base={['transform', 's']}
      values={ctx.entity.transform.s}
      label="Scale"
      testId="inspector-transform-scale"
      step={0.01}
      precision={3}
      lock={{ on, set: scaleLock.set }}
    />
  );
}

/** Rotation in Euler degrees (YXZ): the stored triple as it is (720 shows 720). */
function RotationRow({ ctx }: { ctx: EntityRowCtx }) {
  return (
    <VectorRow
      ctx={ctx}
      base={['transform', 'r']}
      values={ctx.entity.transform.r}
      label="Rotation"
      testId="inspector-transform-rotation"
      step={0.5}
      precision={2}
      whole
    />
  );
}

function NameRow({ ctx }: { ctx: EntityRowCtx }) {
  const name = ctx.entity.name;
  const [text, setText] = useState(name);
  const [prev, setPrev] = useState(name);
  if (name !== prev) {
    setPrev(name);
    setText(name);
  }
  const cancelled = useRef(false);
  return (
    <TextField
      aria-label="Entity name"
      data-testid="inspector-entity-name"
      value={text}
      readOnly={ctx.readOnly}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') {
          e.preventDefault();
          cancelled.current = true;
          setText(name);
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        if (cancelled.current || ctx.readOnly) {
          cancelled.current = false;
          setText(name);
          return;
        }
        if (!renameEntity(ctx.store, ctx.entity.id, text)) setText(name);
      }}
    />
  );
}

/**
 * T416: the SDF object's map file (`sketches/sdf/<file>`): typed + Enter / blur sets it (one
 * transaction; an invalid name reverts), Escape cancels. "Edit" shows the file's `sdf.<name>`
 * function in the code editor (registered once the scene references the file). R415: a map the
 * scene cannot take (the SDF map file cap) leaves a note under the field until the next edit of
 * this entity that goes through.
 */
function SdfMapRow({ ctx }: { ctx: EntityRowCtx }) {
  const map = String(roleData(ctx)['map'] ?? '');
  const refused = sdfMapRefusalOf(useSceneRefusal(ctx.store), ctx.entity.id);
  const [text, setText] = useState(map);
  const [prev, setPrev] = useState(map);
  if (map !== prev) {
    setPrev(map);
    setText(map);
  }
  const cancelled = useRef(false);
  const readOnly = fieldReadOnly(ctx, rolePath(ctx, 'map'));
  return (
    <div className="rr-stack">
      <div className="rr-row">
        <Tooltip text="An SDF map file of sdf/ (<name>.glsl): type it, or drag one from the Project panel">
          <TextField
            aria-label="SDF map file"
            data-testid="inspector-sdf-map"
            value={text}
            readOnly={readOnly}
            // PB04 (0016 Q123): an SDF map dragged from the Project panel sets it (one undo step)
            {...fieldDropProps(
              { kind: 'field', field: 'sdf-map', entity: ctx.entity.id, readOnly },
              ctx.store,
            )}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              else if (e.key === 'Escape') {
                e.preventDefault();
                cancelled.current = true;
                setText(map);
                e.currentTarget.blur();
              }
            }}
            onBlur={() => {
              const t = text.trim();
              if (cancelled.current || readOnly || t === map || !isSdfMapFile(t)) {
                cancelled.current = false;
                setText(map);
                return;
              }
              if (!setEntityValue(ctx.store, ctx.entity.id, rolePath(ctx, 'map'), t, 'Set SDF map'))
                setText(map);
            }}
          />
        </Tooltip>
        <Button
          data-testid="inspector-sdf-edit"
          tip={`Edit sketches/sdf/${map} in the code editor`}
          disabled={!isSdfMapFile(map)}
          onClick={() => {
            // R412: bring the Code tab to the front too (it shares a group with the Scene view)
            selectFunctionSessions(getFunctionSessions(), sdfMapFunctionId(map));
            execCommand(getWindowCommands(), 'panel.show', { id: PANEL_IDS.code });
          }}
        >
          Edit
        </Button>
      </div>
      {refused && (
        <Note testId="inspector-sdf-refused">
          {refused.label} was not applied: {refused.reason}.
        </Note>
      )}
    </div>
  );
}

/** The CSS of an sRGB colour, 0..1 a channel (a linear one goes through `colorView`). */
export function colorCss(c: readonly number[]): string {
  const enc = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 255);
  // token-exempt: a swatch colour computed from the value (data, not look)
  return `rgb(${enc(c[0] ?? 0)} ${enc(c[1] ?? 0)} ${enc(c[2] ?? 0)})`;
}

/**
 * A401: the inspector header: the actor type's icon + label and, when the type has more than one
 * sub-type (Light), a dropdown that switches it in one undo step (`setActorSubType`: id,
 * transform and components stay; shared values kept, the rest reset). A Missing type shows
 * "Missing: <type> (type not loaded)".
 */
function TypeRow({ ctx }: { ctx: EntityRowCtx }) {
  const e = ctx.entity;
  const def = roleTypeDef(appSceneRegistry, e);
  const missing = isMissingRole(appSceneRegistry, e);
  const subs = def?.kinds ?? [];
  return (
    <div className="rr-row" data-testid="inspector-actor-header">
      <ActorIcon icon={roleIcon(appSceneRegistry, e)} testId="inspector-actor-icon" />
      <span
        className={`rr-truncate ${missing ? 'rr-readout-muted' : ''}`}
        data-testid="inspector-actor-type"
      >
        {missing || !def ? roleLabel(appSceneRegistry, e) : def.label}
      </span>
      {subs.length > 1 && (
        <Select
          aria-label={`${def!.label} type`}
          testId="inspector-actor-sub"
          className="rr-push-end"
          options={subs.map((s) => ({ value: s.id, label: s.label }))}
          value={roleSub(e) ?? ''}
          // V6R01: a switch replaces the whole data, so a field a script drives in it locks it
          disabled={fieldReadOnly(ctx, rolePath(ctx))}
          onChange={(v) => void setActorSubType(ctx.store, e.id, v)}
        />
      )}
    </div>
  );
}

/**
 * A401: "Add Component": the registry's addable components the entity does not carry yet (one
 * undo step each); an empty state while none exist (Orbit / Follow come with C401).
 */
function AddComponentRow({ ctx }: { ctx: EntityRowCtx }) {
  const addable = addableComponentTypes(appSceneRegistry, ctx.entity);
  // SB03: the project's script components in their own group after the built-in ones
  const item = (c: (typeof addable)[number]): MenuItem => ({
    id: c.id,
    label: c.label,
    icon: c.icon ? <ActorIcon icon={c.icon} /> : undefined,
    testId: `inspector-add-component-${c.id}`,
  });
  const builtIn = addable.filter((c) => c.owner !== PROJECT_COMPONENT_OWNER);
  const project = addable.filter((c) => c.owner === PROJECT_COMPONENT_OWNER);
  const groups: MenuItem[] =
    project.length === 0
      ? builtIn.map(item)
      : [
          ...(builtIn.length > 0
            ? [
                { id: 'h-built-in', label: 'Built-in', heading: true },
                ...builtIn.map(item),
                { id: 's-project', label: '', separator: true },
              ]
            : []),
          {
            id: 'h-project',
            label: 'Project scripts',
            heading: true,
            testId: 'inspector-add-component-project',
          },
          ...project.map(item),
        ];
  return (
    <DropdownMenu
      data-testid="inspector-add-component"
      disabled={ctx.readOnly}
      menuLabel="Add Component"
      menuTestId="inspector-add-component-menu"
      items={
        addable.length === 0
          ? [
              {
                id: 'none',
                label: 'No components to add yet',
                enabled: false,
                testId: 'inspector-add-component-empty',
              },
            ]
          : groups
      }
      onRun={(id) => addComponent(ctx.store, ctx.entity.id, id)}
    >
      Add Component ▾
    </DropdownMenu>
  );
}

/** Fixed rows (Entity / Transform sections) by key. */
const FIXED_ROWS: Readonly<Record<string, EntityRowRender>> = {
  [TYPE_ROW]: (ctx) => <TypeRow ctx={ctx} />,
  [ADD_COMPONENT_ROW]: (ctx) => <AddComponentRow ctx={ctx} />,
  'entity-name': (ctx) => <NameRow ctx={ctx} />,
  'transform-position': (ctx) => (
    <VectorRow
      ctx={ctx}
      base={['transform', 't']}
      values={ctx.entity.transform.t}
      label="Position"
      testId="inspector-transform-position"
      step={0.01}
      precision={3}
    />
  ),
  'transform-rotation': (ctx) => <RotationRow ctx={ctx} />,
  'transform-scale': (ctx) => <ScaleRow ctx={ctx} />,
};

/**
 * On / off of the role (the primary's `data.enabled`; absent = on, SC02): one transaction per click
 * (`setActorEnabled`). Test id `inspector-<type>-enabled` (`aria-pressed`).
 */
function EnabledToggle({ ctx, type }: { ctx: EntityRowCtx; type: string }) {
  const on = componentEnabled(roleData(ctx));
  return (
    <Toggle
      on={on}
      testId={`inspector-${type}-enabled`}
      title={on ? 'On: click to turn off' : 'Off: click to turn on'}
      disabled={fieldReadOnly(ctx, rolePath(ctx, 'enabled'))}
      onClick={() => void setActorEnabled(ctx.store, ctx.entity.id, !on)}
    />
  );
}

/**
 * `light.castShadows` (absent = on, T415): one transaction per click. Point and spot lights have no
 * shadow yet: shown off and disabled. Test id `inspector-light-cast-shadows` (`aria-pressed`).
 */
function CastShadowsToggle({ ctx }: { ctx: EntityRowCtx }) {
  const light = roleData(ctx);
  const sub = roleSub(ctx.entity);
  const point = sub === 'point' || sub === 'spot';
  const on = !point && light['castShadows'] !== false;
  return (
    <Toggle
      on={on}
      testId="inspector-light-cast-shadows"
      title={
        point
          ? `${sub === 'spot' ? 'Spot' : 'Point'} lights cast no shadow yet (directional only)`
          : on
            ? 'Casts the shadow map: click to turn off'
            : 'No shadow: click to cast'
      }
      disabled={fieldReadOnly(ctx, rolePath(ctx, 'castShadows')) || point}
      onClick={() =>
        void setEntityValue(
          ctx.store,
          ctx.entity.id,
          rolePath(ctx, 'castShadows'),
          !on,
          on ? 'Light: no shadows' : 'Light: cast shadows',
        )
      }
    />
  );
}

const RAD_TO_DEG = 180 / Math.PI;
const numOr = (v: unknown, d: number): number => (typeof v === 'number' ? v : d);

const enabledRow = (type: string) => ({
  key: `${type}-enabled`,
  label: 'Enabled',
  keywords: ENABLED_KEYWORDS,
  render: (ctx: EntityRowCtx) => <EnabledToggle ctx={ctx} type={type} />,
});

/** C401: an entity id (or null) chosen from the scene's entities (`none` = the null label). */
function EntityPick(p: {
  ctx: EntityRowCtx;
  path: ScenePath;
  value: unknown;
  options: readonly Entity[];
  none: string;
  label: string;
  testId: string;
}) {
  const v = typeof p.value === 'string' ? p.value : '';
  const known = v === '' || p.options.some((e) => e.id === v);
  const options: SelectOption[] = [
    { value: '', label: p.none },
    ...(known ? [] : [{ value: v, label: `${v} (not in the scene)` }]),
    ...p.options.map((e) => ({ value: e.id, label: e.name })),
  ];
  return (
    <Select
      aria-label={p.label}
      testId={p.testId}
      className="rr-grow-line"
      options={options}
      value={v}
      disabled={fieldReadOnly(p.ctx, p.path)}
      onChange={(next) =>
        void setEntityValue(
          p.ctx.store,
          p.ctx.entity.id,
          p.path,
          next === '' ? null : next,
          `Set ${p.label}`,
        )
      }
    />
  );
}

/** C401: a number at `data[key]` of the actor (`component` absent) or of a component. */
function DataNumber(p: {
  ctx: EntityRowCtx;
  component?: string;
  field: string;
  fallback: number;
  step: number;
  precision: number;
  label: string;
  testId: string;
}) {
  const item = p.component ? rowComponent(p.ctx, p.component) : undefined;
  const data: JsonObject | undefined = p.component ? item?.data : roleData(p.ctx);
  const v = data?.[p.field];
  const base: ScenePath = p.component ? ['components', item?.id ?? '', 'data'] : rolePath(p.ctx);
  if (typeof v === 'object' && v !== null && typeof (v as { param?: unknown }).param === 'string')
    return (
      <Readout
        truncate
        testId={`${p.testId}-param`}
        tip="Driven by this param (MIDI / mouse / palette)"
      >
        {`param ${(v as { param: string }).param}`}
      </Readout>
    );
  return (
    <SceneNumber
      ctx={p.ctx}
      path={[...base, p.field]}
      value={typeof v === 'number' ? v : p.fallback}
      step={p.step}
      precision={p.precision}
      label={p.label}
      testId={p.testId}
    />
  );
}

/** C401: a virtual camera's blend-in seconds, or "the Camera's" (null). */
function BlendInRow({ ctx }: { ctx: EntityRowCtx }) {
  const v = roleData(ctx)['blendIn'];
  const cam = mainCamera(ctx.store.doc.scene, appSceneRegistry);
  const camBlend = cam ? primaryData(cam)?.['blend'] : undefined;
  const fallback = typeof camBlend === 'number' ? camBlend : DEFAULT_CAMERA_BLEND;
  const path: ScenePath = rolePath(ctx, 'blendIn');
  if (typeof v !== 'number')
    return (
      <Button
        data-testid="inspector-camera-blend-in-default"
        tip="Uses the Camera's blend; click to set this camera's own"
        disabled={fieldReadOnly(ctx, path)}
        onClick={() =>
          void setFieldValue(
            ctx.store,
            ctx.entity.id,
            path,
            fallback,
            'Set blend-in',
            fieldOpts(ctx),
          )
        }
      >
        {`Camera's (${fallback} s)`}
      </Button>
    );
  return (
    <div className="rr-row">
      <SceneNumber
        ctx={ctx}
        path={path}
        value={v}
        step={0.05}
        precision={2}
        label="Blend-in seconds"
        testId="inspector-camera-blend-in"
      />
      <Button
        data-testid="inspector-camera-blend-in-reset"
        tip="Use the Camera's blend"
        disabled={fieldReadOnly(ctx, path)}
        onClick={() =>
          void setFieldValue(ctx.store, ctx.entity.id, path, null, 'Reset blend-in', fieldOpts(ctx))
        }
      >
        Camera's
      </Button>
    </div>
  );
}

const lensRows = (prefix: string) => [
  {
    key: `${prefix}-fov`,
    label: 'FOV (vertical deg)',
    keywords: ['lens', 'field of view', 'zoom'],
    render: (ctx: EntityRowCtx) => (
      <DataNumber
        ctx={ctx}
        field="fov"
        fallback={40}
        step={0.5}
        precision={1}
        label="FOV"
        testId={`inspector-${prefix}-fov`}
      />
    ),
  },
  {
    key: `${prefix}-near`,
    label: 'Near',
    keywords: ['lens', 'clip'],
    render: (ctx: EntityRowCtx) => (
      <DataNumber
        ctx={ctx}
        field="near"
        fallback={0.05}
        step={0.01}
        precision={3}
        label="Near"
        testId={`inspector-${prefix}-near`}
      />
    ),
  },
  {
    key: `${prefix}-far`,
    label: 'Far',
    keywords: ['lens', 'clip'],
    render: (ctx: EntityRowCtx) => (
      <DataNumber
        ctx={ctx}
        field="far"
        fallback={100}
        step={1}
        precision={1}
        label="Far"
        testId={`inspector-${prefix}-far`}
      />
    ),
  },
];

const blendInRow = {
  key: 'camera-blend-in',
  label: 'Blend-in (s)',
  keywords: ['blend', 'transition', 'live'],
  render: (ctx: EntityRowCtx) => <BlendInRow ctx={ctx} />,
};

/** C401: a mover component's target (an entity of the scene other than itself). */
const targetRow = (component: string, none: string) => ({
  key: `${component}-target`,
  label: 'Target',
  keywords: ['follow', 'look at', 'pivot'],
  render: (ctx: EntityRowCtx) => (
    <EntityPick
      ctx={ctx}
      path={['components', rowComponent(ctx, component)?.id ?? '', 'data', 'target']}
      value={rowComponent(ctx, component)?.data['target']}
      options={ctx.store.doc.scene.entities.filter((e) => e.id !== ctx.entity.id)}
      none={none}
      label={`${component} target`}
      testId={`inspector-${component}-target`}
    />
  ),
});

const componentNumber = (
  component: string,
  field: string,
  label: string,
  o: { fallback: number; step: number; precision: number; keywords?: string[] },
) => ({
  key: `${component}-${field}`,
  label,
  ...(o.keywords ? { keywords: o.keywords } : {}),
  render: (ctx: EntityRowCtx) => (
    <DataNumber
      ctx={ctx}
      component={component}
      field={field}
      fallback={o.fallback}
      step={o.step}
      precision={o.precision}
      label={`${component} ${label}`}
      testId={`inspector-${component}-${field}`}
    />
  ),
});

function registerCameraSections(r: ComponentSectionRegistry<EntityRowRender>): void {
  registerComponentSection(r, {
    type: 'camera',
    title: 'Camera',
    rows: [
      {
        key: 'camera-live',
        label: 'Live',
        keywords: ['virtual camera', 'switch', 'cut'],
        render: (ctx) => (
          <EntityPick
            ctx={ctx}
            path={rolePath(ctx, 'live')}
            value={roleData(ctx)['live']}
            options={sceneCameraList(ctx.store.doc.scene, appSceneRegistry).virtuals.map(
              (v) => v.entity,
            )}
            none="None (Main Camera)"
            label="Live camera"
            testId="inspector-camera-live"
          />
        ),
      },
      {
        key: 'camera-step',
        label: 'Switch',
        keywords: ['next', 'previous', 'cycle', 'virtual camera'],
        render: (ctx) => (
          <span className="rr-row rr-row-loose">
            {(['previous', 'next'] as const).map((which) => (
              <Button
                key={which}
                data-testid={`inspector-camera-${which}`}
                disabled={ctx.readOnly}
                tip={`camera.${which} (cycles none + the enabled shots, hierarchy order)`}
                onClick={() => execCommand(getWindowCommands(), `camera.${which}`)}
              >
                {which === 'next' ? 'Next' : 'Previous'}
              </Button>
            ))}
          </span>
        ),
      },
      {
        key: 'camera-blend',
        label: 'Blend (s)',
        keywords: ['transition', 'default'],
        render: (ctx) => (
          <DataNumber
            ctx={ctx}
            field="blend"
            fallback={DEFAULT_CAMERA_BLEND}
            step={0.05}
            precision={2}
            label="Default blend seconds"
            testId="inspector-camera-blend"
          />
        ),
      },
      ...lensRows('camera'),
    ],
  });
  registerComponentSection(r, {
    type: 'virtualCamera',
    title: 'Virtual Camera',
    rows: [enabledRow('virtualCamera'), blendInRow, ...lensRows('vcam')],
  });
  // the iPhone Camera (any `camera: 'capture'` type without its own section)
  registerComponentSection(r, {
    type: CAPTURE_CAMERA_SECTION,
    title: 'Capture camera',
    rows: [
      {
        key: 'capture-camera-enabled',
        label: 'Enabled',
        keywords: ENABLED_KEYWORDS,
        render: (ctx) => <EnabledToggle ctx={ctx} type="capture-camera" />,
      },
      blendInRow,
      {
        key: 'capture-camera-lens',
        label: 'Lens',
        keywords: ['fov', 'intrinsics'],
        render: () => (
          <Readout muted testId="inspector-capture-lens">
            From the capture (the phone's intrinsics)
          </Readout>
        ),
      },
    ],
  });
  registerComponentSection(r, {
    type: 'orbit',
    title: 'Orbit',
    rows: [
      targetRow('orbit', '(world origin)'),
      componentNumber('orbit', 'distance', 'Distance', { fallback: 4, step: 0.05, precision: 2 }),
      componentNumber('orbit', 'yaw', 'Yaw (deg)', { fallback: 0, step: 0.5, precision: 1 }),
      componentNumber('orbit', 'pitch', 'Pitch (deg)', { fallback: 0, step: 0.5, precision: 1 }),
      componentNumber('orbit', 'lag', 'Lag (s)', {
        fallback: 0,
        step: 0.01,
        precision: 2,
        keywords: ['smooth', 'damping'],
      }),
    ],
  });
  registerComponentSection(r, {
    type: 'follow',
    title: 'Follow',
    rows: [
      targetRow('follow', '(none)'),
      componentNumber('follow', 'positionLag', 'Position lag (s)', {
        fallback: 0,
        step: 0.01,
        precision: 2,
        keywords: ['smooth', 'damping'],
      }),
      componentNumber('follow', 'rotationLag', 'Rotation lag (s)', {
        fallback: 0,
        step: 0.01,
        precision: 2,
        keywords: ['smooth', 'damping'],
      }),
    ],
  });
}

/** C401: "Driven by capture": the transform is the runtime pose (not saved, not editable). */
function DrivenRow({ by }: { by: string }) {
  return (
    <Readout muted testId="inspector-transform-driven">
      {`Driven by ${by} (runtime pose, not saved)`}
    </Readout>
  );
}

const SCRIPT_FIELD_LABELS: Readonly<Record<string, string>> = {
  'transform.t': 'position',
  'transform.r': 'rotation',
  'transform.s': 'scale',
};

/**
 * SA04: the "Driven by script" row (its label), the value = which fields. SA04b (decision 0023):
 * the rows of those fields show the effective values, read-only, while playing.
 */
function ScriptDrivenRow({ fields }: { fields: readonly string[] }) {
  const names = fields.map((f) => SCRIPT_FIELD_LABELS[f] ?? f).join(', ');
  return (
    <Readout
      muted
      truncate
      testId="inspector-script-driven"
      tip="A script writes these values while playing: shown as they render, read-only (not saved; Stop restores the authored values)."
    >
      {names}
    </Readout>
  );
}

/** TL11: the "Driven by timeline" row: the held fields; their rows are read-only (not saved). */
function TimelineDrivenRow({
  fields,
  playRecording = false,
}: {
  fields: readonly string[];
  /** Record is active in Play: an edit of a held field that can record is a key (RR2, 0031 D5). */
  playRecording?: boolean;
}) {
  const names = fields.map((f) => SCRIPT_FIELD_LABELS[f] ?? f).join(', ');
  return (
    <Readout
      muted
      truncate
      testId="inspector-timeline-driven"
      tip={
        playRecording
          ? 'Recording in Play: an edit of these values that can record becomes a key and stays after Stop; any other edit is a Play edit and is dropped at Stop.'
          : 'The timeline drives these values while it plays or previews: read-only here (edit the timeline instead).'
      }
    >
      {playRecording ? `${names} (keys stay after Stop)` : names}
    </Readout>
  );
}

/** C402: "Live: <name> drives the camera" + Clear Live (one undo step; the gizmo frees up). */
function LiveLockRow({ note, ctx }: { note: string; ctx: EntityRowCtx }) {
  return (
    <span className="rr-row rr-row-loose">
      <Readout muted truncate testId="inspector-transform-live-lock" tip={note}>
        {note}
      </Readout>
      <Button
        data-testid="inspector-clear-live"
        disabled={ctx.readOnly}
        onClick={() => void clearCameraLive(ctx.store)}
      >
        Clear Live
      </Button>
    </span>
  );
}

function CameraWarnings({ warnings }: { warnings: readonly string[] }) {
  return (
    <div className="rr-note-list" data-testid="inspector-camera-warnings">
      {warnings.map((w) => (
        <Note key={w}>{w}</Note>
      ))}
    </div>
  );
}

/** The Material select of a mesh and (M4U) of an SDF object. */
const MATERIAL_ROW = {
  key: 'mesh-material',
  label: 'Material',
  keywords: ['material', 'shader', 'file'],
  render: (ctx: EntityRowCtx) => <MeshMaterialRow ctx={ctx} />,
};

let appSections: ComponentSectionRegistry<EntityRowRender> | null = null;

/**
 * The editor window's section registry by actor / component type (mesh, light, sdf, grid,
 * particles; an actor type without one whose data has `enabled` gets an Enabled toggle, e.g. the
 * iPhone extension's iPhone Source; others add theirs).
 */
export function getComponentSections(): ComponentSectionRegistry<EntityRowRender> {
  if (appSections) return appSections;
  appSections = createComponentSections<EntityRowRender>();
  registerComponentSection(appSections, {
    type: 'mesh',
    title: 'Mesh',
    rows: [enabledRow('mesh'), MATERIAL_ROW, ...MESH_MATERIAL_ROWS],
  });
  // T414: the deferred lighting reads light entities (kind, sRGB colour, intensity)
  registerComponentSection(appSections, {
    type: 'light',
    title: 'Light',
    rows: [
      enabledRow('light'),
      {
        key: 'light-color',
        label: 'Colour',
        keywords: ['color', 'rgb'],
        render: (ctx) => {
          const color = (roleData(ctx)['color'] ?? [1, 1, 1]) as readonly number[];
          return (
            <div className="rr-row">
              <VecRow
                ctx={ctx}
                base={rolePath(ctx, 'color')}
                values={color}
                names={['r', 'g', 'b']}
                label="Light colour"
                testId="inspector-light-color"
                step={0.005}
                precision={3}
              />
              <span className="rr-swatch" style={{ background: colorCss(color) }} aria-hidden />
            </div>
          );
        },
      },
      {
        key: 'light-intensity',
        label: 'Intensity',
        keywords: ['brightness', 'strength'],
        render: (ctx) => {
          const i = roleData(ctx)['intensity'] as number | { param: string } | undefined;
          if (typeof i === 'object' && i !== null)
            return (
              <Readout truncate testId="inspector-light-intensity-param">
                {`param ${i.param}`}
              </Readout>
            );
          return (
            <SceneNumber
              ctx={ctx}
              path={rolePath(ctx, 'intensity')}
              value={typeof i === 'number' ? i : 1}
              step={0.05}
              precision={2}
              label="Light intensity"
              testId="inspector-light-intensity"
            />
          );
        },
      },
      // A402 spot: reach (m, 0 = inverse square only) and the cone (shown in degrees, stored in
      // radians)
      {
        key: 'light-range',
        label: 'Range (0 = no limit)',
        keywords: ['distance', 'reach', 'falloff', 'attenuation', 'radius'],
        subs: ['spot', 'point'],
        render: (ctx) => (
          <SceneNumber
            ctx={ctx}
            path={rolePath(ctx, 'range')}
            value={numOr(roleData(ctx)['range'], 0)}
            step={0.1}
            precision={2}
            label="Light range"
            testId="inspector-light-range"
          />
        ),
      },
      {
        key: 'light-inner-angle',
        label: 'Inner angle',
        keywords: ['cone', 'spot', 'degrees'],
        subs: ['spot'],
        render: (ctx) => (
          <SceneNumber
            ctx={ctx}
            path={rolePath(ctx, 'innerAngle')}
            value={numOr(roleData(ctx)['innerAngle'], 0) * RAD_TO_DEG}
            encode={(v) => v / RAD_TO_DEG}
            step={0.5}
            precision={1}
            label="Spot inner angle (deg)"
            testId="inspector-light-inner-angle"
          />
        ),
      },
      {
        key: 'light-outer-angle',
        label: 'Outer angle',
        keywords: ['cone', 'spot', 'degrees'],
        subs: ['spot'],
        render: (ctx) => (
          <SceneNumber
            ctx={ctx}
            path={rolePath(ctx, 'outerAngle')}
            value={numOr(roleData(ctx)['outerAngle'], 0) * RAD_TO_DEG}
            encode={(v) => v / RAD_TO_DEG}
            step={0.5}
            precision={1}
            label="Spot outer angle (deg)"
            testId="inspector-light-outer-angle"
          />
        ),
      },
      {
        // T415: the first directional light with it on casts the shadow map's shadow
        key: 'light-cast-shadows',
        label: 'Cast shadows',
        keywords: ['shadow', 'shadows'],
        render: (ctx) => <CastShadowsToggle ctx={ctx} />,
      },
    ],
  });
  // T416: SDF objects (object-space raymarch of the referenced map(p) file)
  registerComponentSection(appSections, {
    type: 'sdf',
    title: 'SDF Object',
    rows: [
      {
        key: 'sdf-map',
        label: 'Map file',
        keywords: ['map', 'glsl', 'raymarch', 'distance'],
        render: (ctx) => <SdfMapRow ctx={ctx} />,
      },
      {
        key: 'sdf-size',
        label: 'Size',
        keywords: ['proxy', 'box', 'bounds', 'half extents'],
        render: (ctx) => (
          <VecRow
            ctx={ctx}
            base={rolePath(ctx, 'size')}
            values={(roleData(ctx)['size'] ?? [0.5, 0.5, 0.5]) as readonly number[]}
            names={AXES}
            label="SDF size"
            testId="inspector-sdf-size"
            step={0.01}
            precision={3}
          />
        ),
      },
      MATERIAL_ROW,
      {
        key: 'sdf-color',
        label: 'Colour',
        keywords: ['color', 'albedo', 'rgb'],
        render: (ctx) => {
          const data = roleData(ctx);
          // M4S: without a colour of its own, the material's; the first edit stores all three
          const color = shownDataValue(
            { type: 'sdf', data },
            ['color'],
            appSceneRegistry,
          ) as readonly number[];
          return (
            <MeshValueBox ctx={ctx} name="color" label="Colour">
              <div className="rr-row">
                <VecRow
                  ctx={ctx}
                  base={rolePath(ctx, 'color')}
                  values={color}
                  whole={data['color'] === undefined}
                  names={['r', 'g', 'b']}
                  label="SDF colour"
                  testId="inspector-sdf-color"
                  step={0.005}
                  precision={3}
                />
                <span className="rr-swatch" style={{ background: colorCss(color) }} aria-hidden />
              </div>
            </MeshValueBox>
          );
        },
      },
      // M4S: the values besides the colour (`data.params`); `+ Track` offers them too, but for UV Scale
      ...MESH_MATERIAL_ROWS.filter((r) => r.key !== 'mesh-color'),
      enabledRow('sdf'),
    ],
  });
  registerComponentSection(appSections, {
    type: 'grid',
    title: 'Grid',
    rows: [enabledRow('grid')],
  });
  registerComponentSection(appSections, {
    type: 'particles',
    title: 'Particles',
    rows: [
      {
        // G3-6: the Effect Select (the lane's effect file) + Edit effect (ParticlesRows.tsx)
        key: 'particles-lane',
        label: 'Effect',
        keywords: ['particles', 'vfx', 'lane', 'effect'],
        render: (ctx) => <ParticlesEffectRow ctx={ctx} />,
      },
      {
        // G3-7: the entity's live param values (ParticlesRows.tsx; drawn as their own rows)
        key: PARTICLES_LIVE_ROW,
        label: 'Live',
        keywords: ['particles', 'vfx', 'live', 'param', 'midi'],
        render: (ctx) => <ParticlesLiveRows ctx={ctx} />,
      },
      enabledRow('particles'),
    ],
  });
  registerCameraSections(appSections);
  registerPostProcessSections(appSections); // P401
  return appSections;
}

/**
 * SA05b: a component's enabled toggle (`components.<id>.data.enabled`, absent = on): one undo step
 * in Edit; in Play the edit applies at once (the runner's onDisable / onEnable) and is dropped on
 * Stop like other Play edits. Test id `inspector-component-enabled-<componentId>`.
 */
function ComponentEnabledToggle({ ctx, type }: { ctx: EntityRowCtx; type: string }) {
  const item = rowComponent(ctx, type);
  const on = componentEnabled(item?.data ?? {});
  return (
    <Toggle
      on={on}
      testId={`inspector-component-enabled-${item?.id ?? type}`}
      title={on ? 'On: click to turn off' : 'Off: click to turn on'}
      disabled={ctx.readOnly || item === undefined}
      onClick={() => void (item && setComponentEnabled(ctx.store, ctx.entity.id, item.id, !on))}
    />
  );
}

/** A401: a component's Remove (one undo step); required components get no Remove row. */
function RemoveComponentRow({ ctx, type }: { ctx: EntityRowCtx; type: string }) {
  const id = rowComponent(ctx, type)?.id;
  return (
    <Button
      variant="danger"
      data-testid={`inspector-remove-component-${type}`}
      // V6R01: a component a script drives (any field of it) is not removed in Play
      disabled={id === undefined || fieldReadOnly(ctx, ['components', id])}
      onClick={() => void (id !== undefined && removeComponent(ctx.store, ctx.entity.id, id))}
    >
      Remove
    </Button>
  );
}

/**
 * SB03: "changed: Restart to apply" on a project component's section (a script was saved during
 * Play; nothing changes until Restart / the next Play, decision 0022 E) + Restart.
 */
/** SB06: where a project component's script is, and a button that opens it in the default app. */
function ScriptOpenRow({ type }: { type: string }) {
  const file = useEngineEvent('scripts.state')?.components.find((c) => c.id === type)?.file ?? null;
  return (
    <span className="rr-row rr-row-loose">
      <Readout muted truncate testId="inspector-script-file" tip={file ?? 'script file unknown'}>
        {file ?? 'no script file'}
      </Readout>
      <Button
        data-testid="inspector-script-open"
        disabled={file === null}
        onClick={() => file !== null && void openScriptInEditor(file)}
      >
        Open in editor
      </Button>
    </span>
  );
}

/** SC04: the component's module is disabled in project.json: data kept, nothing runs it. */
function InactiveRow({ module }: { module: string }) {
  return (
    <Readout
      muted
      truncate
      testId="inspector-component-inactive"
      tip={`${module} is disabled in project.json (settings.modules): the data is kept, nothing runs this component, and it shows as Missing-like until the module is on again.`}
    >
      {`${module} is disabled`}
    </Readout>
  );
}

function ScriptChangedRow() {
  return (
    <span className="rr-row rr-row-loose">
      <Readout
        muted
        truncate
        testId="inspector-script-changed"
        tip="A script was saved during Play: it runs from the next Restart or Play"
      >
        changed: Restart to apply
      </Readout>
      <Button
        data-testid="inspector-script-restart"
        onClick={() => void execCommand(getWindowCommands(), SCENE_RESTART_COMMAND)}
      >
        Restart
      </Button>
    </span>
  );
}

/**
 * K3b: a colour prop. A picker drag (plane / hue / H S V) is one coalescing transaction (live in
 * the output, one undo step at its end; Escape mid-drag closes the picker and cancels the drag via
 * the kit's onDragCancel); typing, an arrow key and a recent colour are one step each.
 */
function PropColor(p: {
  ctx: EntityRowCtx;
  path: ScenePath;
  value: unknown;
  label: string;
  testId: string;
}) {
  const drag = useFieldDrag();
  const { store, entity } = p.ctx;
  return (
    <ColorField
      label={p.label}
      testId={p.testId}
      value={hexOfColor(Array.isArray(p.value) ? p.value : [])}
      disabled={fieldReadOnly(p.ctx, p.path)}
      onChange={(hex) =>
        void setFieldValue(
          store,
          entity.id,
          p.path,
          colorOfHex(hex),
          `Set ${p.label}`,
          fieldOpts(p.ctx),
        )
      }
      onDragStart={() =>
        drag.begin(beginFieldDrag(store, entity.id, p.path, `Drag ${p.label}`, fieldOpts(p.ctx)))
      }
      onDrag={(hex) => drag.update(colorOfHex(hex))}
      onDragEnd={() => drag.end()}
      onDragCancel={() => drag.cancel()}
      onDragLost={() => drag.lost()}
    />
  );
}

/** SB03: a string prop: typed, Enter / blur sets it (one undo step), Escape reverts. */
function PropText(p: {
  ctx: EntityRowCtx;
  path: ScenePath;
  value: string;
  label: string;
  testId: string;
}) {
  const [text, setText] = useState(p.value);
  const [prev, setPrev] = useState(p.value);
  if (p.value !== prev) {
    setPrev(p.value);
    setText(p.value);
  }
  const cancelled = useRef(false);
  const readOnly = fieldReadOnly(p.ctx, p.path);
  return (
    <TextField
      aria-label={p.label}
      data-testid={p.testId}
      value={text}
      readOnly={readOnly}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') {
          e.preventDefault();
          cancelled.current = true;
          setText(p.value);
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        if (cancelled.current || readOnly || text === p.value) {
          cancelled.current = false;
          setText(p.value);
          return;
        }
        if (!setEntityValue(p.ctx.store, p.ctx.entity.id, p.path, text, `Set ${p.label}`))
          setText(p.value);
      }}
    />
  );
}

/**
 * SB03b: a number prop with both bounds, as a slider (Unity's `[Range]`; the typed value is beside
 * it). A pointer drag is one coalescing transaction (live in the output, ONE undo step at its end,
 * like a field scrub); keyboard and typed values are one step each.
 */
function PropSlider(p: {
  ctx: EntityRowCtx;
  path: ScenePath;
  value: number;
  meta: PropMeta & { min: number; max: number };
  label: string;
  testId: string;
}) {
  const drag = useFieldDrag();
  const dragging = useRef(false);
  const { store, entity } = p.ctx;
  const step = numberStepOf(p.meta);
  return (
    <Slider
      testId={p.testId}
      label={p.label}
      min={p.meta.min}
      max={p.meta.max}
      step={step}
      value={clampProp(p.meta, p.value)}
      disabled={fieldReadOnly(p.ctx, p.path)}
      onDragStart={() => {
        dragging.current = true;
        drag.begin(
          beginFieldDrag(store, entity.id, p.path, `Drag ${p.label}`, fieldOpts(p.ctx, step)),
        );
      }}
      onDragEnd={() => {
        dragging.current = false;
        drag.end();
      }}
      onChange={(v) => {
        if (dragging.current) drag.update(v);
        else
          void setFieldValue(store, entity.id, p.path, v, `Set ${p.label}`, fieldOpts(p.ctx, step));
      }}
    />
  );
}

/**
 * SB03 (decision 0022 C): the control of one prop of a project script component, by its schema
 * kind: number (a slider when it has both bounds, else drag / type, kept within its range; a param
 * ref shows the param), boolean, string,
 * enum, vec3, colour (hex), ref (an entity, or an entity having that component). Edits go through
 * `setEntityValue` like every other row: one undo step in Edit, applied at once and dropped on Stop
 * in Play; a prop a script writes is read-only in Play (`fieldReadOnly`, decision 0023). Test ids
 * `inspector-prop-<type>-<key>`.
 */
function PropControl({ ctx, type, meta }: { ctx: EntityRowCtx; type: string; meta: PropMeta }) {
  const item = rowComponent(ctx, type);
  const path: ScenePath = ['components', item?.id ?? '', 'data', meta.key];
  const stored = item?.data[meta.key];
  const v = stored === undefined ? meta.default : stored;
  const label = `${type} ${meta.label}`;
  const testId = `inspector-prop-${type}-${meta.key}`;
  const readOnly = fieldReadOnly(ctx, path) || item === undefined;
  // TBR3a: through the router (a colour is recordable; the other kinds always write the scene)
  const set = (value: unknown) =>
    void setFieldValue(ctx.store, ctx.entity.id, path, value, `Set ${label}`, fieldOpts(ctx));
  switch (meta.kind) {
    case 'number': {
      if (
        typeof v === 'object' &&
        v !== null &&
        typeof (v as { param?: unknown }).param === 'string'
      )
        return (
          <Readout
            truncate
            testId={`${testId}-param`}
            tip="Driven by this param (MIDI / mouse / palette)"
          >
            {`param ${(v as { param: string }).param}`}
          </Readout>
        );
      if (meta.min !== undefined && meta.max !== undefined && meta.max > meta.min)
        return (
          <PropSlider
            ctx={ctx}
            path={path}
            value={typeof v === 'number' ? v : meta.min}
            meta={{ ...meta, min: meta.min, max: meta.max }}
            label={label}
            testId={testId}
          />
        );
      const step = numberStepOf(meta);
      return (
        <SceneNumber
          ctx={ctx}
          path={path}
          value={typeof v === 'number' ? v : 0}
          encode={(x) => clampProp(meta, x)}
          step={step}
          precision={Math.min(6, Math.max(2, decimalsOf(step)))}
          label={label}
          testId={testId}
        />
      );
    }
    case 'boolean': {
      const on = v === true;
      return (
        <Toggle
          on={on}
          testId={testId}
          title={on ? 'On: click to turn off' : 'Off: click to turn on'}
          disabled={readOnly}
          onClick={() => set(!on)}
        />
      );
    }
    case 'string':
      return (
        <PropText
          ctx={ctx}
          path={path}
          value={typeof v === 'string' ? v : ''}
          label={label}
          testId={testId}
        />
      );
    case 'enum':
      return (
        <Select
          aria-label={label}
          testId={testId}
          className="rr-grow-line"
          options={(meta.options ?? []).map((o) => ({ value: o, label: o }))}
          value={typeof v === 'string' ? v : ''}
          disabled={readOnly}
          onChange={(next) => set(next)}
        />
      );
    case 'vec3':
      return (
        <VecRow
          ctx={ctx}
          base={path}
          values={Array.isArray(v) ? (v as number[]) : [0, 0, 0]}
          names={AXES}
          label={label}
          testId={testId}
          step={0.01}
          precision={3}
        />
      );
    case 'color':
      return <PropColor ctx={ctx} path={path} value={v} label={label} testId={testId} />;
    case 'ref':
      return (
        <EntityPick
          ctx={ctx}
          path={path}
          value={v}
          options={refOptions(meta, ctx.store.doc.scene.entities, ctx.entity.id)}
          none="(none)"
          label={label}
          testId={testId}
        />
      );
  }
}

/** The control of row `key` in entity section `section` (null when nothing renders it). */
export function renderEntityRow(section: SectionSpec, key: string, ctx0: EntityRowCtx): ReactNode {
  const b = section.entity;
  if (!b) return null;
  // V604: a Missing role locks nothing here (the applier refuses what would break a Missing
  // component's data). C401: a driven transform (the iPhone Camera) is read-only: the runtime
  // pose drives it. C402: so is the Main Camera's while a Live shot drives it (the note row
  // clears the Live)
  const ctx1 =
    b.driven !== undefined || b.lock !== undefined || b.inactive !== undefined
      ? { ...ctx0, readOnly: true }
      : ctx0;
  const ctx = b.componentId !== undefined ? { ...ctx1, componentId: b.componentId } : ctx1;
  if (key === DRIVEN_ROW && b.driven !== undefined) return <DrivenRow by={b.driven} />;
  if (key === SCRIPT_DRIVEN_ROW && b.script) return <ScriptDrivenRow fields={b.script} />;
  if (key === TIMELINE_DRIVEN_ROW && b.timeline)
    return (
      <TimelineDrivenRow
        fields={b.timeline}
        playRecording={ctx0.recording === true && ctx0.store.play !== null}
      />
    );
  if (key === INACTIVE_ROW && b.inactive !== undefined) return <InactiveRow module={b.inactive} />;
  if (key === SCRIPT_CHANGED_ROW) return <ScriptChangedRow />;
  if (key === SCRIPT_OPEN_ROW && b.component !== null) return <ScriptOpenRow type={b.component} />;
  if (key === LIVE_LOCK_ROW && b.lock !== undefined)
    return <LiveLockRow note={b.lock} ctx={ctx0} />;
  if (key === CAMERA_WARNINGS_ROW && b.warnings) return <CameraWarnings warnings={b.warnings} />;
  if (b.component === null && b.actor === undefined) return FIXED_ROWS[key]?.(ctx) ?? null;
  if (b.component !== null && key === COMPONENT_ENABLED_ROW)
    return <ComponentEnabledToggle ctx={ctx} type={b.component} />;
  if (b.component !== null && key === REMOVE_COMPONENT_ROW)
    return <RemoveComponentRow ctx={b.inactive !== undefined ? ctx0 : ctx} type={b.component} />;
  // V604: the primary's Remove (-> Empty; refused next to a Missing component)
  if (b.actor !== undefined && b.componentId !== undefined && key === REMOVE_COMPONENT_ROW)
    return <RemoveComponentRow ctx={ctx} type={b.actor} />;
  if (b.autoEnabled && b.actor !== undefined) return <EnabledToggle ctx={ctx} type={b.actor} />;
  if (b.schema && b.component === TIMELINE_DIRECTOR_COMPONENT && key === DIRECTOR_PREVIEW_ROW)
    return <DirectorPreviewRow ctx={ctx} type={b.component} />;
  if (b.schema && b.component !== null) {
    const type = b.component;
    // TL21: the director's `timeline` is a dropdown of the project's timeline files
    if (type === TIMELINE_DIRECTOR_COMPONENT && key === propRowKey(type, 'timeline'))
      return <DirectorTimelineRow ctx={ctx} type={type} />;
    const meta = appSceneRegistry.components
      .get(type)
      ?.props?.find((m) => propRowKey(type, m.key) === key);
    return meta ? <PropControl ctx={ctx} type={type} meta={meta} /> : null;
  }
  if (b.unknown || key === SUMMARY_ROW) {
    const type = b.component ?? b.actor ?? '';
    const v = rowComponent(ctx, type)?.data;
    return (
      <Readout
        truncate
        testId={`inspector-${b.component !== null ? 'component' : 'actor'}-summary-${type}`}
        tip={componentSummary(v, 2000)}
      >
        {componentSummary(v)}
      </Readout>
    );
  }
  const param = takesMaterial(b.actor ?? '') ? meshParamOfRow(key) : null;
  if (param !== null) return <MeshParamRow ctx={ctx} name={param} />;
  const def = getComponentSections().sections.get(b.sectionType ?? b.component ?? b.actor ?? '');
  return def?.rows.find((r) => r.key === key)?.render(ctx) ?? null;
}

/**
 * SA07: "Keep after Stop" on a row (Play only): marks the row's value to be written to the
 * authored scene when Play stops (the command `scene.keepAfterStop`; the mark shows pressed). Not
 * an edit, so it is also there on a read-only row (a value a script drives is kept as it is at Stop).
 */
export function KeepButton({
  ctx,
  path,
  rowKey,
  also = [],
}: {
  ctx: EntityRowCtx;
  path: ScenePath;
  rowKey: string;
  /** VO1: the row's other values (a colour of three params), marked together with `path`. */
  also?: readonly ScenePath[];
}) {
  const id = ctx.entity.id;
  const paths = [path, ...also];
  const on = paths.every((x) => isKept(ctx.keep ?? [], { id, path: x }));
  return (
    <PressButton
      on={on}
      testId={`inspector-keep-${rowKey}`}
      title={
        on
          ? 'Kept: written to the scene when Play stops. Click to drop it'
          : 'Keep after Stop: write this value to the scene when Play stops (otherwise it is dropped)'
      }
      onClick={() => {
        for (const x of paths)
          execCommand(getWindowCommands(), 'scene.keepAfterStop', { id, path: [...x], keep: !on });
      }}
    >
      Keep
    </PressButton>
  );
}

/** The numbers a row shows at `path` (null: not a number / numeric tuple). */
function shownAt(entity: Entity, path: ScenePath): number | readonly number[] | null {
  const v = shownFieldValue(entity, path);
  if (typeof v === 'number') return v;
  return Array.isArray(v) && v.every((x) => typeof x === 'number') ? (v as number[]) : null;
}

/**
 * TBK6 (decision 0032 D3 / D2): the key marker slot of an animatable row of the primary authored
 * entity. The field object is stable per (entity, row, path) (the marker store caches per field).
 */
function EntityKeyMarker(p: {
  section: SectionSpec;
  rowKey: string;
  label: string;
  ctx: EntityRowCtx;
}) {
  const { ctx, section } = p;
  const b = section.entity;
  const locked =
    ctx.readOnly || b?.driven !== undefined || b?.lock !== undefined || b?.inactive !== undefined;
  // L2 (0032 D3): the slot is decided by the row kind, not by state: a locked row (read-only,
  // script / Live driven, module off) keeps an empty slot of the same width
  const rowPath = fieldPathOfRow(b, p.rowKey, ctx.entity, appSceneRegistry);
  const path = locked ? null : rowPath;
  const pathKey = path ? path.join('\u0000') : null;
  const id = ctx.entity.id;
  const entityRef = useRef(ctx.entity);
  useEffect(() => {
    entityRef.current = ctx.entity;
  });
  // stable per row (the marker store caches per field): rebuilt when the path or entity changes,
  // not on a value edit (adjusted during render, as ParamRow's held value)
  // (M2b-3: or when the materials change: a param's channels are its declared type's)
  const fieldKey =
    pathKey === null
      ? null
      : `${id}\u0001${pathKey}\u0001${appSceneRegistry.materials?.declarations() ?? 0}`;
  const [made, setMade] = useState<{ key: string | null; field: MarkerField | null }>({
    key: null,
    field: null,
  });
  let field = made.field;
  if (made.key !== fieldKey) {
    field = fieldKey === null ? null : markerFieldOfRow(b, p.rowKey, ctx.entity, appSceneRegistry);
    setMade({ key: fieldKey, field });
  }
  if (!rowPath) return null;
  if (!path) return <EmptyKeySlot testId={`inspector-key-${p.rowKey}`} />;
  return (
    <RowKeyMarker
      field={field}
      entity={id}
      scriptDriven={isScriptDrivenPath(ctx.scriptFields, path)}
      row={{ kind: 'path', path }}
      label={p.label}
      shown={() => shownAt(entityRef.current, path)}
      testId={`inspector-key-${p.rowKey}`}
    />
  );
}

export function EntityRow(p: {
  section: SectionSpec;
  rowKey: string;
  label: string;
  ctx: EntityRowCtx;
}) {
  // G3-7: the live rows are generated ParamRows with their own labels (no row around them)
  if (p.rowKey === PARTICLES_LIVE_ROW) return <>{renderEntityRow(p.section, p.rowKey, p.ctx)}</>;
  const keepPath = p.ctx.keep ? keepPathOfRow(p.section.entity, p.rowKey, p.ctx.entity) : null;
  const marker = (
    <EntityKeyMarker section={p.section} rowKey={p.rowKey} label={p.label} ctx={p.ctx} />
  );
  // M1c: a material row has its own columns over the whole width (`OverrideBox`: the marker and
  // Keep stand before its Menu); outside it they would wrap to a second line
  if (
    takesMaterial(p.section.entity?.actor ?? '') &&
    (meshParamOfRow(p.rowKey) !== null ||
      p.rowKey === 'sdf-color' ||
      MESH_MATERIAL_ROWS.some((r) => r.key === p.rowKey))
  )
    return (
      <Row label={p.label} rowKey={p.rowKey} title={meshRowTip(p.ctx, p.rowKey)}>
        {renderEntityRow(p.section, p.rowKey, { ...p.ctx, marker })}
      </Row>
    );
  return (
    <Row label={p.label} rowKey={p.rowKey}>
      {renderEntityRow(p.section, p.rowKey, p.ctx)}
      {marker}
      {keepPath && <KeepButton ctx={p.ctx} path={keepPath} rowKey={p.rowKey} />}
    </Row>
  );
}
